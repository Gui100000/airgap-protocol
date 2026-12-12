/**
 * AirGap Protocol — Bilingual Translation Manager (EN / IT)
 * 100% offline, zero-HTML injection (textContent / placeholder / title only).
 */

export type Lang = 'en' | 'it';

const DICTIONARY: Record<Lang, Record<string, string>> = {
  en: {
    // Header & Navigation
    appTitle: 'AirGap Protocol',
    appSub: 'Rust/WASM RaptorQ · LZ4 · SHA-256',
    offlineLoading: 'CACHING ASSETS...',
    offlineReady: '100% OFFLINE READY',
    offlineAirgapped: '100% AIR-GAPPED (OFFLINE)',
    tabTxFull: 'Transmitter (TX)',
    tabRxFull: 'Receiver (RX)',
    tabToolsFull: 'Utility Suite',
    tabLogsFull: 'System Logs',
    tabSettingsFull: 'Settings & Info',
    tabTxShort: 'TX',
    tabRxShort: 'RX',
    tabToolsShort: 'Tools',
    tabLogsShort: 'Logs',
    tabSettingsShort: 'Settings',

    // Transmitter
    txTitle: 'High-Speed Optical Transmitter',
    txSubtitle: 'Encodes binary files or text into animated RaptorQ QR fountain code streams.',
    dropzoneTitle: 'Drag & Drop file(s) here, paste clipboard (Ctrl+V), or browse',
    dropzoneHint: 'Any file type · 100% client-side in Rust/WebAssembly',
    btnPasteClipboard: 'Paste Clipboard',
    btnTextSecretInput: 'Text / Secret Input',
    txTextPlaceholder: 'Paste or type text, keys, or seed phrase...',
    labelMaskSecret: 'Mask Secret',
    btnLoadTextToTx: 'LOAD TEXT TO TX',
    bytesUnit: 'bytes',
    metaFilename: 'Filename',
    metaMime: 'MIME Type',
    metaOriginalSize: 'Original Size',
    metaWirePayload: 'Wire Payload',
    metaFountainBlocks: 'Fountain Blocks',
    metaSha256: 'SHA-256',
    txFpsLabel: 'Frame Rate (QR / sec)',
    txDensityLabel: 'Block Density',
    txEccLabel: 'Error Correction (ECC)',
    btnStartStream: 'START QR STREAM',
    btnPauseStream: 'PAUSE STREAM',
    btnResumeStream: 'RESUME STREAM',
    btnStepPrev: 'STEP -1',
    btnStepNext: 'STEP +1',
    btnReset: 'RESET',
    txStatusIdle: 'Select a file, paste clipboard, or enter text to initialize the Rust/WASM RaptorQ encoder.',
    txStatusEncoding: 'Packaging payload & initializing RaptorQ WASM encoder...',
    txStatusReady: 'Ready to stream {packets} source blocks + unlimited RaptorQ repair packets.',
    txStatusStreaming: 'Streaming RaptorQ fountain codes at {fps} FPS. Receiver can join at any frame.',
    txStatusPaused: 'Paused at frame #{frame}.',
    clipboardLoadedNotice: 'Clipboard text loaded ({bytes} bytes) and ready to stream.',
    clipboardEmptyNotice: 'Clipboard is empty or contains no text.',
    clipboardDeniedFallback: 'Clipboard permission unavailable. Paste or type directly into the text input below.',
    textLoadedNotice: 'Text payload loaded ({bytes} bytes) and ready to stream.',
    textEmptyNotice: 'Enter or paste text before loading to the Transmitter.',
    txLockedNotice: 'Stop or reset the active stream before loading a new text payload.',
    statCurrentFrame: 'Current Frame',
    statStreamPhase: 'Stream Phase',
    statThroughput: 'Est. Throughput',
    statQrDim: 'QR Matrix / Wire',

    // Receiver
    rxTitle: 'Optical Receiver (RX)',
    rxSubtitle: 'Scans animated QR frames in a dedicated Web Worker. Join at any point — dropped frames never require restarting.',
    rxBackendLabel: 'QR Decoder Backend',
    rxBtnStartCam: 'START CAMERA SCANNER',
    rxBtnStopCam: 'STOP CAMERA',
    rxBtnTorch: 'TORCH',
    rxBtnReset: 'RESET SESSION',
    rxSnapshotLabel: 'Decode QR Snapshot Image(s)',
    rxStatusWaiting: 'Awaiting AirGap QR frames...',
    rxTelemetryTitle: 'Reconstruction Telemetry',
    rxTelemetrySub: 'Real-time RaptorQ fountain decoding & SHA-256 verification.',
    rxActiveDecoder: 'Active Decoder:',
    rxProgressTitle: 'Reconstruction Progress',
    rxStatScanRate: 'Scan Rate',
    rxStatUnique: 'Unique Packets',
    rxStatDuplicates: 'Duplicates Ignored',
    rxStatSession: 'Session ID',
    rxCompletionHeader: 'SHA-256 VERIFIED — BIT-EXACT RECONSTRUCTION',
    rxBtnDownload: 'DOWNLOAD RECONSTRUCTED FILE',

    // Utility Suite
    toolsTitle: 'Air-Gapped Utility Suite',
    toolsSubtitle: 'Offline tools for file splitting, merging, and image optimization with one-tap Transmitter handoff.',
    splitterTitle: 'Smart File Splitter',
    splitterDesc: 'Divide large files into segments (.part1, .part2) by exact size or into N equal parts.',
    splitModeLabel: 'Split Mode',
    splitBySize: 'By Part Size (KB / MB)',
    splitByCount: 'By Number of Parts (1 - 100)',
    splitUnitLabel: 'Part Unit',
    splitSizeLabel: 'Part Size (1 - 1024)',
    splitCountLabel: 'Number of Equal Parts (1 - 100)',
    btnBrowseFile: 'Select File',
    btnBrowseParts: 'Select Part Files',
    noFileSelected: 'No file selected',
    btnSplit: 'SPLIT FILE',
    downloadAllPartsZip: 'DOWNLOAD ALL PARTS (.ZIP)',
    downloadSingleParts: 'Individual Parts:',
    btnSendToTx: 'Send to TX',
    handoffToTxNotice: 'Loaded "{name}" into Transmitter from Utility Suite.',
    errorSplitRange: 'Invalid value: enter a number between 1 and 1024.',
    errorSplitMaxParts: 'Limit exceeded: {count} parts exceeds the 100-part maximum. Increase part size.',
    errorSplitCountRange: 'Invalid count: enter an integer between 1 and 100.',
    mergerTitle: 'File Part Merger',
    mergerDesc: 'Recombine multi-part slice files (.part1, .part2) into the original unified file (up to 100 parts).',
    btnMerge: 'MERGE PARTS',
    errorMergerMax100: 'Limit exceeded: maximum 100 parts can be merged at once.',
    errorMergerNoParts: 'Note: Some files lacked .part1/.part2 numbering and were sorted alphabetically.',
    imageOptTitle: 'Image Size Optimizer',
    imageOptDesc: 'Re-encode high-res images to compressed WebP/JPEG locally to maximize QR transfer speed.',
    optQualityLabel: 'Target Quality (10 - 100%)',
    optFormatLabel: 'Target Format',
    btnOptimizeImage: 'OPTIMIZE IMAGE',
    errorQualityRange: 'Invalid quality: enter an integer between 10 and 100.',
    optOriginal: 'Original:',
    optOptimized: 'Optimized:',
    saveOptimizedImage: 'SAVE OPTIMIZED IMAGE',
    saveAssembledFile: 'SAVE ASSEMBLED FILE',

    // Logs
    logsTitle: 'System Event & Security Logs',
    logsSubtitle: 'Session-relative in-memory logs (T+00:00.0). Entered text & secrets are never recorded.',
    logsFilterLabel: 'Filter Level',
    logsAll: 'All Events',
    logsInfo: 'Info',
    logsSuccess: 'Success',
    logsWarn: 'Warnings',
    logsError: 'Errors',
    btnClearLogs: 'CLEAR LOGS',
    btnExportLogs: 'EXPORT .LOG',

    // Settings
    settingsTitle: 'Configuration & Privacy',
    settingsSubtitle: 'Zero external network connectivity. 100% client-side Rust/WASM PWA.',
    prefLanguage: 'Interface Language',
    prefTheme: 'HUD Visual Theme',
    themeDefault: 'Cyber Cyan (Default)',
    themeMatrix: 'Matrix Emerald',
    themeAmber: 'Amber Terminal',
    themeCrimson: 'Crimson Protocol',
    privacyNote: '100% client-side execution. No telemetry, no external CDN, no cloud sync. Text and secrets are kept strictly in ephemeral RAM and never written to storage or logs.',
    footerText: 'AirGap Protocol · Zero External Network Requests · 100% Client-Side Rust/WASM PWA',
  },
  it: {
    // Header & Navigation
    appTitle: 'AirGap Protocol',
    appSub: 'Rust/WASM RaptorQ · LZ4 · SHA-256',
    offlineLoading: 'CACHE RISORSE...',
    offlineReady: '100% PRONTO OFFLINE',
    offlineAirgapped: '100% ISOLATO (OFFLINE)',
    tabTxFull: 'Trasmettitore (TX)',
    tabRxFull: 'Ricevitore (RX)',
    tabToolsFull: 'Suite Strumenti',
    tabLogsFull: 'Log di Sistema',
    tabSettingsFull: 'Impostazioni & Info',
    tabTxShort: 'TX',
    tabRxShort: 'RX',
    tabToolsShort: 'Strumenti',
    tabLogsShort: 'Log',
    tabSettingsShort: 'Opzioni',

    // Transmitter
    txTitle: 'Trasmettitore Ottico ad Alta Velocità',
    txSubtitle: 'Codifica file binari o testo in stream QR animati a codici a fontana RaptorQ.',
    dropzoneTitle: 'Trascina qui i file, incolla da appunti (Ctrl+V) o sfoglia',
    dropzoneHint: 'Qualsiasi file · 100% client-side in Rust/WebAssembly',
    btnPasteClipboard: 'Incolla Appunti',
    btnTextSecretInput: 'Testo / Segreto',
    txTextPlaceholder: 'Incolla o digita testo, chiavi o seed phrase...',
    labelMaskSecret: 'Oscura Segreto',
    btnLoadTextToTx: 'CARICA TESTO IN TX',
    bytesUnit: 'byte',
    metaFilename: 'Nome File',
    metaMime: 'Tipo MIME',
    metaOriginalSize: 'Dimensione Originale',
    metaWirePayload: 'Payload Compresso',
    metaFountainBlocks: 'Blocchi Fontana',
    metaSha256: 'SHA-256',
    txFpsLabel: 'Frequenza Frame (QR / sec)',
    txDensityLabel: 'Densità Blocco',
    txEccLabel: 'Correzione Errore (ECC)',
    btnStartStream: 'AVVIA STREAM QR',
    btnPauseStream: 'PAUSA STREAM',
    btnResumeStream: 'RIPRENDI STREAM',
    btnStepPrev: 'PASSO -1',
    btnStepNext: 'PASSO +1',
    btnReset: 'REIMPOSTA',
    txStatusIdle: 'Seleziona un file, incolla dagli appunti o inserisci testo per avviare l\'encoder RaptorQ.',
    txStatusEncoding: 'Preparazione payload e inizializzazione encoder WASM RaptorQ...',
    txStatusReady: 'Pronto per trasmettere {packets} blocchi sorgente + pacchetti di riparazione RaptorQ illimitati.',
    txStatusStreaming: 'Trasmissione codici a fontana RaptorQ a {fps} FPS. Il ricevitore può unirsi in qualsiasi momento.',
    txStatusPaused: 'In pausa al frame #{frame}.',
    clipboardLoadedNotice: 'Testo dagli appunti caricato ({bytes} byte) e pronto per la trasmissione.',
    clipboardEmptyNotice: 'Gli appunti sono vuoti o non contengono testo.',
    clipboardDeniedFallback: 'Permesso appunti non disponibile. Incolla o digita direttamente nel campo testo qui sotto.',
    textLoadedNotice: 'Testo caricato ({bytes} byte) e pronto per la trasmissione.',
    textEmptyNotice: 'Inserisci o incolla del testo prima di caricarlo nel Trasmettitore.',
    txLockedNotice: 'Interrompi o reimposta lo stream attivo prima di caricare un nuovo testo.',
    statCurrentFrame: 'Frame Corrente',
    statStreamPhase: 'Fase Stream',
    statThroughput: 'Velocità Stimata',
    statQrDim: 'Matrice QR / Wire',

    // Receiver
    rxTitle: 'Ricevitore Ottico (RX)',
    rxSubtitle: 'Scansiona frame QR animati in un Web Worker dedicato. Nessun riavvio richiesto in caso di frame persi.',
    rxBackendLabel: 'Decoder QR',
    rxBtnStartCam: 'AVVIA FOTOCAMERA',
    rxBtnStopCam: 'FERMA FOTOCAMERA',
    rxBtnTorch: 'TORCIA',
    rxBtnReset: 'AZZERA SESSIONE',
    rxSnapshotLabel: 'Decodifica Immagine/i QR',
    rxStatusWaiting: 'In attesa di frame QR AirGap...',
    rxTelemetryTitle: 'Telemetria Ricostruzione',
    rxTelemetrySub: 'Decodifica RaptorQ in tempo reale e verifica SHA-256.',
    rxActiveDecoder: 'Decoder Attivo:',
    rxProgressTitle: 'Progresso Ricostruzione',
    rxStatScanRate: 'Velocità Scansione',
    rxStatUnique: 'Pacchetti Unici',
    rxStatDuplicates: 'Duplicati Ignorati',
    rxStatSession: 'ID Sessione',
    rxCompletionHeader: 'SHA-256 VERIFICATO — RICOSTRUZIONE BIT-EXACT',
    rxBtnDownload: 'SCARICA FILE RICOSTRUITO',

    // Utility Suite
    toolsTitle: 'Suite Utility Offline',
    toolsSubtitle: 'Strumenti locali per dividere file, unire parti e ottimizzare immagini con invio diretto al Trasmettitore.',
    splitterTitle: 'Divisione File Intelligente',
    splitterDesc: 'Dividi file voluminosi in segmenti (.part1, .part2) per dimensione fissa o in N parti uguali.',
    splitModeLabel: 'Modalità di Divisione',
    splitBySize: 'Per Dimensione Parte (KB / MB)',
    splitByCount: 'Per Numero di Parti Uguali (1 - 100)',
    splitUnitLabel: 'Unità Misura',
    splitSizeLabel: 'Dimensione Parte (1 - 1024)',
    splitCountLabel: 'Numero di Parti Uguali (1 - 100)',
    btnBrowseFile: 'Seleziona File',
    btnBrowseParts: 'Seleziona Parti',
    noFileSelected: 'Nessun file selezionato',
    btnSplit: 'DIVIDI FILE',
    downloadAllPartsZip: 'SCARICA TUTTE LE PARTI (.ZIP)',
    downloadSingleParts: 'Singole Parti:',
    btnSendToTx: 'Invia a TX',
    handoffToTxNotice: '"{name}" caricato nel Trasmettitore dalla Suite Strumenti.',
    errorSplitRange: 'Valore non valido: inserisci un numero tra 1 e 1024.',
    errorSplitMaxParts: 'Limite superato: {count} parti superano il massimo di 100. Aumenta la dimensione.',
    errorSplitCountRange: 'Conteggio non valido: inserisci un intero tra 1 e 100.',
    mergerTitle: 'Unione Parti di File',
    mergerDesc: 'Ricomponi file divisi in parti (.part1, .part2) nel file originale (fino a 100 parti).',
    btnMerge: 'UNISCI PARTI',
    errorMergerMax100: 'Limite superato: è possibile unire al massimo 100 parti alla volta.',
    errorMergerNoParts: 'Nota: alcuni file non avevano numerazione .part1/.part2 e sono stati ordinati alfabeticamente.',
    imageOptTitle: 'Ottimizzatore Dimensioni Immagini',
    imageOptDesc: 'Ricodifica immagini ad alta risoluzione in WebP/JPEG localmente per velocizzare il trasferimento QR.',
    optQualityLabel: 'Qualità Target (10 - 100%)',
    optFormatLabel: 'Formato Target',
    btnOptimizeImage: 'OTTIMIZZA IMMAGINE',
    errorQualityRange: 'Qualità non valida: inserisci un intero tra 10 e 100.',
    optOriginal: 'Originale:',
    optOptimized: 'Ottimizzata:',
    saveOptimizedImage: 'SALVA IMMAGINE OTTIMIZZATA',
    saveAssembledFile: 'SALVA FILE UNITO',

    // Logs
    logsTitle: 'Log di Sistema ed Eventi',
    logsSubtitle: 'Log in memoria con timestamp relativi alla sessione (T+00:00.0). Testi e segreti non vengono mai registrati.',
    logsFilterLabel: 'Filtra Livello',
    logsAll: 'Tutti gli Eventi',
    logsInfo: 'Info',
    logsSuccess: 'Successi',
    logsWarn: 'Avvisi',
    logsError: 'Errori',
    btnClearLogs: 'CANCELLA LOG',
    btnExportLogs: 'ESPORTA .LOG',

    // Settings
    settingsTitle: 'Configurazione & Privacy',
    settingsSubtitle: 'Zero connessioni di rete esterne. PWA 100% client-side in Rust/WASM.',
    prefLanguage: 'Lingua Interfaccia',
    prefTheme: 'Tema Visivo HUD',
    themeDefault: 'Cyber Ciano (Predefinito)',
    themeMatrix: 'Matrix Smeraldo',
    themeAmber: 'Terminale Ambra',
    themeCrimson: 'Crimson Protocol',
    privacyNote: 'Esecuzione 100% client-side. Nessuna telemetria, nessun CDN esterno, nessuna sincronizzazione cloud. Testi e segreti rimangono solo in RAM effimera e non vengono mai salvati su disco o nei log.',
    footerText: 'AirGap Protocol · Zero Richieste di Rete Esterne · PWA 100% Client-Side Rust/WASM',
  },
};

