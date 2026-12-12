export type Lang = 'en' | 'it';

const DICTIONARY = {
  en: {
    // Header & Navigation
    brandTitle: 'AIRGAP PROTOCOL',
    offlineAirgapped: '100% AIR-GAPPED (OFFLINE)',
    offlineReady: '100% OFFLINE READY',
    offlineCaching: 'PREPARING OFFLINE...',
    tabTransmitter: 'Transmitter (TX)',
    tabReceiver: 'Receiver (RX)',
    footerText: 'AirGap Protocol · 100% Offline · Zero External Network Requests',

    // Transmitter Header & Dropzone
    txTitle: 'Optical Transmitter',
    txSubtitle: 'Send files offline using animated QR codes.',
    dropzonePrompt: 'Drag & Drop file(s) here, paste clipboard (Ctrl+V), or browse',
    dropzoneHint: 'Up to 30 MB recommended (max 100 MB)',

    // File Metadata
    metaFilename: 'Filename',
    metaType: 'File Type',
    metaSize: 'File Size',
    metaTransferSize: 'Transfer Size',
    metaTotalFrames: 'Total Frames',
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

    // Advanced Settings
    advancedSettings: 'Advanced Settings',
    fpsLabel: 'Frame Rate (FPS)',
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

    // Inline Oversized File Recovery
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
    rxDecoderAuto: 'Automatic (Hardware + Offline Fallback)',
    rxDecoderWasm: 'Offline Software Scanner',
    rxBtnStartCam: 'START CAMERA SCANNER',
    rxBtnStopCam: 'STOP CAMERA',
    rxBtnTorch: 'TORCH',
    rxBtnTorchOn: 'TORCH: ON',
    rxBtnReset: 'RESET SESSION',
    rxBtnSnapshot: 'Decode QR Photo(s)',
    rxStatusWaiting: 'Ready to scan QR frames...',
    rxStatusRequestingCam: 'Requesting camera access (autofocus enabled)...',
    rxStatusScanning: 'Scanning — align the QR code inside the frame.',
    rxStatusCameraErr: 'Camera error: {error}',
    rxStatusNoQrInPhoto: 'No valid AirGap QR code found in the selected photo(s).',
    rxStatusReceiving: 'Receiving frames ({ms} ms/frame)...',
    rxStatusComplete: 'Transfer complete and file integrity verified!',
    rxStatusFailed: 'Could not save file: {error}',
    rxStatusCleared: 'Session cleared. Ready to scan QR frames...',

    // Receiver Telemetry
    rxTelemetryTitle: 'Transfer Progress',
    rxTelemetrySubtitle: 'Live scan progress and automatic file verification.',
    rxActiveEngine: 'Scanner:',
    rxEngineInit: 'Ready',
    rxEngineNative: 'Hardware Scanner',
    rxEngineOffline: 'Offline Scanner',
    rxProgressTitle: 'Transfer Progress',
    rxStatScanRate: 'Scan Rate',
    rxStatPartsReceived: 'Parts Received',
    rxStatDuplicates: 'Duplicates Skipped',
    rxStatTransferId: 'Transfer ID',

    // Receiver Completion Card
    rxCompletionHeader: 'FILE VERIFIED — READY TO SAVE',
    rxCompletionSize: 'Exact Size',
    rxBtnDownload: 'SAVE VERIFIED FILE',
  },
  it: {
    // Header & Navigation
    brandTitle: 'AIRGAP PROTOCOL',
    offlineAirgapped: '100% AIR-GAPPED (OFFLINE)',
    offlineReady: '100% PRONTO OFFLINE',
    offlineCaching: 'PREPARAZIONE OFFLINE...',
    tabTransmitter: 'Trasmettitore (TX)',
    tabReceiver: 'Ricevitore (RX)',
    footerText: 'AirGap Protocol · 100% Offline · Zero Richieste di Rete Esterne',

    // Transmitter Header & Dropzone
    txTitle: 'Trasmettitore Ottico',
    txSubtitle: 'Invia file offline tramite codici QR animati.',
    dropzonePrompt: 'Trascina qui i file, incolla da appunti (Ctrl+V) o sfoglia',
    dropzoneHint: 'Consigliato fino a 30 MB (massimo 100 MB)',

    // File Metadata
    metaFilename: 'Nome File',
    metaType: 'Tipo File',
    metaSize: 'Dimensione File',
    metaTransferSize: 'Dimensione Invio',
    metaTotalFrames: 'Frame Totali',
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

    // Advanced Settings
    advancedSettings: 'Impostazioni Avanzate',
    fpsLabel: 'Frequenza Frame (FPS)',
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

    // Inline Oversized File Recovery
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
    rxDecoderAuto: 'Automatico (Hardware + Fallback Offline)',
    rxDecoderWasm: 'Scanner Software Offline',
    rxBtnStartCam: 'AVVIA FOTOCAMERA',
    rxBtnStopCam: 'FERMA FOTOCAMERA',
    rxBtnTorch: 'TORCIA',
    rxBtnTorchOn: 'TORCIA: ON',
    rxBtnReset: 'AZZERA SESSIONE',
    rxBtnSnapshot: 'Decodifica Foto QR',
    rxStatusWaiting: 'Pronto a scansionare i frame QR...',
    rxStatusRequestingCam: 'Richiesta accesso alla fotocamera (autofocus attivo)...',
    rxStatusScanning: 'Scansione attiva — allinea il codice QR nel riquadro.',
    rxStatusCameraErr: 'Errore fotocamera: {error}',
    rxStatusNoQrInPhoto: 'Nessun codice QR AirGap valido trovato nelle foto selezionate.',
    rxStatusReceiving: 'Ricezione frame in corso ({ms} ms/frame)...',
    rxStatusComplete: 'Trasferimento completato e integrità file verificata!',
    rxStatusFailed: 'Impossibile ricostruire il file: {error}',
    rxStatusCleared: 'Sessione azzerata. Pronto a scansionare i frame QR...',

    // Receiver Telemetry
    rxTelemetryTitle: 'Avanzamento Trasferimento',
    rxTelemetrySubtitle: 'Avanzamento in tempo reale e verifica automatica del file.',
    rxActiveEngine: 'Scanner:',
    rxEngineInit: 'Pronto',
    rxEngineNative: 'Scanner Hardware',
    rxEngineOffline: 'Scanner Offline',
    rxProgressTitle: 'Avanzamento Trasferimento',
    rxStatScanRate: 'Frequenza Scansione',
    rxStatPartsReceived: 'Parti Ricevute',
    rxStatDuplicates: 'Duplicati Ignorati',
    rxStatTransferId: 'ID Trasferimento',

    // Receiver Completion Card
    rxCompletionHeader: 'FILE VERIFICATO — PRONTO AL SALVATAGGIO',
    rxCompletionSize: 'Dimensione Esatta',
    rxBtnDownload: 'SALVA FILE VERIFICATO',
  },
} as const;

