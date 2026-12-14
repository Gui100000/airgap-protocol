/**
 * AirGap Protocol - Main Application Controller & UI State Machine v2.4.0
 * 100% Offline, Zero-Network, Real Mathematical Telemetry & Cyberpunk HUD.
 */

class AirgapApp {
  constructor() {
    this.txWorker = null;
    this.rxWorker = null;
    this.scanner = null;

    // Transmitter State
    this.txState = 'IDLE'; // IDLE, ENCODING, STREAMING, PAUSED, STOPPED
    this.txFiles = [];
    this.txMeta = null;
    this.txPacketIndex = 0;
    this.txDataPacketIndex = 0;
    this.txLastDataBlockIndex = -1;
    this.txManifestInterval = 10;
    this.txTimer = null;
    this.txFps = 15;
    this.txChunkSize = 380;
    this.txEcc = 'M';
    this.txCompress = true;
    this.txStopAt100 = false;
    this.txStartTime = 0;
    this.txBytesStreamed = 0;
    this._txFpsWarningAnnounced = false;
    this._txCanvasPhase = null;

    // Receiver State
    this.rxState = 'STANDBY'; // STANDBY, SCANNING, RECEIVING, WAITING_FOR_MANIFEST, COMPLETED, VERIFICATION_FAILED, ERROR
    this.rxMeta = null;
    this.rxFileId = null;
    this.rxStartTime = 0;
    this.rxPacketsHistory = [];
    this.rxCompletedBlob = null;
    this.rxCompletedName = '';
    this.rxDroppedCount = 0;
    this.rxBlockMap = null;
    this.rxLastMarkedCount = 0;
    this.rxLastDrawnCount = 0;
    this.rxSystematicCount = 0;
    this.rxFountainCount = 0;
    this.rxDirtyIndices = [];
    this.rxPendingProgress = null;
    this.rxRafId = null;
    this.rxCanvasWidth = 0;
    this.rxCanvasHeight = 0;
    this.rxCanvasDirty = true;
    this.rxResizeObserver = null;

    // Wake Lock
    this.wakeLock = null;

    // Audio & Preferences
    this.storageKeys = {
      theme: 'airgap_theme',
      sound: 'airgap_sound',
      volume: 'airgap_volume'
    };
    this.allowedThemes = ['default', 'matrix', 'amber', 'crimson'];
    this.theme = 'default';
    this.audioEnabled = false;
    this.audioVolume = 0.30;
    this.audioCtx = null;

    // Toast stack config
    this.maxVisibleToasts = 3;
  }

  /**
   * Displays a non-blocking, accessible toast notification using textContent.
   * Caps visible stacked toasts so notifications never cover mobile controls.
   */
  showToast(message, type = 'info', options = {}) {
    const validTypes = ['info', 'success', 'warn', 'error'];
    const level = validTypes.includes(type) ? type : 'info';
    const duration = typeof options.duration === 'number' ? options.duration : 4500;
    const maxVisible = typeof options.maxVisible === 'number' ? options.maxVisible : this.maxVisibleToasts;

    let container = document.getElementById('toastContainer');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toastContainer';
      container.className = 'toast-container';
      container.setAttribute('aria-live', 'polite');
      container.setAttribute('aria-atomic', 'false');
      if (document.body) {
        document.body.appendChild(container);
      }
    }

    while (container.children.length >= maxVisible) {
      const oldest = container.firstElementChild || container.children[0];
      if (!oldest) break;
      oldest.remove();
    }

    const toast = document.createElement('div');
    toast.className = `toast toast-${level}`;
    toast.setAttribute('role', level === 'error' ? 'alert' : 'status');

    const textEl = document.createElement('span');
    textEl.className = 'toast-message';
    textEl.textContent = String(message || '');

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'toast-close';
    closeBtn.setAttribute('aria-label', 'Close notification');
    closeBtn.textContent = '×';

    let timerId = null;
    const dismiss = () => {
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
      if (toast.parentNode) {
        toast.remove();
      }
    };

    closeBtn.addEventListener('click', dismiss);

    toast.appendChild(textEl);
    toast.appendChild(closeBtn);
    container.appendChild(toast);

    if (duration > 0) {
      timerId = setTimeout(dismiss, duration);
    }

