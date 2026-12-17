import { AsyncLocalStorage } from 'node:async_hooks';
import {
  encodedMediaBytes,
  inlineMediaHandleText,
  mediaSpecForAttachmentName,
  offloadedMediaText,
  omittedMediaText,
  parseMediaReadEnvelope,
  unavailableMediaText,
} from './media.js';

function getGeminiMajorVersion(modelId) {
  const match = String(modelId ?? '').toLowerCase().match(/gemini(?:-live)?-(\d+)/);
  return match ? Number.parseInt(match[1], 10) : undefined;
}

function supportsMultimodalFunctionResponse(modelId) {
  const major = getGeminiMajorVersion(modelId);
  return major === undefined ? true : major >= 3;
}

function detectProtocol(url, target, body, api) {
  if (!target || !body || typeof body !== 'object') return undefined;
  if (url.origin !== target.origin) return undefined;
  const path = url.pathname;
  const prefix = target.pathname.replace(/\/+$/, '');
  if (prefix.length > 0 && path !== prefix && !path.startsWith(`${prefix}/`)) return undefined;

  if (/\/models\/[^/]+:(?:streamGenerateContent|generateContent)\/?$/i.test(path) && Array.isArray(body.contents)) {
    return 'google-generative-ai';
  }
  if (/\/responses\/?$/i.test(path) && Array.isArray(body.input)) {
    return 'openai-responses';
  }
  if (/\/chat\/completions\/?$/i.test(path) && Array.isArray(body.messages)) {
    return 'openai-completions';
  }
  if (api === 'google-generative-ai' && Array.isArray(body.contents)) return 'google-generative-ai';
  if (api === 'openai-responses' && Array.isArray(body.input)) return 'openai-responses';
  if (api === 'openai-completions' && Array.isArray(body.messages)) return 'openai-completions';
  return undefined;
}

function buildWireMediaPart(protocol, item) {
  if (protocol === 'google-generative-ai') {
    return {
      inlineData: {
        mimeType: item.mimeType,
        data: item.base64,
      },
    };
  }
  if (protocol === 'openai-responses') {
    const dataUrl = `data:${item.mimeType};base64,${item.base64}`;
    return item.kind === 'audio'
      ? { type: 'input_audio', audio_url: dataUrl }
      : { type: 'input_video', video_url: dataUrl };
  }
  if (protocol === 'openai-completions') {
    return item.kind === 'audio'
      ? { type: 'input_audio', input_audio: { data: item.base64, format: item.format } }
      : { type: 'video_url', video_url: { url: `data:${item.mimeType};base64,${item.base64}` } };
  }
  return undefined;
}

/**
 * Scan one text string for any handle occurrences in chronological order,
 * consuming from `call.occurrencesByHandle` queues so repeated attachments
 * keep their exact per-occurrence inline/offload/omit decisions.
 */
function transformTextWithMedia(text, protocol, call) {
  if (typeof text !== 'string' || text.length === 0) return { text, mediaParts: [], changed: false };
  const handles = call.handles;
  if (handles.length === 0) return { text, mediaParts: [], changed: false };

  let cursor = 0;
  let out = '';
  const mediaParts = [];
  let changed = false;

  while (cursor < text.length) {
    let bestIndex = -1;
    let bestHandle;
    for (const handle of handles) {
      const queue = call.occurrencesByHandle.get(handle);
      const consumed = call.consumedByHandle.get(handle) ?? 0;
      if (!queue || consumed >= queue.length) continue;
      const idx = text.indexOf(handle, cursor);
      if (idx !== -1 && (bestIndex === -1 || idx < bestIndex || (idx === bestIndex && handle.length > bestHandle.length))) {
        bestIndex = idx;
        bestHandle = handle;
      }
    }
    if (bestIndex === -1) {
      out += text.slice(cursor);
      break;
    }
    const queue = call.occurrencesByHandle.get(bestHandle);
    const consumed = call.consumedByHandle.get(bestHandle) ?? 0;
    const occ = queue[consumed];
    call.consumedByHandle.set(bestHandle, consumed + 1);

    out += text.slice(cursor, bestIndex);
    if (occ.action === 'inline') {
      out += inlineMediaHandleText(occ.kind, occ.mimeType, occ.ref);
      const wirePart = buildWireMediaPart(protocol, occ);
      if (wirePart) mediaParts.push(wirePart);
      changed = true;
    } else if (occ.action === 'offload' || occ.action === 'omit') {
      out += occ.replacementText;
      changed = true;
    } else {
      out += bestHandle;
    }
    cursor = bestIndex + bestHandle.length;
  }

  return { text: changed ? out : text, mediaParts, changed };
}

