export type Lang = 'en' | 'it';

export interface TranslationStrings {
  langButtonLabel: string;
  tabTransmitter: string;
  tabReceiver: string;
  txTitle: string;
  txSubtitle: string;
  txDropzoneTitle: string;
  txDropzoneHint: string;
  txFpsLabel: string;
  txChunkLabel: string;
  txEccLabel: string;
  btnStartStream: string;
  btnPauseFreeze: string;
  btnResumeStream: string;
  btnStepPrev: string;
  btnStepNext: string;
  btnReset: string;
  btnMaximizeQr: string;
  qrFocusTitle: string;
  btnCloseModal: string;
  etaLabel: string;
  statFrameLabel: string;
  statPhaseLabel: string;
  statRateLabel: string;
  statEtaLabel: string;
  statQrDimLabel: string;
  statusIdle: string;
  statusPackaging: string;
  statusReady: string;
  statusStreaming: string;
  statusPaused: string;
  badgeStreaming: string;
  badgePaused: string;
  badgeReady: string;
  badgeIdle: string;
  settingsLockedToast: string;
  placeholderTitle: string;
  placeholderSubtitle: string;
}

const DICTIONARY: Record<Lang, TranslationStrings> = {
  en: {
    langButtonLabel: 'EN',
    tabTransmitter: 'Transmitter (TX)',
    tabReceiver: 'Receiver (RX)',
    txTitle: 'Optical Transmitter (TX)',
    txSubtitle:
      'Packages any file with metadata + SHA-256, compresses with LZ4, and emits an endless RaptorQ fountain QR stream.',
    txDropzoneTitle: 'Drop any file here, click to browse, or paste (Ctrl+V)',
    txDropzoneHint: 'Any file type · 100% client-side in Rust/WebAssembly',
    txFpsLabel: 'Frame Rate (QR / sec)',
    txChunkLabel: 'Block Density',
    txEccLabel: 'Error Correction (ECC)',
    btnStartStream: 'START QR STREAM',
    btnPauseFreeze: 'PAUSE / FREEZE',
    btnResumeStream: 'RESUME STREAM',
    btnStepPrev: 'STEP -1',
    btnStepNext: 'STEP +1',
    btnReset: 'RESET',
    btnMaximizeQr: 'Maximize QR',
    qrFocusTitle: 'Optical QR Focus Mode',
    btnCloseModal: 'Close',
    etaLabel: 'Estimated Duration:',
    statFrameLabel: 'Current Frame',
    statPhaseLabel: 'Stream Phase',
    statRateLabel: 'Est. Throughput',
    statEtaLabel: 'Estimated Duration',
    statQrDimLabel: 'QR Matrix / Wire',
    statusIdle: 'Select or drop any file to initialize the Rust/WASM RaptorQ fountain encoder.',
    statusPackaging: 'Packaging file & initializing RaptorQ WASM encoder...',
    statusReady: 'Ready to stream {k} source blocks + unlimited RaptorQ repair packets.',
    statusStreaming: 'Streaming RaptorQ fountain codes at {fps} FPS. Receiver can join at any frame.',
    statusPaused: 'Paused at frame #{index}. Frame rate remains live-adjustable.',
    badgeStreaming: 'STREAMING',
    badgePaused: 'PAUSED',
    badgeReady: 'READY',
    badgeIdle: 'IDLE',
    settingsLockedToast:
      'Encoding settings (Block Density & ECC) are locked during active streaming to protect fountain block integrity. Frame rate (FPS) remains live-adjustable.',
    placeholderTitle: 'AIRGAP OPTICAL VIEWPORT',
    placeholderSubtitle: 'Select a file to emit RaptorQ QR stream',
  },
  it: {
    langButtonLabel: 'IT',
    tabTransmitter: 'Trasmettitore (TX)',
    tabReceiver: 'Ricevitore (RX)',
    txTitle: 'Trasmettitore Ottico (TX)',
    txSubtitle:
      'Impacchetta qualsiasi file con metadati + SHA-256, comprime con LZ4 ed emette uno stream QR a fontana RaptorQ continuo.',
    txDropzoneTitle: 'Trascina qui un file, clicca per sfogliare o incolla (Ctrl+V)',
    txDropzoneHint: 'Qualsiasi tipo di file · 100% client-side in Rust/WebAssembly',
    txFpsLabel: 'Frequenza Frame (QR / sec)',
    txChunkLabel: 'Densità Blocco',
    txEccLabel: 'Correzione Errore (ECC)',
    btnStartStream: 'AVVIA STREAM QR',
    btnPauseFreeze: 'PAUSA / FERMA FRAME',
    btnResumeStream: 'RIPRENDI STREAM',
    btnStepPrev: 'PASSO -1',
    btnStepNext: 'PASSO +1',
    btnReset: 'REIMPOSTA',
    btnMaximizeQr: 'Espandi QR',
    qrFocusTitle: 'Modalità Focus QR Ottico',
    btnCloseModal: 'Chiudi',
    etaLabel: 'Durata Stimata:',
    statFrameLabel: 'Frame Corrente',
    statPhaseLabel: 'Fase Stream',
    statRateLabel: 'Velocità Stimata',
    statEtaLabel: 'Durata Stimata',
    statQrDimLabel: 'Matrice QR / Wire',
    statusIdle: 'Seleziona o trascina un file per inizializzare l’encoder RaptorQ Rust/WASM.',
    statusPackaging: 'Impacchettamento file e inizializzazione encoder RaptorQ WASM...',
    statusReady: 'Pronto a trasmettere {k} blocchi sorgente + pacchetti di riparazione RaptorQ illimitati.',
    statusStreaming: 'Streaming codici a fontana RaptorQ a {fps} FPS. Il ricevitore può unirsi in qualsiasi momento.',
    statusPaused: 'In pausa al frame #{index}. La frequenza (FPS) resta regolabile live.',
    badgeStreaming: 'STREAMING',
    badgePaused: 'IN PAUSA',
    badgeReady: 'PRONTO',
    badgeIdle: 'IN ATTESA',
    settingsLockedToast:
      'Le impostazioni di codifica (Densità Blocco ed ECC) sono bloccate durante lo streaming attivo per proteggere i blocchi a fontana. La frequenza (FPS) resta regolabile live.',
    placeholderTitle: 'VIEWPORT OTTICO AIRGAP',
    placeholderSubtitle: 'Seleziona un file per emettere lo stream QR RaptorQ',
  },
};

