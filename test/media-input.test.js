import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

import {
  DEFAULT_MAX_AUDIO_BYTES,
  DEFAULT_MAX_REQUEST_MEDIA_BYTES,
  DEFAULT_MAX_VIDEO_BYTES,
  formatMediaReadOutput,
  mediaReadContent,
  mediaSpecForAttachmentName,
  mediaSpecForPath,
  parseMediaReadEnvelope,
  resolveRouteCapability,
  sniffMediaSpec,
  sniffNonMediaSignature,
} from '../media.js';
import { createReadMediaTool } from '../tools.js';
import { createTransport, injectMediaIntoBody, planMediaOccurrences } from '../transport.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function makeWavBytes(payload = 'hello') {
  const buf = Buffer.alloc(16 + payload.length);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(buf.length - 8, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write(payload, 16, 'utf8');
  return buf;
}

function makeMp4Bytes(brand = 'isom', payload = 'video') {
  const buf = Buffer.alloc(16 + payload.length);
  buf.writeUInt32BE(16, 0);
  buf.write('ftyp', 4, 'ascii');
  buf.write(brand, 8, 'ascii');
  buf.write(payload, 16, 'utf8');
  return buf;
}

function makeMp3Bytes() {
  return Buffer.concat([Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00', 'binary'), Buffer.from([0xff, 0xfb, 0x90, 0x00])]);
}

function makePngBytes() {
  return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
}

function makeWebmBytes(kind = 'webm') {
  return Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f]), Buffer.from(kind, 'ascii')]);
}

function fakeFileHandle(ref) {
  const digest = String(ref.attachmentId).slice(7, 15);
  return `[File ${JSON.stringify(ref.name)} (${ref.bytes} bytes, sha256:${digest}): verbatim read-only copy saved at "/store/${ref.name}". Read that path with your file tools when its contents are needed.]`;
}