function rewriteGeminiBody(body, call) {
  const multimodalToolResult = supportsMultimodalFunctionResponse(call.model);
  let changed = false;
  const nextContents = [];

  for (let i = 0; i < body.contents.length; i += 1) {
    const content = body.contents[i];
    if (!content || content.role !== 'user' || !Array.isArray(content.parts)) {
      nextContents.push(content);
      continue;
    }
    let partsChanged = false;
    const nextParts = [];
    const deferredToolMedia = [];

    for (const part of content.parts) {
      if (part && typeof part.text === 'string') {
        const res = transformTextWithMedia(part.text, 'google-generative-ai', call);
        if (res.changed) {
          partsChanged = true;
          nextParts.push({ ...part, text: res.text });
          for (const mp of res.mediaParts) nextParts.push(mp);
        } else {
          nextParts.push(part);
        }
        continue;
      }
      const fr = part?.functionResponse;
      if (fr && fr.response && typeof fr.response === 'object') {
        const key = typeof fr.response.output === 'string'
          ? 'output'
          : typeof fr.response.error === 'string' ? 'error' : undefined;
        if (key !== undefined) {
          const res = transformTextWithMedia(fr.response[key], 'google-generative-ai', call);
          if (res.changed) {
            partsChanged = true;
            const nextFr = {
              ...fr,
              response: { ...fr.response, [key]: res.text },
            };
            if (res.mediaParts.length > 0) {
              if (multimodalToolResult) {
                nextFr.parts = [...(Array.isArray(fr.parts) ? fr.parts : []), ...res.mediaParts];
              } else {
                deferredToolMedia.push(...res.mediaParts);
              }
            }
            nextParts.push({ ...part, functionResponse: nextFr });
            continue;
          }
        }
      }
      nextParts.push(part);
    }

    if (partsChanged) {
      changed = true;
      nextContents.push({ ...content, parts: nextParts });
    } else {
      nextContents.push(content);
    }

    if (deferredToolMedia.length > 0) {
      changed = true;
      const upcoming = body.contents[i + 1];
      if (upcoming?.role === 'user' && Array.isArray(upcoming.parts)
        && upcoming.parts[0]?.text === 'Tool result image:') {
        nextContents.push({ ...upcoming, parts: [...upcoming.parts, ...deferredToolMedia] });
        i += 1;
      } else {
        nextContents.push({
          role: 'user',
          parts: [{ text: 'Tool result media:' }, ...deferredToolMedia],
        });
      }
    }
  }

  return changed ? { ...body, contents: nextContents } : body;
}

