import Schema from '@deepseek-ai/schemastery';
import {
  DEFAULT_MAX_AUDIO_BYTES,
  DEFAULT_MAX_REQUEST_MEDIA_BYTES,
  DEFAULT_MAX_VIDEO_BYTES,
  resolveRouteCapability,
} from './media.js';
import { createReadMediaTool } from './tools.js';
import { createTransport } from './transport.js';

export const Config = Schema.object({
  providers: Schema.dict(
    Schema.dict(
      Schema.object({
        audio: Schema.boolean().default(false),
        video: Schema.boolean().default(false),
      }),
    ),
  ).default({}).volatile(),
  maxAudioBytes: Schema.number().step(1).min(1).default(DEFAULT_MAX_AUDIO_BYTES).volatile(),
  maxVideoBytes: Schema.number().step(1).min(1).default(DEFAULT_MAX_VIDEO_BYTES).volatile(),
  maxRequestMediaBytes: Schema.number().step(1).min(1).default(DEFAULT_MAX_REQUEST_MEDIA_BYTES).volatile(),
});

export const inject = ['llm', 'settings', 'tools', 'fs', 'workingDirectory'];

export function apply(ctx, config) {
  const readConfig = () => ({
    providers: config.providers.get() ?? {},
    maxAudioBytes: config.maxAudioBytes.get(),
    maxVideoBytes: config.maxVideoBytes.get(),
    maxRequestMediaBytes: config.maxRequestMediaBytes.get(),
  });

  const resolveCapability = (provider, model) => resolveRouteCapability(ctx, readConfig, provider, model);

  ctx.effect(() => ctx.settings.configure({ auto: false }));

  // Mirror dsh-tool-fs: register media read tools only while a durable attachment store is mounted.
  ctx.inject(['attachments'], (mediaCtx) => {
    mediaCtx.effect(() => mediaCtx.tools.register(createReadMediaTool(mediaCtx, 'audio', readConfig, resolveCapability)));
    mediaCtx.effect(() => mediaCtx.tools.register(createReadMediaTool(mediaCtx, 'video', readConfig, resolveCapability)));
  });

  const transport = createTransport({
    resolveCapability,
    readConfig,
    getAttachments: () => ctx.get('attachments'),
    fileRequestText: ref => ctx.llm.fileRequestText(ref),
    logger: ctx.logger,
  });

  ctx.effect(() => transport.install());
  ctx.on('llm/stream', (options, next) => transport.stream(options, next));
  ctx.on('llm-pi-ai/request-headers', (request, _headers, next) => {
    transport.prepare(request);
    return next();
  });
}