describe('media.js format detection and capability resolution', () => {
  it('maps audio and video extensions accurately, including .webm per tool kind', () => {
    assert.equal(mediaSpecForPath('/a/song.MP3', 'audio')?.mimeType, 'audio/mpeg');
    assert.equal(mediaSpecForPath('/a/song.mp3', 'video'), undefined);
    assert.equal(mediaSpecForPath('/a/clip.webm', 'audio')?.mimeType, 'audio/webm');
    assert.equal(mediaSpecForPath('/a/clip.webm', 'video')?.mimeType, 'video/webm');
    assert.equal(mediaSpecForPath('/a/clip.mp4', 'video')?.mimeType, 'video/mp4');
    assert.equal(mediaSpecForPath('/a/noext', 'audio'), undefined);
  });

  it('disambiguates .webm for user-attached FileBlocks based on enabled modalities', () => {
    assert.equal(mediaSpecForAttachmentName('clip.webm', { audio: false, video: true })?.mimeType, 'video/webm');
    assert.equal(mediaSpecForAttachmentName('clip.webm', { audio: true, video: false })?.mimeType, 'audio/webm');
    assert.equal(mediaSpecForAttachmentName('voice.weba', { audio: true, video: true })?.mimeType, 'audio/webm');
    assert.equal(mediaSpecForAttachmentName('doc.pdf', { audio: true, video: true }), undefined);
  });

  it('sniffs audio and video signatures and flags non-media files', () => {
    assert.equal(sniffMediaSpec(makeWavBytes(), 'audio')?.mimeType, 'audio/wav');
    assert.equal(sniffMediaSpec(makeMp3Bytes(), 'audio')?.mimeType, 'audio/mpeg');
    assert.equal(sniffMediaSpec(Buffer.from('fLaC0000'), 'audio')?.mimeType, 'audio/flac');
    assert.equal(sniffMediaSpec(Buffer.from('OggS\x00\x02OpusHead'), 'audio')?.mimeType, 'audio/opus');
    assert.equal(sniffMediaSpec(Buffer.from('OggS\x00\x02vorbis'), 'audio')?.mimeType, 'audio/ogg');
    assert.equal(sniffMediaSpec(makeMp4Bytes('isom'), 'video')?.mimeType, 'video/mp4');
    assert.equal(sniffMediaSpec(makeMp4Bytes('qt  '), 'video')?.mimeType, 'video/quicktime');
    assert.equal(sniffMediaSpec(makeMp4Bytes('3gp4'), 'video')?.mimeType, 'video/3gpp');
    assert.equal(sniffMediaSpec(makeWebmBytes('webm'), 'video')?.mimeType, 'video/webm');
    assert.equal(sniffMediaSpec(makeWebmBytes('matroska'), 'video')?.mimeType, 'video/x-matroska');
    assert.equal(sniffNonMediaSignature(makePngBytes()), 'image/png');
    assert.equal(sniffNonMediaSignature(makeWavBytes()), undefined);
  });

  it('parses media read envelopes round-trip', () => {
    const text = formatMediaReadOutput('/tmp/a.mp3', { kind: 'audio', mediaType: 'audio/mpeg', bytes: 123 });
    assert.deepEqual(parseMediaReadEnvelope(text), { kind: 'audio', mimeType: 'audio/mpeg', format: 'mp3' });
  });

  it('allows only custom providers with OpenAI or Gemini protocols', () => {
    const ctx = {
      get(key) {
        if (key === 'llm') {
          return {
            listConfigurableProviders: () => [
              { provider: 'custom-gem', declared: true, settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'custom-gem'] },
              { provider: 'custom-oai', declared: true, settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'custom-oai'] },
              { provider: 'custom-anth', declared: true, settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'custom-anth'] },
              { provider: 'openai', declared: false, settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'openai'] },
            ],
          };
        }
        if (key === 'settings') {
          return {
            describe: () => [{
              ns: 'llm-pi-ai',
              value: {
                providers: {
                  'custom-gem': { api: 'google-generative-ai' },
                  'custom-oai': { api: 'openai-responses' },
                  'custom-anth': { api: 'anthropic-messages' },
                  openai: { api: 'openai-responses' },
                },
              },
            }],
          };
        }
        return undefined;
      },
    };
    const readConfig = () => ({
      providers: {
        'custom-gem': { 'gemini-4': { audio: true, video: true } },
        'custom-oai': { 'gpt-6': { audio: true, video: false } },
        'custom-anth': { 'claude-4': { audio: true, video: true } },
        openai: { 'gpt-6': { audio: true, video: true } },
      },
    });

    assert.deepEqual(resolveRouteCapability(ctx, readConfig, 'custom-gem', 'gemini-4'), {
      eligible: true, declared: true, api: 'google-generative-ai', audio: true, video: true,
    });
    assert.deepEqual(resolveRouteCapability(ctx, readConfig, 'custom-oai', 'gpt-6'), {
      eligible: true, declared: true, api: 'openai-responses', audio: true, video: false,
    });
    assert.equal(resolveRouteCapability(ctx, readConfig, 'custom-anth', 'claude-4').eligible, false);
    assert.equal(resolveRouteCapability(ctx, readConfig, 'openai', 'gpt-6').eligible, false);
  });
});