function rewriteOpenAIResponsesBody(body, call) {
  let changed = false;
  const nextInput = body.input.map((item) => {
    if (!item || typeof item !== 'object') return item;

    if (item.role === 'user') {
      if (typeof item.content === 'string') {
        const res = transformTextWithMedia(item.content, 'openai-responses', call);
        if (!res.changed) return item;
        changed = true;
        if (res.mediaParts.length === 0) return { ...item, content: res.text };
        return {
          ...item,
          content: [{ type: 'input_text', text: res.text }, ...res.mediaParts],
        };
      }
      if (Array.isArray(item.content)) {
        let contentChanged = false;
        const nextContent = [];
        for (const part of item.content) {
          if (part?.type === 'input_text' && typeof part.text === 'string') {
            const res = transformTextWithMedia(part.text, 'openai-responses', call);
            if (res.changed) {
              contentChanged = true;
              nextContent.push({ ...part, text: res.text });
              for (const mp of res.mediaParts) nextContent.push(mp);
              continue;
            }
          }
          nextContent.push(part);
        }
        if (contentChanged) {
          changed = true;
          return { ...item, content: nextContent };
        }
      }
      return item;
    }

    if (item.type === 'function_call_output') {
      if (typeof item.output === 'string') {
        const res = transformTextWithMedia(item.output, 'openai-responses', call);
        if (!res.changed) return item;
        changed = true;
        if (res.mediaParts.length === 0) return { ...item, output: res.text };
        return {
          ...item,
          output: [{ type: 'input_text', text: res.text }, ...res.mediaParts],
        };
      }
      if (Array.isArray(item.output)) {
        let outputChanged = false;
        const nextOutput = [];
        for (const part of item.output) {
          if (part?.type === 'input_text' && typeof part.text === 'string') {
            const res = transformTextWithMedia(part.text, 'openai-responses', call);
            if (res.changed) {
              outputChanged = true;
              nextOutput.push({ ...part, text: res.text });
              for (const mp of res.mediaParts) nextOutput.push(mp);
              continue;
            }
          }
          nextOutput.push(part);
        }
        if (outputChanged) {
          changed = true;
          return { ...item, output: nextOutput };
        }
      }
    }

    return item;
  });

  return changed ? { ...body, input: nextInput } : body;
}

function rewriteOpenAICompletionsBody(body, call) {
  let changed = false;
  const nextMessages = [];

  for (let i = 0; i < body.messages.length; i += 1) {
    const msg = body.messages[i];
    if (!msg || typeof msg !== 'object') {
      nextMessages.push(msg);
      continue;
    }

    if (msg.role === 'user') {
      if (typeof msg.content === 'string') {
        const res = transformTextWithMedia(msg.content, 'openai-completions', call);
        if (res.changed) {
          changed = true;
          nextMessages.push(res.mediaParts.length === 0
            ? { ...msg, content: res.text }
            : { ...msg, content: [{ type: 'text', text: res.text }, ...res.mediaParts] });
        } else {
          nextMessages.push(msg);
        }
        continue;
      }
      if (Array.isArray(msg.content)) {
        let contentChanged = false;
        const nextContent = [];
        for (const part of msg.content) {
          if (part?.type === 'text' && typeof part.text === 'string') {
            const res = transformTextWithMedia(part.text, 'openai-completions', call);
            if (res.changed) {
              contentChanged = true;
              nextContent.push({ ...part, text: res.text });
              for (const mp of res.mediaParts) nextContent.push(mp);
              continue;
            }
          }
          nextContent.push(part);
        }
        if (contentChanged) {
          changed = true;
          nextMessages.push({ ...msg, content: nextContent });
        } else {
          nextMessages.push(msg);
        }
        continue;
      }
      nextMessages.push(msg);
      continue;
    }

    if (msg.role === 'tool') {
      const toolMediaParts = [];
      let j = i;
      for (; j < body.messages.length && body.messages[j]?.role === 'tool'; j += 1) {
        const toolMsg = body.messages[j];
        if (typeof toolMsg.content === 'string') {
          const res = transformTextWithMedia(toolMsg.content, 'openai-completions', call);
          if (res.changed) {
            changed = true;
            nextMessages.push({ ...toolMsg, content: res.text });
            toolMediaParts.push(...res.mediaParts);
          } else {
            nextMessages.push(toolMsg);
          }
        } else if (Array.isArray(toolMsg.content)) {
          let tcChanged = false;
          const nextTc = [];
          for (const part of toolMsg.content) {
            if (part?.type === 'text' && typeof part.text === 'string') {
              const res = transformTextWithMedia(part.text, 'openai-completions', call);
              if (res.changed) {
                tcChanged = true;
                nextTc.push({ ...part, text: res.text });
                toolMediaParts.push(...res.mediaParts);
                continue;
              }
            }
            nextTc.push(part);
          }
          if (tcChanged) {
            changed = true;
            nextMessages.push({ ...toolMsg, content: nextTc });
          } else {
            nextMessages.push(toolMsg);
          }
        } else {
          nextMessages.push(toolMsg);
        }
      }
      i = j - 1;

      if (toolMediaParts.length > 0) {
        changed = true;
        // Merge into pi-ai's synthetic tool-result image message when already present.
        const next1 = body.messages[i + 1];
        const next2 = body.messages[i + 2];
        if (next1?.role === 'user' && Array.isArray(next1.content)
          && next1.content[0]?.type === 'text'
          && next1.content[0].text === 'Attached image(s) from tool result:') {
          nextMessages.push({ ...next1, content: [...next1.content, ...toolMediaParts] });
          i += 1;
        } else if (next1?.role === 'assistant' && next1.content === 'I have processed the tool results.'
          && next2?.role === 'user' && Array.isArray(next2.content)
          && next2.content[0]?.type === 'text'
          && next2.content[0].text === 'Attached image(s) from tool result:') {
          nextMessages.push(next1);
          nextMessages.push({ ...next2, content: [...next2.content, ...toolMediaParts] });
          i += 2;
        } else {
          nextMessages.push({
            role: 'user',
            content: [
              { type: 'text', text: 'Attached media from tool result:' },
              ...toolMediaParts,
            ],
          });
        }
      }
      continue;
    }

    nextMessages.push(msg);
  }

  return changed ? { ...body, messages: nextMessages } : body;
}

