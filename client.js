window.__ModuleLoader__.load({
  id: 'dsh-media-input',
  factory(require) {
    const React = require('react');
    const { createPortal } = require('react-dom');
    const h = React.createElement;
    const NS = 'media-input';
    const FOOTER = 'settings.models.footer';
    const SUPPORTED_APIS = new Set([
      'openai-completions',
      'openai-responses',
      'google-generative-ai',
    ]);

    // Match native Checkbox.module.css in @deepseek-ai/dsh-client-ui-primitives
    // using only host --dsw-alias-* tokens so Audio/Video checkboxes sit seamlessly
    // beside Text and Image in ModelInputTypes (.modelInputChoices).
    const styles = `
      .media-input-cb {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        font-size: 14px;
        line-height: 20px;
        color: var(--dsw-alias-label-primary);
        cursor: pointer;
      }
      .media-input-cb-control {
        position: relative;
        display: inline-flex;
        flex: none;
      }
      .media-input-cb input {
        appearance: none;
        box-sizing: border-box;
        flex: 0 0 auto;
        width: 16px;
        height: 16px;
        margin: 0;
        border: 0.5px solid var(--dsw-alias-border-l4);
        border-radius: var(--dsw-radius-xs);
        background: var(--dsw-alias-bg-layer-1);
        cursor: inherit;
      }
      .media-input-cb input:checked {
        border-color: var(--dsw-alias-button-primary-fill);
        background: var(--dsw-alias-button-primary-fill);
      }
      .media-input-cb-mark {
        position: absolute;
        inset: 0;
        margin: auto;
        display: flex;
        width: 12px;
        height: 12px;
        visibility: hidden;
        pointer-events: none;
        color: var(--dsw-alias-label-primary-foreground);
      }
      .media-input-cb input:checked + .media-input-cb-mark {
        visibility: visible;
      }
      @media (forced-colors: active) {
        .media-input-cb input { appearance: auto; }
        .media-input-cb input:checked + .media-input-cb-mark { visibility: hidden; }
      }
      .media-input-cb input:focus-visible {
        outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
        outline-offset: 2px;
      }
      .media-input-cb:has(input:disabled) {
        cursor: default;
        opacity: 0.5;
      }
      .media-input-status {
        margin: 0;
        font-size: 12px;
        line-height: 18px;
        color: var(--dsw-alias-label-secondary);
      }
      .media-input-error {
        color: var(--dsw-alias-state-error-primary);
      }
    `;

    function isProtocolSelect(el) {
      return el.tagName === 'SELECT'
        && Boolean(el.querySelector('option[value="openai-completions"]'))
        && Boolean(el.querySelector('option[value="google-generative-ai"]'));
    }

    function isHiddenOutsideFold(el, stopAt) {
      let node = el;
      while (node && node !== stopAt) {
        if (node.hasAttribute?.('hidden')) {
          // ProviderEditor keeps its API protocol select inside the folded
          // Advanced settings section (<section><div hidden>...</section>).
          // That fold stays part of the active editor; an inactive add-card
          // tabpanel (<div role="tabpanel" hidden>) sits outside any section.
          if (!node.closest?.('section')) return true;
        }
        node = node.parentElement;
      }
      return false;
    }

    function findFooterButtons(editor) {
      const footer = editor?.lastElementChild;
      const actions = footer?.tagName === 'DIV' ? footer.lastElementChild : null;
      const buttons = actions?.tagName === 'DIV' ? [...actions.children] : [];
      if (buttons.length !== 2 || buttons.some(btn => !btn.matches('button[type="button"]'))) return null;
      return { cancel: buttons[0], submit: buttons[1] };
    }

    function findEditorFromSelect(select, section) {
      let node = select.parentElement;
      while (node && node !== section) {
        if (node.tagName === 'DIV' && node.querySelector(':scope > section[aria-label]')) {
          const buttons = findFooterButtons(node);
          if (buttons) return { editor: node, ...buttons };
        }
        node = node.parentElement;
      }
      return null;
    }

    function collectKnownProviders(describeState, piAiState) {
      const ids = new Set();
      const namespaces = describeState?.view?.namespaces;
      if (Array.isArray(namespaces)) {
        for (const item of namespaces) {
          const val = item?.value;
          if (!val || typeof val !== 'object') continue;
          if (typeof val.provider === 'string' && val.provider.trim().length > 0) {
            ids.add(val.provider.trim());
          }
          if (val.providers && typeof val.providers === 'object' && !Array.isArray(val.providers)) {
            for (const key of Object.keys(val.providers)) {
              if (key) ids.add(key);
            }
          }
        }
      }
      const fallbackProviders = piAiState?.value?.providers;
      if (fallbackProviders && typeof fallbackProviders === 'object') {
        for (const key of Object.keys(fallbackProviders)) {
          if (key) ids.add(key);
        }
      }
      return ids;
    }

    function directTextSpans(container) {
      if (!container) return [];
      const out = [];
      for (const child of container.children) {
        if (child.tagName !== 'SPAN') continue;
        if (child.getAttribute('role') === 'img') continue;
        // Skip compound status spans like credentialMissing / accountStatus that wrap a nested dot span.
        if (child.querySelector('span')) continue;
        const text = child.textContent?.trim();
        if (text) out.push(text);
      }
      return out;
    }

    function resolveProviderId(editor, knownProviders) {
      const li = editor.closest('li');
      if (!li) {
        // CustomProviderCard (Add -> Custom model API): first text input is Provider ID.
        const firstInput = editor.querySelector('input[type="text"]');
        return { providerId: firstInput ? firstInput.value.trim() : '', isCreate: true };
      }
      const candidates = [];
      const rowHead = li.querySelector(':scope > div:first-child');
      const identity = rowHead?.querySelector(':scope > span:first-child');
      if (identity) {
        // ModelsSection renders text-only spans inside rowIdentity for declared custom providers:
        // - [rowName (displayName), editorRoute (providerId), customTag] when provider !== displayName
        // - [rowName (providerId), customTag] when provider === displayName
        const spans = directTextSpans(identity);
        if (spans.length >= 3) {
          candidates.push(spans[1], spans[0]);
        } else if (spans.length >= 1) {
          candidates.push(spans[0]);
          if (spans.length === 2) candidates.push(spans[1]);
        }
      }
      const editorHeader = editor.querySelector(':scope > div:first-child');
      if (editorHeader) {
        const spans = directTextSpans(editorHeader);
        if (spans.length >= 2) candidates.push(spans[1], spans[0]);
        else if (spans.length === 1) candidates.push(spans[0]);
      }
      if (knownProviders && knownProviders.size > 0) {
        for (const text of candidates) {
          if (knownProviders.has(text)) return { providerId: text, isCreate: false };
        }
      }
      return { providerId: candidates[0] ?? '', isCreate: false };
    }

    function readRowModelId(entry) {
      const expanded = entry.querySelector('[data-expanded="true"]');
      if (expanded) {
        const input = expanded.querySelector('input[type="text"]');
        return input ? input.value.trim() : '';
      }
      const summaryId = entry.querySelector(':scope > div > div > span:first-child');
      if (!summaryId || summaryId.hasAttribute('data-unnamed')) return '';
      return summaryId.textContent?.trim() ?? '';
    }

    function normalizeProviderMap(map) {
      const out = {};
      for (const [modelId, value] of Object.entries(map ?? {})) {
        if (!modelId || !value || typeof value !== 'object') continue;
        const audio = value.audio === true;
        const video = value.video === true;
        if (audio || video) out[modelId] = { audio, video };
      }
      return out;
    }

    function mapsEqual(a, b) {
      const ka = Object.keys(a);
      const kb = Object.keys(b);
      if (ka.length !== kb.length) return false;
      for (const key of ka) {
        if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
        if (a[key].audio !== b[key].audio || a[key].video !== b[key].video) return false;
      }
      return true;
    }

    function MediaCheckbox({ label, checked, disabled, onChange }) {
      return h('label', { className: 'media-input-cb' },
        h('span', { className: 'media-input-cb-control' },
          h('input', {
            type: 'checkbox',
            checked,
            disabled,
            'data-media-input': 'true',
            onChange: event => onChange(event.target.checked),
          }),
          h('span', { className: 'media-input-cb-mark', 'aria-hidden': 'true' },
            h('svg', {
              width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none',
              stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
              'aria-hidden': 'true',
            }, h('path', { d: 'M3.2 8.4 6.5 11.7 12.8 4.8' })))),
        h('span', null, label));
    }

    function observeModelsSection(anchor, callbacks, rescanRef) {
      const section = anchor?.closest(`[data-slot="${FOOTER}"]`)?.parentElement;
      if (!section) return () => {};

      const mounts = new WeakMap();
      const activeMounts = new Set();
      let current = null;
      let attempt = null;
      let attemptTimer = null;
      let committedSnapshot = null;

      const clearAttempt = () => {
        if (attemptTimer !== null) {
          clearTimeout(attemptTimer);
          attemptTimer = null;
        }
        attempt = null;
      };

      const clearMounts = (keep = new Set()) => {
        for (const mount of [...activeMounts]) {
          if (!keep.has(mount)) {
            mount.remove();
            activeMounts.delete(mount);
          }
        }
      };

      const locate = () => {
        const selects = [...section.querySelectorAll('select')].filter(el =>
          isProtocolSelect(el) && !isHiddenOutsideFold(el, section));
        if (selects.length !== 1) return null;
        const select = selects[0];
        const found = findEditorFromSelect(select, section);
        if (!found) return null;
        const api = select.value;
        const supported = SUPPORTED_APIS.has(api);
        const { providerId, isCreate } = resolveProviderId(found.editor, callbacks.current.knownProviders());
        const entries = [...found.editor.querySelectorAll('[data-row-key]')];
        const rows = [];
        const keep = new Set();

        for (const entry of entries) {
          const rowKey = entry.getAttribute('data-row-key');
          if (!rowKey) continue;
          const modelId = readRowModelId(entry);
          const expanded = entry.querySelector('[data-expanded="true"]');
          let mount = null;
          if (expanded && supported) {
            const choices = expanded.querySelector('fieldset > div');
            if (choices) {
              mount = mounts.get(choices);
              if (!mount) {
                mount = anchor.ownerDocument.createElement('span');
                mount.style.display = 'contents';
                mount.dataset.mediaInputChoices = '';
                mounts.set(choices, mount);
              }
              if (mount.parentElement !== choices) choices.appendChild(mount);
              activeMounts.add(mount);
              keep.add(mount);
            }
          }
          rows.push({ rowKey, modelId, mount });
        }
        clearMounts(keep);
        const busy = found.cancel.disabled;
        const committed = isCreate && select.disabled && !busy;
        return {
          editor: found.editor,
          select,
          cancel: found.cancel,
          submit: found.submit,
          providerId,
          isCreate,
          api,
          supported,
          busy,
          committed,
          rows,
        };
      };

      const scan = () => {
        if (!section.isConnected) return;
        const next = locate();
        // When switching Add-card tabs (Custom <-> Catalog), CustomProviderCard stays
        // mounted inside a hidden tabpanel. Preserve its drafts until it unmounts.
        if (!next && current && current.editor.isConnected) {
          return;
        }
        if (!next) clearMounts();

        if (current?.editor !== next?.editor) {
          const unmounted = Boolean(current && !current.editor.isConnected);
          const finished = Boolean(unmounted && !next && attempt?.editor === current.editor);
          const captured = finished
            ? attempt?.snapshot
            : (unmounted && committedSnapshot?.editor === current.editor ? committedSnapshot.snapshot : null);
          clearAttempt();
          committedSnapshot = null;
          if (current) {
            if (captured) callbacks.current.applied(captured);
            else callbacks.current.discard();
          }
          current = next;
        } else if (current) {
          current = next;
          if (attempt) {
            if (current.busy) {
              attempt.busy = true;
            } else if (attempt.busy) {
              // CustomProviderCard wrote settings (committed=true) then failed storing the key:
              // retain the snapshot so closing with Cancel still persists Audio/Video for the created route.
              if (current.committed && attempt.snapshot) {
                committedSnapshot = { editor: current.editor, snapshot: attempt.snapshot };
              }
              clearAttempt();
            }
          }
        }
        callbacks.current.update(next);
      };

      const onClick = event => {
        const button = event.target?.closest?.('button');
        if (!current || !button) return;
        if (button === current.submit && !button.disabled) {
          // Rescan latest row inputs synchronously right before native submit runs.
          const latest = locate() ?? current;
          clearAttempt();
          const pending = {
            editor: current.editor,
            snapshot: committedSnapshot?.editor === current.editor
              ? committedSnapshot.snapshot
              : callbacks.current.capture(latest),
            busy: false,
          };
          attempt = pending;
          // If native client-side validation refuses the submit, neither busy nor unmount occurs.
          attemptTimer = setTimeout(() => {
            if (attempt === pending && !pending.busy && current?.editor === pending.editor && !current.cancel.disabled) {
              clearAttempt();
            }
          }, 200);
        } else if (button === current.cancel) {
          clearAttempt();
          if (committedSnapshot?.editor !== current.editor) {
            callbacks.current.discard();
          }
        } else if (!current.editor.contains(button)) {
          clearAttempt();
        }
      };

      const onInputOrChange = event => {
        if (!current) return;
        const target = event.target;
        if (target?.tagName === 'SELECT' || target?.tagName === 'INPUT') {
          scan();
        }
      };

      const observer = new MutationObserver(scan);
      observer.observe(section, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['disabled', 'hidden', 'data-expanded'],
      });
      section.addEventListener('click', onClick, true);
      section.addEventListener('change', onInputOrChange, true);
      section.addEventListener('input', onInputOrChange, true);
      if (rescanRef) rescanRef.current = scan;
      scan();

      return () => {
        if (rescanRef && rescanRef.current === scan) rescanRef.current = null;
        clearAttempt();
        committedSnapshot = null;
        observer.disconnect();
        section.removeEventListener('click', onClick, true);
        section.removeEventListener('change', onInputOrChange, true);
        section.removeEventListener('input', onInputOrChange, true);
        clearMounts();
      };
    }

    return {
      inject: ['slots', 'locale', 'configForms'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, {
          en: {
            audio: 'Audio',
            video: 'Video',
            failed: 'Provider settings were saved, but audio/video input types were not. Reopen this provider and apply again.',
          },
          zh: {
            audio: '音频',
            video: '视频',
            failed: '供应商设置已保存，但音视频输入类型保存失败。请重新编辑该供应商并保存。',
          },
        }));

        const t = ctx.locale.bind(NS);
        const form = ctx.configForms.get(NS);
        const piAiForm = ctx.configForms.get('llm-pi-ai');
        const describeFace = typeof ctx.configForms.describe === 'function' ? ctx.configForms.describe() : null;
        const emptyDescribe = { view: undefined };
        const subscribe = listener => form.subscribe(listener);
        const snapshot = () => form.getSnapshot();
        const subscribePiAi = listener => piAiForm.subscribe(listener);
        const piAiSnapshot = () => piAiForm.getSnapshot();
        const subscribeDescribe = listener => (describeFace ? describeFace.subscribe(listener) : () => {});
        const describeSnapshot = () => (describeFace ? describeFace.getSnapshot() : emptyDescribe);
        const subscribeLocale = listener => ctx.locale.subscribe(listener);
        const localeSnapshot = () => ctx.locale.getSnapshot();

        function MediaInputBridge() {
          const state = React.useSyncExternalStore(subscribe, snapshot);
          const piAiState = React.useSyncExternalStore(subscribePiAi, piAiSnapshot);
          const describeState = React.useSyncExternalStore(subscribeDescribe, describeSnapshot);
          React.useSyncExternalStore(subscribeLocale, localeSnapshot);

          const [editorState, setEditorState] = React.useState(null);
          const [drafts, setDrafts] = React.useState({});
          const [saving, setSaving] = React.useState(false);
          const [saveFailed, setSaveFailed] = React.useState(false);

          const anchor = React.useRef(null);
          const editorRef = React.useRef(null);
          const initialIdsRef = React.useRef(new Map());
          const pendingRef = React.useRef(false);
          const rescanRef = React.useRef(null);
          const callbacks = React.useRef({});

          const savedProviders = state.value?.providers ?? {};
          const knownProviders = collectKnownProviders(describeState, piAiState);
          const knownProvidersKey = [...knownProviders].sort().join('\0');
          const ready = state.status === 'ready';
          const writable = ready && state.writable;

          const effectiveForRow = (isCreate, providerId, rowKey) => {
            if (Object.prototype.hasOwnProperty.call(drafts, rowKey)) return drafts[rowKey];
            if (isCreate) return { audio: false, video: false };
            const savedForProvider = providerId ? savedProviders[providerId] : undefined;
            const lookupId = initialIdsRef.current.get(rowKey) ?? '';
            const saved = lookupId && savedForProvider ? savedForProvider[lookupId] : undefined;
            return { audio: saved?.audio === true, video: saved?.video === true };
          };

          async function persist(captured) {
            if (!captured || !captured.providerId || pendingRef.current) return;
            pendingRef.current = true;
            setSaving(true);
            setSaveFailed(false);
            try {
              const ops = Object.keys(captured.modelsMap).length > 0
                ? [{ op: 'set', path: ['providers', captured.providerId], value: captured.modelsMap }]
                : [{ op: 'unset', path: ['providers', captured.providerId] }];
              const ok = await form.mutate(ops, captured.revision);
              if (!ok) {
                const retryOk = await form.mutate(ops);
                if (!retryOk) throw new Error('Settings write refused');
              }
              setSaveFailed(false);
            } catch {
              setSaveFailed(true);
            } finally {
              pendingRef.current = false;
              setSaving(false);
            }
          }

          callbacks.current = {
            knownProviders: () => knownProviders,
            update: next => {
              if (editorRef.current !== (next?.editor ?? null)) {
                editorRef.current = next?.editor ?? null;
                initialIdsRef.current = new Map();
                setDrafts({});
              }
              if (next) {
                for (const row of next.rows) {
                  if (!initialIdsRef.current.has(row.rowKey)) {
                    initialIdsRef.current.set(row.rowKey, row.modelId);
                  }
                }
              }
              setEditorState(prev => {
                if (!prev && !next) return prev;
                if (prev && next
                  && prev.editor === next.editor
                  && prev.providerId === next.providerId
                  && prev.isCreate === next.isCreate
                  && prev.api === next.api
                  && prev.supported === next.supported
                  && prev.busy === next.busy
                  && prev.committed === next.committed
                  && prev.rows.length === next.rows.length
                  && prev.rows.every((r, i) =>
                    r.rowKey === next.rows[i].rowKey
                    && r.modelId === next.rows[i].modelId
                    && r.mount === next.rows[i].mount)) {
                  return prev;
                }
                return next;
              });
            },
            capture: latest => {
              const providerId = latest?.providerId;
              if (!providerId) return null;
              const nextMap = {};
              if (latest.supported) {
                for (const row of latest.rows) {
                  if (!row.modelId) continue;
                  const val = effectiveForRow(latest.isCreate, providerId, row.rowKey);
                  if (val.audio || val.video) {
                    nextMap[row.modelId] = { audio: val.audio, video: val.video };
                  }
                }
              }
              const prevMap = normalizeProviderMap(savedProviders[providerId]);
              if (mapsEqual(prevMap, nextMap)) return null;
              return { providerId, modelsMap: nextMap, revision: state.revision };
            },
            applied: captured => {
              setDrafts({});
              if (captured) void persist(captured);
            },
            discard: () => {
              setDrafts({});
            },
          };

          React.useLayoutEffect(() => observeModelsSection(anchor.current, callbacks, rescanRef), []);
          React.useEffect(() => { rescanRef.current?.(); }, [knownProvidersKey]);

          const disabled = !writable || Boolean(editorState?.busy) || Boolean(editorState?.committed) || saving;
          const portals = [];
          if (editorState?.supported) {
            for (const row of editorState.rows) {
              if (!row.mount) continue;
              const value = effectiveForRow(editorState.isCreate, editorState.providerId, row.rowKey);
              portals.push(createPortal(
                h(React.Fragment, { key: row.rowKey },
                  h(MediaCheckbox, {
                    label: t('audio'),
                    checked: value.audio,
                    disabled,
                    onChange: checked => {
                      setSaveFailed(false);
                      setDrafts(prev => ({
                        ...prev,
                        [row.rowKey]: { audio: checked, video: value.video },
                      }));
                    },
                  }),
                  h(MediaCheckbox, {
                    label: t('video'),
                    checked: value.video,
                    disabled,
                    onChange: checked => {
                      setSaveFailed(false);
                      setDrafts(prev => ({
                        ...prev,
                        [row.rowKey]: { audio: value.audio, video: checked },
                      }));
                    },
                  })),
                row.mount,
                row.rowKey,
              ));
            }
          }

          return h(React.Fragment, null,
            h('span', { ref: anchor, hidden: true }, h('style', null, styles)),
            ...portals,
            saveFailed && h('p', { role: 'alert', className: 'media-input-status media-input-error' }, t('failed')));
        }

        ctx.effect(() => ctx.configForms.whileServed([NS], () =>
          ctx.slots.inject(FOOTER, () => ctx.slots.register({
            name: FOOTER,
            id: 'media-input-models',
            order: 50,
          }, MediaInputBridge))));
      },
    };
  },
});
