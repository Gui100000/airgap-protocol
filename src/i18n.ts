export type Lang = 'en' | 'it';

const DICTIONARY: Record<Lang, Record<string, string>> = {
  en: {
    langButtonLabel: 'EN',
    tabTx: 'Transmitter (TX)',
    tabRx: 'Receiver (RX)',
    tabTransmitter: 'Transmitter (TX)',
    tabReceiver: 'Receiver (RX)',
    txTitle: 'Optical Transmitter (TX)',
    txSubtitle:
      'Packages any file with metadata + SHA-256, compresses with LZ4, and emits an endless RaptorQ fountain QR stream.',
    txDropzoneTitle: 'Drop file(s) here, click to browse, or paste (Ctrl+V)',
    txDropzoneHint:
      'Single or multiple files (auto-packed as .zip) · up to 30 MB recommended, max 100 MB · 100% client-side in Rust/WebAssembly',
    txFpsLabel: 'Frame Rate (FPS)',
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
    txHighFpsWarning: 'Warning: >25 FPS is not recommended on smartphones with slower cameras.',
    warnOver30Mb: 'Notice: Files over 30 MB may take several minutes to transfer optically. Consider splitting.',
    errorOver100Mb: 'Error: Total file size ({size}) exceeds 100 MB limit. Drop a smaller file to continue.',
    toastUploadSkipped: 'Upload skipped: {size} exceeds the 100 MB limit. Previous selection preserved.',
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
  },
  it: {
    langButtonLabel: 'IT',
    tabTx: 'Trasmettitore (TX)',
    tabRx: 'Ricevitore (RX)',
    tabTransmitter: 'Trasmettitore (TX)',
    tabReceiver: 'Ricevitore (RX)',
    txTitle: 'Trasmettitore Ottico (TX)',
    txSubtitle:
      'Impacchetta qualsiasi file con metadati + SHA-256, comprime con LZ4 ed emette uno stream QR a fontana RaptorQ continuo.',
    txDropzoneTitle: 'Trascina qui uno o più file, clicca per sfogliare o incolla (Ctrl+V)',
    txDropzoneHint:
      'Uno o più file (impacchettati in .zip) · consigliato fino a 30 MB, max 100 MB · 100% client-side in Rust/WebAssembly',
    txFpsLabel: 'Frequenza Frame (FPS)',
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
    txHighFpsWarning: 'Avviso: >25 FPS non è consigliato su smartphone con fotocamere più lente.',
    warnOver30Mb: 'Avviso: File superiori a 30 MB possono richiedere diversi minuti. Considera di dividere il file.',
    errorOver100Mb: 'Errore: La dimensione totale ({size}) supera il limite massimo di 100 MB. Seleziona un file più piccolo.',
    toastUploadSkipped: 'Caricamento ignorato: {size} supera il limite di 100 MB. Selezione precedente mantenuta.',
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
    document.documentElement.lang = this.currentLang;
  }
}

export const appI18n = new AppI18n();