describe('tools.js read_audio and read_video', () => {
  function makeToolHarness({ files = {}, cap = { eligible: true, declared: true, api: 'google-generative-ai', audio: true, video: true }, limits = {} } = {}) {
    const saved = [];
    const observed = [];
    let fsCalls = 0;
    const ctx = {
      get(key) {
        if (key === 'attachments') {
          return {
            async saveFile({ data, name }) {
              const ref = { attachmentId: `sha256:${'a'.repeat(64)}`, name, bytes: data.byteLength };
              saved.push({ data, ref });
              return ref;
            },
          };
        }
        return undefined;
      },
      workingDirectory: { async ensure() { return '/work'; } },
      fs: {
        async resolve(p) {
          fsCalls += 1;
          return { targetKey: p, displayPath: p.startsWith('/') ? p : `/work/${p}` };
        },
        processPath(t) { return t.displayPath; },
        async stat(t) {
          const buf = files[t.displayPath];
          if (buf === undefined) return undefined;
          if (buf === 'DIR') return { type: 'directory', version: 'v1' };
          return { type: 'file', size: buf.byteLength, version: 'v1' };
        },
        async readBytes(t) { return files[t.displayPath]; },
      },
      emit(event, target, state) {
        if (event === 'fs/observed') observed.push({ target, state });
      },
    };
    const readConfig = () => ({
      providers: {},
      maxAudioBytes: limits.maxAudioBytes ?? DEFAULT_MAX_AUDIO_BYTES,
      maxVideoBytes: limits.maxVideoBytes ?? DEFAULT_MAX_VIDEO_BYTES,
      maxRequestMediaBytes: limits.maxRequestMediaBytes ?? DEFAULT_MAX_REQUEST_MEDIA_BYTES,
    });
    const resolveCap = () => cap;
    const audioTool = createReadMediaTool(ctx, 'audio', readConfig, resolveCap);
    const videoTool = createReadMediaTool(ctx, 'video', readConfig, resolveCap);
    return { audioTool, videoTool, saved, observed, getFsCalls: () => fsCalls };
  }

  function makeExec(overrides = {}) {
    const deferred = [];
    return {
      deferred,
      exec: {
        signal: new AbortController().signal,
        agent: { session: { requestHeader: () => ({ config: { provider: 'custom-gem', model: 'gemini-4' } }) } },
        deferContext(msg) { deferred.push(msg); },
        ...overrides,
      },
    };
  }

  it('refuses disabled modality or unsupported extension before any filesystem I/O', async () => {
    const h1 = makeToolHarness({ cap: { eligible: true, declared: true, api: 'google-generative-ai', audio: false, video: false } });
    const { exec } = makeExec();
    await assert.rejects(() => h1.audioTool.execute({ file_path: 'a.mp3' }, exec), { code: 'MODEL_DOES_NOT_SUPPORT_AUDIO' });
    assert.equal(h1.getFsCalls(), 0);

    const h2 = makeToolHarness();
    await assert.rejects(() => h2.audioTool.execute({ file_path: 'a.txt' }, exec), { code: 'MEDIA_UNSUPPORTED_FORMAT' });
    assert.equal(h2.getFsCalls(), 0);
  });

  it('rejects oversized files, mismatched PNG bytes, and missing files', async () => {
    const wav = makeWavBytes('1234567890');
    const h = makeToolHarness({
      files: { '/work/big.wav': wav, '/work/fake.mp3': makePngBytes() },
      limits: { maxAudioBytes: 10 },
    });
    const { exec } = makeExec();
    await assert.rejects(() => h.audioTool.execute({ file_path: 'big.wav' }, exec), { code: 'MEDIA_TOO_LARGE' });
    await assert.rejects(() => h.audioTool.execute({ file_path: 'missing.wav' }, exec), { code: 'FS_NOT_FOUND' });
    assert.equal(h.observed.at(-1)?.state.kind, 'absent');

    const h2 = makeToolHarness({
      files: {
        '/work/fake.mp3': makePngBytes(),
        '/work/plain.mp3': Buffer.from('not really audio text', 'utf8'),
        '/work/song.mp4': makeMp4Bytes('M4A ', 'audio-only'),
        '/work/photo.mp4': makeMp4Bytes('heic', 'image-only'),
        '/work/movie.webm': Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from('\x42\x82\x88matroska', 'latin1')]),
      },
    });
    await assert.rejects(() => h2.audioTool.execute({ file_path: 'fake.mp3' }, exec), { code: 'MEDIA_TYPE_MISMATCH' });
    await assert.rejects(() => h2.audioTool.execute({ file_path: 'plain.mp3' }, exec), { code: 'MEDIA_TYPE_MISMATCH' });
    await assert.rejects(() => h2.videoTool.execute({ file_path: 'song.mp4' }, exec), { code: 'MEDIA_TYPE_MISMATCH' });
    await assert.rejects(() => h2.videoTool.execute({ file_path: 'photo.mp4' }, exec), { code: 'MEDIA_TYPE_MISMATCH' });
    await assert.rejects(() => h2.audioTool.execute({ file_path: 'movie.webm' }, exec), { code: 'MEDIA_TYPE_MISMATCH' });
  });

  it('reads audio and extension-less video, renders [text, file], and defers context in PTC mode', async () => {
    const wav = makeWavBytes('voice');
    const mp4 = makeMp4Bytes('isom', 'frames');
    const h = makeToolHarness({ files: { '/work/voice.wav': wav, '/work/rawclip': mp4 } });

    const native = makeExec();
    const audioVal = await h.audioTool.execute({ file_path: 'voice.wav' }, native.exec);
    assert.equal(audioVal.media.mediaType, 'audio/wav');
    assert.equal(audioVal.media.name, 'voice.wav');
    assert.equal(native.deferred.length, 0);
    const rendered = h.audioTool.output.render({ file_path: 'voice.wav' }, audioVal);
    assert.equal(rendered.length, 2);
    assert.equal(rendered[0].type, 'text');
    assert.equal(rendered[1].type, 'file');
    assert.equal(rendered[1].attachment.name, 'voice.wav');

    // Non-PTC parent must not defer context.
    const nonPtcParent = makeExec({ parent: { callId: 'other_1', name: 'other_tool' } });
    await h.videoTool.execute({ file_path: 'rawclip' }, nonPtcParent.exec);
    assert.equal(nonPtcParent.deferred.length, 0);

    // PTC run_code parent defers a frozen context message.
    const ptc = makeExec({ parent: { callId: 'run_1', name: 'run_code' } });
    const videoVal = await h.videoTool.execute({ file_path: 'rawclip' }, ptc.exec);
    assert.equal(videoVal.media.mediaType, 'video/mp4');
    assert.equal(videoVal.media.name, 'rawclip.mp4');
    assert.equal(ptc.deferred.length, 1);
    assert.equal(Object.isFrozen(ptc.deferred[0]), true);
    assert.equal(ptc.deferred[0].role, 'user');
    assert.equal(ptc.deferred[0].source.kind, 'ptc-mode');
    assert.equal(ptc.deferred[0].content[1].type, 'file');
  });
});

