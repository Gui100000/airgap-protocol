import { registerSW } from 'virtual:pwa-register';
import { setupRovingTablist } from './a11y.ts';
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

  setupRovingTablist(buttons, panels, (tab) => {
    if (tab !== 'tx') tx.pause();
    if (tab !== 'rx') rx.stopCamera();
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