export function injectMediaIntoBody(protocol, body, call) {
  const attemptCall = { ...call, consumedByHandle: new Map() };
  if (protocol === 'google-generative-ai') return rewriteGeminiBody(body, attemptCall);
  if (protocol === 'openai-responses') return rewriteOpenAIResponsesBody(body, attemptCall);
  if (protocol === 'openai-completions') return rewriteOpenAICompletionsBody(body, attemptCall);
  return body;
}

async function readAttachmentBase64(attachments, ref, signal) {
  const chunks = [];
  let total = 0;
  for await (const chunk of attachments.readFileStream(ref, signal)) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    chunks.push(buf);
    total += buf.byteLength;
  }
  return Buffer.concat(chunks, total).toString('base64');
}

function stripContentLength(headers) {
  if (!headers) return headers;
  if (headers instanceof Headers) {
    if (!headers.has('content-length')) return headers;
    const copy = new Headers(headers);
    copy.delete('content-length');
    return copy;
  }
  if (Array.isArray(headers)) {
    return headers.filter(([name]) => String(name).toLowerCase() !== 'content-length');
  }
  const copy = {};
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== 'content-length') copy[key] = value;
  }
  return copy;
}

/**
 * Inspect request messages and build the ordered media injection plan for one LLM call.
 */
export function planMediaOccurrences(options, cap, limits, fileRequestText) {
  const occurrences = [];
  const messages = options?.messages ?? [];

  for (const message of messages) {
    if (!message || (message.role !== 'user' && message.role !== 'tool') || !Array.isArray(message.content)) continue;
    const fromMediaTool = message.role === 'tool' || message.source?.kind === 'ptc-mode';
    for (let index = 0; index < message.content.length; index += 1) {
      const block = message.content[index];
      if (!block || block.type !== 'file' || !block.attachment) continue;
      const ref = block.attachment;
      const prev = index > 0 ? message.content[index - 1] : undefined;
      const fromEnvelope = fromMediaTool && prev?.type === 'text'
        ? parseMediaReadEnvelope(prev.text)
        : undefined;
      const spec = fromEnvelope ?? mediaSpecForAttachmentName(ref.name, cap);
      if (!spec) continue;

      const handle = fileRequestText(ref);
      const enabled = cap.eligible && cap[spec.kind] === true;
      const perFileCap = spec.kind === 'audio' ? limits.maxAudioBytes : limits.maxVideoBytes;
      const isFromTool = fromEnvelope !== undefined;

      if (!enabled) {
        if (isFromTool) {
          occurrences.push({
            handle,
            kind: spec.kind,
            mimeType: spec.mimeType,
            format: spec.format,
            ref,
            fromEnvelope: true,
            action: 'omit',
            replacementText: omittedMediaText(spec.kind, ref),
          });
        } else {
          // Keep queue alignment with any other occurrence sharing this exact handle.
          occurrences.push({ handle, fromEnvelope: false, action: 'passthrough' });
        }
        continue;
      }

      if (typeof ref.bytes === 'number' && ref.bytes > perFileCap) {
        if (isFromTool) {
          occurrences.push({
            handle,
            kind: spec.kind,
            mimeType: spec.mimeType,
            format: spec.format,
            ref,
            fromEnvelope: true,
            action: 'offload',
            replacementText: offloadedMediaText(spec.kind, ref),
          });
        } else {
          occurrences.push({ handle, fromEnvelope: false, action: 'passthrough' });
        }
        continue;
      }

      occurrences.push({
        handle,
        kind: spec.kind,
        mimeType: spec.mimeType,
        format: spec.format,
        ref,
        fromEnvelope: isFromTool,
        action: 'inline',
      });
    }
  }

  // Enforce aggregate request base64 byte budget from newest to oldest so recent media
  // stays attached and older occurrences degrade cleanly without losing user upload paths.
  let usedEncodedBytes = 0;
  for (let i = occurrences.length - 1; i >= 0; i -= 1) {
    const occ = occurrences[i];
    if (occ.action !== 'inline') continue;
    const wireBytes = encodedMediaBytes(occ.ref.bytes);
    if (usedEncodedBytes + wireBytes > limits.maxRequestMediaBytes) {
      if (occ.fromEnvelope) {
        occ.action = 'offload';
        occ.replacementText = offloadedMediaText(occ.kind, occ.ref);
      } else {
        // Preserve DSH's original file handle (which carries the read-only disk path).
        occ.action = 'passthrough';
      }
    } else {
      usedEncodedBytes += wireBytes;
    }
  }

  const occurrencesByHandle = new Map();
  let hasChanges = false;
  for (const occ of occurrences) {
    if (occ.action !== 'passthrough') hasChanges = true;
    let list = occurrencesByHandle.get(occ.handle);
    if (!list) {
      list = [];
      occurrencesByHandle.set(occ.handle, list);
    }
    list.push(occ);
  }
  return { occurrences, occurrencesByHandle, handles: [...occurrencesByHandle.keys()], hasChanges };
}

