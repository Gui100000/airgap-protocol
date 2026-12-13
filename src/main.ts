import { registerSW } from 'virtual:pwa-register';
import { announcePolite } from './a11y.ts';
import { appI18n } from './i18n.ts';
import { ReceiverController } from './receiver.ts';
import './styles.css';
import { TransmitterController } from './transmitter.ts';
import { ensureWasmReady } from './wasm-bridge.ts';

declare global {
  interface Window {
    __AIRGAP_APP__?: {
      tx: TransmitterController;
      rx: ReceiverController;
    };
  }
}

function setupOfflineBadge(): void {
  const badge = document.getElementById('pwaOfflineBadge');
  if (!badge) return;

  let prevState = badge.dataset.state || 'loading';

  const updateNetworkLabel = (swReady: boolean, announce = true) => {
    let nextState: 'offline' | 'ready' | 'loading';
    if (!navigator.onLine) {
      badge.textContent = 'AIR-GAPPED (OFFLINE)';
      nextState = 'offline';
    } else if (swReady) {
      badge.textContent = '100% OFFLINE READY';
      nextState = 'ready';
    } else {
      badge.textContent = 'CACHING ASSETS...';
      nextState = 'loading';
    }
    badge.dataset.state = nextState;

    if (announce && nextState !== prevState) {
      if (nextState === 'offline') {
        announcePolite('Air-gapped offline mode active.', 'pwa-network');
      } else if (nextState === 'ready') {
        announcePolite('Offline assets cached. Application ready for air-gapped use.', 'pwa-network');
      }
    }
    prevState = nextState;
  };

  let isSwReady = Boolean(navigator.serviceWorker?.controller);
  updateNetworkLabel(isSwReady, false);

  window.addEventListener('online', () => updateNetworkLabel(isSwReady, true));
  window.addEventListener('offline', () => updateNetworkLabel(isSwReady, true));

  registerSW({
    immediate: true,
    onOfflineReady() {
      isSwReady = true;
      updateNetworkLabel(true, true);
    },
    onRegisteredSW() {
      isSwReady = true;
      updateNetworkLabel(true, false);
    },
  });
}

function setupTabs(tx: TransmitterController, rx: ReceiverController): void {
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('.tab-btn'));
  const panels = Array.from(document.querySelectorAll<HTMLElement>('.tab-panel'));

  const activate = (tab: string) => {
    if (tab !== 'tx') tx.pause();
    if (tab !== 'rx' && rx.getRxState() !== 'COMPLETED') rx.stopCamera('tab-hidden');

    buttons.forEach((btn) => {
      const isActive = btn.dataset.tab === tab;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
    });
    panels.forEach((panel) => {
      panel.classList.toggle('active', panel.id === `panel-${tab}`);
    });
  };

  buttons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab;
      if (tab) activate(tab);
    });
  });
}

function setupLanguageToggle(): void {
  appI18n.init();
  const langBtn = document.getElementById('langToggleBtn');
  if (!langBtn) return;

  langBtn.textContent = appI18n.currentLang.toUpperCase();
  langBtn.addEventListener('click', () => {
    const next = appI18n.currentLang === 'en' ? 'it' : 'en';
    appI18n.setLanguage(next);
    langBtn.textContent = next.toUpperCase();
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
  syncTopNavHeight();
  setupOfflineBadge();
  setupLanguageToggle();

  const tx = new TransmitterController();
  const rx = new ReceiverController();
  setupTabs(tx, rx);

  window.__AIRGAP_APP__ = { tx, rx };

  setupEngineStatusBanner(tx, rx);
}

bootstrap();
