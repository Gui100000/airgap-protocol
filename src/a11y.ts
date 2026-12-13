/**
 * AirGap Protocol — Centralized Live Announcer, Canvas Accessibility & Keyboard Helpers
 * 100% client-side, zero external dependencies, WCAG 2.2 (4.1.3 & 1.1.1) compliant.
 */

export interface AnnounceOptions {
  /** Minimum interval in milliseconds between announcements for the same key. */
  throttleMs?: number;
  /** Force re-announcement even if the text matches the previous message (for urgent alerts). */
  forceRepeat?: boolean;
}

export interface CanvasDescriptionOptions {
  label?: string;
  description?: string;
  descriptionId?: string;
  fallbackText?: string;
  throttleMs?: number;
  throttleKey?: string;
  force?: boolean;
}

const POLITE_ID = 'a11yLivePolite';
const ASSERTIVE_ID = 'a11yLiveAssertive';
const REANNOUNCE_DELAY_MS = 30;

const lastMessageByKey = new Map<string, string>();
const lastTimestampByKey = new Map<string, number>();
const lastCanvasUpdateByKey = new Map<string, number>();
const pendingTimers = new Map<string, number>();

function getLiveRegion(id: string): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  return document.getElementById(id);
}

function clearPendingTimer(regionId: string): void {
  const existing = pendingTimers.get(regionId);
  if (existing !== undefined) {
    window.clearTimeout(existing);
    pendingTimers.delete(regionId);
  }
}

