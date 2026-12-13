import { registerSW } from 'virtual:pwa-register';
import { AriaTablist } from './a11y-widgets.ts';
import { announcePolite } from './a11y.ts';
import { appI18n } from './i18n.ts';
import { ReceiverController } from './receiver.ts';
import { setupReducedMotion, type ReducedMotionController } from './reduced-motion.ts';
import './styles.css';
import { TransmitterController } from './transmitter.ts';
import { ensureWasmReady } from './wasm-bridge.ts';

declare global {
  interface Window {
    __AIRGAP_APP__?: {
      tx: TransmitterController;
      rx: ReceiverController;
      reducedMotion: ReducedMotionController;
      i18n: typeof appI18n;
    };
  }
}

type BadgeState = 'ready' | 'loading' | 'offline' | 'insecure' | 'error';

const WARNING_ICON_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';

const INSECURE_GUIDANCE =
  'Offline caching and camera scanning require HTTPS or localhost. Open the local HTTPS URL on port 8443.';
const SW_UNSUPPORTED_GUIDANCE =
  'This browser does not support Service Workers. Offline caching is unavailable.';
const SW_ERROR_GUIDANCE =
  'Service Worker registration failed. Reload over HTTPS or localhost to retry offline caching.';

function setupOfflineBadge(): void {
  const badge = document.getElementById('pwaOfflineBadge');
  if (!badge) return;

  const badgeIcon = badge.querySelector<HTMLElement>('.offline-badge-icon');
  const badgeLabel = badge.querySelector<HTMLElement>('.offline-badge-label');
  const tooltip = document.getElementById('pwaOfflineTooltip');
  let prevState: BadgeState = (badge.dataset.state as BadgeState) || 'loading';

  const setTooltipOpen = (open: boolean) => {
    if (!tooltip) return;
    const hasTooltip = badge.dataset.hasTooltip === 'true';
    const shouldOpen = hasTooltip && open;
    tooltip.hidden = !shouldOpen;
    badge.setAttribute('aria-expanded', String(shouldOpen));
  };

  const applyBadge = (
    state: BadgeState,
    label: string,
    tooltipText = '',
    openTooltip = false,
    announce = false,
  ) => {
    badge.dataset.state = state;
    if (badgeLabel) {
      badgeLabel.textContent = label;
    } else {
      badge.textContent = label;
    }
    if (badgeIcon) {
      badgeIcon.innerHTML = state === 'insecure' || state === 'error' ? WARNING_ICON_SVG : '';
    }
    if (tooltipText) {
      badge.title = tooltipText;
      badge.dataset.hasTooltip = 'true';
    } else {
      badge.removeAttribute('title');
      badge.dataset.hasTooltip = 'false';
    }
    if (tooltip) {
      tooltip.textContent = tooltipText;
      setTooltipOpen(openTooltip);
    }

    if (announce && state !== prevState) {
      if (state === 'offline') {
        announcePolite('Air-gapped offline mode active.', 'pwa-network');
      } else if (state === 'ready') {
        announcePolite('Offline assets cached. Application ready for air-gapped use.', 'pwa-network');
      }
    }
    prevState = state;
  };

  if (tooltip) {
    badge.addEventListener('click', (event) => {
      if (badge.dataset.hasTooltip !== 'true') return;
      event.stopPropagation();
      setTooltipOpen(tooltip.hidden);
    });

    document.addEventListener('click', (event) => {
      if (tooltip.hidden) return;
      const target = event.target as Node | null;
      if (target && (badge.contains(target) || tooltip.contains(target))) return;
      setTooltipOpen(false);
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !tooltip.hidden) {
        setTooltipOpen(false);
      }
    });
  }

  if (!window.isSecureContext) {
    applyBadge('insecure', 'HTTPS REQUIRED', INSECURE_GUIDANCE, true, false);
    return;
  }

  if (!('serviceWorker' in navigator)) {
    applyBadge('error', 'OFFLINE CACHE FAILED', SW_UNSUPPORTED_GUIDANCE, false, false);
    return;
  }

  let isSwReady = Boolean(navigator.serviceWorker.controller);
  let swFailed = false;

  const updateNetworkLabel = (announce = true) => {
    if (!navigator.onLine) {
      applyBadge('offline', appI18n.t('offlineAirgapped'), '', false, announce);
    } else if (swFailed) {
      applyBadge('error', 'OFFLINE CACHE FAILED', SW_ERROR_GUIDANCE, false, announce);
    } else if (isSwReady) {
      applyBadge('ready', appI18n.t('offlineReady'), '', false, announce);
    } else {
      applyBadge('loading', appI18n.t('offlineCaching'), '', false, announce);
    }
  };

  updateNetworkLabel(false);

  window.addEventListener('online', () => updateNetworkLabel(true));
  window.addEventListener('offline', () => updateNetworkLabel(true));
  window.addEventListener('airgap:langchange', () => updateNetworkLabel(false));

  try {
    registerSW({
      immediate: true,
      onOfflineReady() {
        isSwReady = true;
        swFailed = false;
        updateNetworkLabel(true);
      },
      onRegisterError(error) {
        console.error('[AirGap] Service Worker registration failed:', error);
        swFailed = true;
        updateNetworkLabel(true);
      },
    });
  } catch (error) {
    console.error('[AirGap] Service Worker registration failed:', error);
    swFailed = true;
    updateNetworkLabel(true);
  }
}