describe('transport.js protocol injection, budget offloading, and fetch interception', () => {
  const refAudio = { attachmentId: `sha256:${'1'.repeat(64)}`, name: 'clip.mp3', bytes: 100 };
  const refVideo = { attachmentId: `sha256:${'2'.repeat(64)}`, name: 'demo.mp4', bytes: 200 };
  const audioHandle = fakeFileHandle(refAudio);
  const videoHandle = fakeFileHandle(refVideo);

  function buildCall(messages, cap, limits = { maxAudioBytes: 1000, maxVideoBytes: 1000, maxRequestMediaBytes: 1000 }, model = 'gemini-4-carbon') {
    const plan = planMediaOccurrences({ provider: 'custom', model, messages }, cap, limits, fakeFileHandle);
    for (const occ of plan.occurrences) {
      if (occ.action === 'inline') occ.base64 = occ.kind === 'audio' ? 'QVVESU8=' : 'VklERU8=';
    }
    return { model, ...plan, consumedByHandle: new Map() };
  }

  it('injects inlineData into Gemini 3+ functionResponse.parts and user parts', () => {
    const messages = [
      { role: 'user', content: [{ type: 'text', text: 'Listen' }, { type: 'file', attachment: refAudio }] },
      {
        role: 'tool',
        toolCallId: 'c1',
        content: mediaReadContent({ path: '/work/demo.mp4', media: { kind: 'video', ...refVideo, mediaType: 'video/mp4' } }),
      },
    ];
    const call = buildCall(messages, { eligible: true, api: 'google-generative-ai', audio: true, video: true }, undefined, 'gemini-4-carbon');
    const body = {
      contents: [
        { role: 'user', parts: [{ text: 'Listen' }, { text: audioHandle }] },
        {
          role: 'user',
          parts: [{
            functionResponse: {
              name: 'read_video',
              id: 'c1',
              response: { output: `<path>/work/demo.mp4</path>\n<type>video</type>\n<content>\nvideo/mp4 video, 200 bytes\n</content>\n${videoHandle}` },
            },
          }],
        },
      ],
    };
    const next = injectMediaIntoBody('google-generative-ai', body, call);
    assert.deepEqual(next.contents[0].parts[2], { inlineData: { mimeType: 'audio/mpeg', data: 'QVVESU8=' } });
    assert.deepEqual(next.contents[1].parts[0].functionResponse.parts, [
      { inlineData: { mimeType: 'video/mp4', data: 'VklERU8=' } },
    ]);
  });

  it('always injects tool media into Gemini 3+ functionResponse.parts regardless of model id and preserves existing parts', () => {
    const messages = [{
      role: 'tool',
      toolCallId: 'c1',
      content: mediaReadContent({ path: '/work/clip.mp3', media: { kind: 'audio', ...refAudio, mediaType: 'audio/mpeg' } }),
    }];
    const call = buildCall(messages, { eligible: true, api: 'google-generative-ai', audio: true, video: false }, undefined, 'gemini-2.5-pro');
    const existingPart = { inlineData: { mimeType: 'image/png', data: 'SU1H' } };
    const body = {
      contents: [{
        role: 'user',
        parts: [{
          functionResponse: {
            name: 'read_audio',
            response: { output: `${audioHandle}` },
            parts: [existingPart],
          },
        }],
      }],
    };
    const next = injectMediaIntoBody('google-generative-ai', body, call);
    assert.equal(next.contents.length, 1);
    assert.deepEqual(next.contents[0].parts[0].functionResponse.parts, [
      existingPart,
      { inlineData: { mimeType: 'audio/mpeg', data: 'QVVESU8=' } },
    ]);
  });

  it('injects input_audio and input_video for OpenAI Responses API', () => {
    const messages = [
      { role: 'user', content: [{ type: 'file', attachment: refAudio }] },
      {
        role: 'tool',
        toolCallId: 'c1',
        content: mediaReadContent({ path: '/work/demo.mp4', media: { kind: 'video', ...refVideo, mediaType: 'video/mp4' } }),
      },
    ];
    const call = buildCall(messages, { eligible: true, api: 'openai-responses', audio: true, video: true }, undefined, 'gpt-6.3-astra');
    const body = {
      input: [
        { role: 'user', content: [{ type: 'input_text', text: audioHandle }] },
        { type: 'function_call_output', call_id: 'c1', output: `meta\n${videoHandle}` },
      ],
    };
    const next = injectMediaIntoBody('openai-responses', body, call);
    assert.deepEqual(next.input[0].content[1], { type: 'input_audio', audio_url: 'data:audio/mpeg;base64,QVVESU8=' });
    assert.ok(Array.isArray(next.input[1].output));
    assert.deepEqual(next.input[1].output[1], { type: 'input_video', video_url: 'data:video/mp4;base64,VklERU8=' });
  });

  it('injects input_audio and video_url for OpenAI Chat Completions and merges into tool image turn', () => {
    const messages = [
      { role: 'user', content: [{ type: 'file', attachment: refAudio }] },
      {
        role: 'tool',
        toolCallId: 'c1',
        content: mediaReadContent({ path: '/work/demo.mp4', media: { kind: 'video', ...refVideo, mediaType: 'video/mp4' } }),
      },
    ];
    const call = buildCall(messages, { eligible: true, api: 'openai-completions', audio: true, video: true }, undefined, 'qwen-omni');
    const body = {
      messages: [
        { role: 'user', content: [{ type: 'text', text: audioHandle }] },
        { role: 'tool', tool_call_id: 'c1', content: `meta\n${videoHandle}` },
        { role: 'user', content: [{ type: 'text', text: 'Attached image(s) from tool result:' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }] },
      ],
    };
    const next = injectMediaIntoBody('openai-completions', body, call);
    assert.deepEqual(next.messages[0].content[1], { type: 'input_audio', input_audio: { data: 'QVVESU8=', format: 'mp3' } });
    assert.equal(next.messages.length, 3);
    assert.deepEqual(next.messages[2].content[2], { type: 'video_url', video_url: { url: 'data:video/mp4;base64,VklERU8=' } });
  });

  it('offloads oldest media by base64 budget, preserves upload paths, and keeps queue aligned on shared handles', () => {
    // encodedMediaBytes(100) = 136, encodedMediaBytes(200) = 268. Total 404 > 300, newest (268) fits.
    const toolMessages = [
      {
        role: 'tool',
        toolCallId: 'c0',
        content: mediaReadContent({ path: '/work/clip.mp3', media: { kind: 'audio', ...refAudio, mediaType: 'audio/mpeg' } }),
      },
      {
        role: 'tool',
        toolCallId: 'c1',
        content: mediaReadContent({ path: '/work/demo.mp4', media: { kind: 'video', ...refVideo, mediaType: 'video/mp4' } }),
      },
    ];
    const toolPlan = planMediaOccurrences(
      { provider: 'custom', model: 'gemini-4', messages: toolMessages },
      { eligible: true, api: 'google-generative-ai', audio: true, video: true },
      { maxAudioBytes: 1000, maxVideoBytes: 1000, maxRequestMediaBytes: 300 },
      fakeFileHandle,
    );
    assert.equal(toolPlan.occurrences[0].action, 'offload');
    assert.equal(toolPlan.occurrences[1].action, 'inline');

    // User-uploaded media offloaded by budget keeps its original disk-path handle (passthrough).
    const uploadMessages = [
      { role: 'user', content: [{ type: 'file', attachment: refAudio }] },
      { role: 'user', content: [{ type: 'file', attachment: refVideo }] },
    ];
    const uploadPlan = planMediaOccurrences(
      { provider: 'custom', model: 'gemini-4', messages: uploadMessages },
      { eligible: true, api: 'google-generative-ai', audio: true, video: true },
      { maxAudioBytes: 1000, maxVideoBytes: 1000, maxRequestMediaBytes: 300 },
      fakeFileHandle,
    );
    assert.equal(uploadPlan.occurrences[0].action, 'passthrough');
    assert.equal(uploadPlan.occurrences[1].action, 'inline');

    // Same attachment uploaded in Turn 1 and read by read_audio in Turn 2 when audio is later turned off:
    // Turn 1 stays untouched (passthrough), Turn 2 becomes omit — no queue misalignment!
    const switchedMessages = [
      { role: 'user', content: [{ type: 'file', attachment: refAudio }] },
      {
        role: 'tool',
        toolCallId: 'c1',
        content: mediaReadContent({ path: '/work/clip.mp3', media: { kind: 'audio', ...refAudio, mediaType: 'audio/mpeg' } }),
      },
    ];
    const switchedCall = buildCall(
      switchedMessages,
      { eligible: true, api: 'openai-responses', audio: false, video: false },
    );
    assert.equal(switchedCall.occurrences.length, 2);
    assert.equal(switchedCall.occurrences[0].action, 'passthrough');
    assert.equal(switchedCall.occurrences[1].action, 'omit');
    const body = {
      model: 'text-only',
      input: [
        { role: 'user', content: [{ type: 'input_text', text: audioHandle }] },
        { type: 'function_call_output', call_id: 'c1', output: `<path>/work/clip.mp3</path>\n${audioHandle}` },
      ],
    };
    const rewritten1 = injectMediaIntoBody('openai-responses', body, switchedCall);
    const rewritten2 = injectMediaIntoBody('openai-responses', body, switchedCall);
    assert.deepEqual(rewritten1, rewritten2); // Retry idempotency.
    assert.equal(rewritten1.input[0].content[0].text, audioHandle); // User upload handle preserved!
    assert.match(rewritten1.input[1].output, /does not accept audio input/); // Tool read omitted!
  });

  it('intercepts matching globalThis.fetch requests (including Request objects) and restores cleanly on dispose', async () => {
    const originalFetch = globalThis.fetch;
    const seen = [];
    globalThis.fetch = async (input, init) => {
      const isReq = input instanceof Request;
      const url = isReq ? input.url : String(input);
      const bodyText = init?.body !== undefined ? String(init.body) : (isReq ? await input.text() : '');
      const headers = new Headers(init?.headers ?? (isReq ? input.headers : undefined));
      seen.push({ url, bodyText, contentLength: headers.get('content-length') });
      return { ok: true };
    };
    const transport = createTransport({
      resolveCapability: (provider) => (provider === 'my-oai'
        ? { eligible: true, api: 'openai-responses', audio: true, video: false }
        : { eligible: false, declared: false, api: undefined, audio: false, video: false }),
      readConfig: () => ({ maxAudioBytes: 1024, maxVideoBytes: 1024, maxRequestMediaBytes: 4096 }),
      getAttachments: () => ({
        async *readFileStream() { yield Buffer.from('RAW-AUDIO'); },
      }),
      fileRequestText: fakeFileHandle,
    });
    const dispose = transport.install();
    try {
      const options = {
        provider: 'my-oai',
        model: 'gpt-6.3-astra',
        messages: [{ role: 'user', content: [{ type: 'file', attachment: refAudio }] }],
      };
      const payload = JSON.stringify({
        model: 'gpt-6.3-astra',
        input: [{ role: 'user', content: [{ type: 'input_text', text: audioHandle }] }],
      });
      const stream = transport.stream(options, async function* () {
        transport.prepare({ provider: 'my-oai', baseURL: 'https://relay.example/v1' });
        await globalThis.fetch('https://relay.example/v1/responses', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'content-length': '999' },
          body: payload,
        });
        // Request object with Content-Length header in both Request and init.headers.
        const req = new Request('https://relay.example/v1/responses', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'content-length': '888' },
          body: payload,
        });
        await globalThis.fetch(req, { headers: { 'content-type': 'application/json', 'content-length': '777' } });
        // Unrelated origin must not be touched.
        await globalThis.fetch('https://other.example/v1/responses', {
          method: 'POST',
          body: payload,
        });
        yield { type: 'finish', reason: { kind: 'stop' } };
      });
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      assert.equal(chunks.length, 1);
      assert.equal(seen.length, 3);

      const matchedBody1 = JSON.parse(seen[0].bodyText);
      assert.equal(matchedBody1.input[0].content[1].type, 'input_audio');
      assert.equal(matchedBody1.input[0].content[1].audio_url, `data:audio/mpeg;base64,${Buffer.from('RAW-AUDIO').toString('base64')}`);
      assert.equal(seen[0].contentLength, null);

      const matchedBody2 = JSON.parse(seen[1].bodyText);
      assert.equal(matchedBody2.input[0].content[1].type, 'input_audio');
      assert.equal(seen[1].contentLength, null);

      const unmatchedBody = JSON.parse(seen[2].bodyText);
      assert.equal(unmatchedBody.input[0].content.length, 1);

      // Non-eligible route short-circuits stream() without intercepting fetch.
      let nativeRan = false;
      const nonEligibleStream = transport.stream(
        { provider: 'deepseek', model: 'deepseek-chat', messages: options.messages },
        async function* () {
          nativeRan = true;
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      );
      for await (const _chunk of nonEligibleStream) {}
      assert.equal(nativeRan, true);
    } finally {
      dispose();
      assert.notEqual(globalThis.fetch, undefined);
      globalThis.fetch = originalFetch;
    }
  });
});

