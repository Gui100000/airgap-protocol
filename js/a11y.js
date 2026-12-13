/**
 * AirGap Protocol — Centralized Live Announcer & Canvas Accessibility Helper
 * 100% client-side, zero external dependencies, CSP-safe (no inline scripts/eval).
 * Implements WCAG 2.2 4.1.3 (Status Messages) & 1.1.1 (Non-text Content).
 */
(function (root) {
  'use strict';

  const POLITE_ID = 'a11yLivePolite';
  const ASSERTIVE_ID = 'a11yLiveAssertive';
  const REANNOUNCE_DELAY_MS = 30;

  const lastMessageByKey = new Map();
  const lastTimestampByKey = new Map();
  const lastCanvasUpdateByKey = new Map();
  const pendingTimers = new Map();

  function getDoc() {
    return typeof document !== 'undefined' ? document : null;
  }

  function getLiveRegion(id) {
    const doc = getDoc();
    return doc ? doc.getElementById(id) : null;
  }

  function clearPendingTimer(regionId) {
    const existing = pendingTimers.get(regionId);
    if (existing !== undefined) {
      clearTimeout(existing);
      pendingTimers.delete(regionId);
    }
  }

  function injectLiveMessage(regionId, message, key, options) {
    const opts = options || {};
    const normalized = typeof message === 'string' ? message.trim() : '';
    if (!normalized) return false;

    const region = getLiveRegion(regionId);
    if (!region) return false;

    const dedupeKey = `${regionId}:${key || '__default__'}`;
    const now = Date.now();
    const throttleMs = typeof opts.throttleMs === 'number' ? opts.throttleMs : 0;

    if (throttleMs > 0) {
      const lastTs = lastTimestampByKey.get(dedupeKey) || 0;
      if (now - lastTs < throttleMs) {
        return false;
      }
    }

    const prevMsg = lastMessageByKey.get(dedupeKey);
    if (!opts.forceRepeat && prevMsg === normalized) {
      return false;
    }

    lastMessageByKey.set(dedupeKey, normalized);
    lastTimestampByKey.set(dedupeKey, now);

    clearPendingTimer(regionId);

    if (region.textContent === normalized) {
      region.textContent = '';
      const timer = setTimeout(() => {
        pendingTimers.delete(regionId);
        region.textContent = normalized;
      }, REANNOUNCE_DELAY_MS);
      pendingTimers.set(regionId, timer);
    } else {
      region.textContent = normalized;
    }

    return true;
  }

  /**
   * Announces a polite status update via `#a11yLivePolite` (`role="status"`).
   */
  function announcePolite(message, key, options) {
    return injectLiveMessage(POLITE_ID, message, key, options);
  }

  /**
   * Announces an assertive/blocking alert via `#a11yLiveAssertive` (`role="alert"`).
   */
  function announceAssertive(message, key, options) {
    const opts = Object.assign({ forceRepeat: true }, options || {});
    return injectLiveMessage(ASSERTIVE_ID, message, key, opts);
  }

  /**
   * Updates a `<canvas>` element's `role="img"`, `aria-label`, `aria-describedby`
   * linked `.sr-only` description, and fallback text without unnecessary DOM mutations.
   */
  function updateCanvasDescription(canvasOrId, options) {
    const doc = getDoc();
    if (!doc || !options) return false;

    const canvas = typeof canvasOrId === 'string' ? doc.getElementById(canvasOrId) : canvasOrId;
    if (!canvas) return false;

    const now = Date.now();
    const throttleMs = typeof options.throttleMs === 'number' ? options.throttleMs : 0;
    const throttleKey = options.throttleKey || canvas.id || '__canvas__';

    if (throttleMs > 0 && !options.force) {
      const lastTs = lastCanvasUpdateByKey.get(throttleKey) || 0;
      if (now - lastTs < throttleMs) {
        return false;
      }
    }

    let mutated = false;

    if (canvas.getAttribute('role') !== 'img') {
      canvas.setAttribute('role', 'img');
      mutated = true;
    }

    if (options.label && canvas.getAttribute('aria-label') !== options.label) {
      canvas.setAttribute('aria-label', options.label);
      mutated = true;
    }

    const descId = options.descriptionId || canvas.getAttribute('aria-describedby') || '';
    if (descId && canvas.getAttribute('aria-describedby') !== descId) {
      canvas.setAttribute('aria-describedby', descId);
      mutated = true;
    }

    if (descId && typeof options.description === 'string') {
      const descEl = doc.getElementById(descId);
      if (descEl && descEl.textContent !== options.description) {
        descEl.textContent = options.description;
        mutated = true;
      }
    }

    if (typeof options.fallbackText === 'string' && canvas.textContent !== options.fallbackText) {
      canvas.textContent = options.fallbackText;
      mutated = true;
    }

    if (mutated || throttleMs > 0) {
      lastCanvasUpdateByKey.set(throttleKey, now);
    }

    return mutated;
  }

  function reset() {
    lastMessageByKey.clear();
    lastTimestampByKey.clear();
    lastCanvasUpdateByKey.clear();
    pendingTimers.forEach((timer) => clearTimeout(timer));
    pendingTimers.clear();
  }

  const AirgapA11y = {
    POLITE_ID,
    ASSERTIVE_ID,
    announcePolite,
    announceAssertive,
    updateCanvasDescription,
    reset
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = AirgapA11y;
  } else if (root) {
    root.AirgapA11y = AirgapA11y;
  }
})(typeof window !== 'undefined' ? window : globalThis);