export type I18nKey = keyof typeof DICTIONARY.en;

class I18nManager {
  private lang: Lang = 'en';
  private listeners: Array<(lang: Lang) => void> = [];

  constructor() {
    try {
      const saved = localStorage.getItem('airgap_lang');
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

  setLang(lang: Lang): void {
    this.lang = lang;
    try {
      localStorage.setItem('airgap_lang', lang);
    } catch {
      // Ignore storage errors
    }
    document.documentElement.lang = lang;
    this.applyToDom();
    for (const cb of this.listeners) {
      cb(lang);
    }
  }

  toggle(): Lang {
    const next: Lang = this.lang === 'en' ? 'it' : 'en';
    this.setLang(next);
    return next;
  }

  t(key: I18nKey, params?: Record<string, string | number>): string {
    let text: string = DICTIONARY[this.lang][key] ?? DICTIONARY.en[key] ?? key;
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
      }
    }
    return text;
  }

  applyToDom(): void {
    const nodes = document.querySelectorAll<HTMLElement>('[data-i18n]');
    nodes.forEach((el) => {
      const key = el.dataset.i18n as I18nKey | undefined;
      if (key && key in DICTIONARY.en) {
        el.textContent = this.t(key);
      }
    });
  }

  onChange(cb: (lang: Lang) => void): void {
    this.listeners.push(cb);
  }
}

export const i18n = new I18nManager();
