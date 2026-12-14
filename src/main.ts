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

async function verifyOfflineCacheReady(): Promise<boolean> {
  if (typeof caches === 'undefined' || typeof caches.keys !== 'function') {
    return false;
  }
  try {
    const cacheNames = await caches.keys();
    if (cacheNames.length === 0) {
      return false;
    }

    const baseUrl = window.location.href;
    const indexUrl = new URL('./index.html', baseUrl).href;
    const rootUrl = new URL('./', baseUrl).href;

    if (typeof caches.match === 'function') {
      const matchIndex = await caches.match(indexUrl, { ignoreSearch: true });
      if (matchIndex) return true;
      const matchRoot = await caches.match(rootUrl, { ignoreSearch: true });
      if (matchRoot) return true;
    }

    for (const cacheName of cacheNames) {
      const cache = await caches.open(cacheName);
      const requests = await cache.keys();
      const hasShell = requests.some((req) => {
        try {
          const pathname = new URL(req.url).pathname;
          return pathname.endsWith('/index.html') || pathname.endsWith('/');
        } catch {
          return req.url.includes('index.html');
        }
      });
      if (hasShell) {
        return true;
      }
    }

    return false;
  } catch {
    return false;
  }
}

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
        announcePolite(appI18n.t('offlineAnnounceAirgapped'), 'pwa-network');
      } else if (state === 'ready') {
        announcePolite(appI18n.t('offlineAnnounceReady'), 'pwa-network');
      } else if (state === 'error') {
        announcePolite(appI18n.t('offlineAnnounceFailed'), 'pwa-network');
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
    const renderInsecure = (openTooltip: boolean) => {
      applyBadge(
        'insecure',
        appI18n.t('offlineHttpsRequired'),
        appI18n.t('offlineInsecureGuidance'),
        openTooltip,
        false,
      );
    };
    renderInsecure(true);
    window.addEventListener('airgap:langchange', () => {
      renderInsecure(tooltip ? !tooltip.hidden : false);
    });
    return;
  }

  if (!('serviceWorker' in navigator)) {
    const renderUnsupported = () => {
      applyBadge(
        'error',
        appI18n.t('offlineCacheFailed'),
        appI18n.t('offlineSwUnsupportedGuidance'),
        tooltip ? !tooltip.hidden : false,
        false,
      );
    };
    renderUnsupported();
    window.addEventListener('airgap:langchange', renderUnsupported);
    return;
  }

  let isCacheVerified = false;
  let swFailed = false;
  let cacheFailureReason: 'sw' | 'empty' | null = null;
  let verifySeq = 0;

  const updateNetworkLabel = (announce = true) => {
    if (!navigator.onLine) {
      applyBadge('offline', appI18n.t('offlineAirgapped'), '', false, announce);
    } else if (swFailed) {
      const guidanceKey =
        cacheFailureReason === 'empty' ? 'offlineCacheEmptyGuidance' : 'offlineSwErrorGuidance';
      applyBadge(
        'error',
        appI18n.t('offlineCacheFailed'),
        appI18n.t(guidanceKey),
        tooltip ? !tooltip.hidden : false,
        announce,
      );
    } else if (isCacheVerified) {
      applyBadge('ready', appI18n.t('offlineReady'), '', false, announce);
    } else {
      applyBadge('loading', appI18n.t('offlineCaching'), '', false, announce);
    }
  };

  const verifyCacheAndUpdate = async (announce: boolean): Promise<void> => {
    const seq = ++verifySeq;
    const verified = await verifyOfflineCacheReady();
    if (seq !== verifySeq) return;
    if (verified) {
      isCacheVerified = true;
      swFailed = false;
      cacheFailureReason = null;
    } else {
      isCacheVerified = false;
      swFailed = true;
      cacheFailureReason = 'empty';
    }
    updateNetworkLabel(announce);
  };

  updateNetworkLabel(false);

  window.addEventListener('online', () => {
    if (navigator.serviceWorker.controller) {
      void verifyCacheAndUpdate(true);
    } else {
      updateNetworkLabel(true);
    }
  });
  window.addEventListener('offline', () => updateNetworkLabel(true));
  window.addEventListener('airgap:langchange', () => updateNetworkLabel(false));

  if (navigator.serviceWorker.controller) {
    void verifyCacheAndUpdate(false);
  }

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    void verifyCacheAndUpdate(true);
  });

  try {
    registerSW({
      immediate: true,
      onOfflineReady() {
        void verifyCacheAndUpdate(true);
      },
      onRegisterError(error) {
        console.error('[AirGap] Service Worker registration failed:', error);
        isCacheVerified = false;
        swFailed = true;
        cacheFailureReason = 'sw';
        updateNetworkLabel(true);
      },
    });
  } catch (error) {
    console.error('[AirGap] Service Worker registration failed:', error);
    isCacheVerified = false;
    swFailed = true;
    cacheFailureReason = 'sw';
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
  const baseMessage = appI18n.t('wasmErrorBase');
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
  let bannerState: 'loading' | 'ready' | 'error' = 'loading';
  let lastError: unknown = null;

  const setLoadingState = () => {
    bannerState = 'loading';
    lastError = null;
    if (!banner) return;
    banner.hidden = false;
    banner.dataset.state = 'loading';
    banner.setAttribute('role', 'status');
    banner.setAttribute('aria-live', 'polite');
    if (titleEl) titleEl.textContent = appI18n.t('wasmLoadingTitle');
    if (detailEl) {
      detailEl.textContent = appI18n.t('wasmLoadingDetail');
    }
    if (retryBtn) {
      retryBtn.hidden = true;
      retryBtn.disabled = true;
      retryBtn.textContent = appI18n.t('wasmBtnInitializing');
    }
  };

  const setReadyState = () => {
    bannerState = 'ready';
    lastError = null;
    if (!banner) return;
    banner.hidden = true;
    banner.dataset.state = 'ready';
    if (retryBtn) {
      retryBtn.hidden = true;
      retryBtn.disabled = false;
      retryBtn.textContent = appI18n.t('wasmBtnRetry');
    }
  };

  const setErrorState = (err: unknown) => {
    bannerState = 'error';
    lastError = err;
    if (!banner) return;
    banner.hidden = false;
    banner.dataset.state = 'error';
    banner.setAttribute('role', 'alert');
    banner.setAttribute('aria-live', 'assertive');
    if (titleEl) titleEl.textContent = appI18n.t('wasmErrorTitle');
    if (detailEl) detailEl.textContent = formatWasmFailureMessage(err);
    if (retryBtn) {
      retryBtn.hidden = false;
      retryBtn.disabled = false;
      retryBtn.textContent = appI18n.t('wasmBtnRetry');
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

  window.addEventListener('airgap:langchange', () => {
    if (bannerState === 'loading') {
      setLoadingState();
    } else if (bannerState === 'error') {
      setErrorState(lastError);
    } else {
      setReadyState();
    }
  });

  void loadWasmEngine(false);
}

function bootstrap(): void {
  setupLanguageToggle();
  const reducedMotion = setupReducedMotion();
  syncTopNavHeight();
  setupOfflineBadge();

  const tx = new TransmitterController();
  const rx = new ReceiverController();
  setupTabs(tx, rx);

  window.__AIRGAP_APP__ = { tx, rx, reducedMotion, i18n: appI18n };

  setupEngineStatusBanner(tx, rx);
}

bootstrap();