function setupTabs(tx: TransmitterController, rx: ReceiverController): void {
  const tablist = document.querySelector<HTMLElement>('.tab-bar [role="tablist"]');
  new AriaTablist(tablist, {
    onChange: (tab) => {
      if (tab !== 'tx') {
        tx.closeFocusModal();
        tx.pause();
      }
      if (
        tab !== 'rx' &&
        rx.getRxState() !== 'COMPLETED_VERIFIED' &&
        rx.getRxState() !== 'COMPLETED_MISMATCH'
      ) {
        rx.stopCamera('tab-hidden');
      }
      if (tab === 'rx') {
        rx.renderConstellation();
      }
    },
  });
}

function setupLanguageToggle(): void {
  appI18n.init();
  const langBtn = document.getElementById('langToggleBtn');
  if (!langBtn) return;

  const syncLangButton = () => {
    langBtn.textContent = appI18n.currentLang.toUpperCase();
    langBtn.setAttribute(
      'aria-label',
      appI18n.currentLang === 'en' ? 'Switch language to Italian' : 'Passa la lingua a Inglese',
    );
  };

  syncLangButton();
  langBtn.addEventListener('click', () => {
    const next = appI18n.currentLang === 'en' ? 'it' : 'en';
    appI18n.setLanguage(next);
    syncLangButton();
    window.dispatchEvent(new CustomEvent('airgap:langchange', { detail: next }));
  });
}

function syncTopNavHeight(): void {
  const topNav = document.querySelector<HTMLElement>('.top-nav');
  if (!topNav) return;

  const updateHeight = () => {
    const height = Math.ceil(topNav.getBoundingClientRect().height);
    if (height > 0) {
      document.documentElement.style.setProperty('--top-nav-height', `${height}px`);
    }
  };

  updateHeight();

  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(updateHeight);
    observer.observe(topNav);
  } else {
    window.addEventListener('resize', updateHeight);
  }
}

function formatWasmFailureMessage(err: unknown): string {
  const baseMessage =
    "File encoding and QR decoding are unavailable. Your browser, Content Security Policy (which requires 'wasm-unsafe-eval'), or offline cache may be blocking WebAssembly.";
  const detail = err instanceof Error ? err.message.trim() : String(err ?? '').trim();
  if (!detail) {
    return baseMessage;
  }
  return `${baseMessage} (${detail})`;
}

function setupEngineStatusBanner(tx: TransmitterController, rx: ReceiverController): void {
  const banner = document.getElementById('wasmStatusBanner');
  const titleEl = document.getElementById('wasmStatusTitle');
  const detailEl = document.getElementById('wasmStatusDetail');
  const retryBtn = document.getElementById('wasmRetryBtn') as HTMLButtonElement | null;

  let isLoading = false;

  const setLoadingState = () => {
    if (!banner) return;
    banner.hidden = false;
    banner.dataset.state = 'loading';
    banner.setAttribute('role', 'status');
    banner.setAttribute('aria-live', 'polite');
    if (titleEl) titleEl.textContent = 'Initializing Rust/WebAssembly engine...';
    if (detailEl) {
      detailEl.textContent =
        'Tabs and controls are ready. File encoding and QR decoding will unlock once startup completes.';
    }
    if (retryBtn) {
      retryBtn.hidden = true;
      retryBtn.disabled = true;
      retryBtn.textContent = 'INITIALIZING...';
    }
  };

  const setReadyState = () => {
    if (!banner) return;
    banner.hidden = true;
    banner.dataset.state = 'ready';
    if (retryBtn) {
      retryBtn.hidden = true;
      retryBtn.disabled = false;
      retryBtn.textContent = 'RETRY ENGINE';
    }
  };

  const setErrorState = (err: unknown) => {
    if (!banner) return;
    banner.hidden = false;
    banner.dataset.state = 'error';
    banner.setAttribute('role', 'alert');
    banner.setAttribute('aria-live', 'assertive');
    if (titleEl) titleEl.textContent = 'WebAssembly engine failed to start';
    if (detailEl) detailEl.textContent = formatWasmFailureMessage(err);
    if (retryBtn) {
      retryBtn.hidden = false;
      retryBtn.disabled = false;
      retryBtn.textContent = 'RETRY ENGINE';
    }
  };

  const loadWasmEngine = async (isRetry: boolean): Promise<void> => {
    if (isLoading) return;
    isLoading = true;
    setLoadingState();

    try {
      await ensureWasmReady();
      setReadyState();
      if (isRetry) {
        void rx.retryEngineInit();
        void tx.retryPendingFile();
      }
    } catch (err) {
      setErrorState(err);
    } finally {
      isLoading = false;
    }
  };

  retryBtn?.addEventListener('click', () => {
    void loadWasmEngine(true);
  });

  void loadWasmEngine(false);
}

function bootstrap(): void {
  const reducedMotion = setupReducedMotion();
  syncTopNavHeight();
  setupLanguageToggle();
  setupOfflineBadge();

  const tx = new TransmitterController();
  const rx = new ReceiverController();
  setupTabs(tx, rx);

  window.__AIRGAP_APP__ = { tx, rx, reducedMotion, i18n: appI18n };

  setupEngineStatusBanner(tx, rx);
}

bootstrap();
