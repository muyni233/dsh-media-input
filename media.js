import { extname } from 'node:path';

export const SUPPORTED_APIS = new Set([
  'openai-completions',
  'openai-responses',
  'google-generative-ai',
]);

export const DEFAULT_MAX_AUDIO_BYTES = 20 * 1024 * 1024;
export const DEFAULT_MAX_VIDEO_BYTES = 20 * 1024 * 1024;
// Encoded base64 wire budget (48 MiB base64 ≈ 36 MiB raw), keeping requests
// safely below OpenAI Responses' 50 MiB inline limit and sibling 64 MiB body caps.
export const DEFAULT_MAX_REQUEST_MEDIA_BYTES = 48 * 1024 * 1024;

export function encodedMediaBytes(rawBytes) {
  if (typeof rawBytes !== 'number' || !Number.isFinite(rawBytes) || rawBytes <= 0) return 0;
  return Math.ceil(rawBytes / 3) * 4;
}

export const AUDIO_EXTENSIONS = Object.freeze({
  '.mp3': Object.freeze({ kind: 'audio', mimeType: 'audio/mpeg', format: 'mp3', ext: '.mp3' }),
  '.wav': Object.freeze({ kind: 'audio', mimeType: 'audio/wav', format: 'wav', ext: '.wav' }),
  '.m4a': Object.freeze({ kind: 'audio', mimeType: 'audio/mp4', format: 'm4a', ext: '.m4a' }),
  '.ogg': Object.freeze({ kind: 'audio', mimeType: 'audio/ogg', format: 'ogg', ext: '.ogg' }),
  '.oga': Object.freeze({ kind: 'audio', mimeType: 'audio/ogg', format: 'ogg', ext: '.ogg' }),
  '.opus': Object.freeze({ kind: 'audio', mimeType: 'audio/opus', format: 'opus', ext: '.opus' }),
  '.flac': Object.freeze({ kind: 'audio', mimeType: 'audio/flac', format: 'flac', ext: '.flac' }),
  '.aac': Object.freeze({ kind: 'audio', mimeType: 'audio/aac', format: 'aac', ext: '.aac' }),
  '.weba': Object.freeze({ kind: 'audio', mimeType: 'audio/webm', format: 'webm', ext: '.webm' }),
  '.webm': Object.freeze({ kind: 'audio', mimeType: 'audio/webm', format: 'webm', ext: '.webm' }),
  '.aif': Object.freeze({ kind: 'audio', mimeType: 'audio/aiff', format: 'aiff', ext: '.aiff' }),
  '.aiff': Object.freeze({ kind: 'audio', mimeType: 'audio/aiff', format: 'aiff', ext: '.aiff' }),
});

export const VIDEO_EXTENSIONS = Object.freeze({
  '.mp4': Object.freeze({ kind: 'video', mimeType: 'video/mp4', ext: '.mp4' }),
  '.m4v': Object.freeze({ kind: 'video', mimeType: 'video/mp4', ext: '.mp4' }),
  '.webm': Object.freeze({ kind: 'video', mimeType: 'video/webm', ext: '.webm' }),
  '.mov': Object.freeze({ kind: 'video', mimeType: 'video/quicktime', ext: '.mov' }),
  '.mpeg': Object.freeze({ kind: 'video', mimeType: 'video/mpeg', ext: '.mpeg' }),
  '.mpg': Object.freeze({ kind: 'video', mimeType: 'video/mpeg', ext: '.mpeg' }),
  '.avi': Object.freeze({ kind: 'video', mimeType: 'video/avi', ext: '.avi' }),
  '.flv': Object.freeze({ kind: 'video', mimeType: 'video/x-flv', ext: '.flv' }),
  '.3gp': Object.freeze({ kind: 'video', mimeType: 'video/3gpp', ext: '.3gp' }),
  '.3gpp': Object.freeze({ kind: 'video', mimeType: 'video/3gpp', ext: '.3gp' }),
  '.wmv': Object.freeze({ kind: 'video', mimeType: 'video/wmv', ext: '.wmv' }),
  '.mkv': Object.freeze({ kind: 'video', mimeType: 'video/x-matroska', ext: '.mkv' }),
});