describe('index.js Config schema and client.js module registration', () => {
  it('validates Config defaults and volatile nested provider/model schema', async () => {
    const mod = await import('../index.js');
    const parsed = mod.Config({});
    assert.deepEqual(parsed.providers.get(), {});
    assert.equal(parsed.maxAudioBytes.get(), DEFAULT_MAX_AUDIO_BYTES);
    assert.equal(parsed.maxVideoBytes.get(), DEFAULT_MAX_VIDEO_BYTES);
    assert.equal(parsed.maxRequestMediaBytes.get(), DEFAULT_MAX_REQUEST_MEDIA_BYTES);

    const withProviders = mod.Config({
      providers: {
        'custom-gem': {
          'gemini-4-carbon': { audio: true, video: false },
        },
      },
    });
    assert.deepEqual(withProviders.providers.get(), {
      'custom-gem': { 'gemini-4-carbon': { audio: true, video: false } },
    });
  });

  it('registers client module into settings.models.footer without touching provider-card slot', () => {
    const source = readFileSync(join(ROOT, 'client.js'), 'utf8');
    let loaded;
    const sandbox = {
      window: {
        __ModuleLoader__: {
          load(entry) { loaded = entry; },
        },
      },
    };
    vm.runInNewContext(source, sandbox);
    assert.equal(loaded.id, 'dsh-media-input');
    const plugin = loaded.factory(id => (id === 'react' ? { createElement: () => null, Fragment: Symbol('F') } : { createPortal: () => null }));
    assert.deepEqual(Array.from(plugin.inject), ['slots', 'locale', 'configForms']);

    const registeredSlots = [];
    const registeredLocales = [];
    const fakeCtx = {
      effect(fn) { return fn(); },
      locale: {
        register(ns, dicts) { registeredLocales.push({ ns, dicts }); return () => {}; },
        bind() { return key => key; },
        subscribe() { return () => {}; },
        getSnapshot() { return 'zh'; },
      },
      configForms: {
        get() { return { subscribe: () => () => {}, getSnapshot: () => ({ status: 'ready', writable: true, value: {} }) }; },
        describe() {
          return {
            subscribe: () => () => {},
            getSnapshot: () => ({
              view: {
                namespaces: [
                  { ns: 'llm-pi-ai', value: { providers: { 'custom-oai': {} } } },
                  { ns: 'my-provider-row', value: { provider: 'My_Custom_Row' } },
                ],
              },
            }),
          };
        },
        whileServed(_ns, fn) { return fn(); },
      },
      slots: {
        inject(_name, fn) { return fn(); },
        register(opts) { registeredSlots.push(opts); return () => {}; },
      },
    };
    plugin.apply(fakeCtx);
    assert.equal(registeredLocales.length, 1);
    assert.equal(registeredLocales[0].ns, 'media-input');
    assert.equal(registeredLocales[0].dicts.zh.audio, '音频');
    assert.equal(registeredLocales[0].dicts.zh.video, '视频');
    assert.equal(registeredSlots.length, 1);
    assert.equal(registeredSlots[0].name, 'settings.models.footer');
  });
});
