import { registerSW } from 'virtual:pwa-register';
import { i18n, type Lang } from './i18n.ts';
import { logger, type LogEntry } from './logger.ts';
import { ReceiverController } from './receiver.ts';
import './styles.css';
import { TransmitterController } from './transmitter.ts';
import { UtilitiesController } from './utilities-ui.ts';
import { ensureWasmReady } from './wasm-bridge.ts';

declare global {
  interface Window {
    __AIRGAP_APP__?: {
      tx: TransmitterController;
      rx: ReceiverController;
      utilities: UtilitiesController;
      activateTab: (tab: string) => void;
    };
  }
}

function setupOfflineBadge(): void {
  const badge = document.getElementById('pwaOfflineBadge');
  if (!badge) return;

  let isSwReady = Boolean(navigator.serviceWorker?.controller);

  const updateNetworkLabel = () => {
    if (!navigator.onLine) {
      badge.textContent = i18n.t('offlineAirgapped');
      badge.dataset.state = 'offline';
    } else if (isSwReady) {
      badge.textContent = i18n.t('offlineReady');
      badge.dataset.state = 'ready';
    } else {
      badge.textContent = i18n.t('offlineLoading');
      badge.dataset.state = 'loading';
    }
  };

  updateNetworkLabel();
  window.addEventListener('online', updateNetworkLabel);
  window.addEventListener('offline', updateNetworkLabel);
  i18n.subscribe(updateNetworkLabel);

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

function setupLanguageAndSettings(): void {
  const langToggleBtn = document.getElementById('langToggleBtn') as HTMLButtonElement | null;
  const langSelect = document.getElementById('prefLanguageSelect') as HTMLSelectElement | null;
  const themeSelect = document.getElementById('prefThemeSelect') as HTMLSelectElement | null;

  const syncLangControls = (lang: Lang) => {
    if (langToggleBtn) {
      langToggleBtn.textContent = lang.toUpperCase();
    }
    if (langSelect) {
      langSelect.value = lang;
    }
  };

  syncLangControls(i18n.getLang());
  i18n.subscribe(syncLangControls);

  langToggleBtn?.addEventListener('click', () => {
    const next = i18n.toggleLanguage();
    logger.info('SYSTEM', `Interface language switched to ${next.toUpperCase()}.`);
  });

  langSelect?.addEventListener('change', () => {
    const lang = langSelect.value === 'it' ? 'it' : 'en';
    i18n.setLanguage(lang);
    logger.info('SYSTEM', `Interface language switched to ${lang.toUpperCase()}.`);
  });

  if (themeSelect) {
    try {
      const savedTheme = localStorage.getItem('airgap_theme');
      if (savedTheme && ['default', 'matrix', 'amber', 'crimson'].includes(savedTheme)) {
        document.body.dataset.theme = savedTheme;
        themeSelect.value = savedTheme;
      }
    } catch {
      // ignore storage errors
    }

    themeSelect.addEventListener('change', () => {
      const theme = themeSelect.value;
      document.body.dataset.theme = theme;
      try {
        localStorage.setItem('airgap_theme', theme);
      } catch {
        // ignore storage errors
      }
      logger.info('SYSTEM', `HUD theme set to ${theme}.`);
    });
  }
}

function setupLogsPanel(): void {
  const terminal = document.getElementById('logTerminal');
  const filterSelect = document.getElementById('logsFilterSelect') as HTMLSelectElement | null;
  const btnClear = document.getElementById('btnClearLogs');
  const btnExport = document.getElementById('btnExportLogs');

  if (!terminal) return;

  const appendRow = (entry: LogEntry) => {
    const filter = filterSelect?.value ?? 'ALL';
    if (filter !== 'ALL' && entry.level !== filter) return;

    const line = document.createElement('div');
    line.className = `log-line log-level-${entry.level.toLowerCase()}`;
    line.textContent = `[${entry.sessionTime}] [${entry.level}] [${entry.tag}] ${entry.message}`;
    terminal.appendChild(line);
    terminal.scrollTop = terminal.scrollHeight;
  };

  const renderAll = () => {
    terminal.replaceChildren();
    const entries = logger.getEntries(filterSelect?.value ?? 'ALL');
    entries.forEach(appendRow);
  };

  renderAll();
  logger.subscribe((event) => {
    if ('type' in event) {
      terminal.replaceChildren();
      return;
    }
    appendRow(event);
  });

  filterSelect?.addEventListener('change', renderAll);
  btnClear?.addEventListener('click', () => logger.clear());
  btnExport?.addEventListener('click', () => logger.downloadLogFile());
}

function setupTabs(tx: TransmitterController, rx: ReceiverController): (tab: string) => void {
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

  return activate;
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
  i18n.init();
  syncTopNavHeight();
  setupOfflineBadge();
  setupLanguageAndSettings();
  setupLogsPanel();
  logger.info('SYSTEM', 'AirGap Protocol PWA initialized.');

  await ensureWasmReady();
  logger.success('WASM', 'Rust/WASM RaptorQ core ready.');

  const tx = new TransmitterController();
  const rx = new ReceiverController();
  const activateTab = setupTabs(tx, rx);

  const utilities = new UtilitiesController(async (file: File) => {
    activateTab('tx');
    await tx.loadFile(file);
    const statusEl = document.getElementById('txStatusText');
    if (statusEl) {
      statusEl.textContent = i18n.t('handoffToTxNotice', { name: file.name });
    }
    logger.success('TX', `Direct handoff loaded "${file.name}" (${file.size} bytes) into Transmitter.`);
  });

  window.__AIRGAP_APP__ = { tx, rx, utilities, activateTab };
}

void bootstrap();
