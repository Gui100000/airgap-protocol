import { registerSW } from 'virtual:pwa-register';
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
    applyBadge('insecure', 'HTTPS REQUIRED', INSECURE_GUIDANCE, true);
    return;
  }

  if (!('serviceWorker' in navigator)) {
    applyBadge('error', 'OFFLINE CACHE FAILED', SW_UNSUPPORTED_GUIDANCE, false);
    return;
  }

  let isSwReady = Boolean(navigator.serviceWorker.controller);
  let swFailed = false;

  const updateNetworkLabel = () => {
    if (!navigator.onLine) {
      applyBadge('offline', 'AIR-GAPPED (OFFLINE)');
    } else if (swFailed) {
      applyBadge('error', 'OFFLINE CACHE FAILED', SW_ERROR_GUIDANCE);
    } else if (isSwReady) {
      applyBadge('ready', '100% OFFLINE READY');
    } else {
      applyBadge('loading', 'CACHING ASSETS...');
    }
  };

  updateNetworkLabel();

  window.addEventListener('online', updateNetworkLabel);
  window.addEventListener('offline', updateNetworkLabel);

  try {
    registerSW({
      immediate: true,
      onOfflineReady() {
        isSwReady = true;
        swFailed = false;
        updateNetworkLabel();
      },
      onRegisterError(error) {
        console.error('[AirGap] Service Worker registration failed:', error);
        swFailed = true;
        updateNetworkLabel();
      },
    });
  } catch (error) {
    console.error('[AirGap] Service Worker registration failed:', error);
    swFailed = true;
    updateNetworkLabel();
  }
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