export const AUDIO_FORMAT_BY_MIME = Object.freeze({
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/mp4': 'm4a',
  'audio/m4a': 'm4a',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/flac': 'flac',
  'audio/aac': 'aac',
  'audio/webm': 'webm',
  'audio/aiff': 'aiff',
});

export class MediaInputError extends Error {
  constructor(message, code, options) {
    super(message, options);
    this.name = 'MediaInputError';
    this.code = code;
  }
}

export function mediaSpecForPath(filePath, kind) {
  const ext = extname(filePath).toLowerCase();
  if (!ext) return undefined;
  return kind === 'audio' ? AUDIO_EXTENSIONS[ext] : VIDEO_EXTENSIONS[ext];
}

export function mediaSpecForAttachmentName(name, enabled = { audio: true, video: true }) {
  const ext = extname(name ?? '').toLowerCase();
  if (!ext) return undefined;
  if (ext === '.webm') {
    if (enabled.video) return VIDEO_EXTENSIONS['.webm'];
    if (enabled.audio) return AUDIO_EXTENSIONS['.webm'];
    return VIDEO_EXTENSIONS['.webm'];
  }
  if (AUDIO_EXTENSIONS[ext]) return AUDIO_EXTENSIONS[ext];
  if (VIDEO_EXTENSIONS[ext]) return VIDEO_EXTENSIONS[ext];
  return undefined;
}

export function audioFormatForMime(mimeType) {
  return AUDIO_FORMAT_BY_MIME[mimeType] ?? mimeType.split('/')[1] ?? 'mp3';
}

function matchesBytes(data, offset, expected) {
  if (data.byteLength < offset + expected.length) return false;
  for (let i = 0; i < expected.length; i += 1) {
    if (data[offset + i] !== expected[i]) return false;
  }
  return true;
}

function matchesAscii(data, offset, value) {
  if (data.byteLength < offset + value.length) return false;
  for (let i = 0; i < value.length; i += 1) {
    if (data[offset + i] !== value.charCodeAt(i)) return false;
  }
  return true;
}

function containsAscii(data, needle, maxLength = 64) {
  const end = Math.min(data.byteLength, maxLength);
  if (end < needle.length) return false;
  for (let offset = 0; offset <= end - needle.length; offset += 1) {
    if (matchesAscii(data, offset, needle)) return true;
  }
  return false;
}

const ISO_IMAGE_BRANDS = new Set([
  'heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1', 'avif', 'avis',
]);
const ISO_AUDIO_ONLY_BRANDS = new Set([
  'M4A ', 'M4B ', 'M4P ', 'M4R ', 'F4A ', 'F4B ',
]);
const ISO_AUDIO_CONTAINER_BRANDS = new Set([
  ...ISO_AUDIO_ONLY_BRANDS, 'mp41', 'mp42', 'isom', 'iso2', 'dash',
]);
const ISO_VIDEO_BRANDS = new Set([
  'isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'avc1',
  'M4V ', 'f4v ', 'dash', 'mp71', 'msnv', 'ndas',
]);

function readFourCC(data, offset) {
  if (data.byteLength < offset + 4) return '';
  return String.fromCharCode(data[offset], data[offset + 1], data[offset + 2], data[offset + 3]);
}

function ftypHasCompatibleBrand(data, allowed) {
  const limit = Math.min(data.byteLength, 64);
  for (let offset = 16; offset + 4 <= limit; offset += 4) {
    if (allowed.has(readFourCC(data, offset))) return true;
  }
  return false;
}

