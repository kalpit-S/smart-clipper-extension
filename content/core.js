// Smart Clipper - Content Script Core
// Handles handler selection, overlays, highlights, and message plumbing.

(function() {
  'use strict';

  const handlerRegistry = Array.isArray(window.SmartClipper?.handlers)
    ? window.SmartClipper.handlers
    : [];

  // ============================================
  // STATE
  // ============================================

  let activeHandler = null;
  let lastClipElements = [];
  let lastHighlightTargets = [];
  let highlightClearTimeout = null;

  // ============================================
  // HIGHLIGHT FEEDBACK
  // ============================================

  const MAX_EXTRACTED_IMAGES = 40;
  const IMAGE_URL_BLOCKLIST = /(profile_images|avatar|gravatar|emoji|icon|logo|sprite|badge)/i;

  function appendStyle(style) {
    const target = document.head || document.documentElement || document.body;
    if (!target) return false;
    target.appendChild(style);
    return true;
  }

  function flashHighlight(elements) {
    if (!elements || elements.length === 0) return;

    // Inject style
    const style = document.createElement('style');
    style.id = 'smart-clipper-highlight';
    style.textContent = `
      .smart-clipper-highlight {
        background-color: rgba(74, 222, 128, 0.3) !important;
        outline: 2px solid rgba(74, 222, 128, 0.6) !important;
        transition: background-color 0.2s, outline 0.2s;
      }
    `;
    if (!appendStyle(style)) return;

    // Add highlight class
    elements.forEach(el => {
      if (el && document.contains(el)) {
        el.classList.add('smart-clipper-highlight');
      }
    });

    // Remove after delay
    setTimeout(() => {
      elements.forEach(el => {
        if (el) el.classList.remove('smart-clipper-highlight');
      });
      style.remove();
    }, 5000);
  }

  function setSourceHighlight(elements, enabled) {
    const normalizeHighlightElements = (input) => {
      const raw = Array.isArray(input) ? input.filter(Boolean) : [];
      const inDoc = raw.filter(el => el && document.contains(el));

      // If we have tons of small elements (fallback extraction), highlight a clean container instead.
      if (inDoc.length > 50) {
        const containers = inDoc
          .map(el => el.closest('article, [role="article"], main') || el)
          .filter(Boolean);
        // De-dupe while preserving order.
        const unique = [];
        const seen = new Set();
        for (const el of containers) {
          if (seen.has(el)) continue;
          seen.add(el);
          unique.push(el);
        }
        return unique;
      }

      // De-dupe while preserving order.
      const unique = [];
      const seen = new Set();
      for (const el of inDoc) {
        if (seen.has(el)) continue;
        seen.add(el);
        unique.push(el);
      }
      return unique;
    };

    const removeHighlight = (targets) => {
      (targets || []).forEach(el => {
        if (!el) return;
        el.classList.remove('smart-clipper-source-highlight', 'smart-clipper-source-highlight-anim');
        el.style.removeProperty('--sc-delay');
      });
    };

    // Always clear any previous highlight targets first (avoids leaving stale highlights behind).
    if (lastHighlightTargets.length > 0) {
      removeHighlight(lastHighlightTargets);
      lastHighlightTargets = [];
    }
    if (highlightClearTimeout) {
      clearTimeout(highlightClearTimeout);
      highlightClearTimeout = null;
    }

    const targets = normalizeHighlightElements(elements);
    if (!enabled || targets.length === 0) return;

    let style = document.getElementById('smart-clipper-source-highlight-style');
    if (!style) {
      style = document.createElement('style');
      style.id = 'smart-clipper-source-highlight-style';
      style.textContent = `
        .smart-clipper-source-highlight {
          position: relative !important;
          background-color: rgba(96, 165, 250, 0.12) !important;
          outline: 2px solid rgba(96, 165, 250, 0.35) !important;
          outline-offset: 2px !important;
          border-radius: 6px !important;
          transition: background-color 0.15s ease-out, outline-color 0.15s ease-out !important;
        }
        .smart-clipper-source-highlight-anim {
          animation: smart-clipper-highlight-in 0.35s ease-out both;
          animation-delay: var(--sc-delay, 0ms);
        }
        @keyframes smart-clipper-highlight-in {
          from {
            background-color: rgba(96, 165, 250, 0.00);
            outline-color: rgba(96, 165, 250, 0.00);
          }
          to {
            background-color: rgba(96, 165, 250, 0.12);
            outline-color: rgba(96, 165, 250, 0.35);
          }
        }
      `;
      appendStyle(style);
    }

    // Roll-down animation: apply in top-to-bottom order with a small stagger.
    const ranked = targets
      .map(el => ({ el, top: el.getBoundingClientRect().top + window.scrollY }))
      .sort((a, b) => a.top - b.top);

    ranked.forEach((item, idx) => {
      const el = item.el;
      const delayMs = Math.min(480, idx * 20);
      el.style.setProperty('--sc-delay', `${delayMs}ms`);
      el.classList.add('smart-clipper-source-highlight');
      // Re-trigger animation if re-enabled.
      el.classList.remove('smart-clipper-source-highlight-anim');
      void el.offsetWidth; // force reflow
      el.classList.add('smart-clipper-source-highlight-anim');
    });

    lastHighlightTargets = ranked.map(r => r.el);

    // Auto-clear highlight after 5 seconds.
    highlightClearTimeout = setTimeout(() => {
      removeHighlight(lastHighlightTargets);
      lastHighlightTargets = [];
      highlightClearTimeout = null;
    }, 5000);
  }

  // ============================================
  // IMAGE COLLECTION
  // ============================================

  function normalizeImageUrl(rawUrl) {
    if (!rawUrl) return null;
    if (rawUrl.startsWith('data:') || rawUrl.startsWith('blob:')) return null;
    try {
      return new URL(rawUrl, window.location.href).toString();
    } catch {
      return null;
    }
  }

  function pickBestFromSrcset(srcset) {
    if (!srcset || typeof srcset !== 'string') return null;
    const parts = srcset.split(',')
      .map(part => part.trim())
      .filter(Boolean)
      .map(part => {
        const [url, descriptor] = part.split(/\s+/);
        if (!url) return null;
        let score = 0;
        if (descriptor?.endsWith('w')) {
          score = parseInt(descriptor.replace('w', ''), 10) || 0;
        } else if (descriptor?.endsWith('x')) {
          score = parseFloat(descriptor.replace('x', '')) || 0;
          score = Math.round(score * 1000);
        }
        return { url, score };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);

    return parts.length > 0 ? parts[0].url : null;
  }

  function isLikelyContentImage(img, url) {
    const alt = (img.alt || '').toLowerCase();
    const className = (img.className || '').toLowerCase();
    const hint = `${alt} ${className} ${url}`.toLowerCase();
    if (/(profile_images|avatar|logo|icon|emoji|sprite|badge)/.test(hint)) return false;

    const widthAttr = parseInt(img.getAttribute('width'), 10);
    const heightAttr = parseInt(img.getAttribute('height'), 10);
    const width = img.naturalWidth || img.width || widthAttr || 0;
    const height = img.naturalHeight || img.height || heightAttr || 0;
    if (width && height && (width < 120 || height < 120)) return false;

    return true;
  }

  function getCandidateImageUrls(img) {
    const candidates = [];
    if (img.currentSrc) candidates.push(img.currentSrc);
    if (img.src) candidates.push(img.src);

    const srcset = img.getAttribute('srcset');
    const bestSrcset = pickBestFromSrcset(srcset);
    if (bestSrcset) candidates.push(bestSrcset);

    const dataAttrs = ['data-src', 'data-original', 'data-lazy-src', 'data-url', 'data-zoom-src'];
    dataAttrs.forEach(attr => {
      const val = img.getAttribute(attr);
      if (val) candidates.push(val);
    });

    return candidates;
  }

  function collectImages(elements) {
    const roots = Array.isArray(elements) ? elements.filter(Boolean) : [];
    const fallbackRoot = document.querySelector('article, main, [role="article"]');
    if (roots.length === 0 && fallbackRoot) roots.push(fallbackRoot);
    if (roots.length === 0 && document.body) roots.push(document.body);

    const urls = [];
    const seen = new Set();

    for (const root of roots) {
      const imgs = root.querySelectorAll('img');
      for (const img of imgs) {
        if (urls.length >= MAX_EXTRACTED_IMAGES) return urls;
        const candidates = getCandidateImageUrls(img);
        for (const candidate of candidates) {
          const normalized = normalizeImageUrl(candidate);
          if (!normalized || seen.has(normalized)) continue;
          if (!isLikelyContentImage(img, normalized)) continue;
          seen.add(normalized);
          urls.push(normalized);
          break;
        }
      }
    }

    return urls;
  }

  function filterImageUrls(urls) {
    if (!Array.isArray(urls)) return [];
    const filtered = [];
    const seen = new Set();
    for (const url of urls) {
      if (!url) continue;
      if (IMAGE_URL_BLOCKLIST.test(url)) continue;
      if (seen.has(url)) continue;
      seen.add(url);
      filtered.push(url);
    }
    return filtered;
  }

  // ============================================
  // MAIN INITIALIZATION
  // ============================================

  function init() {
    const url = window.location.href;

    // Find matching handler (first match wins, default is last)
    for (const handler of handlerRegistry) {
      if (handler.name !== 'default' && handler.match?.(url)) {
        activeHandler = handler;
        console.log(`[SmartClipper] Using handler: ${handler.name}`);
        handler.init?.();
        return;
      }
    }

    const defaultHandler = handlerRegistry.find(h => h.name === 'default') || handlerRegistry[handlerRegistry.length - 1];
    activeHandler = defaultHandler || null;
    console.log('[SmartClipper] Using handler: default');
    defaultHandler?.init?.();
  }

  // ============================================
  // MESSAGE HANDLING
  // ============================================

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.action === 'clip') {
      console.log('[SmartClipper] Clip requested');

      // Use handler to extract content
      try {
        if (!activeHandler?.extract) {
          throw new Error('No active handler');
        }

        const result = activeHandler.extract();

        // Check for selection - add as additional context if not already in scraped content
        const selection = window.getSelection().toString().trim();
        if (selection.length > 10 && !result.content.includes(selection)) {
          console.log('[SmartClipper] Adding selected text as context (not in scraped content)');
          result.content += '\n\n---\n\n## Selected Text\n\n' + selection;
          result.hasSelection = true;
        }

        // Remember elements used for this clip (for later "highlight source")
        if (lastClipElements.length > 0) {
          setSourceHighlight(lastClipElements, false);
        }
        lastClipElements = Array.isArray(result.elements) ? result.elements.filter(Boolean) : [];

        // Flash highlight
        flashHighlight(result.elements);

        const rawImages = Array.isArray(result.images) && result.images.length > 0
          ? result.images
          : collectImages(result.elements);
        const images = filterImageUrls(rawImages);

        sendResponse({
          ok: true,
          content: result.content,
          url: window.location.href,
          title: document.title,
          handler: activeHandler.name,
          metadata: result.metadata || {},
          images
        });
      } catch (e) {
        console.error('[SmartClipper] Extraction error:', e);
        sendResponse({
          ok: false,
          error: e.message
        });
      }

      return true;
    }

    if (msg.action === 'getStatus') {
      sendResponse({
        handler: activeHandler?.name || 'none',
        cacheSize: typeof activeHandler?.getCacheSize === 'function' ? activeHandler.getCacheSize() : 0,
        url: window.location.href
      });
      return true;
    }

    if (msg.action === 'showClipOverlay') {
      showClipOverlay(msg);
      sendResponse({ ok: true });
      return true;
    }

    // Backwards compatibility
    if (msg.action === 'showNotesOverlay') {
      showClipOverlay({ mode: 'notes', notes: msg.notes, title: msg.title, filename: null, overlaySeconds: 15 });
      sendResponse({ ok: true });
      return true;
    }
  });

  // ============================================
  // NOTES OVERLAY
  // ============================================

  function showClipOverlay({ mode, notes, title, filename, overlaySeconds, editable, autoSaveSeconds, draft }) {
    // Remove existing overlay if any
    const existing = document.getElementById('smart-clipper-overlay');
    if (existing) existing.remove();

    const dismissSeconds = Number.isFinite(Number(overlaySeconds)) ? Number(overlaySeconds) : 15;
    const initialDismissMs = dismissSeconds <= 0 ? null : dismissSeconds * 1000;

    const isEditable = mode === 'notes' && editable === true && draft && typeof draft === 'object';
    let editableActive = isEditable;
    const safeFilename = filename ? escapeHtml(filename) : '';

    // Highlight extracted source briefly when overlay appears.
    if (lastClipElements.length > 0) setSourceHighlight(lastClipElements, true);

    const contentHtml = isEditable
      ? `
        <div class="sc-preview" data-preview title="Click to edit">${renderMarkdown(notes || '')}</div>
        <textarea class="sc-editor" data-editor spellcheck="false" style="display:none;">${escapeHtml(notes || '')}</textarea>
        <div class="sc-actions">
          <button class="sc-btn sc-btn-primary" data-action="save">Save</button>
          <button class="sc-btn" data-action="discard">Discard</button>
          <div class="sc-status" data-status></div>
        </div>
      `
      : (() => {
        const rendered = notes ? renderMarkdown(notes) : '';
        const savedHeader = mode === 'full'
          ? `<p><strong>Saved.</strong></p>${filename ? `<p><code>${safeFilename}</code></p>` : ''}`
          : '';
        if (savedHeader && rendered) return `${savedHeader}${rendered}`;
        if (rendered) return rendered;
        return savedHeader || '';
      })();

    // Create overlay container
    const overlay = document.createElement('div');
    overlay.id = 'smart-clipper-overlay';
    overlay.innerHTML = `
      <style>
        #smart-clipper-overlay {
          position: fixed;
          bottom: 20px;
          right: 20px;
          width: 520px;
          max-width: calc(100vw - 40px);
          max-height: 70vh;
          background: rgba(20, 20, 20, 0.92) !important;
          border: 1px solid #333 !important;
          border-radius: 12px;
          box-shadow: 0 8px 32px rgba(0,0,0,0.4);
          backdrop-filter: blur(6px);
          -webkit-backdrop-filter: blur(6px);
          z-index: 999999;
          font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
          color: #e0e0e0 !important;
          display: flex;
          flex-direction: column;
          opacity: 0;
          transform: translateY(20px);
          animation: slideIn 0.3s ease forwards;
        }
        #smart-clipper-overlay * {
          box-sizing: border-box;
        }
        /* Nicer scrollbars (best effort) */
        #smart-clipper-overlay ::-webkit-scrollbar {
          width: 10px;
          height: 10px;
        }
        #smart-clipper-overlay ::-webkit-scrollbar-track {
          background: rgba(255, 255, 255, 0.05);
          border-radius: 999px;
        }
        #smart-clipper-overlay ::-webkit-scrollbar-thumb {
          background: rgba(96, 165, 250, 0.35);
          border-radius: 999px;
          border: 2px solid rgba(0, 0, 0, 0);
          background-clip: padding-box;
        }
        #smart-clipper-overlay ::-webkit-scrollbar-thumb:hover {
          background: rgba(96, 165, 250, 0.55);
          border: 2px solid rgba(0, 0, 0, 0);
          background-clip: padding-box;
        }
        #smart-clipper-overlay .sc-content,
        #smart-clipper-overlay .sc-preview,
        #smart-clipper-overlay .sc-editor {
          scrollbar-width: thin;
          scrollbar-color: rgba(96, 165, 250, 0.45) rgba(255, 255, 255, 0.05);
        }
        @keyframes slideIn {
          to { opacity: 1; transform: translateY(0); }
        }
        #smart-clipper-overlay.fade-out {
          animation: fadeOut 0.5s ease forwards;
        }
        @keyframes fadeOut {
          to { opacity: 0; transform: translateY(20px); }
        }
        #smart-clipper-overlay .sc-header {
          padding: 12px 16px;
          border-bottom: 1px solid #333;
          display: flex;
          justify-content: flex-start;
          align-items: center;
          gap: 8px;
          flex-shrink: 0;
        }
        #smart-clipper-overlay .sc-title {
          font-size: 13px;
          font-weight: 600;
          color: #4ade80 !important;
          margin: 0;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          flex: 1;
          max-width: 340px;
        }
        #smart-clipper-overlay .sc-close {
          background: none;
          border: none;
          color: #b3b3b3 !important;
          cursor: pointer;
          font-size: 18px;
          padding: 4px 8px;
          border-radius: 4px;
        }
        #smart-clipper-overlay .sc-close:hover {
          background: #333 !important;
          color: #fff !important;
        }
        #smart-clipper-overlay .sc-content {
          padding: 12px;
          overflow-y: auto;
          overflow-x: hidden;
          font-size: 13px;
          line-height: 1.6;
          overflow-wrap: anywhere;
          word-break: break-word;
        }
        #smart-clipper-overlay .sc-edit-header {
          margin-bottom: 10px;
        }
        #smart-clipper-overlay .sc-edit-title {
          font-size: 12px;
          font-weight: 600;
          color: #60a5fa;
        }
        #smart-clipper-overlay .sc-edit-subtitle {
          font-size: 11px;
          color: #666;
          margin-top: 2px;
        }
        #smart-clipper-overlay .sc-editor {
          width: 100%;
          height: 45vh;
          resize: vertical;
          padding: 10px 12px;
          font-size: 12px;
          line-height: 1.5;
          font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
          background: #121212;
          color: #e0e0e0;
          border: 1px solid #333;
          border-radius: 8px;
          outline: none;
          overflow-x: hidden;
          overflow-wrap: anywhere;
          word-break: break-word;
        }
        #smart-clipper-overlay .sc-editor:focus {
          border-color: #60a5fa;
        }
        #smart-clipper-overlay .sc-preview {
          width: 100%;
          padding: 12px 12px;
          border: 1px solid #333;
          border-radius: 8px;
          background: #121212;
          color: #e0e0e0;
          max-height: 45vh;
          overflow-y: auto;
          overflow-x: hidden;
          overflow-wrap: anywhere;
          word-break: break-word;
          cursor: text;
        }
        #smart-clipper-overlay .sc-preview:hover {
          border-color: rgba(96, 165, 250, 0.35);
        }
        #smart-clipper-overlay .sc-actions {
          display: flex;
          gap: 8px;
          align-items: center;
          margin-top: 10px;
        }
        #smart-clipper-overlay .sc-btn {
          padding: 8px 10px;
          border-radius: 8px;
          border: 1px solid #333;
          background: #222;
          color: #e0e0e0;
          font-size: 12px;
          cursor: pointer;
        }
        #smart-clipper-overlay .sc-btn:hover {
          filter: brightness(1.1);
        }
        #smart-clipper-overlay .sc-btn:disabled {
          opacity: 0.6;
          cursor: not-allowed;
        }
        #smart-clipper-overlay .sc-btn-primary {
          background: #60a5fa;
          border-color: #60a5fa;
          color: #0a0a0a;
          font-weight: 600;
        }
        #smart-clipper-overlay .sc-status {
          margin-left: auto;
          font-size: 11px;
          color: #666;
          white-space: pre-wrap;
        }
        #smart-clipper-overlay .sc-content h1,
        #smart-clipper-overlay .sc-preview h1 {
          font-size: 15px;
          color: #4ade80;
          margin: 16px 0 8px 0;
          font-weight: 600;
        }
        #smart-clipper-overlay .sc-content h1:first-child,
        #smart-clipper-overlay .sc-preview h1:first-child {
          margin-top: 0;
        }
        #smart-clipper-overlay .sc-content h2 {
          font-size: 14px;
          color: #4ade80;
          margin: 16px 0 8px 0;
          font-weight: 600;
        }
        #smart-clipper-overlay .sc-content h2:first-child {
          margin-top: 0;
        }
        #smart-clipper-overlay .sc-content ul {
          margin: 8px 0;
          padding-left: 20px;
        }
        #smart-clipper-overlay .sc-content li {
          margin: 4px 0;
        }
        #smart-clipper-overlay .sc-content blockquote {
          border-left: 3px solid #4ade80;
          margin: 12px 0;
          padding: 8px 12px;
          background: rgba(74, 222, 128, 0.1);
          font-style: italic;
        }
        #smart-clipper-overlay .sc-content strong {
          color: #fff;
        }
        #smart-clipper-overlay .sc-content code,
        #smart-clipper-overlay .sc-preview code {
          white-space: pre-wrap;
          overflow-wrap: anywhere;
          word-break: break-word;
        }
        #smart-clipper-overlay .sc-content img,
        #smart-clipper-overlay .sc-preview img {
          max-width: 100%;
          border-radius: 10px;
          display: block;
          margin: 10px 0;
        }
        #smart-clipper-overlay .sc-footer {
          padding: 8px 12px;
          border-top: 1px solid #333;
          flex-shrink: 0;
        }
        #smart-clipper-overlay .sc-timer {
          height: 7px;
          background: rgba(255, 255, 255, 0.06);
          border-radius: 999px;
          overflow: hidden;
        }
        #smart-clipper-overlay .sc-timer-bar {
          height: 100%;
          width: 0%;
          background: linear-gradient(90deg, rgba(96, 165, 250, 0.95), rgba(74, 222, 128, 0.9));
        }
      </style>
      <div class="sc-header">
        <div class="sc-title">${escapeHtml(title || 'Notes')}</div>
        <button class="sc-close">&times;</button>
      </div>
      <div class="sc-content">${contentHtml}</div>
      <div class="sc-footer"><div class="sc-timer"><div class="sc-timer-bar" data-timer-bar></div></div></div>
    `;

    document.body.appendChild(overlay);

    let cleanup = null;
    const timerBar = overlay.querySelector('[data-timer-bar]');

    // Auto-dismiss timer (optional). For editable drafts, we only dismiss after saving/discarding.
    let dismissTimer = null;
    const scheduleDismiss = () => {
      if (editableActive) return;
      if (initialDismissMs !== null) {
        dismissTimer = setTimeout(() => dismissOverlay(), initialDismissMs);
        if (timerBar) {
          timerBar.style.transition = `width ${initialDismissMs}ms linear`;
          timerBar.style.width = '0%';
          requestAnimationFrame(() => {
            timerBar.style.width = '100%';
          });
        }
      }
    };
    scheduleDismiss();

    // Close button
    overlay.querySelector('.sc-close').addEventListener('click', dismissOverlay);

    // Click outside to close
    function onClickOutside(e) {
      if (!overlay.contains(e.target)) {
        dismissOverlay();
      }
    }
    setTimeout(() => document.addEventListener('click', onClickOutside), 100);

    function dismissOverlay() {
      if (cleanup) {
        try { cleanup(); } catch {}
        cleanup = null;
      }
      overlay.classList.add('fade-out');
      document.removeEventListener('click', onClickOutside);
      setTimeout(() => overlay.remove(), 500);
    }

    if (isEditable) {
      const editor = overlay.querySelector('[data-editor]');
      const preview = overlay.querySelector('[data-preview]');
      const saveBtn = overlay.querySelector('[data-action="save"]');
      const discardBtn = overlay.querySelector('[data-action="discard"]');
      const statusEl = overlay.querySelector('[data-status]');

      const delaySeconds = Number.isFinite(Number(autoSaveSeconds)) ? Number(autoSaveSeconds) : 3;
      const autoSaveDelayMs = Math.max(1, delaySeconds) * 1000;

      let autoSaveTimeout = null;
      let autoSaveStartMs = Date.now();
      let remainingMs = autoSaveDelayMs;
      let hasInteracted = false;

      const setStatus = (text) => {
        if (!statusEl) return;
        statusEl.textContent = text || '';
      };

      const stopAutoSave = () => {
        if (autoSaveTimeout) clearTimeout(autoSaveTimeout);
        autoSaveTimeout = null;
      };

      const startAutoSave = (ms) => {
        stopAutoSave();
        remainingMs = ms;
        autoSaveStartMs = Date.now();
        setStatus(`Auto-save in ${Math.ceil(ms / 1000)}s`);
        autoSaveTimeout = setTimeout(() => doSave(true), ms);
        if (timerBar) {
          timerBar.style.transition = `width ${ms}ms linear`;
          timerBar.style.width = `${Math.max(0, Math.min(100, ((autoSaveDelayMs - ms) / autoSaveDelayMs) * 100))}%`;
          requestAnimationFrame(() => {
            timerBar.style.width = '100%';
          });
        }
      };

      const pauseAutoSave = () => {
        if (!autoSaveTimeout) return;
        const elapsed = Date.now() - autoSaveStartMs;
        remainingMs = Math.max(0, remainingMs - elapsed);
        stopAutoSave();
        if (timerBar) {
          const progress = Math.max(0, Math.min(1, (autoSaveDelayMs - remainingMs) / autoSaveDelayMs));
          timerBar.style.transition = 'none';
          timerBar.style.width = `${Math.round(progress * 100)}%`;
        }
      };

      const resumeAutoSave = () => {
        if (hasInteracted) return;
        if (remainingMs <= 0) {
          doSave(true);
          return;
        }
        startAutoSave(remainingMs);
      };

      const markInteracted = () => {
        hasInteracted = true;
        stopAutoSave();
        setStatus('Editing • Click Save');
        if (timerBar) {
          timerBar.style.transition = 'none';
        }
      };

      const lockButtons = (locked) => {
        if (saveBtn) saveBtn.disabled = locked;
        if (discardBtn) discardBtn.disabled = locked;
        if (editor) editor.disabled = locked;
      };

      const renderSaved = (savedFilename, savedNotes) => {
        const content = overlay.querySelector('.sc-content');
        if (!content) return;
        content.innerHTML =
          `<p><strong>Saved.</strong></p>` +
          (savedFilename ? `<p><code>${escapeHtml(savedFilename)}</code></p>` : '') +
          `<div style="margin-top: 12px;">${renderMarkdown(savedNotes || '')}</div>`;
        // Now the overlay can auto-dismiss like normal.
        editableActive = false;
        scheduleDismiss();
      };

      const doSave = async (fromAutoSave) => {
        stopAutoSave();
        lockButtons(true);
        setStatus(fromAutoSave ? 'Auto-saving...' : 'Saving...');

        const editedNotes = editor ? editor.value : (notes || '');

        try {
          const result = await chrome.runtime.sendMessage({
            action: 'saveDraft',
            mode: 'notes',
            filename,
            url: draft.url,
            userNote: draft.userNote || null,
            metadata: draft.metadata || {},
            notes: editedNotes,
            requestId: draft.requestId || null
          });

          if (!result || !result.ok) {
            throw new Error(result?.error || 'Save failed');
          }

          setStatus('Saved');
          renderSaved(result.filename || filename, editedNotes);
        } catch (e) {
          const message = String(e?.message || e);
          const contextInvalid =
            !chrome?.runtime?.id || message.includes('Extension context invalidated');

          if (contextInvalid) {
            lockButtons(false);
            if (!fromAutoSave) {
              try {
                await navigator.clipboard.writeText(editedNotes);
                setStatus('Extension reloaded. Copied to clipboard.');
              } catch {
                setStatus('Extension reloaded. Copy the text manually.');
              }
            } else {
              setStatus('Auto-save failed: extension reloaded. Click Save to copy.');
            }
            return;
          }

          lockButtons(false);
          setStatus(`Save failed: ${message}`);
        }
      };

      // Default to rendered preview; click preview to edit.
      if (preview && editor) preview.innerHTML = renderMarkdown(editor.value || '');

      const showEdit = () => {
        if (!preview || !editor) return;
        preview.style.display = 'none';
        editor.style.display = 'block';
        editor.focus();
      };

      const showPreview = () => {
        if (!preview || !editor) return;
        preview.style.display = 'block';
        editor.style.display = 'none';
        preview.innerHTML = renderMarkdown(editor.value || '');
      };

      if (preview) preview.addEventListener('click', () => { markInteracted(); showEdit(); });
      if (editor) editor.addEventListener('blur', () => { if (hasInteracted) showPreview(); });

      // Default: auto-save unless the user interacts.
      startAutoSave(autoSaveDelayMs);
      cleanup = () => stopAutoSave();

      // Pause auto-save on hover (but don't require interaction).
      overlay.addEventListener('mouseenter', () => {
        if (hasInteracted) return;
        pauseAutoSave();
        setStatus('Auto-save paused');
      });

      overlay.addEventListener('mouseleave', () => {
        if (hasInteracted) return;
        resumeAutoSave();
      });

      if (editor) {
        editor.addEventListener('focus', markInteracted);
        editor.addEventListener('input', markInteracted);
      }

      if (saveBtn) saveBtn.addEventListener('click', () => doSave(false));
      if (discardBtn) discardBtn.addEventListener('click', dismissOverlay);
    }
  }

  function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  function renderMarkdown(md) {
    // Simple markdown to HTML conversion
    const safe = escapeHtml(md || '');

    return safe
      // Images
      .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<img alt="$1" src="$2">')
      // Headers
      .replace(/^# (.+)$/gm, '<h1>$1</h1>')
      // Headers
      .replace(/^## (.+)$/gm, '<h2>$1</h2>')
      .replace(/^### (.+)$/gm, '<h3>$1</h3>')
      // Bold
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      // Italic
      .replace(/\*(.+?)\*/g, '<em>$1</em>')
      // Blockquotes
      .replace(/^> (.+)$/gm, '<blockquote>$1</blockquote>')
      // Bullet points
      .replace(/^- (.+)$/gm, '<li>$1</li>')
      .replace(/(<li>.*<\/li>\n?)+/g, '<ul>$&</ul>')
      // Paragraphs (double newlines)
      .replace(/\n\n/g, '</p><p>')
      .replace(/^/, '<p>')
      .replace(/$/, '</p>')
      // Clean up empty paragraphs
      .replace(/<p><\/p>/g, '')
      .replace(/<p>(<h[23]>)/g, '$1')
      .replace(/(<\/h[23]>)<\/p>/g, '$1')
      .replace(/<p>(<ul>)/g, '$1')
      .replace(/(<\/ul>)<\/p>/g, '$1')
      .replace(/<p>(<blockquote>)/g, '$1')
      .replace(/(<\/blockquote>)<\/p>/g, '$1');
  }

  // ============================================
  // CLEANUP ON NAVIGATE
  // ============================================

  window.addEventListener('beforeunload', () => {
    if (typeof activeHandler?.cleanup === 'function') {
      activeHandler.cleanup();
    }
    if (lastClipElements.length > 0) {
      setSourceHighlight(lastClipElements, false);
      lastClipElements = [];
    }
    if (highlightClearTimeout) {
      clearTimeout(highlightClearTimeout);
      highlightClearTimeout = null;
    }
  });

  // Initialize
  init();
  console.log('[SmartClipper] Content script loaded');
})();
