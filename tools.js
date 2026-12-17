import { randomUUID } from 'node:crypto';
import { basename, extname } from 'node:path';
import {
  AUDIO_EXTENSIONS,
  MediaInputError,
  VIDEO_EXTENSIONS,
  mediaReadContent,
  mediaSpecForPath,
  sniffMediaSpec,
  sniffNonMediaSignature,
} from './media.js';

function supportedList(kind) {
  return kind === 'audio'
    ? 'MP3, WAV, M4A, OGG, FLAC, AAC, WebM, AIFF, Opus'
    : 'MP4, WebM, MOV, MPEG, AVI, FLV, 3GP, WMV, MKV';
}

function makeError(message, code, cause) {
  const error = new MediaInputError(message, code, cause === undefined ? undefined : { cause });
  return error;
}

function resolveCurrentRoute(exec) {
  const routed = exec.agent?.session?.requestHeader?.()?.config;
  const provider = routed?.provider ?? exec.agent?.options?.provider;
  const model = routed?.model ?? exec.agent?.options?.model;
  return { provider, model };
}

function assertMediaCapableRoute(resolveCapability, exec, requestedPath, kind) {
  const { provider, model } = resolveCurrentRoute(exec);
  if (!provider || !model) {
    throw makeError(
      `cannot read "${requestedPath}" as ${kind}: the current model route could not be resolved`,
      'TOOL_CONTEXT_UNAVAILABLE',
    );
  }
  const cap = resolveCapability(provider, model);
  if (!cap.eligible) {
    const detail = !cap.declared
      ? `provider "${provider}" is not a custom provider`
      : `protocol "${cap.api ?? 'unknown'}" does not support inline ${kind} input (only custom OpenAI and Gemini protocols are supported)`;
    throw makeError(
      `cannot read "${requestedPath}" as ${kind}: ${detail}`,
      kind === 'audio' ? 'MODEL_DOES_NOT_SUPPORT_AUDIO' : 'MODEL_DOES_NOT_SUPPORT_VIDEO',
    );
  }
  if (!cap[kind]) {
    const label = kind === 'audio' ? 'Audio' : 'Video';
    throw makeError(
      `cannot read "${requestedPath}" as ${kind}: model "${model}" does not declare ${kind} input; enable ${label} in the model's Input types or switch to a ${kind}-capable model`,
      kind === 'audio' ? 'MODEL_DOES_NOT_SUPPORT_AUDIO' : 'MODEL_DOES_NOT_SUPPORT_VIDEO',
    );
  }
}