function injectLiveMessage(
  regionId: string,
  message: string,
  key: string | undefined,
  options: AnnounceOptions = {},
): boolean {
  const normalized = message.trim();
  if (!normalized) return false;

  const region = getLiveRegion(regionId);
  if (!region) return false;

  const dedupeKey = `${regionId}:${key ?? '__default__'}`;
  const now = Date.now();
  const throttleMs = options.throttleMs ?? 0;

  if (throttleMs > 0) {
    const lastTs = lastTimestampByKey.get(dedupeKey) ?? 0;
    if (now - lastTs < throttleMs) {
      return false;
    }
  }

  const prevMsg = lastMessageByKey.get(dedupeKey);
  if (!options.forceRepeat && prevMsg === normalized) {
    return false;
  }

  lastMessageByKey.set(dedupeKey, normalized);
  lastTimestampByKey.set(dedupeKey, now);

  clearPendingTimer(regionId);

  // If the same text is already in the live region and needs to re-fire,
  // clear and re-inject on a short timer so assistive technology announces it again.
  if (region.textContent === normalized) {
    region.textContent = '';
    const timer = window.setTimeout(() => {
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
 * Announces a non-urgent status update via the persistent polite live region
 * (`role="status"`, `aria-live="polite"`, `aria-atomic="true"`).
 */
export function announcePolite(
  message: string,
  key?: string,
  options?: AnnounceOptions,
): boolean {
  return injectLiveMessage(POLITE_ID, message, key, options);
}

/**
 * Announces an urgent/blocking error via the persistent assertive live region
 * (`role="alert"`, `aria-live="assertive"`, `aria-atomic="true"`).
 */
export function announceAssertive(
  message: string,
  key?: string,
  options?: AnnounceOptions,
): boolean {
  return injectLiveMessage(ASSERTIVE_ID, message, key, {
    forceRepeat: true,
    ...options,
  });
}

/**
 * Updates a `<canvas>` element's `role="img"`, `aria-label`, `aria-describedby`
 * linked `.sr-only` description text, and fallback text without unnecessary DOM writes.
 */
export function updateCanvasDescription(
  canvas: HTMLCanvasElement | null,
  options: CanvasDescriptionOptions,
): boolean {
  if (!canvas || typeof document === 'undefined') return false;

  const now = Date.now();
  const throttleMs = options.throttleMs ?? 0;
  const throttleKey = options.throttleKey ?? canvas.id ?? '__canvas__';

  if (throttleMs > 0 && !options.force) {
    const lastTs = lastCanvasUpdateByKey.get(throttleKey) ?? 0;
    if (now - lastTs < throttleMs) {
      return false;
    }
  }

  let mutated = false;
  const hasAttrApi =
    typeof canvas.getAttribute === 'function' && typeof canvas.setAttribute === 'function';

  if (hasAttrApi && canvas.getAttribute('role') !== 'img') {
    canvas.setAttribute('role', 'img');
    mutated = true;
  }

  if (hasAttrApi && options.label && canvas.getAttribute('aria-label') !== options.label) {
    canvas.setAttribute('aria-label', options.label);
    mutated = true;
  }

  const descId =
    options.descriptionId ??
    (hasAttrApi ? canvas.getAttribute('aria-describedby') : null) ??
    undefined;
  if (hasAttrApi && descId && canvas.getAttribute('aria-describedby') !== descId) {
    canvas.setAttribute('aria-describedby', descId);
    mutated = true;
  }

  if (descId && options.description !== undefined) {
    const descEl = document.getElementById(descId);
    if (descEl && descEl.textContent !== options.description) {
      descEl.textContent = options.description;
      mutated = true;
    }
  }

  if (options.fallbackText !== undefined && canvas.textContent !== options.fallbackText) {
    canvas.textContent = options.fallbackText;
    mutated = true;
  }

  if (mutated || throttleMs > 0) {
    lastCanvasUpdateByKey.set(throttleKey, now);
  }

  return mutated;
}

/**
 * Resets internal deduplication/throttling caches (useful on session reset or tests).
 */
export function resetA11yState(): void {
  lastMessageByKey.clear();
  lastTimestampByKey.clear();
  lastCanvasUpdateByKey.clear();
  for (const timer of pendingTimers.values()) {
    window.clearTimeout(timer);
  }
  pendingTimers.clear();
}

export function setupRovingTablist(
  buttons: HTMLButtonElement[],
  panels: HTMLElement[],
  onActivate: (tab: string) => void,
): (tab: string, moveFocus?: boolean) => void {
  if (buttons.length === 0) return () => {};

  const activate = (tab: string, moveFocus = false) => {
    onActivate(tab);

    let activeButton: HTMLButtonElement | null = null;
    buttons.forEach((btn) => {
      const isActive = btn.dataset.tab === tab;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
      btn.tabIndex = isActive ? 0 : -1;
      if (isActive) {
        activeButton = btn;
      }
    });

    panels.forEach((panel) => {
      panel.classList.toggle('active', panel.id === `panel-${tab}`);
    });

    if (moveFocus && activeButton) {
      (activeButton as HTMLButtonElement).focus();
    }
  };

  buttons.forEach((btn, index) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab;
      if (tab) activate(tab, false);
    });

    btn.addEventListener('keydown', (event: KeyboardEvent) => {
      let targetIndex: number | null = null;

      switch (event.key) {
        case 'ArrowRight':
          targetIndex = (index + 1) % buttons.length;
          break;
        case 'ArrowLeft':
          targetIndex = (index - 1 + buttons.length) % buttons.length;
          break;
        case 'Home':
          targetIndex = 0;
          break;
        case 'End':
          targetIndex = buttons.length - 1;
          break;
        default:
          return;
      }

      event.preventDefault();
      const targetTab = buttons[targetIndex]?.dataset.tab;
      if (targetTab) {
        activate(targetTab, true);
      }
    });
  });

  return activate;
}

export function swapVisibleButtonFocus(
  hideButton: HTMLButtonElement,
  showButton: HTMLButtonElement,
  showDisplay = 'block',
): void {
  const wasFocused = document.activeElement === hideButton;
  hideButton.style.display = 'none';
  showButton.style.display = showDisplay;
  if (wasFocused) {
    showButton.focus();
  }
}

export class StatusAnnouncer {
  private lastThrottledAt = 0;
  private lastCategory: string | null = null;
  private readonly element: HTMLElement;
  private readonly minIntervalMs: number;
  private readonly now: () => number;

  constructor(
    element: HTMLElement,
    minIntervalMs = 1500,
    now: () => number = () => Date.now(),
  ) {
    this.element = element;
    this.minIntervalMs = minIntervalMs;
    this.now = now;
  }

  announceImmediate(message: string): void {
    this.lastThrottledAt = 0;
    this.lastCategory = null;
    this.element.textContent = message;
  }

  announceThrottled(message: string, category?: string): boolean {
    const currentTime = this.now();
    const categoryChanged = category !== undefined && category !== this.lastCategory;
    if (
      !categoryChanged &&
      this.lastThrottledAt !== 0 &&
      currentTime - this.lastThrottledAt < this.minIntervalMs
    ) {
      return false;
    }
    this.lastThrottledAt = currentTime;
    this.lastCategory = category ?? null;
    this.element.textContent = message;
    return true;
  }
}