export function createTransport({ resolveCapability, readConfig, getAttachments, fileRequestText, logger }) {
  const scope = new AsyncLocalStorage();
  let active = false;

  async function rewriteFetchCall(previousFetch, input, init) {
    const call = scope.getStore();
    if (!active || !call || call.occurrencesByHandle.size === 0 || !call.target) {
      return previousFetch(input, init);
    }

    const isRequest = typeof Request !== 'undefined' && input instanceof Request;
    const method = String(init?.method ?? (isRequest ? input.method : 'GET')).toUpperCase();
    if (method !== 'POST') return previousFetch(input, init);

    let url;
    try {
      url = new URL(isRequest ? input.url : String(input));
    } catch {
      return previousFetch(input, init);
    }

    let rawBody;
    if (init && init.body !== undefined) {
      if (typeof init.body === 'string') rawBody = init.body;
      else if (ArrayBuffer.isView(init.body)) rawBody = Buffer.from(init.body.buffer, init.body.byteOffset, init.body.byteLength).toString('utf8');
      else if (init.body instanceof ArrayBuffer) rawBody = Buffer.from(init.body).toString('utf8');
      else return previousFetch(input, init);
    } else if (isRequest) {
      rawBody = await input.clone().text();
    } else {
      return previousFetch(input, init);
    }

    let body;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return previousFetch(input, init);
    }

    const protocol = detectProtocol(url, call.target, body, call.api);
    if (!protocol) return previousFetch(input, init);

    const rewritten = injectMediaIntoBody(protocol, body, call);
    if (rewritten === body) return previousFetch(input, init);

    const serialized = JSON.stringify(rewritten);
    if (isRequest && (!init || init.body === undefined)) {
      const nextRequest = new Request(input, {
        body: serialized,
        headers: stripContentLength(input.headers),
      });
      const nextInit = init?.headers === undefined
        ? init
        : { ...init, headers: stripContentLength(init.headers) };
      return previousFetch(nextRequest, nextInit);
    }
    const nextInput = isRequest && init?.headers === undefined
      ? new Request(input, { headers: stripContentLength(input.headers) })
      : input;
    const nextInit = {
      ...init,
      body: serialized,
      ...(init?.headers === undefined ? {} : { headers: stripContentLength(init.headers) }),
    };
    return previousFetch(nextInput, nextInit);
  }

  return {
    install() {
      const previousFetch = globalThis.fetch;
      if (typeof previousFetch !== 'function') {
        throw new Error('dsh-media-input requires globalThis.fetch');
      }
      const wrappedFetch = (input, init) => rewriteFetchCall(previousFetch, input, init);
      globalThis.fetch = wrappedFetch;
      active = true;
      return () => {
        active = false;
        scope.disable();
        if (globalThis.fetch === wrappedFetch) globalThis.fetch = previousFetch;
      };
    },

    prepare(request) {
      const call = scope.getStore();
      if (!call || call.provider !== request.provider) return;
      try {
        call.target = new URL(request.baseURL);
      } catch {
        // Ignore unparseable baseURL; request passes through untouched.
      }
    },

    stream(options, next) {
      const hasFileBlock = Array.isArray(options?.messages)
        && options.messages.some(message => Array.isArray(message?.content)
          && message.content.some(block => block?.type === 'file'));
      if (!hasFileBlock) return next();

      const cap = resolveCapability(options.provider, options.model);
      if (!cap.eligible) return next();
      const limits = readConfig();
      const plan = planMediaOccurrences(options, cap, limits, fileRequestText);
      if (!plan.hasChanges) return next();

      const call = {
        provider: options.provider,
        model: options.model,
        api: cap.api,
        target: undefined,
        occurrences: plan.occurrences,
        occurrencesByHandle: plan.occurrencesByHandle,
        handles: plan.handles,
      };

      async function loadInlineBytes() {
        const attachments = getAttachments();
        const cache = new Map();
        for (const occ of call.occurrences) {
          if (occ.action !== 'inline') continue;
          const id = String(occ.ref.attachmentId);
          if (cache.has(id)) {
            const cached = cache.get(id);
            if (cached === null) {
              occ.action = 'omit';
              occ.replacementText = unavailableMediaText(occ.kind, occ.ref);
            } else {
              occ.base64 = cached;
            }
            continue;
          }
          if (!attachments) {
            cache.set(id, null);
            occ.action = 'omit';
            occ.replacementText = unavailableMediaText(occ.kind, occ.ref);
            continue;
          }
          try {
            const base64 = await readAttachmentBase64(attachments, occ.ref, options.signal);
            cache.set(id, base64);
            occ.base64 = base64;
          } catch (error) {
            if (options.signal?.aborted) throw error;
            logger?.warn?.(`dsh-media-input: failed to read attachment ${id}: ${String(error)}`);
            cache.set(id, null);
            occ.action = 'omit';
            occ.replacementText = unavailableMediaText(occ.kind, occ.ref);
          }
        }
      }

      return {
        [Symbol.asyncIterator]() {
          let iterator;
          let initPromise;
          const ensure = () => {
            if (iterator) return Promise.resolve(iterator);
            initPromise ??= loadInlineBytes().then(() => {
              iterator = scope.run(call, () => next()[Symbol.asyncIterator]());
              return iterator;
            });
            return initPromise;
          };
          return {
            [Symbol.asyncIterator]() { return this; },
            async next(value) {
              const it = await ensure();
              return scope.run(call, () => it.next(value));
            },
            async return(value) {
              if (!iterator) return { done: true, value };
              return scope.run(call, () => iterator.return?.(value) ?? Promise.resolve({ done: true, value }));
            },
            async throw(error) {
              if (!iterator) throw error;
              return scope.run(call, () => iterator.throw?.(error) ?? Promise.reject(error));
            },
          };
        },
      };
    },
  };
}
