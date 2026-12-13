import { registerSW } from 'virtual:pwa-register';
import { i18n } from './i18n.ts';
import { ReceiverController } from './receiver.ts';
import './styles.css';
import { TransmitterController } from './transmitter.ts';
import { ensureWasmReady } from './wasm-bridge.ts';

declare global {
  interface Window {
    __AIRGAP_APP__?: {
      tx: TransmitterController;
      rx: ReceiverController;
      i18n: typeof i18n;
    };
  }
}

function setupOfflineBadge(): void {
  const badge = document.getElementById('pwaOfflineBadge');
  const badgeText = document.getElementById('pwaOfflineBadgeText');
  if (!badge || !badgeText) return;

  let isSwReady = Boolean(navigator.serviceWorker?.controller);

  const updateNetworkLabel = () => {
    if (!navigator.onLine) {
      badgeText.textContent = i18n.t('offlineAirgapped');
      badge.dataset.state = 'offline';
    } else if (isSwReady) {
      badgeText.textContent = i18n.t('offlineAirgapped');
      badge.dataset.state = 'ready';
    } else {
      badgeText.textContent = i18n.t('offlineAirgapped');
      badge.dataset.state = 'ready';
    }
  };

  updateNetworkLabel();

  window.addEventListener('online', updateNetworkLabel);
  window.addEventListener('offline', updateNetworkLabel);
  i18n.onChange(updateNetworkLabel);

  registerSW({
    immediate: true,
    onOfflineReady() {
      isSwReady = true;
      updateNetworkLabel();
    },
    onRegisteredSW() {
      isSwReady = true;
      updateNetworkLabel();
    },
  });
}

function setupLanguageToggle(): void {
  const btn = document.getElementById('langToggleBtn') as HTMLButtonElement | null;
  if (!btn) return;

  const syncLabel = () => {
    btn.textContent = i18n.getLang().toUpperCase();
  };

  syncLabel();
  i18n.applyToDom();
  document.documentElement.lang = i18n.getLang();

  btn.addEventListener('click', () => {
    i18n.toggle();
    syncLabel();
  });
}

function setupTabs(tx: TransmitterController, rx: ReceiverController): void {
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('.tab-btn'));
  const panels = Array.from(document.querySelectorAll<HTMLElement>('.tab-panel'));

  const activate = (tab: string) => {
    if (tab !== 'tx') tx.pause();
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
  setupLanguageToggle();
  syncTopNavHeight();
  setupOfflineBadge();
  await ensureWasmReady();

  const tx = new TransmitterController();
  const rx = new ReceiverController();
  setupTabs(tx, rx);

  window.__AIRGAP_APP__ = { tx, rx, i18n };
}

void bootstrap();