export type TranslationKey = keyof TranslationStrings;

export class I18nManager {
  private lang: Lang = 'en';
  private listeners = new Set<(lang: Lang) => void>();

  constructor() {
    try {
      const saved = window.localStorage?.getItem('airgap_lang');
      if (saved === 'en' || saved === 'it') {
        this.lang = saved;
      }
    } catch {
      // Ignore storage errors in restricted contexts
    }
  }

  getLang(): Lang {
    return this.lang;
  }

  t(key: TranslationKey, params?: Record<string, string | number>): string {
    let text = DICTIONARY[this.lang][key];
    if (params) {
      for (const [paramKey, value] of Object.entries(params)) {
        text = text.replace(`{${paramKey}}`, String(value));
      }
    }
    return text;
  }

  toggle(): Lang {
    return this.setLang(this.lang === 'en' ? 'it' : 'en');
  }

  setLang(next: Lang): Lang {
    this.lang = next;
    document.documentElement.lang = next;
    try {
      window.localStorage?.setItem('airgap_lang', next);
    } catch {
      // Ignore storage errors
    }
    this.applyToDom();
    this.listeners.forEach((fn) => fn(this.lang));
    return this.lang;
  }

  onChange(listener: (lang: Lang) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  applyToDom(): void {
    const nodes = document.querySelectorAll<HTMLElement>('[data-i18n]');
    nodes.forEach((node) => {
      const key = node.dataset.i18n as TranslationKey | undefined;
      if (key && key in DICTIONARY[this.lang]) {
        node.textContent = this.t(key);
      }
    });

    const toggleBtn = document.getElementById('langToggleBtn');
    if (toggleBtn) {
      toggleBtn.textContent = this.t('langButtonLabel');
      toggleBtn.setAttribute(
        'aria-label',
        this.lang === 'en' ? 'Switch language to Italian' : 'Passa la lingua a Inglese',
      );
    }
  }
}
