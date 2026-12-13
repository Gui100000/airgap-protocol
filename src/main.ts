import { registerSW } from 'virtual:pwa-register';
import { I18nManager } from './i18n.ts';
import { ReceiverController } from './receiver.ts';
import './styles.css';
import { TransmitterController } from './transmitter.ts';
import { ensureWasmReady } from './wasm-bridge.ts';

declare global {
  interface Window {
    __AIRGAP_APP__?: {
      tx: TransmitterController;
      rx: ReceiverController;
      i18n: I18nManager;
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
    if (tab !== 'tx') {
      tx.closeFocusModal();
      tx.pause();
    }
    if (tab !== 'rx') rx.stopCamera('tab-hidden');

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

function setupLanguageToggle(i18n: I18nManager): void {
  i18n.applyToDom();
  const btn = document.getElementById('langToggleBtn');
  if (!btn) return;
  btn.addEventListener('click', () => {
    i18n.toggle();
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
  const i18n = new I18nManager();
  setupLanguageToggle(i18n);
  setupOfflineBadge();
  await ensureWasmReady();

  const tx = new TransmitterController({ i18n });
  const rx = new ReceiverController();
  setupTabs(tx, rx);

  window.__AIRGAP_APP__ = { tx, rx, i18n };
}

void bootstrap();