type LangListener = (lang: Lang) => void;

class I18nManager {
  private currentLang: Lang = 'en';
  private listeners = new Set<LangListener>();

  init(): void {
    try {
      const stored = localStorage.getItem('airgap_lang');
      if (stored === 'en' || stored === 'it') {
        this.currentLang = stored;
      }
    } catch {
      this.currentLang = 'en';
    }
    this.applyTranslations();
  }

  getLang(): Lang {
    return this.currentLang;
  }

  setLanguage(lang: Lang): void {
    this.currentLang = lang;
    try {
      localStorage.setItem('airgap_lang', lang);
    } catch {
      // ignore storage restrictions
    }
    this.applyTranslations();
    this.listeners.forEach((fn) => {
      try {
        fn(this.currentLang);
      } catch {
        // ignore listener errors
      }
    });
  }

  toggleLanguage(): Lang {
    const next: Lang = this.currentLang === 'en' ? 'it' : 'en';
    this.setLanguage(next);
    return next;
  }

  t(key: string, params: Record<string, string | number> = {}): string {
    const dict = DICTIONARY[this.currentLang] || DICTIONARY.en;
    let text = dict[key] ?? DICTIONARY.en[key] ?? key;
    for (const [k, v] of Object.entries(params)) {
      text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
    }
    return text;
  }

  applyTranslations(root: ParentNode = document): void {
    root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
      const key = el.getAttribute('data-i18n');
      if (!key) return;
      if (el instanceof HTMLInputElement && (el.type === 'button' || el.type === 'submit')) {
        el.value = this.t(key);
      } else {
        el.textContent = this.t(key);
      }
    });

    root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[data-i18n-placeholder]').forEach((el) => {
      const key = el.getAttribute('data-i18n-placeholder');
      if (key) {
        el.placeholder = this.t(key);
      }
    });

    root.querySelectorAll<HTMLElement>('[data-i18n-title]').forEach((el) => {
      const key = el.getAttribute('data-i18n-title');
      if (key) {
        el.title = this.t(key);
      }
    });

    document.documentElement.lang = this.currentLang;
  }

  subscribe(listener: LangListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

export const i18n = new I18nManager();