/** Identify unambiguous non-media formats (images, PDF, ZIP) to reject mismatched files. */
export function sniffNonMediaSignature(data) {
  if (matchesBytes(data, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (matchesBytes(data, 0, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (matchesAscii(data, 0, 'GIF87a') || matchesAscii(data, 0, 'GIF89a')) return 'image/gif';
  if (matchesAscii(data, 0, 'RIFF') && matchesAscii(data, 8, 'WEBP')) return 'image/webp';
  if (matchesAscii(data, 4, 'ftyp') && data.byteLength >= 12) {
    const brand = readFourCC(data, 8);
    if (ISO_IMAGE_BRANDS.has(brand)) return brand.startsWith('avi') ? 'image/avif' : 'image/heif';
  }
  if (matchesAscii(data, 0, '%PDF-')) return 'application/pdf';
  if (matchesBytes(data, 0, [0x50, 0x4b, 0x03, 0x04])) return 'application/zip';
  return undefined;
}

/** Sniff audio or video container magic bytes for format validation and extension-less files. */
export function sniffMediaSpec(data, kind) {
  if (!data || data.byteLength < 4) return undefined;
  if (kind === 'audio') {
    if (matchesAscii(data, 0, 'RIFF') && matchesAscii(data, 8, 'WAVE')) return AUDIO_EXTENSIONS['.wav'];
    if (matchesAscii(data, 0, 'fLaC')) return AUDIO_EXTENSIONS['.flac'];
    if (matchesAscii(data, 0, 'OggS')) {
      return containsAscii(data, 'OpusHead', 64) ? AUDIO_EXTENSIONS['.opus'] : AUDIO_EXTENSIONS['.ogg'];
    }
    if (matchesAscii(data, 0, 'FORM') && (matchesAscii(data, 8, 'AIFF') || matchesAscii(data, 8, 'AIFC'))) {
      return AUDIO_EXTENSIONS['.aiff'];
    }
    if (matchesAscii(data, 0, 'ID3')) return AUDIO_EXTENSIONS['.mp3'];
    if (matchesAscii(data, 0, 'ADIF')) return AUDIO_EXTENSIONS['.aac'];
    if (matchesBytes(data, 0, [0x1a, 0x45, 0xdf, 0xa3])) {
      return containsAscii(data, 'matroska', 64) ? undefined : AUDIO_EXTENSIONS['.webm'];
    }
    if (matchesAscii(data, 4, 'ftyp') && data.byteLength >= 12) {
      const brand = readFourCC(data, 8);
      if (ISO_IMAGE_BRANDS.has(brand) || brand === 'qt  ') return undefined;
      if (ISO_AUDIO_CONTAINER_BRANDS.has(brand) || ftypHasCompatibleBrand(data, ISO_AUDIO_ONLY_BRANDS)) {
        return AUDIO_EXTENSIONS['.m4a'];
      }
      return undefined;
    }
    if (data[0] === 0xff && (data[1] & 0xf6) === 0xf0) return AUDIO_EXTENSIONS['.aac'];
    if (data[0] === 0xff && (data[1] & 0xe0) === 0xe0 && (data[1] & 0x06) !== 0) return AUDIO_EXTENSIONS['.mp3'];
    return undefined;
  }

  if (matchesAscii(data, 4, 'ftyp') && data.byteLength >= 12) {
    const brand = readFourCC(data, 8);
    if (brand === 'qt  ') return VIDEO_EXTENSIONS['.mov'];
    if (brand.startsWith('3gp') || brand.startsWith('3g2')) return VIDEO_EXTENSIONS['.3gp'];
    if (ISO_AUDIO_ONLY_BRANDS.has(brand) || ISO_IMAGE_BRANDS.has(brand)) return undefined;
    if (ISO_VIDEO_BRANDS.has(brand) || ftypHasCompatibleBrand(data, ISO_VIDEO_BRANDS)) {
      return VIDEO_EXTENSIONS['.mp4'];
    }
    return undefined;
  }
  if (matchesAscii(data, 4, 'moov') || matchesAscii(data, 4, 'mdat')
    || matchesAscii(data, 4, 'wide') || matchesAscii(data, 4, 'free')) {
    return VIDEO_EXTENSIONS['.mov'];
  }
  if (matchesBytes(data, 0, [0x1a, 0x45, 0xdf, 0xa3])) {
    return containsAscii(data, 'matroska', 64) ? VIDEO_EXTENSIONS['.mkv'] : VIDEO_EXTENSIONS['.webm'];
  }
  if (matchesAscii(data, 0, 'RIFF') && matchesAscii(data, 8, 'AVI ')) return VIDEO_EXTENSIONS['.avi'];
  if (matchesBytes(data, 0, [0x46, 0x4c, 0x56, 0x01])) return VIDEO_EXTENSIONS['.flv'];
  if (matchesBytes(data, 0, [0x00, 0x00, 0x01, 0xba]) || matchesBytes(data, 0, [0x00, 0x00, 0x01, 0xb3])) {
    return VIDEO_EXTENSIONS['.mpeg'];
  }
  if (matchesBytes(data, 0, [0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11])) return VIDEO_EXTENSIONS['.wmv'];
  return undefined;
}

export function formatMediaReadOutput(displayPath, media) {
  return `<path>${displayPath}</path>\n<type>${media.kind}</type>\n<content>\n${media.mediaType} ${media.kind}, ${media.bytes} bytes\n</content>`;
}

export function mediaReadContent(value) {
  return [
    { type: 'text', text: formatMediaReadOutput(value.path, value.media) },
    {
      type: 'file',
      attachment: {
        attachmentId: value.media.attachmentId,
        name: value.media.name,
        bytes: value.media.bytes,
      },
    },
  ];
}

const MEDIA_ENVELOPE_RE = /<type>(audio|video)<\/type>\n<content>\n([a-z0-9.+-]+\/[a-z0-9.+-]+)\s+\1,\s+\d+\s+bytes\n<\/content>/;

export function parseMediaReadEnvelope(text) {
  if (typeof text !== 'string') return undefined;
  const match = MEDIA_ENVELOPE_RE.exec(text);
  if (!match) return undefined;
  const kind = match[1];
  const mimeType = match[2];
  return kind === 'audio'
    ? { kind, mimeType, format: audioFormatForMime(mimeType) }
    : { kind, mimeType };
}

export function shortAttachmentDigest(attachmentId) {
  const raw = String(attachmentId ?? '');
  return raw.startsWith('sha256:') ? `sha256:${raw.slice(7, 15)}` : raw;
}

export function omittedMediaText(kind, ref) {
  return `[${kind} omitted because this model does not accept ${kind} input; attachment ${shortAttachmentDigest(ref.attachmentId)}]`;
}

export function offloadedMediaText(kind, ref) {
  return `[${kind} omitted to fit request media limits; ${JSON.stringify(ref.name)} (${shortAttachmentDigest(ref.attachmentId)})]`;
}

export function unavailableMediaText(kind, ref) {
  return `[${kind} attachment unavailable; ${JSON.stringify(ref.name)} (${shortAttachmentDigest(ref.attachmentId)})]`;
}

export function inlineMediaHandleText(kind, mimeType, ref) {
  const label = kind === 'audio' ? 'Audio' : 'Video';
  return `${label} ${JSON.stringify(ref.name)} (${mimeType}, ${ref.bytes} bytes, ${shortAttachmentDigest(ref.attachmentId)}).`;
}

function getAtPath(root, path) {
  let current = root;
  for (const segment of path) {
    if (current === null || typeof current !== 'object') return undefined;
    current = current[segment];
  }
  return current;
}

/**
 * Resolve whether (provider, model) is an eligible custom OpenAI/Gemini route
 * and which media modalities are toggled on in this plugin's settings.
 */
export function resolveRouteCapability(ctx, readConfig, provider, model) {
  const providers = readConfig().providers ?? {};
  const entry = providers?.[provider]?.[model];
  const audio = entry?.audio === true;
  const video = entry?.video === true;
  if (!provider || !model) return { eligible: false, declared: false, api: undefined, audio, video };

  const llm = ctx.get?.('llm');
  const settings = ctx.get?.('settings');
  const configurable = llm?.listConfigurableProviders?.() ?? [];
  const dirEntry = configurable.find(item => item.provider === provider);
  if (!dirEntry || dirEntry.declared !== true) {
    return { eligible: false, declared: false, api: undefined, audio, video };
  }

  let api;
  const descriptors = settings?.describe?.({ redactSecrets: true }) ?? [];
  const nsDesc = descriptors.find(item => item.ns === dirEntry.settingsNs);
  const profile = nsDesc ? getAtPath(nsDesc.value, dirEntry.settingsPath ?? []) : undefined;
  if (profile && typeof profile === 'object' && typeof profile.api === 'string') {
    api = profile.api;
  }
  const eligible = typeof api === 'string' && SUPPORTED_APIS.has(api);
  return { eligible, declared: true, api, audio, video };
}
