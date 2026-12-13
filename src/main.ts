import { registerSW } from 'virtual:pwa-register';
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

  const updateNetworkLabel = (swReady: boolean) => {
    if (!navigator.onLine) {
      badge.textContent = 'AIR-GAPPED (OFFLINE)';
      badge.dataset.state = 'offline';
    } else if (swReady) {
      badge.textContent = '100% OFFLINE READY';
      badge.dataset.state = 'ready';
    } else {
      badge.textContent = 'CACHING ASSETS...';
      badge.dataset.state = 'loading';
    }
  };

  let isSwReady = Boolean(navigator.serviceWorker?.controller);
  updateNetworkLabel(isSwReady);

  window.addEventListener('online', () => updateNetworkLabel(isSwReady));
  window.addEventListener('offline', () => updateNetworkLabel(isSwReady));

  registerSW({
    immediate: true,
    onOfflineReady() {
      isSwReady = true;
      updateNetworkLabel(true);
    },
    onRegisteredSW() {
      isSwReady = true;
      updateNetworkLabel(true);
    },
  });
}

function setupTabs(tx: TransmitterController, rx: ReceiverController): void {
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('.tab-btn'));
  const panels = Array.from(document.querySelectorAll<HTMLElement>('.tab-panel'));

  const activate = (tab: string) => {
    if (tab !== 'tx') tx.pause();
    if (
      tab !== 'rx' &&
      rx.getRxState() !== 'COMPLETED_VERIFIED' &&
      rx.getRxState() !== 'COMPLETED_MISMATCH'
    ) {
      rx.stopCamera('tab-hidden');
    }

    buttons.forEach((btn) => {
      const isActive = btn.dataset.tab === tab;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
    });
    panels.forEach((panel) => {
      panel.classList.toggle('active', panel.id === `panel-${tab}`);
    });
    if (tab === 'rx') {
      rx.renderConstellation();
    }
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

async function bootstrap(): Promise<void> {
  syncTopNavHeight();
  setupOfflineBadge();
  setupLanguageToggle();
  await ensureWasmReady();

  const tx = new TransmitterController();
  const rx = new ReceiverController();
  setupTabs(tx, rx);

  window.__AIRGAP_APP__ = { tx, rx };
}

void bootstrap();
