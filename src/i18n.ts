export type Lang = 'en' | 'it';

const DICTIONARY: Record<Lang, Record<string, string>> = {
  en: {
    // Header & Navigation
    langButtonLabel: 'EN',
    appTitle: 'AirGap Protocol',
    brandTitle: 'AIRGAP PROTOCOL',
    appSub: 'Rust/WASM RaptorQ · LZ4 · SHA-256',
    offlineLoading: 'CACHING ASSETS...',
    offlineCaching: 'CACHING ASSETS...',
    offlineReady: '100% OFFLINE READY',
    offlineAirgapped: '100% AIR-GAPPED (OFFLINE)',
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

    // Transmitter Header & Dropzone
    txTitle: 'Optical Transmitter',
    txSubtitle: 'Send files or text offline using animated QR codes.',
    dropzonePrompt: 'Drag & Drop file(s) here, paste clipboard (Ctrl+V), or browse',
    dropzoneTitle: 'Drop file(s) here, click to browse, or paste (Ctrl+V)',
    dropzoneHint:
      'Single or multiple files (auto-packed as .zip) · Up to 10 MB · 100% client-side in Rust/WebAssembly',
    txDropzoneTitle: 'Drop file(s) here, click to browse, or paste (Ctrl+V)',
    txDropzoneHint:
      'Single or multiple files (auto-packed as .zip) · Up to 10 MB · 100% client-side in Rust/WebAssembly',
    btnPasteClipboard: 'Paste Clipboard',
    btnTextSecretInput: 'Text / Secret Input',
    txTextPlaceholder: 'Paste or type text, keys, or seed phrase...',
    labelMaskSecret: 'Mask Secret',
    btnLoadTextToTx: 'LOAD TEXT TO TX',
    bytesUnit: 'bytes',

    // File Metadata
    metaFilename: 'Filename',
    metaMime: 'MIME Type',
    metaType: 'File Type',
    metaOriginalSize: 'Original Size',
    metaSize: 'File Size',
    metaWirePayload: 'Wire Payload',
    metaTransferSize: 'Transfer Size',
    metaFountainBlocks: 'Fountain Blocks',
    metaTotalFrames: 'Total Frames',
    metaSha256: 'SHA-256',
    metaChecksum: 'SHA-256 Checksum',
    metaCompressedTag: 'compressed -{pct}%',
    metaUncompressedTag: 'uncompressed',
    metaFramesCount: '{count} frames (ID #{id})',

    // Transfer Profile Presets
    profileLabel: 'Transfer Profile',
    profileFast: 'Fast',
    profileBalanced: 'Balanced',
    profileReliable: 'Reliable',
    profileSummaryFast: '20 FPS · High density · Auto-stop at 100%',
    profileSummaryBalanced: '15 FPS · Balanced density · Auto-stop at 100%',
    profileSummaryReliable: '8 FPS · Easy scan · Continuous recovery',
    profileSummaryCustom: '{fps} FPS · {density} · {mode}',
    densityEasy: 'Easy scan',
    densityBalanced: 'Balanced density',
    densityHigh: 'High density',
    densityMax: 'Max density',
    modeAutoStop: 'Auto-stop at 100%',
    modeContinuous: 'Continuous recovery',

    // Optical QR Focus Mode
    txChunkLabel: 'Block Density',
    btnPauseFreeze: 'PAUSE / FREEZE',
    btnMaximizeQr: 'Maximize QR',
    qrFocusTitle: 'Optical QR Focus Mode',
    btnCloseModal: 'Close',
    etaLabel: 'Estimated Time:',
    statFrameLabel: 'Current Frame',
    statPhaseLabel: 'Stream Phase',
    statRateLabel: 'Est. Throughput',
    statEtaLabel: 'Estimated Duration',
    statQrDimLabel: 'QR Matrix / Wire',
    statusIdle: 'Select a file, paste clipboard, or enter text to begin your offline transfer.',
    statusPackaging: 'Preparing file for offline QR transfer...',
    statusReady: 'Ready to send {k} frames. Point the receiver camera at the QR code.',
    statusStreaming: 'Sending QR frames at {fps} FPS. Receiver can start scanning at any time.',
    statusPaused: 'Paused at frame #{index}. Frame rate remains live-adjustable.',
    badgeStreaming: 'STREAMING',
    badgePaused: 'PAUSED',
    badgeReady: 'READY',
    badgeIdle: 'IDLE',
    settingsLockedToast:
      'Transfer settings are locked while transferring. Click Stop to make changes. Frame rate (FPS) remains live-adjustable.',
    placeholderTitle: 'AIRGAP OPTICAL VIEWPORT',
    placeholderSubtitle: 'Select a file to begin your offline transfer',

    // Advanced Settings
    advancedSettings: 'Advanced Settings',
    fpsLabel: 'Frame Rate (FPS)',
    txFpsLabel: 'Frame Rate (FPS)',
    txHighFpsWarning: 'Warning: >25 FPS is not recommended on smartphones with slower cameras.',
    chunkLabel: 'Data per QR Frame',
    chunkOpt500: '500 B / frame (Easy scan)',
    chunkOpt650: '650 B / frame (Balanced)',
    chunkOpt800: '800 B / frame (Fast)',
    chunkOpt900: '900 B / frame (Max density)',
    eccLabel: 'Error Tolerance',
    eccOptL: 'Low (~7% · Fastest)',
    eccOptM: 'Medium (~15% · Balanced)',
    eccOptQ: 'High (~25% · Resilient)',
    stopAt100Label: 'Stop automatically at 100% progress',
    settingsLockedHint: 'Settings are locked while transferring. Click Stop to make changes.',

    // Playback Controls
    btnStartTransfer: 'START TRANSFER',
    btnPause: 'PAUSE',
    btnResumeTransfer: 'RESUME TRANSFER',
    btnStop: 'STOP',
    btnResetFile: 'RESET FILE',
    btnStepPrev: 'STEP -1',
    btnStepNext: 'STEP +1',

    // Transmitter Status
    txStatusIdle: 'Select a file to begin your offline transfer.',
    txStatusPreparing: 'Preparing file for offline QR transfer...',
    txStatusReady: 'Ready to send {count} frames. Point the receiver camera at the QR code.',
    txStatusStreaming: 'Sending QR frames at {fps} FPS. Receiver can start scanning at any time.',
    txStatusPaused: 'Transfer paused at frame #{frame}. Use Step -1 / Step +1 to inspect frames.',
    txStatusComplete100: 'All initial frames sent (100%). Click Resume to send extra recovery frames if needed.',
    txStatusError: 'Could not prepare file: {error}',

    // Transmitter Telemetry (4 balanced cards)
    statCurrentFrame: 'Current Frame',
    statProgress: 'Progress',
    statEstimatedTime: 'Estimated Time',
    statTransferSpeed: 'Transfer Speed',
    statFrameReady: 'READY',
    statFrameRecovery: 'Recovery #{num}',

    // Size Validation & Inline Oversized File Recovery
    warnOver30Mb: 'Notice: Files over 30 MB may take several minutes to transfer optically. Consider splitting.',
    errorOver100Mb: 'Error: Total file size ({size}) exceeds 100 MB limit. Drop a smaller file to continue.',
    toastUploadSkipped: 'Upload skipped: {size} exceeds the 100 MB limit. Previous selection preserved.',
    txDensityLabel: 'Block Density',
    txEccLabel: 'Error Correction (ECC)',
    btnStartStream: 'START QR STREAM',
    btnPauseStream: 'PAUSE STREAM',
    btnResumeStream: 'RESUME STREAM',
    btnReset: 'RESET',
    txStatusEncoding: 'Preparing file for offline QR transfer...',
    clipboardLoadedNotice: 'Clipboard text loaded ({bytes} bytes) and ready to stream.',
    clipboardEmptyNotice: 'Clipboard is empty or contains no text.',
    clipboardDeniedFallback: 'Clipboard permission unavailable. Paste or type directly into the text input below.',
    textLoadedNotice: 'Text payload loaded ({bytes} bytes) and ready to stream.',
    textEmptyNotice: 'Enter or paste text before loading to the Transmitter.',
    txLockedNotice: 'Stop or reset the active stream before loading a new text payload.',
    statStreamPhase: 'Stream Phase',
    statThroughput: 'Est. Throughput',
    statQrDim: 'QR Matrix / Wire',
    recoveryWarnTitle: 'Large file detected ({size})',
    recoveryWarnDesc: 'Files over 30 MB take longer to scan optically. Split into 25 MB parts or compress right here for a faster transfer.',
    recoveryErrTitle: 'File exceeds 100 MB limit ({size})',
    recoveryErrDesc: 'Split this file into 25 MB parts (or compress if it is an image) to transfer it offline without switching tabs.',
    btnSplit25Mb: 'Split into 25 MB Parts',
    btnCompressImage: 'Compress Image',
    recoveryWorkingSplit: 'Splitting file into 25 MB parts in memory...',
    recoveryWorkingCompress: 'Compressing image in memory...',
    recoverySplitReady: 'Split into {count} parts ({partSize} each). Queue Part 1 now or download all parts.',
    btnQueuePart1: 'Queue Part 1 Now',
    btnQueuePartN: 'Part {n}',
    btnDownloadAllZip: 'Download All Parts (.zip)',
    recoveryCompressReady: 'Compressed from {before} to {after} (-{pct}%).',
    recoveryCompressNoGain: 'Image is already compact ({after}).',
    btnQueueCompressed: 'Queue Compressed Image',
    recoveryQueuedNotice: 'Loaded "{name}" into the Transmitter.',
    recoveryError: 'Recovery failed: {error}',

    // Receiver Panel
    rxTitle: 'Optical Receiver',
    rxSubtitle: 'Scan animated QR codes with your camera or uploaded photos. Join at any point — missed frames are recovered automatically.',
    rxCameraSelectLabel: 'Select camera',
    rxDecoderLabel: 'Scanner Engine',
    rxBackendLabel: 'Scanner Engine',
    rxDecoderAuto: 'Automatic (Hardware + Offline Fallback)',
    rxDecoderWasm: 'Offline Software Scanner',
    rxBtnStartCam: 'START CAMERA SCANNER',
    rxStartCam: 'START CAMERA SCANNER',
    rxBtnStopCam: 'STOP CAMERA',
    rxStopCam: 'STOP CAMERA',
    rxBtnTorch: 'TORCH',
    rxTorch: 'TORCH',
    rxBtnTorchOn: 'TORCH: ON',
    rxTorchOn: 'TORCH: ON',
    rxBtnReset: 'RESET SESSION',
    rxResetBtn: 'RESET SESSION',
    rxNewTransferBtn: 'NEW TRANSFER',
    rxBtnSnapshot: 'Decode QR Photo(s)',
    rxUploadSnapshot: 'Decode QR Photo(s)',
    rxSnapshotHint: 'Select one or more QR photos to decode without a camera',
    rxCameraAutoStopped: 'Camera auto-stopped at 100%',
    errorCameraPermission: 'Camera access was denied or not available. Use snapshot upload or grant camera permissions.',
    errorCameraHttpsGuidance: 'Camera unavailable or permission denied. Ensure this page is served over HTTPS (or localhost) and camera access is allowed, or upload a QR snapshot image instead.',
    btnUseSnapshotFallback: 'Upload QR Snapshot Instead',
    torchNotAvailable: 'Torch/Flash not supported on this device or front camera.',
    rxStatusWaiting: 'Ready to scan QR frames...',
    rxStatusRequestingCam: 'Requesting camera access (autofocus enabled)...',
    rxStatusScanning: 'Scanning — align the QR code inside the frame.',
    rxStatusCameraErr: 'Camera error: {error}',
    rxStatusNoQrInPhoto: 'No valid AirGap QR code found in the selected photo(s).',
    rxStatusReceiving: 'Receiving frames ({ms} ms/frame)...',
    rxStatusComplete: 'Transfer complete and file integrity verified!',
    rxStatusFailed: 'Could not save file: {error}',
    rxStatusCleared: 'Session cleared. Ready to scan QR frames...',
    rxStatusReset: 'Session cleared. Ready to scan QR frames...',
    rxSnapshotBatchSummary: 'Scanned {total} images: {decoded} QR decoded, {failed} unreadable',
    rxSnapshotBatchZero: 'Warning: Scanned {total} image(s) — 0 valid AirGap QR codes detected.',

    // Receiver Telemetry
    rxTelemetryTitle: 'Transfer Progress',
    rxTelemetrySubtitle: 'Live scan progress and automatic file verification.',
    rxActiveEngine: 'Scanner:',
    rxActiveDecoder: 'Scanner:',
    rxEngineInit: 'Ready',
    rxEngineNative: 'Hardware Scanner',
    rxEngineOffline: 'Offline Scanner',
    rxProgressTitle: 'Transfer Progress',
    rxProgressHeading: 'Transfer Progress',
    rxStatScanRate: 'Scan Rate',
    rxStatPartsReceived: 'Parts Received',
    rxStatUnique: 'Parts Received',
    rxStatDuplicates: 'Duplicates Skipped',
    rxStatTransferId: 'Transfer ID',
    rxStatSession: 'Transfer ID',
    rxConstellationTitle: 'Received Parts Map',
    legendSystematic: 'Direct Parts',
    legendFountain: 'Recovered Parts',
    legendMissing: 'Pending',

    // Receiver Completion Card
    rxCompletionHeader: 'FILE VERIFIED — READY TO SAVE',
    rxCompletionSize: 'Exact Size',
    rxBtnDownload: 'SAVE VERIFIED FILE',
    rxDownloadBtn: 'SAVE VERIFIED FILE',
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
    brandTitle: 'AIRGAP PROTOCOL',
    appSub: 'Rust/WASM RaptorQ · LZ4 · SHA-256',
    offlineLoading: 'PREPARAZIONE OFFLINE...',
    offlineCaching: 'PREPARAZIONE OFFLINE...',
    offlineReady: '100% PRONTO OFFLINE',
    offlineAirgapped: '100% AIR-GAPPED (OFFLINE)',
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

    // Transmitter Header & Dropzone
    txTitle: 'Trasmettitore Ottico',
    txSubtitle: 'Invia file o testo offline tramite codici QR animati.',
    dropzonePrompt: 'Trascina qui i file, incolla da appunti (Ctrl+V) o sfoglia',
    dropzoneTitle: 'Trascina qui i file, clicca per sfogliare o incolla (Ctrl+V)',
    dropzoneHint:
      'Uno o più file (impacchettati in .zip) · Fino a 10 MB · 100% client-side in Rust/WebAssembly',
    txDropzoneTitle: 'Trascina qui uno o più file, clicca per sfogliare o incolla (Ctrl+V)',
    txDropzoneHint:
      'Uno o più file (impacchettati in .zip) · Fino a 10 MB · 100% client-side in Rust/WebAssembly',
    btnPasteClipboard: 'Incolla Appunti',
    btnTextSecretInput: 'Testo / Segreto',
    txTextPlaceholder: 'Incolla o digita testo, chiavi o seed phrase...',
    labelMaskSecret: 'Oscura Segreto',
    btnLoadTextToTx: 'CARICA TESTO IN TX',
    bytesUnit: 'byte',

    // File Metadata
    metaFilename: 'Nome File',
    metaMime: 'Tipo MIME',
    metaType: 'Tipo File',
    metaOriginalSize: 'Dimensione Originale',
    metaSize: 'Dimensione File',
    metaWirePayload: 'Payload Compresso',
    metaTransferSize: 'Dimensione Invio',
    metaFountainBlocks: 'Blocchi Fontana',
    metaTotalFrames: 'Frame Totali',
    metaSha256: 'SHA-256',
    metaChecksum: 'Checksum SHA-256',
    metaCompressedTag: 'compresso -{pct}%',
    metaUncompressedTag: 'non compresso',
    metaFramesCount: '{count} frame (ID #{id})',

    // Transfer Profile Presets
    profileLabel: 'Profilo di Trasferimento',
    profileFast: 'Veloce',
    profileBalanced: 'Bilanciato',
    profileReliable: 'Affidabile',
    profileSummaryFast: '20 FPS · Alta densità · Stop automatico al 100%',
    profileSummaryBalanced: '15 FPS · Densità bilanciata · Stop automatico al 100%',
    profileSummaryReliable: '8 FPS · Scansione facile · Recupero continuo',
    profileSummaryCustom: '{fps} FPS · {density} · {mode}',
    densityEasy: 'Scansione facile',
    densityBalanced: 'Densità bilanciata',
    densityHigh: 'Alta densità',
    densityMax: 'Densità massima',
    modeAutoStop: 'Stop automatico al 100%',
    modeContinuous: 'Recupero continuo',

    // Optical QR Focus Mode
    txChunkLabel: 'Densità Blocco',
    btnPauseFreeze: 'PAUSA / FERMA FRAME',
    btnMaximizeQr: 'Espandi QR',
    qrFocusTitle: 'Modalità Focus QR',
    btnCloseModal: 'Chiudi',
    etaLabel: 'Tempo Stimato:',
    statFrameLabel: 'Frame Corrente',
    statPhaseLabel: 'Fase Stream',
    statRateLabel: 'Velocità Stimata',
    statEtaLabel: 'Durata Stimata',
    statQrDimLabel: 'Matrice QR / Wire',
    statusIdle: 'Seleziona un file, incolla dagli appunti o inserisci testo per avviare il trasferimento offline.',
    statusPackaging: 'Preparazione del file per il trasferimento QR offline...',
    statusReady: 'Pronto a inviare {k} frame. Inquadra il codice QR con il ricevitore.',
    statusStreaming: 'Invio frame QR a {fps} FPS. Il ricevitore può iniziare la scansione in qualsiasi momento.',
    statusPaused: 'In pausa al frame #{index}. La frequenza (FPS) resta regolabile live.',
    badgeStreaming: 'IN INVIO',
    badgePaused: 'IN PAUSA',
    badgeReady: 'PRONTO',
    badgeIdle: 'IN ATTESA',
    settingsLockedToast:
      'Le impostazioni di trasferimento sono bloccate durante l’invio. Premi Stop per modificarle. La frequenza (FPS) resta regolabile live.',
    placeholderTitle: 'VIEWPORT OTTICO AIRGAP',
    placeholderSubtitle: 'Seleziona un file per avviare il trasferimento offline',

    // Advanced Settings
    advancedSettings: 'Impostazioni Avanzate',
    fpsLabel: 'Frequenza Frame (FPS)',
    txFpsLabel: 'Frequenza Frame (FPS)',
    txHighFpsWarning: 'Avviso: >25 FPS non è consigliato su smartphone con fotocamere più lente.',
    chunkLabel: 'Dati per Frame QR',
    chunkOpt500: '500 B / frame (Scansione facile)',
    chunkOpt650: '650 B / frame (Bilanciato)',
    chunkOpt800: '800 B / frame (Veloce)',
    chunkOpt900: '900 B / frame (Densità massima)',
    eccLabel: 'Tolleranza Errori',
    eccOptL: 'Bassa (~7% · Più veloce)',
    eccOptM: 'Media (~15% · Bilanciata)',
    eccOptQ: 'Alta (~25% · Resistente)',
    stopAt100Label: 'Arresta automaticamente al 100% di avanzamento',
    settingsLockedHint: 'Impostazioni bloccate durante il trasferimento. Premi Stop per modificarle.',

    // Playback Controls
    btnStartTransfer: 'AVVIA TRASFERIMENTO',
    btnPause: 'PAUSA',
    btnResumeTransfer: 'RIPRENDI TRASFERIMENTO',
    btnStop: 'STOP',
    btnResetFile: 'CAMBIA FILE',
    btnStepPrev: 'PASSO -1',
    btnStepNext: 'PASSO +1',

    // Transmitter Status
    txStatusIdle: 'Seleziona un file per avviare il trasferimento offline.',
    txStatusPreparing: 'Preparazione del file per il trasferimento QR offline...',
    txStatusReady: 'Pronto a inviare {count} frame. Inquadra il codice QR con il ricevitore.',
    txStatusStreaming: 'Invio frame QR a {fps} FPS. Il ricevitore può iniziare la scansione in qualsiasi momento.',
    txStatusPaused: 'Trasferimento in pausa al frame #{frame}. Usa Passo -1 / Passo +1 per ispezionare.',
    txStatusComplete100: 'Tutti i frame iniziali inviati (100%). Premi Riprendi per inviare frame di recupero aggiuntivi.',
    txStatusError: 'Impossibile preparare il file: {error}',

    // Transmitter Telemetry (4 balanced cards)
    statCurrentFrame: 'Frame Corrente',
    statProgress: 'Avanzamento',
    statEstimatedTime: 'Tempo Stimato',
    statTransferSpeed: 'Velocità Invio',
    statFrameReady: 'PRONTO',
    statFrameRecovery: 'Recupero #{num}',

    // Size Validation & Inline Oversized File Recovery
    warnOver30Mb: 'Avviso: File superiori a 30 MB possono richiedere diversi minuti. Considera di dividere il file.',
    errorOver100Mb: 'Errore: La dimensione totale ({size}) supera il limite massimo di 100 MB. Seleziona un file più piccolo.',
    toastUploadSkipped: 'Caricamento ignorato: {size} supera il limite di 100 MB. Selezione precedente mantenuta.',
    txDensityLabel: 'Densità Blocco',
    txEccLabel: 'Correzione Errore (ECC)',
    btnStartStream: 'AVVIA STREAM QR',
    btnPauseStream: 'PAUSA STREAM',
    btnResumeStream: 'RIPRENDI STREAM',
    btnReset: 'REIMPOSTA',
    txStatusEncoding: 'Preparazione del file per il trasferimento QR offline...',
    clipboardLoadedNotice: 'Testo dagli appunti caricato ({bytes} byte) e pronto per la trasmissione.',
    clipboardEmptyNotice: 'Gli appunti sono vuoti o non contengono testo.',
    clipboardDeniedFallback: 'Permesso appunti non disponibile. Incolla o digita direttamente nel campo testo qui sotto.',
    textLoadedNotice: 'Testo caricato ({bytes} byte) e pronto per la trasmissione.',
    textEmptyNotice: 'Inserisci o incolla del testo prima di caricarlo nel Trasmettitore.',
    txLockedNotice: 'Interrompi o reimposta lo stream attivo prima di caricare un nuovo testo.',
    statStreamPhase: 'Fase Stream',
    statThroughput: 'Velocità Stimata',
    statQrDim: 'Matrice QR / Wire',
    recoveryWarnTitle: 'File di grandi dimensioni ({size})',
    recoveryWarnDesc: 'I file oltre 30 MB richiedono più tempo per la scansione ottica. Dividi in parti da 25 MB o comprimi direttamente qui.',
    recoveryErrTitle: 'Il file supera il limite di 100 MB ({size})',
    recoveryErrDesc: 'Dividi il file in parti da 25 MB (oppure comprimi se è un\'immagine) per trasferirlo offline senza cambiare scheda.',
    btnSplit25Mb: 'Dividi in Parti da 25 MB',
    btnCompressImage: 'Comprimi Immagine',
    recoveryWorkingSplit: 'Divisione del file in parti da 25 MB in memoria...',
    recoveryWorkingCompress: 'Compressione immagine in memoria...',
    recoverySplitReady: 'Diviso in {count} parti ({partSize} ciascuna). Carica subito la Parte 1 o scarica tutte le parti.',
    btnQueuePart1: 'Carica Parte 1 Ora',
    btnQueuePartN: 'Parte {n}',
    btnDownloadAllZip: 'Scarica Tutte le Parti (.zip)',
    recoveryCompressReady: 'Compresso da {before} a {after} (-{pct}%).',
    recoveryCompressNoGain: 'L\'immagine è già compatta ({after}).',
    btnQueueCompressed: 'Carica Immagine Compressa',
    recoveryQueuedNotice: '"{name}" caricato nel Trasmettitore.',
    recoveryError: 'Operazione non riuscita: {error}',

    // Receiver Panel
    rxTitle: 'Ricevitore Ottico',
    rxSubtitle: 'Scansiona codici QR animati con la fotocamera o foto caricate. Inizia in qualsiasi momento — i frame persi vengono recuperati automaticamente.',
    rxCameraSelectLabel: 'Seleziona fotocamera',
    rxDecoderLabel: 'Motore Scansione',
    rxBackendLabel: 'Motore Scansione',
    rxDecoderAuto: 'Automatico (Hardware + Fallback Offline)',
    rxDecoderWasm: 'Scanner Software Offline',
    rxBtnStartCam: 'AVVIA FOTOCAMERA',
    rxStartCam: 'AVVIA FOTOCAMERA',
    rxBtnStopCam: 'FERMA FOTOCAMERA',
    rxStopCam: 'FERMA FOTOCAMERA',
    rxBtnTorch: 'TORCIA',
    rxTorch: 'TORCIA',
    rxBtnTorchOn: 'TORCIA: ON',
    rxTorchOn: 'TORCIA: ON',
    rxBtnReset: 'AZZERA SESSIONE',
    rxResetBtn: 'AZZERA SESSIONE',
    rxNewTransferBtn: 'NUOVO TRASFERIMENTO',
    rxBtnSnapshot: 'Decodifica Foto QR',
    rxUploadSnapshot: 'Decodifica Foto QR',
    rxSnapshotHint: 'Seleziona una o più foto QR da decodificare senza fotocamera',
    rxCameraAutoStopped: 'Fotocamera fermata automaticamente al 100%',
    errorCameraPermission: 'Accesso alla fotocamera negato o non disponibile. Usa il caricamento immagine o concedi l\'autorizzazione.',
    errorCameraHttpsGuidance: 'Fotocamera non disponibile o autorizzazione negata. Verifica di usare HTTPS (o localhost) e consenti l\'accesso alla fotocamera, oppure carica una foto del QR.',
    btnUseSnapshotFallback: 'Carica Foto QR in Alternativa',
    torchNotAvailable: 'Torcia/Flash non disponibile su questo dispositivo o fotocamera frontale.',
    rxStatusWaiting: 'Pronto a scansionare i frame QR...',
    rxStatusRequestingCam: 'Richiesta accesso alla fotocamera (autofocus attivo)...',
    rxStatusScanning: 'Scansione attiva — allinea il codice QR nel riquadro.',
    rxStatusCameraErr: 'Errore fotocamera: {error}',
    rxStatusNoQrInPhoto: 'Nessun codice QR AirGap valido trovato nelle foto selezionate.',
    rxStatusReceiving: 'Ricezione frame in corso ({ms} ms/frame)...',
    rxStatusComplete: 'Trasferimento completato e integrità file verificata!',
    rxStatusFailed: 'Impossibile ricostruire il file: {error}',
    rxStatusCleared: 'Sessione azzerata. Pronto a scansionare i frame QR...',
    rxStatusReset: 'Sessione azzerata. Pronto a scansionare i frame QR...',
    rxSnapshotBatchSummary: 'Scansionate {total} immagini: {decoded} QR decodificati, {failed} illeggibili',
    rxSnapshotBatchZero: 'Avviso: Scansionate {total} immagini — 0 codici QR AirGap validi rilevati.',

    // Receiver Telemetry
    rxTelemetryTitle: 'Avanzamento Trasferimento',
    rxTelemetrySubtitle: 'Avanzamento in tempo reale e verifica automatica del file.',
    rxActiveEngine: 'Scanner:',
    rxActiveDecoder: 'Scanner:',
    rxEngineInit: 'Pronto',
    rxEngineNative: 'Scanner Hardware',
    rxEngineOffline: 'Scanner Offline',
    rxProgressTitle: 'Avanzamento Trasferimento',
    rxProgressHeading: 'Avanzamento Trasferimento',
    rxStatScanRate: 'Frequenza Scansione',
    rxStatPartsReceived: 'Parti Ricevute',
    rxStatUnique: 'Parti Ricevute',
    rxStatDuplicates: 'Duplicati Ignorati',
    rxStatTransferId: 'ID Trasferimento',
    rxStatSession: 'ID Trasferimento',
    rxConstellationTitle: 'Mappa Parti Ricevute',
    legendSystematic: 'Parti Dirette',
    legendFountain: 'Parti Recuperate',
    legendMissing: 'In Attesa',

    // Receiver Completion Card
    rxCompletionHeader: 'FILE VERIFICATO — PRONTO AL SALVATAGGIO',
    rxCompletionSize: 'Dimensione Esatta',
    rxBtnDownload: 'SALVA FILE VERIFICATO',
    rxDownloadBtn: 'SALVA FILE VERIFICATO',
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
