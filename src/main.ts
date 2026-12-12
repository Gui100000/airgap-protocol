import { registerSW } from 'virtual:pwa-register';
import { announcePolite } from './a11y.ts';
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
    if (tab !== 'rx') rx.stopCamera();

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

async function bootstrap(): Promise<void> {
  setupOfflineBadge();
  await ensureWasmReady();

  const tx = new TransmitterController();
  const rx = new ReceiverController();
  setupTabs(tx, rx);

  window.__AIRGAP_APP__ = { tx, rx };
}

void bootstrap();
