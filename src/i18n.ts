export type Lang = 'en' | 'it';

const DICTIONARY: Record<Lang, Record<string, string>> = {
  en: {
    // Header & Navigation
    langButtonLabel: 'EN',
    appTitle: 'AirGap Protocol',
    appSub: 'Rust/WASM RaptorQ · LZ4 · SHA-256',
    offlineLoading: 'CACHING ASSETS...',
    offlineReady: '100% OFFLINE READY',
    offlineAirgapped: 'AIR-GAPPED (OFFLINE)',
    tabTx: 'Transmitter (TX)',
    tabRx: 'Receiver (RX)',
    tabTransmitter: 'Transmitter (TX)',
    tabReceiver: 'Receiver (RX)',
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
    dropzoneTitle: 'Drop file(s) here, click to browse, or paste (Ctrl+V)',
    dropzoneHint: 'Single or multiple files (auto-packed as .zip) · up to 30 MB recommended, max 100 MB · 100% client-side in Rust/WebAssembly',
    txDropzoneTitle: 'Drop file(s) here, click to browse, or paste (Ctrl+V)',
    txDropzoneHint:
      'Single or multiple files (auto-packed as .zip) · up to 30 MB recommended, max 100 MB · 100% client-side in Rust/WebAssembly',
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
    txFpsLabel: 'Frame Rate (FPS)',
    txChunkLabel: 'Block Density',
    btnPauseFreeze: 'PAUSE / FREEZE',
    btnMaximizeQr: 'Maximize QR',
    qrFocusTitle: 'Optical QR Focus Mode',
    btnCloseModal: 'Close',
    etaLabel: 'Estimated Duration:',
    statFrameLabel: 'Current Frame',
    statPhaseLabel: 'Stream Phase',
    statRateLabel: 'Est. Throughput',
    statEtaLabel: 'Estimated Duration',
    statQrDimLabel: 'QR Matrix / Wire',
    statusIdle: 'Select a file, paste clipboard, or enter text to initialize the Rust/WASM RaptorQ encoder.',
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
    txHighFpsWarning: 'Warning: >25 FPS is not recommended on smartphones with slower cameras.',
    warnOver30Mb: 'Notice: Files over 30 MB may take several minutes to transfer optically. Consider splitting.',
    errorOver100Mb: 'Error: Total file size ({size}) exceeds 100 MB limit. Drop a smaller file to continue.',
    toastUploadSkipped: 'Upload skipped: {size} exceeds the 100 MB limit. Previous selection preserved.',
    txDensityLabel: 'Block Density',
    txEccLabel: 'Error Correction (ECC)',
    btnStartStream: 'START QR STREAM',
    btnPauseStream: 'PAUSE STREAM',
    btnResumeStream: 'RESUME STREAM',
    btnStepPrev: 'STEP -1',
    btnStepNext: 'STEP +1',
    btnReset: 'RESET',
    txStatusIdle: 'Select a file, paste clipboard, or enter text to initialize the Rust/WASM RaptorQ encoder.',
    txStatusEncoding: 'Packaging file & initializing RaptorQ WASM encoder...',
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
    errorCameraPermission: 'Camera access was denied or not available. Use snapshot upload or grant camera permissions.',
    errorCameraHttpsGuidance: 'Camera unavailable or permission denied. Ensure this page is served over HTTPS (or localhost) and camera access is allowed, or upload a QR snapshot image instead.',
    btnUseSnapshotFallback: 'Upload QR Snapshot Instead',
    torchNotAvailable: 'Torch/Flash not supported on this device or front camera.',
    rxTitle: 'Optical Receiver (RX)',
    rxSubtitle:
      'Scans animated QR frames in a dedicated Web Worker. Join at any point — dropped frames never require restarting.',
    rxBackendLabel: 'QR Decoder Backend',
    rxStartCam: 'START CAMERA SCANNER',
    rxStopCam: 'STOP CAMERA',
    rxTorch: 'TORCH / FLASH',
    rxTorchOn: 'TORCH: ON',
    rxResetBtn: 'RESET / NEW TRANSFER',
    rxNewTransferBtn: 'NEW TRANSFER',
    rxDownloadBtn: 'SAVE RECONSTRUCTED FILE',
    rxUploadSnapshot: 'Upload QR Snapshot / Image',
    rxSnapshotHint: 'Select one or more QR photos to decode without a camera',
    rxCameraAutoStopped: 'Camera auto-stopped at 100%',
    rxTelemetryTitle: 'Reconstruction Telemetry',
    rxTelemetrySubtitle: 'Real-time RaptorQ fountain decoding & SHA-256 verification.',
    rxActiveDecoder: 'Active Decoder:',
    rxProgressHeading: 'Reconstruction Progress',
    rxStatScanRate: 'Scan Rate',
    rxStatUnique: 'Unique Packets',
    rxStatDuplicates: 'Duplicates Ignored',
    rxStatSession: 'Session ID',
    rxConstellationTitle: 'Fountain Block Constellation (GF(2) Matrix)',
    legendSystematic: 'Systematic (Raw)',
    legendFountain: 'Fountain (Repaired)',
    legendMissing: 'Pending / Missing',
    rxCompletionHeader: '100% RECONSTRUCTION COMPLETE! SHA-256 VERIFIED',
    rxStatusWaiting: 'Awaiting AirGap QR frames...',
    rxStatusReset: 'Session cleared. Awaiting AirGap QR frames...',
    rxStatusComplete: 'File reconstructed bit-for-bit and SHA-256 integrity verified!',
    rxSnapshotBatchSummary: 'Scanned {total} images: {decoded} QR decoded, {failed} unreadable',
    rxSnapshotBatchZero: 'Warning: Scanned {total} image(s) — 0 valid AirGap QR codes detected.',
    rxExtractedFilesHeading: 'Extracted Files ({count})',
    btnSaveFile: 'SAVE',
    btnSaveAllZip: 'SAVE ALL (.ZIP)',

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
    langButtonLabel: 'IT',
    appTitle: 'AirGap Protocol',
    appSub: 'Rust/WASM RaptorQ · LZ4 · SHA-256',
    offlineLoading: 'CACHE RISORSE...',
    offlineReady: '100% PRONTO OFFLINE',
    offlineAirgapped: 'ISOLATO (OFFLINE)',
    tabTx: 'Trasmettitore (TX)',
    tabRx: 'Ricevitore (RX)',
    tabTransmitter: 'Trasmettitore (TX)',
    tabReceiver: 'Ricevitore (RX)',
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
    dropzoneTitle: 'Trascina qui i file, clicca per sfogliare o incolla (Ctrl+V)',
    dropzoneHint: 'File singoli o multipli (impacchettati in .zip) · consigliati max 30 MB, limite 100 MB · 100% client-side in Rust/WebAssembly',
    txDropzoneTitle: 'Trascina qui uno o più file, clicca per sfogliare o incolla (Ctrl+V)',
    txDropzoneHint:
      'Uno o più file (impacchettati in .zip) · consigliato fino a 30 MB, max 100 MB · 100% client-side in Rust/WebAssembly',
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
    txFpsLabel: 'Frequenza Frame (FPS)',
    txChunkLabel: 'Densità Blocco',
    btnPauseFreeze: 'PAUSA / FERMA FRAME',
    btnMaximizeQr: 'Espandi QR',
    qrFocusTitle: 'Modalità Focus QR Ottico',
    btnCloseModal: 'Chiudi',
    etaLabel: 'Durata Stimata:',
    statFrameLabel: 'Frame Corrente',
    statPhaseLabel: 'Fase Stream',
    statRateLabel: 'Velocità Stimata',
    statEtaLabel: 'Durata Stimata',
    statQrDimLabel: 'Matrice QR / Wire',
    statusIdle: 'Seleziona un file, incolla dagli appunti o inserisci testo per avviare l\'encoder RaptorQ.',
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
    txHighFpsWarning: 'Avviso: >25 FPS non è consigliato su smartphone con fotocamere più lente.',
    warnOver30Mb: 'Avviso: File superiori a 30 MB possono richiedere diversi minuti. Considera di dividere il file.',
    errorOver100Mb: 'Errore: La dimensione totale ({size}) supera il limite massimo di 100 MB. Seleziona un file più piccolo.',
    toastUploadSkipped: 'Caricamento ignorato: {size} supera il limite di 100 MB. Selezione precedente mantenuta.',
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
    errorCameraPermission: 'Accesso alla fotocamera negato o non disponibile. Usa il caricamento immagine o concedi l\'autorizzazione.',
    errorCameraHttpsGuidance: 'Fotocamera non disponibile o autorizzazione negata. Verifica di usare HTTPS (o localhost) e consenti l\'accesso alla fotocamera, oppure carica una foto del QR.',
    btnUseSnapshotFallback: 'Carica Foto QR in Alternativa',
    torchNotAvailable: 'Torcia/Flash non disponibile su questo dispositivo o fotocamera frontale.',
    rxTitle: 'Ricevitore Ottico (RX)',
    rxSubtitle:
      'Scansiona frame QR animati in un Web Worker dedicato. Unisciti in qualsiasi momento — i frame persi non richiedono riavvio.',
    rxBackendLabel: 'Motore Decodifica QR',
    rxStartCam: 'ATTIVA FOTOCAMERA',
    rxStopCam: 'DISATTIVA FOTOCAMERA',
    rxTorch: 'TORCIA / FLASH',
    rxTorchOn: 'TORCIA: ATTIVA',
    rxResetBtn: 'REIMPOSTA / NUOVO TRASFERIMENTO',
    rxNewTransferBtn: 'NUOVO TRASFERIMENTO',
    rxDownloadBtn: 'SALVA FILE RICOSTRUITO',
    rxUploadSnapshot: 'Carica Frame QR / Immagine',
    rxSnapshotHint: 'Seleziona una o più foto QR da decodificare senza fotocamera',
    rxCameraAutoStopped: 'Fotocamera fermata automaticamente al 100%',
    rxTelemetryTitle: 'Telemetria Ricostruzione',
    rxTelemetrySubtitle: 'Decodifica RaptorQ in tempo reale e verifica SHA-256.',
    rxActiveDecoder: 'Decoder Attivo:',
    rxProgressHeading: 'Progresso Ricostruzione',
    rxStatScanRate: 'Frequenza Scansione',
    rxStatUnique: 'Pacchetti Unici',
    rxStatDuplicates: 'Duplicati Ignorati',
    rxStatSession: 'ID Sessione',
    rxConstellationTitle: 'Costellazione Blocchi Fontana (Matrice GF(2))',
    legendSystematic: 'Sistematico (Grezzo)',
    legendFountain: 'Fontana (Riparato)',
    legendMissing: 'In Attesa / Mancante',
    rxCompletionHeader: 'RICOSTRUZIONE 100% COMPLETATA! SHA-256 VERIFICATO',
    rxStatusWaiting: 'In attesa di frame QR AirGap...',
    rxStatusReset: 'Sessione azzerata. In attesa di frame QR AirGap...',
    rxStatusComplete: 'File ricostruito bit-per-bit e integrità SHA-256 verificata!',
    rxSnapshotBatchSummary: 'Scansionate {total} immagini: {decoded} QR decodificati, {failed} illeggibili',
    rxSnapshotBatchZero: 'Avviso: Scansionate {total} immagini — 0 codici QR AirGap validi rilevati.',
    rxExtractedFilesHeading: 'File Estratti ({count})',
    btnSaveFile: 'SALVA',
    btnSaveAllZip: 'SALVA TUTTI (.ZIP)',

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

class AppI18n {
  currentLang: Lang = 'en';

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

  setLanguage(lang: Lang): void {
    this.currentLang = lang;
    try {
      localStorage.setItem('airgap_lang', lang);
    } catch {
      // Ignore storage failures in restricted contexts
    }
    this.applyTranslations();
  }

  t(key: string, params: Record<string, string | number> = {}): string {
    const dict = DICTIONARY[this.currentLang] || DICTIONARY.en;
    let text = dict[key] || DICTIONARY.en[key] || key;
    for (const [k, v] of Object.entries(params)) {
      text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
    }
    return text;
  }

  applyTranslations(root: ParentNode = document): void {
    const elements = root.querySelectorAll<HTMLElement>('[data-i18n]');
    elements.forEach((el) => {
      const key = el.getAttribute('data-i18n');
      if (key) {
        el.textContent = this.t(key);
      }
    });

    const placeholders = root.querySelectorAll<HTMLElement>('[data-i18n-placeholder]');
    placeholders.forEach((el) => {
      const key = el.getAttribute('data-i18n-placeholder');
      if (key) {
        el.setAttribute('placeholder', this.t(key));
      }
    });

    const titles = root.querySelectorAll<HTMLElement>('[data-i18n-title]');
    titles.forEach((el) => {
      const key = el.getAttribute('data-i18n-title');
      if (key) {
        el.setAttribute('title', this.t(key));
      }
    });

    document.documentElement.lang = this.currentLang;
  }
}

export const appI18n = new AppI18n();