    return toast;
  }

  async init() {
    Logger.info('SYSTEM', 'Initializing AirGap Protocol v2.4.0...');

    // Register Service Worker with Active Auto-Update Detection
    if ('serviceWorker' in navigator) {
      try {
        const reg = await navigator.serviceWorker.register('./sw.js');
        Logger.success('PWA', 'Cache-First Service Worker active. 100% offline isolation guaranteed.');

        // Proactively check for newer versions when online
        reg.update();

        reg.addEventListener('updatefound', () => {
          const newWorker = reg.installing;
          if (newWorker) {
            newWorker.addEventListener('statechange', () => {
              if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                Logger.info('PWA', 'New application version detected. Updating cache...');
                newWorker.postMessage('SKIP_WAITING');
              }
            });
          }
        });

        let refreshing = false;
        navigator.serviceWorker.addEventListener('controllerchange', () => {
          if (!refreshing) {
            refreshing = true;
            window.location.reload();
          }
        });
      } catch (err) {
        Logger.warn('PWA', 'Service worker registration note: ' + err.message);
      }
    }

    // Initialize i18n
    i18n.init();
    this._bindI18nButtons();

    // Load persisted user preferences (theme, sound, volume)
    this._loadPreferences();

    // Initialize Web Workers
    this._initWorkers();

    // Initialize UI Elements & Event Listeners
    this._bindNavigation();
    this._bindTransmitterUI();
    this._bindReceiverUI();
    this._bindUtilitiesUI();
    this._bindSettingsAndLogs();
    this._bindClipboardPaste();

    // Initialize Logger Subscription
    this._initLogViewer();

    // Render Initial Interactive Test Pattern QR
    this._renderTestPattern();

    Logger.success('SYSTEM', 'AirGap Protocol ready. All cryptographic and fountain modules loaded.');
  }

  _vibrate(pattern) {
    try {
      if ('vibrate' in navigator) {
        navigator.vibrate(pattern);
      }
    } catch (e) {}
  }

  async _requestWakeLock() {
    try {
      if ('wakeLock' in navigator && !this.wakeLock) {
        this.wakeLock = await navigator.wakeLock.request('screen');
      }
    } catch (e) {}
  }

  async _releaseWakeLock() {
    try {
      if (this.wakeLock) {
        await this.wakeLock.release();
        this.wakeLock = null;
      }
    } catch (e) {}
  }

  _initWorkers() {
    try {
      this.txWorker = new Worker('./js/worker-encoder.js');
      this.txWorker.onmessage = (e) => this._handleTxWorkerMessage(e.data);
      this.txWorker.onerror = (e) => Logger.error('TX_WORKER', e.message);

      this.rxWorker = new Worker('./js/worker-decoder.js');
      this.rxWorker.onmessage = (e) => this._handleRxWorkerMessage(e.data);
      this.rxWorker.onerror = (e) => Logger.error('RX_WORKER', e.message);
    } catch (e) {
      Logger.error('SYSTEM', 'Web Workers initialization failed: ' + e.message);
    }
  }

  // --- AUDIO SYNTHESIZER ---
  _playTone(freq, type = 'sine', duration = 0.05, baseGain = 0.05) {
    if (!this.audioEnabled || this.audioVolume <= 0) return;
    try {
      if (!this.audioCtx) {
        this.audioCtx = new window.AudioContext();
      }
      if (this.audioCtx.state === 'suspended') {
        this.audioCtx.resume();
      }
      const osc = this.audioCtx.createOscillator();
      const gain = this.audioCtx.createGain();
      const finalGain = baseGain * this.audioVolume;
      osc.type = type;
      osc.frequency.setValueAtTime(freq, this.audioCtx.currentTime);
      gain.gain.setValueAtTime(finalGain, this.audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.0001, this.audioCtx.currentTime + duration);
      osc.connect(gain);
      gain.connect(this.audioCtx.destination);
      osc.start();
      osc.stop(this.audioCtx.currentTime + duration);
    } catch (e) {}
  }

  _playChimeSuccess() {
    this._vibrate([40, 60, 40, 60, 80]);
    if (!this.audioEnabled) return;
    this._playTone(523.25, 'triangle', 0.12, 0.15);
    setTimeout(() => this._playTone(659.25, 'triangle', 0.12, 0.15), 120);
    setTimeout(() => this._playTone(783.99, 'triangle', 0.15, 0.18), 240);
    setTimeout(() => this._playTone(1046.50, 'triangle', 0.35, 0.22), 360);
  }

  _playErrorTone() {
    this._vibrate([120, 80, 120]);
    if (!this.audioEnabled) return;
    this._playTone(220, 'sawtooth', 0.22, 0.18);
    setTimeout(() => this._playTone(165, 'sawtooth', 0.32, 0.20), 240);
  }

  // --- I18N & THEME ---
  _bindI18nButtons() {
    const langBtn = document.getElementById('langToggleBtn');
    if (langBtn) {
      langBtn.addEventListener('click', () => {
        this._vibrate(10);
        const next = i18n.currentLang === 'it' ? 'en' : 'it';
        i18n.setLanguage(next);
        langBtn.textContent = next.toUpperCase();
        const fpsWarning = document.getElementById('txFpsWarning');
        if (fpsWarning) fpsWarning.textContent = i18n.t('txFpsWarning');
        this._updateTxUIState({ silent: true });
        this._updateRxUIState({ silent: true });
        this.rxLastDrawnCount = 0;
        this.rxCanvasDirty = true;
        this._renderConstellation(true, true);
        if (this.txState === 'IDLE' && !this.txMeta) {
          this._renderTestPattern();
        }
      });
      langBtn.textContent = i18n.currentLang.toUpperCase();
    }
  }

  _bindNavigation() {
    const tablist = document.querySelector('.tab-bar [role="tablist"]') || document.querySelector('.tab-bar');
    if (typeof AriaTablist === 'function' && tablist) {
      this.tablist = new AriaTablist(tablist, {
        onChange: (targetTab) => {
          this._vibrate(10);
          if (targetTab !== 'rx' && this.scanner && this.scanner.isScanning) {
            this._stopReceiverCamera();
          }
          if (targetTab === 'rx' && !this.rxResizeObserver) {
            this._onConstellationResize();
          }
        }
      });
    }
  }

  _bindClipboardPaste() {
    document.addEventListener('paste', async (e) => {
      // If user pastes on transmitter tab
      const txPanel = document.getElementById('panel-tx');
      if (!txPanel || !txPanel.classList.contains('active')) return;

      if (e.clipboardData && e.clipboardData.files && e.clipboardData.files.length > 0) {
        this._vibrate(15);
        this._loadTxFiles(Array.from(e.clipboardData.files));
        Logger.info('TX', i18n.t('clipboardPastedNotice'));
      } else {
        const text = e.clipboardData.getData('text');
        if (text && text.trim().length > 0) {
          this._vibrate(15);
          const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
          const file = new File([blob], `pasted_text_${Date.now().toString().substr(-4)}.txt`, { type: 'text/plain' });
          this._loadTxFiles([file]);
          Logger.info('TX', i18n.t('clipboardPastedNotice'));
        }
      }
    });
  }

  // ==========================================
  // TRANSMITTER (TX) CONTROLLER
  // ==========================================
  _bindTransmitterUI() {
    const dropzone = document.getElementById('txDropzone');
    const fileInput = document.getElementById('txFileInput');
    const btnStart = document.getElementById('btnStartTx');
    const btnPause = document.getElementById('btnPauseTx');
    const btnStop = document.getElementById('btnStopTx');
    const btnStepNext = document.getElementById('btnStepNext');
    const btnStepPrev = document.getElementById('btnStepPrev');
    const btnReset = document.getElementById('btnResetTx');
    const fpsSlider = document.getElementById('txFpsSlider');
    const fpsVal = document.getElementById('txFpsVal');
    const fpsWarning = document.getElementById('txFpsWarning');
    const chunkSelect = document.getElementById('txChunkSizeSelect');
    const eccSelect = document.getElementById('txEccSelect');
    const compressToggle = document.getElementById('txCompressToggle');
    const stopAt100Toggle = document.getElementById('txStopAt100Toggle');

    // Locked settings notice during stream
    const lockedContainer = document.getElementById('txLockedSettingsArea');
    if (lockedContainer) {
      lockedContainer.addEventListener('click', (e) => {
        if (this.txState === 'STREAMING' || this.txState === 'PAUSED') {
          if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.closest('.toggle-switch')) {
            this.showToast(i18n.t('settingsLockedToast'), 'warn');
          }
        }
      });
    }

    // Drag & Drop
    ['dragenter', 'dragover'].forEach(name => {
      dropzone.addEventListener(name, (e) => { e.preventDefault(); dropzone.classList.add('dragover'); });
    });
    ['dragleave', 'drop'].forEach(name => {
      dropzone.addEventListener(name, (e) => { e.preventDefault(); dropzone.classList.remove('dragover'); });
    });
    dropzone.addEventListener('drop', (e) => {
      if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        this._loadTxFiles(Array.from(e.dataTransfer.files));
      }
    });
    fileInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files.length > 0) {
        this._loadTxFiles(Array.from(e.target.files));
      }
    });

    // Tuning Controls
    fpsSlider.addEventListener('input', (e) => {
      this.txFps = parseInt(e.target.value, 10);
      fpsVal.textContent = `${this.txFps} FPS`;
      if (this.txFps > 25) {
        const fpsWarnText = i18n.t('txFpsWarning');
        fpsWarning.textContent = fpsWarnText;
        fpsWarning.style.display = 'block';
        if (!this._txFpsWarningAnnounced) {
          this._txFpsWarningAnnounced = true;
          if (typeof AirgapA11y !== 'undefined') {
            AirgapA11y.announcePolite(fpsWarnText, 'tx-fps-warning', { forceRepeat: true });
          }
        }
        Logger.warn('TX', `High FPS selected (${this.txFps} FPS). May challenge slower smartphone cameras.`);
      } else {
        fpsWarning.style.display = 'none';
        this._txFpsWarningAnnounced = false;
      }
      this._updateTxEta();
      if (this.txState === 'STREAMING') {
        this._restartTxTimer();
      }
    });

    chunkSelect.addEventListener('change', (e) => {
      this.txChunkSize = parseInt(e.target.value, 10);
      if (this.txFiles.length > 0) {
        this._reencodeTxFiles();
      } else {
        this._renderTestPattern();
      }
    });

    eccSelect.addEventListener('change', (e) => {
      this.txEcc = e.target.value;
      if (this.txMeta) {
        this._requestNextTxPacket();
      } else {
        this._renderTestPattern();
      }
    });

    compressToggle.addEventListener('change', (e) => {
      this.txCompress = e.target.checked;
      if (this.txFiles.length > 0) this._reencodeTxFiles();
    });

    if (stopAt100Toggle) {
      stopAt100Toggle.checked = this.txStopAt100;
      stopAt100Toggle.addEventListener('change', (e) => {
        this.txStopAt100 = e.target.checked;
      });
    }

    // Buttons
    btnStart.addEventListener('click', () => { this._vibrate(15); this._startTxStreaming(); });
    btnPause.addEventListener('click', () => { this._vibrate(15); this._pauseTxStreaming(); });
    btnStop.addEventListener('click', () => { this._vibrate(15); this._stopTxStreaming(); });
    btnStepNext.addEventListener('click', () => { this._vibrate(10); this._stepTxFrame(1); });
    btnStepPrev.addEventListener('click', () => { this._vibrate(10); this._stepTxFrame(-1); });
    btnReset.addEventListener('click', () => { this._vibrate(15); this._resetTx(); });
  }

  _renderTestPattern() {
    if (this.txMeta) return;
    const canvas = document.getElementById('txQrCanvas');
    if (!canvas) return;

    try {
      const demoPayload = new TextEncoder().encode(`AIRGAP PROTOCOL TEST PATTERN | ECC: ${this.txEcc} | DENSITY: ${this.txChunkSize}B | SYSTEMATIC GF(2)`);
      QREngine.render(demoPayload, canvas, {
        ecc: this.txEcc,
        size: 380,
        margin: 3
      });
      this._txCanvasPhase = 'DEMO';
      if (typeof AirgapA11y !== 'undefined') {
        AirgapA11y.updateCanvasDescription(canvas, {
          label: i18n.t('txCanvasLabel'),
          descriptionId: 'txQrCanvasDesc',
          description: i18n.t('txCanvasDescDemo', { ecc: this.txEcc, density: this.txChunkSize }),
          fallbackText: i18n.t('txCanvasFallback')
        });
      }
    } catch (e) {}
  }

  async _loadTxFiles(fileList) {
    if (!fileList || fileList.length === 0) return;

    const mergedList = [...this.txFiles, ...fileList];
    let totalSize = mergedList.reduce((acc, f) => acc + f.size, 0);

    const MAX_PAYLOAD_BYTES = 100 * 1024 * 1024;
    const WARN_PAYLOAD_BYTES = 30 * 1024 * 1024;

    const warnBanner = document.getElementById('txSizeWarningBanner');
    const errBanner = document.getElementById('txSizeErrorBanner');
    const fileInput = document.getElementById('txFileInput');

    const prevTxFiles = this.txFiles;
    const prevTxState = this.txState;

    const rejectOverLimit = (sizeBytes) => {
      const errText = i18n.t('errorOver100Mb', { size: AirgapUtilities.formatBytes(sizeBytes) });
      if (errBanner) {
        const msgEl = errBanner.querySelector ? errBanner.querySelector('[data-banner-message]') : null;
        if (msgEl) {
          msgEl.textContent = errText;
        } else {
          errBanner.textContent = errText;
        }
        errBanner.style.display = 'flex';
      }
      if (fileInput) {
        fileInput.value = '';
      }
      if (typeof AirgapA11y !== 'undefined') {
        AirgapA11y.announceAssertive(errText, 'tx-size-error', { forceRepeat: true });
      }
      this.showToast(errText, 'error');
      Logger.error('TX', `Ingestion blocked: Total size (${AirgapUtilities.formatBytes(sizeBytes)}) exceeds 100 MB limit.`);
      this.txFiles = prevTxFiles;
      if (this.txState === 'ENCODING') {
        this.txState = prevTxState;
        this._updateTxUIState();
      }
    };

    // Fast-fail Check > 100 MB Limit BEFORE mutating this.txFiles or allocating archive buffers
    if (totalSize > MAX_PAYLOAD_BYTES) {
      rejectOverLimit(totalSize);
      return;
    }

    if (warnBanner) warnBanner.style.display = 'none';
    if (errBanner) errBanner.style.display = 'none';

    this.txFiles = mergedList;

    this.txState = 'ENCODING';
    this._updateTxUIState();

    let combinedBuffer;
    let fileName;
    let mimeType;

    if (this.txFiles.length === 1) {
      const f = this.txFiles[0];
      fileName = f.name;
      mimeType = f.type || 'application/octet-stream';
      combinedBuffer = await f.arrayBuffer();
    } else {
      fileName = `bundle_${this.txFiles.length}_files.zip`;
      mimeType = 'application/zip';

      const zipBlob = await AirgapUtilities.createZipBundle(
        this.txFiles.map(f => ({ name: f.name, blob: f }))
      );
      totalSize = zipBlob.size;

      // Enforce 100 MB Limit after ZIP container overhead
      if (totalSize > MAX_PAYLOAD_BYTES) {
        rejectOverLimit(totalSize);
        return;
      }

      combinedBuffer = await zipBlob.arrayBuffer();
    }

    if (totalSize > WARN_PAYLOAD_BYTES) {
      const warnText = i18n.t('warnOver30Mb');
      if (warnBanner) {
        warnBanner.textContent = warnText;
        warnBanner.style.display = 'block';
      }
      if (typeof AirgapA11y !== 'undefined') {
        AirgapA11y.announcePolite(warnText, 'tx-size-warning');
      }
      Logger.warn('TX', `Large file warning: ${AirgapUtilities.formatBytes(totalSize)} may take several minutes optically.`);
    }

    Logger.info('TX', `File ingested: ${fileName} (${AirgapUtilities.formatBytes(totalSize)})`);

    this.txWorker.postMessage({
      type: 'INIT_ENCODER',
      payload: {
        fileBuffer: combinedBuffer,
        fileName,
        fileSize: totalSize,
        mimeType,
        chunkSize: this.txChunkSize,
        isCompressed: this.txCompress
      }
    }, [combinedBuffer]);
  }

  _removeFileAtIndex(index) {
    this._vibrate(10);
    this.txFiles.splice(index, 1);
    if (this.txFiles.length > 0) {
      this._reencodeTxFiles();
    } else {
      this._resetTx();
    }
  }

  _reencodeTxFiles() {
    if (this.txFiles.length > 0) {
      this._stopTxStreaming();
      const filesCopy = [...this.txFiles];
      this.txFiles = [];
      this._loadTxFiles(filesCopy);
    }
  }

  _handleTxWorkerMessage(msg) {
    const { type, payload } = msg;

    switch (type) {
      case 'ENCODER_READY':
        this.txMeta = payload;
        this.txPacketIndex = 0;
        this.txDataPacketIndex = 0;
        this.txLastDataBlockIndex = -1;
        this.txState = 'IDLE';
        this._displayTxMetadata(payload);
        this._updateTxUIState();
        this._updateTxEta();
        this._requestNextTxPacket();
        Logger.success('TX', `Fountain ready: K=${payload.totalBlocksK} blocks, SHA-256=${payload.sha256.substring(0, 16)}...`);
        break;

      case 'PACKET_GENERATED':
        this._renderTxPacket(payload);
        break;

      case 'ENCODER_ERROR':
        Logger.error('TX', 'Encoder error: ' + payload.error);
        this.txState = 'IDLE';
        this._updateTxUIState();
        break;
    }
  }

  _displayTxMetadata(meta) {
    const metaCard = document.getElementById('txFileMetaCard');
    const fileListEl = document.getElementById('txFileListContainer');
    
    fileListEl.replaceChildren();
    this.txFiles.forEach((f, idx) => {
      const row = document.createElement('div');
      row.className = 'file-list-item';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'file-list-name';
      nameSpan.title = f.name;
      nameSpan.textContent = `📄 ${f.name}`;

      const sizeSpan = document.createElement('span');
      sizeSpan.className = 'file-list-size';
      sizeSpan.textContent = AirgapUtilities.formatBytes(f.size);

      const removeBtn = document.createElement('button');
      removeBtn.className = 'btn-remove-file';
      removeBtn.dataset.idx = String(idx);
      removeBtn.title = 'Remove file';
      removeBtn.textContent = '✖';
      removeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._removeFileAtIndex(idx);
      });

      row.append(nameSpan, sizeSpan, removeBtn);
      fileListEl.appendChild(row);
    });

    const origFormatted = AirgapUtilities.formatBytes(meta.origSize);
    const compFormatted = AirgapUtilities.formatBytes(meta.compressedSize);
    const compSavings = meta.isCompressed ? ` → ${compFormatted} (-${Math.round((1 - meta.compressedSize / meta.origSize) * 100)}%)` : '';

    document.getElementById('txMetaName').textContent = meta.fileName;
    document.getElementById('txMetaSize').textContent = `${origFormatted}${compSavings}`;
    document.getElementById('txMetaSha').textContent = meta.sha256;
    document.getElementById('txMetaK').textContent = meta.totalBlocksK;
    metaCard.style.display = 'block';
  }

  _updateTxEta() {
    const etaEl = document.getElementById('txTelemetryEta');
    const durationWarn = document.getElementById('txDurationWarningBanner');
    if (!this.txMeta || this.txFps <= 0) {
      if (etaEl) etaEl.textContent = '0:00';
      if (durationWarn) durationWarn.style.display = 'none';
      return;
    }

    const totalSecs = Math.ceil(this.txMeta.totalBlocksK / this.txFps);
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;
    const timeStr = `${mins}:${String(secs).padStart(2, '0')}`;
    if (etaEl) etaEl.textContent = timeStr;

    if (totalSecs > 180 && durationWarn) {
      const durationText = i18n.t('warnHighDuration', { duration: timeStr });
      durationWarn.textContent = durationText;
      durationWarn.style.display = 'block';
      if (typeof AirgapA11y !== 'undefined') {
        AirgapA11y.announcePolite(durationText, 'tx-duration-warning');
      }
      Logger.warn('TX', `Estimated transmission duration is high (${timeStr}). Consider increasing FPS or compression.`);
    } else if (durationWarn) {
      durationWarn.style.display = 'none';
    }
  }

  _startTxStreaming() {
    if (!this.txMeta) return;
    this.txState = 'STREAMING';
    this.txStartTime = Date.now();
    this.txBytesStreamed = 0;
    this._requestWakeLock();
    this._updateTxUIState();
    this._restartTxTimer();
    Logger.info('TX', `Optical broadcast started at ${this.txFps} FPS.`);
  }

  _getTxClosingManifestFrame(totalBlocksK) {
    const K = Math.max(1, totalBlocksK);
    const interval = this.txManifestInterval;
    const lastSystematicFrame = K + Math.floor((K - 1) / interval);
    return lastSystematicFrame + 1;
  }

  _getTxScheduleEntry(frameIndex, totalBlocksK) {
    const K = Math.max(1, totalBlocksK);
    const interval = this.txManifestInterval;
    const groupSize = interval + 1;
    const lastSystematicFrame = K + Math.floor((K - 1) / interval);
    const closingManifestFrame = lastSystematicFrame + 1;

    if (frameIndex <= lastSystematicFrame) {
      if (frameIndex % groupSize === 0) {
        return {
          includeManifest: true,
          packetIndex: 0xFFFFFFFF,
          isClosingManifest: false
        };
      }
      const dataBlockIndex = frameIndex - Math.floor(frameIndex / groupSize) - 1;
      return {
        includeManifest: false,
        packetIndex: dataBlockIndex,
        isClosingManifest: false
      };
    }

    if (frameIndex === closingManifestFrame) {
      return {
        includeManifest: true,
        packetIndex: 0xFFFFFFFF,
        isClosingManifest: true
      };
    }

    const repairPhaseOffset = frameIndex - closingManifestFrame;
    if (repairPhaseOffset % groupSize === 0) {
      return {
        includeManifest: true,
        packetIndex: 0xFFFFFFFF,
        isClosingManifest: false
      };
    }

    const repairOffset = repairPhaseOffset - Math.floor(repairPhaseOffset / groupSize) - 1;
    return {
      includeManifest: false,
      packetIndex: K + repairOffset,
      isClosingManifest: false
    };
  }

  _restartTxTimer() {
    if (this.txTimer) clearInterval(this.txTimer);
    const intervalMs = Math.max(16, Math.floor(1000 / this.txFps));
    this.txTimer = setInterval(() => {
      if (!this.txMeta) return;
      const closingManifestFrame = this._getTxClosingManifestFrame(this.txMeta.totalBlocksK);
      if (this.txStopAt100 && this.txPacketIndex > closingManifestFrame) {
        this._pauseTxStreaming();
        const statusText = document.getElementById('txStatusText');
        const completeMsg = i18n.t('txStatusComplete100');
        if (statusText) statusText.textContent = completeMsg;
        if (typeof AirgapA11y !== 'undefined') {
          AirgapA11y.announcePolite(completeMsg, 'tx-status');
        }
        return;
      }
      this._requestNextTxPacket();
      this.txPacketIndex++;
    }, intervalMs);
  }

  _pauseTxStreaming() {
    if (this.txState !== 'STREAMING') return;
    this.txState = 'PAUSED';
    if (this.txTimer) {
      clearInterval(this.txTimer);
      this.txTimer = null;
    }
    this._updateTxUIState();
    Logger.info('TX', `Transmission frozen at frame #${this.txPacketIndex}`);
  }

  _stopTxStreaming() {
    this.txState = 'STOPPED';
    if (this.txTimer) {
      clearInterval(this.txTimer);
      this.txTimer = null;
    }
    this.txPacketIndex = 0;
    this.txDataPacketIndex = 0;
    this.txLastDataBlockIndex = -1;
    this._releaseWakeLock();
    this._updateTxUIState();
    Logger.info('TX', 'Transmission stopped.');
  }

  _stepTxFrame(delta) {
    if (!this.txMeta) return;
    if (this.txTimer) {
      clearInterval(this.txTimer);
      this.txTimer = null;
    }
    this.txState = 'PAUSED';
    this.txPacketIndex = Math.max(0, this.txPacketIndex + delta);
    this._requestNextTxPacket();
    this._updateTxUIState();
  }

  _resetTx() {
    this._stopTxStreaming();
    this.txFiles = [];
    this.txMeta = null;
    this.txState = 'IDLE';
    this.txPacketIndex = 0;
    this.txDataPacketIndex = 0;
    this.txLastDataBlockIndex = -1;
    this.txBytesStreamed = 0;

    document.getElementById('txFileMetaCard').style.display = 'none';
    document.getElementById('txSizeWarningBanner').style.display = 'none';
    document.getElementById('txSizeErrorBanner').style.display = 'none';
    document.getElementById('txDurationWarningBanner').style.display = 'none';
    document.getElementById('txTelemetryPacket').textContent = '#0';
    document.getElementById('txTelemetryProgress').textContent = '0%';
    document.getElementById('txTelemetryFountain').textContent = '0';
    document.getElementById('txTelemetryRate').textContent = '0.0 KB/s';
    document.getElementById('txTelemetryEta').textContent = '0:00';

    const fileInput = document.getElementById('txFileInput');
    if (fileInput) fileInput.value = '';

    this._renderTestPattern();
    this._updateTxUIState();
    Logger.info('TX', 'Transmitter reset to clean state.');
  }

  _requestNextTxPacket() {
    if (!this.txWorker || !this.txMeta) return;

    const schedule = this._getTxScheduleEntry(this.txPacketIndex, this.txMeta.totalBlocksK);
    if (!schedule.includeManifest) {
      this.txDataPacketIndex = schedule.packetIndex + 1;
    }

    this.txWorker.postMessage({
      type: 'GET_PACKET',
      payload: {
        packetIndex: schedule.packetIndex,
        includeManifest: schedule.includeManifest
      }
    });
  }

  _renderTxPacket(packetPayload) {
    const rawUint8 = new Uint8Array(packetPayload.packetData);
    const canvas = document.getElementById('txQrCanvas');
    
    try {
      QREngine.render(rawUint8, canvas, {
        ecc: this.txEcc,
        size: 380,
        margin: 3
      });

      this.txBytesStreamed += rawUint8.byteLength;

      const pktEl = document.getElementById('txTelemetryPacket');
      const progEl = document.getElementById('txTelemetryProgress');
      const fountainEl = document.getElementById('txTelemetryFountain');
      const rateEl = document.getElementById('txTelemetryRate');

      const isManifest = (packetPayload.flags & FLAGS.MANIFEST) !== 0 || packetPayload.packetIndex === 0xFFFFFFFF;
      const K = this.txMeta.totalBlocksK;
      let nextPhase = 'SYSTEMATIC';

      if (isManifest) {
        nextPhase = 'MANIFEST';
        pktEl.textContent = 'MANIFEST';
        const dataEmitted = this.txLastDataBlockIndex + 1;
        if (dataEmitted <= 0) {
          progEl.textContent = `0% (0/${K})`;
          fountainEl.textContent = '0';
        } else if (dataEmitted <= K) {
          const pct = Math.min(100, Math.round((dataEmitted / K) * 100));
          progEl.textContent = `${pct}% (${dataEmitted}/${K})`;
          fountainEl.textContent = '0';
        } else {
          progEl.textContent = '100% (Completed)';
          fountainEl.textContent = `+${dataEmitted - K}`;
        }
      } else {
        this.txLastDataBlockIndex = packetPayload.packetIndex;
        const frameNum = packetPayload.packetIndex + 1;
        if (frameNum <= K) {
          nextPhase = 'SYSTEMATIC';
          pktEl.textContent = `#${frameNum}`;
          const pct = Math.min(100, Math.round((frameNum / K) * 100));
          progEl.textContent = `${pct}% (${frameNum}/${K})`;
          fountainEl.textContent = '0';
        } else {
          nextPhase = 'FOUNTAIN';
          pktEl.textContent = `FOUNTAIN`;
          progEl.textContent = '100% (Completed)';
          const repairCount = frameNum - K;
          fountainEl.textContent = `+${repairCount}`;
        }
      }

      // Only update canvas description on phase transitions (never at 60 FPS)
      if (nextPhase !== this._txCanvasPhase && typeof AirgapA11y !== 'undefined') {
        this._txCanvasPhase = nextPhase;
        this._updateTxCanvasA11y(nextPhase);
      }

      const elapsedSec = Math.max(0.1, (Date.now() - this.txStartTime) / 1000);
      const realRateKBs = ((this.txBytesStreamed / 1024) / elapsedSec).toFixed(1);
      rateEl.textContent = `${realRateKBs} KB/s`;

    } catch (e) {
      Logger.warn('TX', 'QR Rendering error: ' + e.message);
    }
  }

  _updateTxCanvasA11y(phaseOverride) {
    if (typeof AirgapA11y === 'undefined') return;
    const canvas = document.getElementById('txQrCanvas');
    if (!canvas) return;

    const name = this.txMeta ? this.txMeta.fileName : '';
    const blocks = this.txMeta ? this.txMeta.totalBlocksK : 0;
    const phase = phaseOverride || this._txCanvasPhase || 'SYSTEMATIC';
    let description;

    if (!this.txMeta || this.txState === 'IDLE') {
      description = i18n.t('txCanvasDescDemo', { ecc: this.txEcc, density: this.txChunkSize });
    } else if (this.txState === 'PAUSED') {
      description = i18n.t('txCanvasDescPaused', { name, frame: this.txPacketIndex });
    } else if (this.txState === 'STOPPED') {
      description = i18n.t('txCanvasDescStopped', { name });
    } else if (phase === 'MANIFEST') {
      description = i18n.t('txCanvasDescManifest', { name, blocks });
    } else {
      const phaseLabel = phase === 'FOUNTAIN'
        ? i18n.t('txCanvasPhaseFountain')
        : i18n.t('txCanvasPhaseSystematic');
      description = i18n.t('txCanvasDescStreaming', { name, fps: this.txFps, phase: phaseLabel });
    }

    AirgapA11y.updateCanvasDescription(canvas, {
      label: i18n.t('txCanvasLabel'),
      descriptionId: 'txQrCanvasDesc',
      description,
      fallbackText: i18n.t('txCanvasFallback')
    });
  }

  _updateTxUIState(options) {
    const silent = options && options.silent;
    const btnStart = document.getElementById('btnStartTx');
    const btnPause = document.getElementById('btnPauseTx');
    const btnStop = document.getElementById('btnStopTx');
    const statusText = document.getElementById('txStatusText');
    const fpsSlider = document.getElementById('txFpsSlider');
    const chunkSelect = document.getElementById('txChunkSizeSelect');
    const eccSelect = document.getElementById('txEccSelect');
    const compressToggle = document.getElementById('txCompressToggle');
    const stopAt100Toggle = document.getElementById('txStopAt100Toggle');

    const hasFile = !!this.txMeta;
    const isStreamingOrPaused = this.txState === 'STREAMING' || this.txState === 'PAUSED';

    btnStart.disabled = !hasFile || this.txState === 'STREAMING';
    btnPause.disabled = !hasFile || this.txState !== 'STREAMING';
    btnStop.disabled = !hasFile || !isStreamingOrPaused;

    fpsSlider.disabled = isStreamingOrPaused;
    chunkSelect.disabled = isStreamingOrPaused;
    eccSelect.disabled = isStreamingOrPaused;
    compressToggle.disabled = isStreamingOrPaused;
    stopAt100Toggle.disabled = isStreamingOrPaused;

    let statusMsg = '';
    switch (this.txState) {
      case 'IDLE':
        statusMsg = i18n.t('txStatusIdle');
        break;
      case 'ENCODING':
        statusMsg = i18n.t('txStatusEncoding');
        break;
      case 'STREAMING':
        statusMsg = i18n.t('txStatusStreaming');
        break;
      case 'PAUSED':
        statusMsg = i18n.t('txStatusPaused');
        break;
      case 'STOPPED':
        statusMsg = i18n.t('txStatusStopped');
        break;
    }
    if (statusText && statusMsg) {
      statusText.textContent = statusMsg;
    }
    if (!silent && statusMsg && typeof AirgapA11y !== 'undefined') {
      AirgapA11y.announcePolite(statusMsg, 'tx-status');
    }
    this._updateTxCanvasA11y();
  }

  // ==========================================
  // RECEIVER (RX) CONTROLLER
  // ==========================================
  _bindReceiverUI() {
    const video = document.getElementById('rxVideo');
    const canvas = document.getElementById('rxProcessCanvas');
    const btnStartCam = document.getElementById('btnStartCam');
    const btnStopCam = document.getElementById('btnStopCam');
    const btnTorch = document.getElementById('btnTorchToggle');
    const btnInvert = document.getElementById('btnInvertToggle');
    const camSelect = document.getElementById('rxCameraSelect');
    const btnUploadSnapshot = document.getElementById('btnRxUploadSnapshot');
    const fileUpload = document.getElementById('rxSnapshotInput');
    const btnDownload = document.getElementById('btnDownloadReconstructed');
    const btnResetSession = document.getElementById('btnResetRxSession');
    const btnNewTransfer = document.getElementById('btnRxNewTransfer');
    const btnResetRx = document.getElementById('btnResetRx');
    const btnNewTransferRx = document.getElementById('btnNewTransferRx');

    this.scanner = new QRScanner(video, canvas, (packetBuffer) => {
      this._onOpticalPacketDetected(packetBuffer);
    });

    this._syncRxCameraControls(false);
    this._initConstellationResizeObserver();

    const rxErrorBanner = document.getElementById('rxErrorBanner');
    const rxBtnErrorSnapshot = document.getElementById('rxBtnErrorSnapshot');
    if (rxBtnErrorSnapshot && fileUpload) {
      rxBtnErrorSnapshot.addEventListener('click', () => {
        this._vibrate(10);
        fileUpload.click();
      });
    }

    btnStartCam.addEventListener('click', async () => {
      this._vibrate(15);
      try {
        const deviceId = camSelect.value || null;
        await this.scanner.startCamera(deviceId);
        if (rxErrorBanner) rxErrorBanner.style.display = 'none';
        this.rxState = 'SCANNING';
        const cameraWrapper = document.querySelector('.camera-wrapper');
        if (cameraWrapper) cameraWrapper.classList.add('scanning');
        this._requestWakeLock();
        this._syncRxCameraControls(true);
        this._updateRxUIState();
        btnStartCam.style.display = 'none';
        btnStopCam.style.display = 'inline-block';
        Logger.info('RX', 'Optical video scanner started.');
        this._refreshCameraList();
      } catch (err) {
        this.rxState = 'ERROR';
        this._syncRxCameraControls(false);
        this._updateRxUIState();
        Logger.error('RX', 'Camera permission error: ' + err.message);
        if (rxErrorBanner) {
          const msgEl = rxErrorBanner.querySelector ? rxErrorBanner.querySelector('[data-banner-message]') : null;
          if (msgEl) {
            msgEl.textContent = i18n.t('errorCameraHttpsGuidance');
          }
          rxErrorBanner.style.display = 'flex';
        }
        this.showToast(i18n.t('errorCameraPermission'), 'error');
      }
    });

    btnStopCam.addEventListener('click', () => {
      this._vibrate(15);
      this._stopReceiverCamera();
    });

    btnTorch.addEventListener('click', async () => {
      if (!this.scanner.isScanning) return;
      this._vibrate(10);
      const active = await this.scanner.toggleTorch();
      syncToggleButton(btnTorch, active);
      if (!active && !this.scanner.currentTrack?.getCapabilities?.()?.torch) {
        Logger.warn('RX', 'Torch/Flash not supported on this camera device.');
        this.showToast(i18n.t('torchNotAvailable'), 'warn');
      }
    });

    btnInvert.addEventListener('click', () => {
      if (!this.scanner.isScanning) return;
      this._vibrate(10);
      this.scanner.setInvertScanning(!this.scanner.isInverted);
      syncToggleButton(btnInvert, this.scanner.isInverted);
    });

    if (btnResetSession) {
      btnResetSession.addEventListener('click', () => {
        this._vibrate(15);
        this._requestResetReceiverSession();
      });
    }

    if (btnNewTransfer) {
      btnNewTransfer.addEventListener('click', () => {
        this._vibrate(15);
        this._requestResetReceiverSession();
      });
    }

    camSelect.addEventListener('change', () => {
      if (this.scanner.isScanning) {
        this.scanner.startCamera(camSelect.value);
      }
    });

    if (btnUploadSnapshot && fileUpload) {
      btnUploadSnapshot.addEventListener('click', () => {
        this._vibrate(10);
        fileUpload.click();
      });
    }

    fileUpload.addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      if (files.length === 0) return;

      let decodedCount = 0;
      let failedCount = 0;

      try {
        for (const file of files) {
          try {
            const success = await this.scanner.scanImageFile(file);
            if (success) {
              decodedCount++;
            } else {
              failedCount++;
              Logger.warn('RX', `No valid QR code detected in uploaded snapshot: ${file.name}`);
            }
          } catch (err) {
            failedCount++;
            Logger.warn('RX', `Failed to read snapshot ${file.name}: ${err.message}`);
          }
        }
      } finally {
        e.target.value = '';
      }

      const total = files.length;
      if (failedCount === 0 && decodedCount > 0) {
        this._setRxSnapshotFeedback(
          i18n.t('rxSnapshotDecodedAll', { decoded: decodedCount, total }),
          'success'
        );
      } else if (decodedCount > 0 && failedCount > 0) {
        this._setRxSnapshotFeedback(
          i18n.t('rxSnapshotDecodedPartial', { decoded: decodedCount, failed: failedCount, total }),
          'warning'
        );
      } else {
        this._setRxSnapshotFeedback(
          i18n.t('rxSnapshotDecodedNone', { failed: failedCount, total }),
          'warning'
        );
      }

      const statusText = document.getElementById('rxStatusText');
      if (decodedCount === 0) {
        const msg = i18n.t('rxSnapshotBatchZero', { total });
        if (statusText) {
          statusText.textContent = msg;
          statusText.classList.add('status-warn');
        }
        Logger.warn('RX', `No valid QR code detected in ${total} uploaded snapshot(s).`);
      } else {
        const msg = i18n.t('rxSnapshotBatchSummary', {
          total,
          decoded: decodedCount,
          failed: failedCount
        });
        if (statusText) {
          statusText.textContent = msg;
          statusText.classList.remove('status-warn');
        }
        Logger.info('RX', msg);
      }
    });

    const triggerResetRx = () => {
      this._vibrate(15);
      if (this.rxWorker) {
        this.rxWorker.postMessage({ type: 'RESET_DECODER' });
      } else {
        this._resetReceiverState();
      }
    };

    if (btnResetRx) {
      btnResetRx.addEventListener('click', triggerResetRx);
    }
    if (btnNewTransferRx) {
      btnNewTransferRx.addEventListener('click', triggerResetRx);
    }

    btnDownload.addEventListener('click', () => {
      this._vibrate([20, 40, 20]);
      if (this.rxState === 'COMPLETED' && this.rxCompletedBlob) {
        const url = URL.createObjectURL(this.rxCompletedBlob);
        const a = document.createElement('a');
        a.href = url;
        a.download = this.rxCompletedName || 'airgap-received.bin';
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
          document.body.removeChild(a);
          URL.revokeObjectURL(url);
        }, 200);
        Logger.success('RX', `Saved reconstructed file: ${a.download}`);
      }
    });
  }

  async _refreshCameraList() {
    const camSelect = document.getElementById('rxCameraSelect');
    const devices = await this.scanner.getCameraList();
    if (devices.length > 0) {
      camSelect.innerHTML = '';
      devices.forEach((d, idx) => {
        const opt = document.createElement('option');
        opt.value = d.deviceId;
        opt.textContent = d.label || `Camera ${idx + 1}`;
        camSelect.appendChild(opt);
      });
      camSelect.style.display = 'inline-block';
    }
  }

  _syncRxCameraControls(isScanning) {
    const wrapper = typeof document.querySelector === 'function'
      ? document.querySelector('#panel-rx .camera-wrapper')
      : null;
    if (wrapper) {
      wrapper.classList.toggle('scanning', Boolean(isScanning));
    }
    const btnTorch = document.getElementById('btnTorchToggle');
    const btnInvert = document.getElementById('btnInvertToggle');
    if (btnTorch) {
      btnTorch.disabled = !isScanning;
      btnTorch.setAttribute('aria-disabled', String(!isScanning));
      if (!isScanning) btnTorch.classList.remove('active');
    }
    if (btnInvert) {
      btnInvert.disabled = !isScanning;
      btnInvert.setAttribute('aria-disabled', String(!isScanning));
      if (!isScanning) btnInvert.classList.remove('active');
    }
  }

  _setRxSnapshotFeedback(message, variant) {
    const el = document.getElementById('rxSnapshotFeedback');
    if (!el) return;
    if (!message || !variant) {
      el.textContent = '';
      el.className = 'snapshot-feedback';
      return;
    }
    el.textContent = message;
    el.className = `snapshot-feedback visible ${variant}`;
  }

  _requestResetReceiverSession() {
    if (this.rxWorker) {
      this.rxWorker.postMessage({ type: 'RESET_DECODER' });
    } else {
      this._onDecoderResetDone();
    }
  }

  _onDecoderResetDone() {
    this._resetReceiverState();
    this._setRxSnapshotFeedback('', null);
  }

  _stopReceiverCamera(nextState = 'STANDBY') {
    if (this.scanner) {
      this.scanner.stopCamera();
    }
    this._syncRxCameraControls(false);
    this.rxState = nextState;
    const cameraWrapper = typeof document.querySelector === 'function'
      ? document.querySelector('.camera-wrapper')
      : null;
    if (cameraWrapper) cameraWrapper.classList.remove('scanning');
    this._releaseWakeLock();
    this._updateRxUIState();
    const btnStart = document.getElementById('btnStartCam');
    const btnStop = document.getElementById('btnStopCam');
    if (btnStart) btnStart.style.display = 'inline-block';
    if (btnStop) btnStop.style.display = 'none';
    const btnTorch = document.getElementById('btnTorchToggle');
    if (btnTorch && typeof syncToggleButton === 'function') {
      syncToggleButton(btnTorch, false);
    }
    Logger.info('RX', 'Optical scanner stopped.');
  }

  _resetReceiverState() {
    this._cancelPendingRxTelemetry();
    if (this.scanner && this.scanner.isScanning) {
      this._stopReceiverCamera('STANDBY');
    } else {
      this.rxState = 'STANDBY';
      this._releaseWakeLock();
      this._updateRxUIState();
    }

    this.rxMeta = null;
    this.rxFileId = null;
    this.rxStartTime = 0;
    this.rxPacketsHistory = [];
    this.rxCompletedBlob = null;
    this.rxCompletedName = '';
    this.rxDroppedCount = 0;
    this.rxBlockMap = null;
    this.rxLastMarkedCount = 0;
    this.rxLastDrawnCount = 0;
    if (this.rxDirtyIndices) this.rxDirtyIndices.length = 0;
    else this.rxDirtyIndices = [];
    this.rxCanvasDirty = true;

    const banner = document.getElementById('rxCompletionBanner');
    if (banner) banner.classList.remove('active');

    const statusText = document.getElementById('rxStatusText');
    if (statusText) statusText.classList.remove('status-warn');

    const solvedEl = document.getElementById('rxTelemetrySolved');
    const missingEl = document.getElementById('rxTelemetryMissing');
    const speedEl = document.getElementById('rxTelemetrySpeed');
    const etaEl = document.getElementById('rxTelemetryEta');
    const elapsedEl = document.getElementById('rxTelemetryElapsed');
    const droppedEl = document.getElementById('rxTelemetryDropped');

    if (solvedEl) solvedEl.textContent = '0 / 0 (0%)';
    if (missingEl) missingEl.textContent = '0';
    if (speedEl) speedEl.textContent = '0.0 KB/s';
    if (etaEl) etaEl.textContent = '0:00';
    if (elapsedEl) elapsedEl.textContent = '0:00';
    if (droppedEl) droppedEl.textContent = '0';

    const canvas = document.getElementById('rxConstellationCanvas');
    if (canvas) {
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }

    Logger.info('RX', 'Receiver session reset to standby.');
  }

  _onOpticalPacketDetected(rawUint8Array) {
    if (!this.rxWorker) return;
    if (this.rxState === 'COMPLETED') return;

    if (this.rxState === 'STANDBY' || this.rxState === 'SCANNING') {
      this.rxState = 'RECEIVING';
      this.rxStartTime = Date.now();
      this._updateRxUIState();
    }

    this._vibrate(5);
    this._playTone(880, 'sine', 0.02, 0.04);
    this.rxPacketsHistory.push(Date.now());
    if (this.rxPacketsHistory.length > 30) this.rxPacketsHistory.shift();

    this.rxWorker.postMessage({
      type: 'PROCESS_PACKET',
      payload: { rawBuffer: rawUint8Array.buffer }
    }, [rawUint8Array.buffer]);
  }

  _isValidTotalBlocksK(totalBlocksK) {
    const minK = typeof MIN_BLOCKS_K !== 'undefined' ? MIN_BLOCKS_K : 1;
    const maxK = typeof MAX_BLOCKS_K !== 'undefined' ? MAX_BLOCKS_K : 65536;
    return Number.isInteger(totalBlocksK) && totalBlocksK >= minK && totalBlocksK <= maxK;
  }

  _initConstellationResizeObserver() {
    const constellationCanvas = document.getElementById('rxConstellationCanvas');
    if (!constellationCanvas) return;

    if (typeof ResizeObserver !== 'undefined') {
      if (this.rxResizeObserver) {
        this.rxResizeObserver.disconnect();
      }
      this.rxResizeObserver = new ResizeObserver((entries) => {
        const entry = entries && entries[0];
        const rect = entry && entry.contentRect;
        const width = rect ? Math.round(rect.width) : constellationCanvas.clientWidth;
        const height = rect ? Math.round(rect.height) : constellationCanvas.clientHeight;
        this._onConstellationResize(width, height);
      });
      this.rxResizeObserver.observe(constellationCanvas);
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', () => {
        this._onConstellationResize();
      });
    }
  }

  _onConstellationResize(nextWidth, nextHeight) {
    const canvas = document.getElementById('rxConstellationCanvas');
    if (!canvas) return;

    const width = typeof nextWidth === 'number' ? nextWidth : canvas.clientWidth;
    const height = typeof nextHeight === 'number' ? nextHeight : canvas.clientHeight;
    if (width <= 0 || height <= 0) return;

    if (width !== this.rxCanvasWidth || height !== this.rxCanvasHeight) {
      this.rxCanvasWidth = width;
      this.rxCanvasHeight = height;
      this.rxLastDrawnCount = 0;
      this.rxCanvasDirty = true;
      if (this.rxBlockMap) {
        this._renderConstellation(true);
      }
    }
  }

  _cancelPendingRxTelemetry() {
    if (this.rxRafId !== null && this.rxRafId !== undefined) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.rxRafId);
      } else {
        clearTimeout(this.rxRafId);
      }
      this.rxRafId = null;
    }
    this.rxPendingProgress = null;
  }

  _scheduleRxTelemetryUpdate(progress) {
    this.rxPendingProgress = progress;
    if (this.rxRafId !== null && this.rxRafId !== undefined) return;

    const schedule = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame
      : (cb) => setTimeout(cb, 0);

    this.rxRafId = schedule(() => {
      this.rxRafId = null;
      const pending = this.rxPendingProgress;
      this.rxPendingProgress = null;
      if (pending) {
        this._updateRxTelemetry(pending);
      }
    });
  }

  _handleRxWorkerMessage(msg) {
    const { type, payload } = msg;

    switch (type) {
      case 'DECODER_RESET_DONE':
        this._resetReceiverState();
        break;

      case 'MANIFEST_ACQUIRED': {
        if (!payload || !this._isValidTotalBlocksK(payload.totalBlocksK)) {
          Logger.warn('RX', `Rejected manifest with invalid totalBlocksK: ${payload ? payload.totalBlocksK : payload}`);
          break;
        }
        const isNewFile =
          this.rxFileId !== null &&
          payload.fileId !== undefined &&
          this.rxFileId !== payload.fileId;
        this.rxMeta = payload;
        if (payload.fileId !== undefined) {
          this.rxFileId = payload.fileId;
        }
        const resetConstellation =
          !this.rxBlockMap ||
          this.rxBlockMap.length !== payload.totalBlocksK ||
          isNewFile;
        if (resetConstellation) {
          this._cancelPendingRxTelemetry();
          this.rxBlockMap = new Uint8Array(payload.totalBlocksK);
          this.rxLastMarkedCount = 0;
          this.rxLastDrawnCount = 0;
          if (this.rxDirtyIndices) this.rxDirtyIndices.length = 0;
          else this.rxDirtyIndices = [];
          this.rxCanvasDirty = true;
          this._renderConstellation(true);
        }
        Logger.success('RX', `Manifest received: ${payload.fileName} (${AirgapUtilities.formatBytes(payload.fileSize)}, K=${payload.totalBlocksK})`);
        break;
      }

      case 'DECODER_PROGRESS':
        this._scheduleRxTelemetryUpdate(payload);
        break;

      case 'WAITING_FOR_MANIFEST': {
        const pending = this.rxPendingProgress;
        this._cancelPendingRxTelemetry();
        if (pending) {
          this._updateRxTelemetry(pending);
        }
        this.rxState = 'WAITING_FOR_MANIFEST';
        this._updateRxUIState();
        Logger.info('RX', `All ${payload.totalBlocksK} blocks solved. Waiting for interleaved manifest to verify SHA-256...`);
        break;
      }

      case 'DECODING_COMPLETE': {
        const pending = this.rxPendingProgress;
        this._cancelPendingRxTelemetry();
        if (pending) {
          this._updateRxTelemetry(pending);
        }
        this._onDecodingComplete(payload);
        break;
      }

      case 'PACKET_CORRUPTED':
        this.rxDroppedCount++;
        document.getElementById('rxTelemetryDropped').textContent = this.rxDroppedCount;
        Logger.warn('RX', `Corrupted optical frame dropped (#${this.rxDroppedCount}).`);
        break;

      case 'DECODER_RESET_DONE':
        this._onDecoderResetDone();
        break;

      case 'DECODER_ERROR':
        this.rxState = 'ERROR';
        this._updateRxUIState();
        Logger.error('RX', 'Decoder error: ' + payload.error);
        break;
    }
  }

  _updateRxTelemetry(progress) {
    if (!progress || !this._isValidTotalBlocksK(progress.totalBlocksK)) {
      Logger.warn('RX', `Ignored telemetry with invalid totalBlocksK: ${progress ? progress.totalBlocksK : progress}`);
      return;
    }

    const { totalBlocksK, blockStates } = progress;
    const resolvedCount = Math.max(
      0,
      Math.min(totalBlocksK, Number.isFinite(progress.resolvedCount) ? Math.floor(progress.resolvedCount) : 0)
    );
    const isNewFile =
      this.rxFileId !== null &&
      progress.fileId !== undefined &&
      this.rxFileId !== progress.fileId;
    if (progress.fileId !== undefined) {
      this.rxFileId = progress.fileId;
    }

    if (!this.rxDirtyIndices) this.rxDirtyIndices = [];
    if (!this.rxBlockMap || this.rxBlockMap.length !== totalBlocksK || isNewFile) {
      this.rxBlockMap = new Uint8Array(totalBlocksK);
      this.rxLastMarkedCount = 0;
      this.rxLastDrawnCount = 0;
      this.rxDirtyIndices.length = 0;
      this.rxCanvasDirty = true;
    } else if (resolvedCount < this.rxLastMarkedCount) {
      this.rxBlockMap.fill(0);
      this.rxLastMarkedCount = 0;
      this.rxLastDrawnCount = 0;
      this.rxDirtyIndices.length = 0;
      this.rxCanvasDirty = true;
    }

    const clampedResolved = Math.min(resolvedCount, totalBlocksK);
    if (blockStates && blockStates.length === totalBlocksK) {
      if (this.rxCanvasDirty) {
        this.rxBlockMap.set(blockStates);
      } else {
        for (let i = 0; i < totalBlocksK; i++) {
          const nextState = blockStates[i];
          if (this.rxBlockMap[i] !== nextState) {
            this.rxBlockMap[i] = nextState;
            this.rxDirtyIndices.push(i);
          }
        }
      }
      if (clampedResolved > this.rxLastMarkedCount) {
        this.rxLastMarkedCount = clampedResolved;
      }
    } else {
      for (let i = this.rxLastMarkedCount; i < clampedResolved; i++) {
        this.rxBlockMap[i] = 1;
      }
      if (clampedResolved > this.rxLastMarkedCount) {
        this.rxLastMarkedCount = clampedResolved;
      }
    }
    const missing = totalBlocksK - resolvedCount;
    document.getElementById('rxTelemetrySolved').textContent = `${resolvedCount} / ${totalBlocksK} (${Math.round((resolvedCount / totalBlocksK) * 100)}%)`;
    document.getElementById('rxTelemetryMissing').textContent = missing;
    
    const elapsedSec = Math.max(0.1, (Date.now() - this.rxStartTime) / 1000);
    const speedEl = document.getElementById('rxTelemetrySpeed');
    const etaEl = document.getElementById('rxTelemetryEta');
    const timeEl = document.getElementById('rxTelemetryElapsed');

    const totalBytes = resolvedCount * (this.rxMeta ? this.rxMeta.chunkSize || 380 : 380);
    const kbRate = (totalBytes / 1024 / elapsedSec).toFixed(1);
    speedEl.textContent = `${kbRate} KB/s`;

    if (this.rxPacketsHistory.length >= 5) {
      const windowSec = (this.rxPacketsHistory[this.rxPacketsHistory.length - 1] - this.rxPacketsHistory[0]) / 1000;
      const packetsPerSec = (this.rxPacketsHistory.length - 1) / Math.max(0.1, windowSec);
      if (packetsPerSec > 0 && missing > 0) {
        const remainingSec = Math.ceil(missing / packetsPerSec);
        const mins = Math.floor(remainingSec / 60);
        const secs = remainingSec % 60;
        etaEl.textContent = `${mins}:${String(secs).padStart(2, '0')}`;
      } else {
        etaEl.textContent = '0:00';
      }
    }

    const eMins = Math.floor(elapsedSec / 60);
    const eSecs = Math.floor(elapsedSec % 60);
    timeEl.textContent = `${eMins}:${String(eSecs).padStart(2, '0')}`;

    this._renderConstellation();
  }

  _renderConstellation(forceFullRedraw = false, forceA11yUpdate = forceFullRedraw) {
    const canvas = document.getElementById('rxConstellationCanvas');
    if (!canvas) return;
    if (!this.rxBlockMap || this.rxBlockMap.length === 0) {
      if (typeof AirgapA11y !== 'undefined') {
        AirgapA11y.updateCanvasDescription(canvas, {
          label: i18n.t('rxConstellationLabel'),
          descriptionId: 'rxConstellationDesc',
          description: i18n.t('rxConstellationDescEmpty'),
          fallbackText: i18n.t('rxConstellationFallback'),
          force: true
        });
      }
      return;
    }

    if (!this.rxCanvasWidth || !this.rxCanvasHeight) {
      this.rxCanvasWidth = canvas.clientWidth || canvas.width || 0;
      this.rxCanvasHeight = canvas.clientHeight || canvas.height || 0;
    }

    const width = this.rxCanvasWidth;
    const height = this.rxCanvasHeight;
    if (width <= 0 || height <= 0) return;

    const ctx = canvas.getContext('2d');
    let fullRedraw = forceFullRedraw || this.rxCanvasDirty;

    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      fullRedraw = true;
    }

    const K = this.rxBlockMap.length;
    if (K === 0) return;

    const MAX_CONSTELLATION_CELLS = 4096;
    const cellCount = Math.min(K, MAX_CONSTELLATION_CELLS);
    const cols = Math.max(1, Math.ceil(Math.sqrt(cellCount * (width / height))));
    const rows = Math.ceil(cellCount / cols);
    const cellW = width / cols;
    const cellH = height / rows;
    const drawW = Math.max(1, cellW - 2);
    const drawH = Math.max(1, cellH - 2);

    const computedAccent = (typeof getComputedStyle === 'function' && document.body)
      ? getComputedStyle(document.body).getPropertyValue('--neon-cyan').trim()
      : '';
    const fountainColor = computedAccent || '#00f0ff';

    const drawCell = (b) => {
      const col = b % cols;
      const row = Math.floor(b / cols);
      const x = col * cellW;
      const y = row * cellH;

      let state = 0;
      if (K === cellCount) {
        state = this.rxBlockMap[b];
      } else {
        const start = Math.floor((b * K) / cellCount);
        const end = Math.max(start + 1, Math.floor(((b + 1) * K) / cellCount));
        let allResolved = true;
        let anyActive = false;
        for (let i = start; i < end; i++) {
          const s = this.rxBlockMap[i];
          if (s !== 1) allResolved = false;
          if (s === 1 || s === 2) anyActive = true;
        }
        state = allResolved ? 1 : (anyActive ? 2 : 0);
      }

      if (state === 1) {
        ctx.fillStyle = '#39ff14';
      } else if (state === 2) {
        ctx.fillStyle = fountainColor;
      } else {
        ctx.fillStyle = '#1c2128';
      }

      ctx.fillRect(x + 1, y + 1, drawW, drawH);
    };

    if (fullRedraw) {
      ctx.clearRect(0, 0, width, height);
      for (let b = 0; b < cellCount; b++) {
        drawCell(b);
      }
      this.rxCanvasDirty = false;
      this.rxLastDrawnCount = Math.min(this.rxLastMarkedCount, K);
      if (this.rxDirtyIndices) this.rxDirtyIndices.length = 0;
    } else if (this.rxDirtyIndices && this.rxDirtyIndices.length > 0) {
      if (K === cellCount) {
        for (let d = 0; d < this.rxDirtyIndices.length; d++) {
          drawCell(this.rxDirtyIndices[d]);
        }
      } else {
        const drawnBuckets = new Set();
        for (let d = 0; d < this.rxDirtyIndices.length; d++) {
          const bucket = Math.floor((this.rxDirtyIndices[d] * cellCount) / K);
          if (!drawnBuckets.has(bucket)) {
            drawnBuckets.add(bucket);
            drawCell(bucket);
          }
        }
      }
      this.rxDirtyIndices.length = 0;
      this.rxLastDrawnCount = Math.min(this.rxLastMarkedCount, K);
    } else {
      const targetCount = Math.min(this.rxLastMarkedCount, K);
      if (targetCount > this.rxLastDrawnCount) {
        const startCell = K === cellCount
          ? this.rxLastDrawnCount
          : Math.floor((this.rxLastDrawnCount * cellCount) / K);
        const endCell = K === cellCount
          ? targetCount - 1
          : Math.min(cellCount - 1, Math.floor(((targetCount - 1) * cellCount) / K));
        for (let b = startCell; b <= endCell; b++) {
          drawCell(b);
        }
        this.rxLastDrawnCount = targetCount;
      }
    }

    if (typeof AirgapA11y !== 'undefined') {
      let systematicCount = 0;
      let fountainCount = 0;
      for (let i = 0; i < K; i++) {
        const state = this.rxBlockMap[i];
        if (state === 1) systematicCount++;
        else if (state === 2) fountainCount++;
      }
      this.rxSystematicCount = systematicCount;
      this.rxFountainCount = fountainCount;
      const solved = systematicCount + fountainCount;
      const pendingCount = Math.max(0, K - solved);
      const percent = Math.round((solved / K) * 100);
      AirgapA11y.updateCanvasDescription(canvas, {
        label: i18n.t('rxConstellationLabel'),
        descriptionId: 'rxConstellationDesc',
        description: i18n.t('rxConstellationDescActive', {
          percent,
          systematic: systematicCount,
          fountain: fountainCount,
          pending: pendingCount,
          total: K
        }),
        fallbackText: i18n.t('rxConstellationFallback'),
        throttleMs: 1000,
        throttleKey: 'rx-constellation',
        force: Boolean(forceA11yUpdate) || percent === 0 || percent === 100
      });
    }
  }

  _onDecodingComplete(result) {
    const isVerified = Boolean(
      result &&
      result.hashMatched === true &&
      typeof result.expectedSha256 === 'string' &&
      /^[0-9a-f]{64}$/i.test(result.expectedSha256)
    );
    this._stopReceiverCamera(isVerified ? 'COMPLETED' : 'VERIFICATION_FAILED');

    const banner = document.getElementById('rxCompletionBanner');
    const title = document.getElementById('rxCompletionTitle');
    const shaText = document.getElementById('rxCompletionSha');
    const btnDownload = document.getElementById('btnDownloadReconstructed');

    const statusMsg = isVerified
      ? i18n.t('rxStatusComplete')
      : i18n.t('rxVerificationFailed');

    if (isVerified) {
      this._playChimeSuccess();
      this.rxCompletedBlob = new Blob([result.reconstructedBuffer], { type: result.mimeType });
      this.rxCompletedName = result.fileName;

      if (title) title.textContent = statusMsg;
      if (shaText) shaText.textContent = `SHA-256: ${result.sha256} ✓ (Bit-Exact)`;
      if (btnDownload) {
        btnDownload.disabled = false;
        if (btnDownload.style) btnDownload.style.display = '';
        if (btnDownload.classList) btnDownload.classList.remove('btn-danger');
      }
      if (banner) {
        banner.classList.remove('verification-failed', 'mismatch');
        banner.classList.add('active');
      }

      Logger.success('RX', `100% RECOVERY COMPLETE in ${(result.durationMs / 1000).toFixed(2)}s! SHA-256: ${result.sha256}`);
    } else {
      if (typeof this._playErrorTone === 'function') {
        this._playErrorTone();
      }
      this.rxCompletedBlob = null;
      this.rxCompletedName = '';

      if (title) title.textContent = statusMsg;
      if (shaText) {
        const computedSha = result && result.sha256 ? result.sha256 : 'N/A';
        const expected = result && result.expectedSha256 ? ` | Expected: ${result.expectedSha256}` : '';
        shaText.textContent = `⚠️ ${i18n.t('rxVerificationFailed')} SHA-256: ${computedSha}${expected}`;
      }
      if (btnDownload) {
        btnDownload.disabled = true;
        if (btnDownload.style) btnDownload.style.display = 'none';
      }
      if (banner) {
        banner.classList.add('active', 'verification-failed');
      }

      const computedSha = result && result.sha256 ? result.sha256 : 'N/A';
      const expectedSha = (result && result.expectedSha256) || 'none';
      Logger.error('RX', `SHA-256 verification failed! Computed: ${computedSha}, Expected: ${expectedSha}`);
    }

    if (typeof AirgapA11y !== 'undefined') {
      const verification = isVerified
        ? i18n.t('rxVerificationPassed')
        : i18n.t('rxVerificationFailed');
      const announceText = i18n.t('rxCompletionAnnounce', {
        status: statusMsg,
        name: result.fileName,
        verification
      });
      if (isVerified) {
        AirgapA11y.announcePolite(announceText, 'rx-complete');
      } else {
        AirgapA11y.announceAssertive(announceText, 'rx-complete', { forceRepeat: true });
      }
    }
  }

  _updateRxUIState(options) {
    const silent = options && options.silent;
    const statusText = document.getElementById('rxStatusText');
    if (statusText && statusText.style) {
      statusText.style.color = '';
    }
    let statusMsg = '';
    switch (this.rxState) {
      case 'STANDBY':
      case 'SCANNING':
        statusMsg = i18n.t('rxStatusWaiting');
        break;
      case 'RECEIVING':
        statusMsg = i18n.t('rxStatusReceiving');
        break;
      case 'WAITING_FOR_MANIFEST':
        statusMsg = i18n.t('rxStatusWaitingManifest');
        if (statusText && statusText.style) {
          statusText.style.color = 'var(--neon-amber, #ffb703)';
        }
        break;
      case 'COMPLETED':
      case 'COMPLETED_VERIFIED':
        statusMsg = i18n.t('rxStatusComplete');
        break;
      case 'VERIFICATION_FAILED':
      case 'COMPLETED_MISMATCH':
        statusMsg = i18n.t('rxStatusHashMismatch');
        break;
      case 'ERROR':
        statusMsg = i18n.t('rxStatusError');
        break;
    }
    if (statusText && statusMsg) {
      statusText.textContent = statusMsg;
    }
    if (!silent && statusMsg && typeof AirgapA11y !== 'undefined') {
      AirgapA11y.announcePolite(statusMsg, 'rx-status');
    }
  }

  // ==========================================
  // UTILITY SUITE
  // ==========================================
  _bindUtilityFilePicker({ inputEl, browseBtn, nameDisplayEl, clearBtn, resultsEl, formatLabel, onClear }) {
    if (browseBtn) {
      browseBtn.addEventListener('click', () => {
        this._vibrate(10);
        inputEl.click();
      });
    }

    inputEl.addEventListener('change', () => {
      if (inputEl.files && inputEl.files.length > 0) {
        nameDisplayEl.textContent = formatLabel(inputEl.files);
        nameDisplayEl.style.display = 'block';
        if (clearBtn) clearBtn.style.display = 'inline-flex';
      }
    });

    if (clearBtn) {
      clearBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this._vibrate(10);
        inputEl.value = '';
        nameDisplayEl.textContent = '';
        nameDisplayEl.style.display = 'none';
        clearBtn.style.display = 'none';
        resultsEl.replaceChildren();
        if (onClear) onClear();
      });
    }
  }

  _bindUtilitiesUI() {
    // 1. File Splitter
    const splitInput = document.getElementById('splitFileInput');
    const btnBrowseSplit = document.getElementById('btnBrowseSplit');
    const splitModeSelect = document.getElementById('splitModeSelect');
    const splitSizeArea = document.getElementById('splitSizeArea');
    const splitCountArea = document.getElementById('splitCountArea');
    const splitSize = document.getElementById('splitSizeInput');
    const splitUnit = document.getElementById('splitUnitSelect');
    const splitCount = document.getElementById('splitCountInput');
    const btnSplit = document.getElementById('btnRunSplit');
    const splitResults = document.getElementById('splitResultsArea');
    const btnClearSplit = document.getElementById('btnClearSplitFile');
    const splitFileNameDisplay = document.getElementById('splitFileNameDisplay');

    this._bindUtilityFilePicker({
      inputEl: splitInput,
      browseBtn: btnBrowseSplit,
      nameDisplayEl: splitFileNameDisplay,
      clearBtn: btnClearSplit,
      resultsEl: splitResults,
      formatLabel: (files) => `📄 ${files[0].name} (${AirgapUtilities.formatBytes(files[0].size)})`
    });

    if (splitModeSelect) {
      splitModeSelect.addEventListener('change', () => {
        if (splitModeSelect.value === 'count') {
          splitSizeArea.style.display = 'none';
          splitCountArea.style.display = 'block';
        } else {
          splitSizeArea.style.display = 'grid';
          splitCountArea.style.display = 'none';
        }
      });
    }

    btnSplit.addEventListener('click', async () => {
      this._vibrate(15);
      if (!splitInput.files || splitInput.files.length === 0) {
        this.showToast(i18n.t('browseSingle'), 'warn');
        return;
      }
      const file = splitInput.files[0];
      const isCountMode = splitModeSelect && splitModeSelect.value === 'count';

      try {
        let res;
        if (isCountMode) {
          const countVal = parseInt(splitCount.value, 10);
          if (isNaN(countVal) || countVal < 1 || countVal > 100) {
            Logger.error('TOOLS', 'Smart Split failed: count must be between 1 and 100.');
            this.showToast(i18n.t('errorSplitCountRange'), 'error');
            return;
          }
          Logger.info('TOOLS', `Splitting ${file.name} into ${countVal} equal parts...`);
          res = await AirgapUtilities.splitFileByCount(file, countVal);
        } else {
          const val = parseFloat(splitSize.value);
          if (isNaN(val) || val < 1 || val > 1024) {
            Logger.error('TOOLS', 'Split failed: part size must be between 1 and 1024.');
            this.showToast(i18n.t('errorSplitRange'), 'error');
            return;
          }
          const unit = splitUnit.value;
          Logger.info('TOOLS', `Splitting ${file.name} into ${val} ${unit} parts...`);
          res = await AirgapUtilities.splitFile(file, val, unit);
        }

        // Generate instant 1-click ZIP package
        const zipBlob = await AirgapUtilities.createZipBundle(res.parts);
        const zipUrl = URL.createObjectURL(zipBlob);
        const zipName = `${file.name}_split_${res.totalParts}_parts.zip`;

        splitResults.replaceChildren();
        const headerDiv = document.createElement('div');
        headerDiv.style.cssText = 'display:flex; justify-content:space-between; align-items:center; margin-bottom:10px; flex-wrap:wrap; gap:8px;';
        
        const strongEl = document.createElement('strong');
        strongEl.textContent = `${res.totalParts} Parts Created (${AirgapUtilities.formatBytes(zipBlob.size)} Total):`;
        headerDiv.appendChild(strongEl);

        const zipLink = document.createElement('a');
        zipLink.href = zipUrl;
        zipLink.download = zipName;
        zipLink.className = 'btn-primary';
        zipLink.style.cssText = 'width:auto; padding:6px 14px; font-size:0.82rem; text-decoration:none; text-align:center;';
        zipLink.textContent = i18n.t('downloadAllPartsZip');
        headerDiv.appendChild(zipLink);

        const hintDiv = document.createElement('div');
        hintDiv.style.cssText = 'font-size:0.8rem; color:var(--text-muted); margin-bottom:6px;';
        hintDiv.textContent = i18n.t('downloadSingleParts');

        const listEl = document.createElement('div');
        res.parts.forEach(p => {
          const link = document.createElement('a');
          link.href = URL.createObjectURL(p.blob);
          link.download = p.name;
          link.textContent = `💾 ${p.name} (${AirgapUtilities.formatBytes(p.size)})`;
          link.className = 'btn-secondary';
          link.style.display = 'inline-block';
          link.style.margin = '3px 0';
          listEl.appendChild(link);
          listEl.appendChild(document.createElement('br'));
        });

        splitResults.appendChild(headerDiv);
        splitResults.appendChild(hintDiv);
        splitResults.appendChild(listEl);

        if (typeof AirgapA11y !== 'undefined') {
          AirgapA11y.announcePolite(
            i18n.t('splitResultAnnounce', {
              parts: res.totalParts,
              size: AirgapUtilities.formatBytes(zipBlob.size)
            }),
            'util-split'
          );
        }

        Logger.success('TOOLS', `File split successfully into ${res.totalParts} parts.`);
      } catch (err) {
        if (err.message === 'MAX_PARTS_EXCEEDED') {
          Logger.error('TOOLS', `Split failed: generated ${err.partCount} parts (exceeds max 100 limit).`);
          this.showToast(i18n.t('errorSplitMaxParts', { count: err.partCount }), 'error');
        } else {
          Logger.error('TOOLS', 'Split error: ' + err.message);
          this.showToast(i18n.t('errorSplitRange'), 'error');
        }
      }
    });

    // 2. File Merger
    const mergeInput = document.getElementById('mergePartsInput');
    const btnBrowseMerge = document.getElementById('btnBrowseMerge');
    const btnMerge = document.getElementById('btnRunMerge');
    const mergeResults = document.getElementById('mergeResultsArea');
    const btnClearMerge = document.getElementById('btnClearMergeFiles');
    const mergeFileNamesDisplay = document.getElementById('mergeFileNamesDisplay');

    this._bindUtilityFilePicker({
      inputEl: mergeInput,
      browseBtn: btnBrowseMerge,
      nameDisplayEl: mergeFileNamesDisplay,
      clearBtn: btnClearMerge,
      resultsEl: mergeResults,
      formatLabel: (files) => `📁 ${files.length} part files selected`
    });

    btnMerge.addEventListener('click', async () => {
      this._vibrate(15);
      if (!mergeInput.files || mergeInput.files.length === 0) {
        this.showToast(i18n.t('browseMultiple'), 'warn');
        return;
      }
      try {
        Logger.info('TOOLS', `Merging ${mergeInput.files.length} part files...`);
        const merged = await AirgapUtilities.mergeParts(Array.from(mergeInput.files));
        const url = URL.createObjectURL(merged.blob);

        mergeResults.replaceChildren();
        const saveLink = document.createElement('a');
        saveLink.href = url;
        saveLink.download = merged.name;
        saveLink.className = 'btn-primary';
        saveLink.style.cssText = 'display:inline-block; margin-top:8px; text-decoration:none; text-align:center;';
        saveLink.textContent = `💾 SAVE ASSEMBLED FILE: ${merged.name} (${AirgapUtilities.formatBytes(merged.size)})`;
        mergeResults.appendChild(saveLink);

        if (merged.hasUnnumberedFiles) {
          const warnDiv = document.createElement('div');
          warnDiv.style.cssText = 'background:rgba(255,183,3,0.15); border:1px solid var(--neon-amber); border-radius:6px; padding:8px; margin-top:8px; font-size:0.8rem; color:var(--neon-amber);';
          warnDiv.textContent = i18n.t('errorMergerNoParts');
          mergeResults.appendChild(warnDiv);
          Logger.warn('TOOLS', 'Merged files without .part1, .part2 naming.');
        }

        if (typeof AirgapA11y !== 'undefined') {
          const mergeKey = merged.hasUnnumberedFiles ? 'mergeResultUnnumberedAnnounce' : 'mergeResultAnnounce';
          AirgapA11y.announcePolite(
            i18n.t(mergeKey, {
              name: merged.name,
              size: AirgapUtilities.formatBytes(merged.size)
            }),
            'util-merge'
          );
        }

        Logger.success('TOOLS', `Assembled unified file: ${merged.name}`);
      } catch (err) {
        if (err.message === 'MAX_100_PARTS') {
          Logger.error('TOOLS', 'Merge failed: exceeds 100 parts limit.');
          this.showToast(i18n.t('errorMergerMax100'), 'error');
        } else {
          Logger.error('TOOLS', 'Merge error: ' + err.message);
          this.showToast(err.message, 'error');
        }
      }
    });

    // 3. Image Optimizer
    const imgInput = document.getElementById('optImageInput');
    const btnBrowseOpt = document.getElementById('btnBrowseOpt');
    const qualityInput = document.getElementById('optQualityInput');
    const formatSelect = document.getElementById('optFormatSelect');
    const btnOpt = document.getElementById('btnRunOptImage');
    const optResults = document.getElementById('optResultsArea');
    const btnClearOpt = document.getElementById('btnClearOptImage');
    const optImageNameDisplay = document.getElementById('optImageNameDisplay');

    this._bindUtilityFilePicker({
      inputEl: imgInput,
      browseBtn: btnBrowseOpt,
      nameDisplayEl: optImageNameDisplay,
      clearBtn: btnClearOpt,
      resultsEl: optResults,
      formatLabel: (files) => `🖼️ ${files[0].name} (${AirgapUtilities.formatBytes(files[0].size)})`
    });

    btnOpt.addEventListener('click', async () => {
      this._vibrate(15);
      if (!imgInput.files || imgInput.files.length === 0) {
        this.showToast(i18n.t('browseSingle'), 'warn');
        return;
      }
      const file = imgInput.files[0];
      const rawQ = parseInt(qualityInput.value, 10);
      if (isNaN(rawQ) || rawQ < 10 || rawQ > 100) {
        Logger.error('TOOLS', 'Image optimization failed: Quality must be an integer between 10 and 100.');
        this.showToast(i18n.t('errorQualityRange'), 'error');
        return;
      }
      const fmt = formatSelect.value;

      try {
        Logger.info('TOOLS', `Optimizing image ${file.name} to ${fmt}...`);
        const res = await AirgapUtilities.optimizeImage(file, rawQ, fmt);
        const url = URL.createObjectURL(res.blob);

        const percentText = res.isReduced ? `(-${res.percentChange}%)` : `(+${res.percentChange}% - larger than original)`;
        const valColor = res.isReduced ? 'var(--neon-green)' : 'var(--neon-amber)';

        optResults.replaceChildren();

        const origRow = document.createElement('div');
        origRow.className = 'file-meta-row';
        const origLabel = document.createElement('span');
        origLabel.className = 'file-meta-label';
        origLabel.textContent = 'Original:';
        const origVal = document.createElement('span');
        origVal.className = 'file-meta-val';
        origVal.textContent = AirgapUtilities.formatBytes(res.originalSize);
        origRow.appendChild(origLabel);
        origRow.appendChild(origVal);

        const optRow = document.createElement('div');
        optRow.className = 'file-meta-row';
        const optLabel = document.createElement('span');
        optLabel.className = 'file-meta-label';
        optLabel.textContent = 'Optimized:';
        const optVal = document.createElement('span');
        optVal.className = 'file-meta-val';
        optVal.style.color = valColor;
        optVal.textContent = `${AirgapUtilities.formatBytes(res.optimizedSize)} ${percentText}`;
        optRow.appendChild(optLabel);
        optRow.appendChild(optVal);

        const optLink = document.createElement('a');
        optLink.href = url;
        optLink.download = res.name;
        optLink.className = 'btn-primary';
        optLink.style.cssText = 'display:inline-block; margin-top:8px; text-decoration:none; text-align:center;';
        optLink.textContent = `💾 SAVE OPTIMIZED IMAGE: ${res.name}`;

        optResults.appendChild(origRow);
        optResults.appendChild(optRow);
        optResults.appendChild(optLink);

        if (typeof AirgapA11y !== 'undefined') {
          const optKey = res.isReduced ? 'optResultAnnounceReduced' : 'optResultAnnounceLarger';
          AirgapA11y.announcePolite(
            i18n.t(optKey, {
              name: res.name,
              orig: AirgapUtilities.formatBytes(res.originalSize),
              opt: AirgapUtilities.formatBytes(res.optimizedSize),
              pct: res.percentChange
            }),
            'util-opt'
          );
        }
        
        Logger.success('TOOLS', `Image processed: ${percentText}`);
      } catch (err) {
        Logger.error('TOOLS', 'Image optimization error: ' + err.message);
        this.showToast(i18n.t('errorQualityRange'), 'error');
      }
    });
  }

  // ==========================================
  // SETTINGS & LOGS
  // ==========================================
  _loadPreferences() {
    let storedTheme = null;
    let storedSound = null;
    let storedVolume = null;

    try {
      storedTheme = localStorage.getItem(this.storageKeys.theme);
      storedSound = localStorage.getItem(this.storageKeys.sound);
      storedVolume = localStorage.getItem(this.storageKeys.volume);
    } catch (e) {
      // Restricted browser mode: fall back to safe defaults
    }

    this.theme = (typeof storedTheme === 'string' && this.allowedThemes.includes(storedTheme))
      ? storedTheme
      : 'default';

    if (storedSound === 'true') {
      this.audioEnabled = true;
    } else if (storedSound === 'false') {
      this.audioEnabled = false;
    } else {
      this.audioEnabled = false;
    }

    let volumePercent = 30;
    if (typeof storedVolume === 'string' && storedVolume.trim() !== '') {
      const parsed = Number(storedVolume);
      if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 100) {
        volumePercent = Math.round(parsed);
      }
    }
    this.audioVolume = volumePercent / 100;

    if (typeof document !== 'undefined' && document.body) {
      document.body.setAttribute('data-theme', this.theme);
    }
  }

  _savePreference(key, value) {
    try {
      localStorage.setItem(key, String(value));
    } catch (e) {
      // Ignore storage errors in restricted browser modes
    }
  }

  _bindSettingsAndLogs() {
    const themeSelect = document.getElementById('prefThemeSelect');
    const soundToggle = document.getElementById('prefSoundToggle');
    const reducedMotionToggle = document.getElementById('prefReducedMotionToggle');
    const motionToggleBtn = document.getElementById('motionToggleBtn');
    const volumeSlider = document.getElementById('prefVolumeSlider');
    const volumeVal = document.getElementById('prefVolumeVal');
    const btnClearLogs = document.getElementById('btnClearLogs');
    const btnExportLogs = document.getElementById('btnExportLogs');
    const logFilter = document.getElementById('logsFilterSelect');

    let hasReducedMotionOverride = false;
    let isReducedMotion = false;
    try {
      const storedMotion = localStorage.getItem('airgap_reduced_motion');
      if (storedMotion === 'true' || storedMotion === 'false') {
        hasReducedMotionOverride = true;
        isReducedMotion = storedMotion === 'true';
      } else if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
        isReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      }
    } catch (e) {
      if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
        isReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      }
    }

    const applyReducedMotionState = (reduced, persist = false) => {
      isReducedMotion = Boolean(reduced);
      if (document.body) {
        if (document.body.dataset) {
          document.body.dataset.reducedMotion = String(isReducedMotion);
        } else if (typeof document.body.setAttribute === 'function') {
          document.body.setAttribute('data-reduced-motion', String(isReducedMotion));
        }
      }
      if (persist) {
        hasReducedMotionOverride = true;
        try {
          localStorage.setItem('airgap_reduced_motion', String(isReducedMotion));
        } catch (e) {}
      }
      if (reducedMotionToggle) {
        reducedMotionToggle.checked = isReducedMotion;
      }
      if (motionToggleBtn) {
        motionToggleBtn.setAttribute('aria-pressed', String(isReducedMotion));
        motionToggleBtn.textContent =
          typeof i18n !== 'undefined' && typeof i18n.t === 'function'
            ? i18n.t(isReducedMotion ? 'motionToggleOff' : 'motionToggleOn')
            : isReducedMotion
              ? 'MOTION: OFF'
              : 'MOTION: ON';
      }
    };

    applyReducedMotionState(isReducedMotion, false);

    if (motionToggleBtn) {
      motionToggleBtn.addEventListener('click', () => {
        this._vibrate(10);
        applyReducedMotionState(!isReducedMotion, true);
      });
    }

    if (reducedMotionToggle) {
      reducedMotionToggle.addEventListener('change', (e) => {
        this._vibrate(10);
        applyReducedMotionState(e.target.checked, true);
      });
    }

    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      const mql = window.matchMedia('(prefers-reduced-motion: reduce)');
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', (event) => {
          if (!hasReducedMotionOverride) {
            applyReducedMotionState(event.matches, false);
          }
        });
      }
    }

    if (typeof i18n !== 'undefined' && typeof i18n.onLanguageChange === 'function') {
      i18n.onLanguageChange(() => {
        if (motionToggleBtn) {
          motionToggleBtn.textContent = i18n.t(isReducedMotion ? 'motionToggleOff' : 'motionToggleOn');
        }
      });
    }

    // Sync DOM controls with loaded preferences
    const volumePercent = Math.round(this.audioVolume * 100);
    if (themeSelect) {
      themeSelect.value = this.theme;
      themeSelect.addEventListener('change', (e) => {
        this._vibrate(10);
        const nextTheme = this.allowedThemes.includes(e.target.value) ? e.target.value : 'default';
        this.theme = nextTheme;
        if (document.body) {
          document.body.setAttribute('data-theme', nextTheme);
        }
        this._savePreference(this.storageKeys.theme, nextTheme);
        if (this.rxBlockMap) {
          this._renderConstellation(true);
        }
      });
    }

    if (soundToggle) {
      soundToggle.checked = this.audioEnabled;
      soundToggle.addEventListener('change', (e) => {
        this._vibrate(10);
        this.audioEnabled = Boolean(e.target.checked);
        this._savePreference(this.storageKeys.sound, this.audioEnabled);
      });
    }

    if (volumeVal) {
      volumeVal.textContent = `${volumePercent}%`;
    }

    if (volumeSlider) {
      volumeSlider.value = String(volumePercent);
      volumeSlider.addEventListener('input', (e) => {
        const parsed = parseInt(e.target.value, 10);
        const safePercent = (Number.isFinite(parsed) && parsed >= 0 && parsed <= 100) ? parsed : 30;
        this.audioVolume = safePercent / 100;
        if (volumeVal) volumeVal.textContent = `${safePercent}%`;
        this._savePreference(this.storageKeys.volume, safePercent);
      });
    }

    if (btnClearLogs) {
      btnClearLogs.addEventListener('click', () => {
        this._vibrate(15);
        if (confirm(i18n.t('confirmClearLogs'))) {
          Logger.clear();
        }
      });
    }

    if (btnExportLogs) {
      btnExportLogs.addEventListener('click', () => {
        this._vibrate(15);
        const details = Logger.downloadLogFile();
        this.showToast(i18n.t('exportLogSuccess', { lines: details.linesCount, sizeKB: details.sizeKB, format: details.format }), 'success');
      });
    }

    if (logFilter) {
      logFilter.addEventListener('change', () => {
        this._vibrate(10);
        this._refreshLogViewer();
      });
    }
  }

  _initLogViewer() {
    const terminal = document.getElementById('logTerminal');
    Logger.subscribe((entry) => {
      if (entry.type === 'CLEAR') {
        terminal.innerHTML = '';
        return;
      }
      const filter = document.getElementById('logsFilterSelect').value;
      if (filter !== 'ALL' && entry.level !== filter) return;

      const line = document.createElement('div');
      line.className = `log-line ${entry.level}`;
      line.textContent = `[${entry.sessionTime}] [${entry.tag}] ${entry.message}`;
      terminal.appendChild(line);
      terminal.scrollTop = terminal.scrollHeight;
    });
  }

  _refreshLogViewer() {
    const terminal = document.getElementById('logTerminal');
    const filter = document.getElementById('logsFilterSelect').value;
    terminal.innerHTML = '';
    const entries = Logger.getEntries(filter);
    entries.forEach(entry => {
      const line = document.createElement('div');
      line.className = `log-line ${entry.level}`;
      line.textContent = `[${entry.sessionTime}] [${entry.tag}] ${entry.message}`;
      terminal.appendChild(line);
    });
    terminal.scrollTop = terminal.scrollHeight;
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { AirgapApp };
} else if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('DOMContentLoaded', () => {
    window.app = new AirgapApp();
    window.app.init();
  });
}