export function createReadMediaTool(ctx, kind, readConfig, resolveCapability) {
  const isAudio = kind === 'audio';
  const name = isAudio ? 'read_audio' : 'read_video';
  const extensions = isAudio ? AUDIO_EXTENSIONS : VIDEO_EXTENSIONS;
  const mimeTypes = [...new Set(Object.values(extensions).map(spec => spec.mimeType))];
  const byteCapOf = () => (isAudio ? readConfig().maxAudioBytes : readConfig().maxVideoBytes);

  return {
    name,
    description: isAudio
      ? `Read an audio file (${supportedList('audio')}) and return the audio itself.`
      : `Read a video file (${supportedList('video')}) and return the video itself.`,
    parameters: {
      type: 'object',
      properties: {
        file_path: {
          type: 'string',
          description: `Path to the ${kind} file, resolved by the filesystem backend.`,
        },
      },
      required: ['file_path'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', description: 'Canonical absolute path in the filesystem execution world.' },
          media: {
            type: 'object',
            additionalProperties: false,
            properties: {
              kind: { type: 'string', const: kind },
              attachmentId: { type: 'string' },
              mediaType: { type: 'string', enum: mimeTypes },
              bytes: { type: 'integer' },
              name: { type: 'string' },
            },
            required: ['kind', 'attachmentId', 'mediaType', 'bytes', 'name'],
          },
        },
        required: ['path', 'media'],
      },
      render: (_args, value) => mediaReadContent(value),
      presentationMeta: (_args, value) => ({ path: value.path }),
    },
    isConcurrencySafe: () => true,
    presentCall(args) {
      if (!args || typeof args !== 'object' || typeof args.file_path !== 'string') return undefined;
      return {
        card: 'generic',
        title: `Read ${kind} ${args.file_path}`,
        kind: 'read',
        locations: [{ path: args.file_path }],
      };
    },
    async execute(args, exec) {
      if (!args || typeof args !== 'object' || typeof args.file_path !== 'string' || args.file_path.trim().length === 0) {
        throw makeError('file_path must be a non-empty string', 'INVALID_TOOL_ARGS');
      }
      const filePath = args.file_path;
      const extension = extname(filePath).toLowerCase();
      const declared = mediaSpecForPath(filePath, kind);
      if (declared === undefined && extension !== '') {
        throw makeError(
          `cannot read "${filePath}": the ${extension} extension does not declare a supported ${kind} format; ${name} accepts ${supportedList(kind)} files, including extension-less files in those formats`,
          'MEDIA_UNSUPPORTED_FORMAT',
        );
      }

      const attachments = ctx.get('attachments');
      if (attachments === undefined) {
        throw makeError(`cannot read "${filePath}" as ${kind}: no attachment service is mounted`, 'TOOL_CONTEXT_UNAVAILABLE');
      }

      assertMediaCapableRoute(resolveCapability, exec, filePath, kind);

      const cwd = exec.agent === undefined
        ? undefined
        : await ctx.workingDirectory.ensure(exec.agent, exec.signal);
      const target = await ctx.fs.resolve(filePath, {
        ...(cwd === undefined ? {} : { cwd }),
        signal: exec.signal,
      });
      const info = await ctx.fs.stat(target, exec.signal);
      if (info === undefined) {
        ctx.emit('fs/observed', target, { kind: 'absent' }, exec);
        throw makeError(`cannot read "${target.displayPath}": not found`, 'FS_NOT_FOUND');
      }
      if (info.type !== 'file') {
        throw makeError(`cannot read "${target.displayPath}": not a regular file`, 'FS_NOT_REGULAR_FILE');
      }
      if (info.size === 0) {
        throw makeError(`cannot read "${target.displayPath}": the file is empty`, 'MEDIA_EMPTY_FILE');
      }

      const byteCap = byteCapOf();
      if (info.size !== undefined && info.size > byteCap) {
        throw makeError(
          `cannot read "${target.displayPath}": file size (${info.size} bytes) exceeds the ${byteCap}-byte ${kind} limit; trim or compress the file and retry`,
          'MEDIA_TOO_LARGE',
        );
      }

      let data;
      try {
        data = await ctx.fs.readBytes(target, exec.signal, byteCap);
      } catch (error) {
        if (error && typeof error === 'object' && error.code === 'FS_FILE_TOO_LARGE') {
          throw makeError(
            `cannot read "${target.displayPath}": file exceeds the ${byteCap}-byte ${kind} limit; trim or compress the file and retry`,
            'MEDIA_TOO_LARGE',
            error,
          );
        }
        throw error;
      }

      if (data.byteLength === 0) {
        throw makeError(`cannot read "${target.displayPath}": the file is empty`, 'MEDIA_EMPTY_FILE');
      }
      if (data.byteLength > byteCap) {
        throw makeError(
          `cannot read "${target.displayPath}": file size (${data.byteLength} bytes) exceeds the ${byteCap}-byte ${kind} limit; trim or compress the file and retry`,
          'MEDIA_TOO_LARGE',
        );
      }

      const wrongSignature = sniffNonMediaSignature(data);
      if (wrongSignature !== undefined) {
        throw makeError(
          `cannot read "${target.displayPath}": the file bytes match ${wrongSignature}, not a supported ${kind} format`,
          'MEDIA_TYPE_MISMATCH',
        );
      }

      const sniffed = sniffMediaSpec(data, kind);
      if (sniffed === undefined) {
        const opposite = sniffMediaSpec(data, isAudio ? 'video' : 'audio');
        if (opposite !== undefined) {
          throw makeError(
            `cannot read "${target.displayPath}": the file bytes match ${opposite.mimeType} (${opposite.kind}), not a supported ${kind} format`,
            'MEDIA_TYPE_MISMATCH',
          );
        }
        throw makeError(
          declared !== undefined
            ? `cannot read "${target.displayPath}": the file bytes do not match a supported ${kind} container`
            : `cannot read "${target.displayPath}": the file content is not a supported ${kind} format; ${name} accepts ${supportedList(kind)}`,
          declared !== undefined ? 'MEDIA_TYPE_MISMATCH' : 'MEDIA_UNSUPPORTED_FORMAT',
        );
      }
      const spec = declared ?? sniffed;

      const leaf = basename(target.displayPath);
      const storedName = extname(leaf) === '' ? `${leaf}${spec.ext}` : leaf;
      const ref = await attachments.saveFile({ data, name: storedName });
      ctx.emit('fs/observed', target, { kind: 'present', version: info.version }, exec);

      const value = {
        path: ctx.fs.processPath(target),
        media: {
          kind,
          attachmentId: ref.attachmentId,
          mediaType: spec.mimeType,
          bytes: ref.bytes,
          name: ref.name,
        },
      };

      // In PTC mode, sub-call content is not forwarded unless deferred onto the
      // owning agent's context, matching how dsh-tool-registry-ptc handles unbound images.
      if (exec.parent?.name === 'run_code' && !exec.signal?.aborted && typeof exec.deferContext === 'function') {
        exec.deferContext(Object.freeze({
          id: randomUUID(),
          role: 'user',
          source: Object.freeze({ kind: 'ptc-mode' }),
          content: Object.freeze(mediaReadContent(value)),
        }));
      }

      return value;
    },
  };
}
