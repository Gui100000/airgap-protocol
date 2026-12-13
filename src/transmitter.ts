import { I18nManager } from './i18n.ts';
import type {
  EccLevel,
  EncodeWorkerRequest,
  EncodeWorkerResponse,
  QrFrame,
  TransferableQrFrame,
  TxMetadata,
} from './types.ts';

const LOOKAHEAD_CAPACITY = 16;
const LOOKAHEAD_LOW_WATER = 8;
const LOOKAHEAD_BATCH_SIZE = 4;
const LOOKAHEAD_RAMP_BATCH_SIZE = 2;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00';
  const total = Math.ceil(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function fromTransferableFrame(frame: TransferableQrFrame): QrFrame {
  return {
    packetIndex: frame.packetIndex,
    sessionId: frame.sessionId,
    sourceBlock: frame.sourceBlock,
    esi: frame.esi,
    isRepair: frame.isRepair,
    wireBytes: frame.wireBytes,
    width: frame.width,
    modules: new Uint8Array(frame.modulesBuffer),
    qrText: frame.qrText,
  };
}

export interface TransmitterControllerOptions {
  createWorker?: () => Worker;
  i18n?: I18nManager;
}

export class TransmitterController {
  private i18n: I18nManager;
  private fileInput: HTMLInputElement;
  private dropzone: HTMLElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private standardQrStage: HTMLElement | null;

  private metaCard: HTMLElement;
  private metaFilename: HTMLElement;
  private metaMime: HTMLElement;
  private metaSize: HTMLElement;
  private metaCompressed: HTMLElement;
  private metaPackets: HTMLElement;
  private metaSha: HTMLElement;

  private fpsSlider: HTMLInputElement;
  private fpsValue: HTMLElement;
  private lockedSettingsArea: HTMLElement | null;
  private lockedNotice: HTMLElement | null;
  private chunkSelect: HTMLSelectElement;
  private eccSelect: HTMLSelectElement;

  private btnStartPause: HTMLButtonElement;
  private btnStepPrev: HTMLButtonElement;
  private btnStepNext: HTMLButtonElement;
  private btnReset: HTMLButtonElement;
  private btnMaximizeQr: HTMLButtonElement | null;

  private statusText: HTMLElement;
  private statFrame: HTMLElement;
  private statMode: HTMLElement;
  private statEta: HTMLElement | null;
  private statRate: HTMLElement;
  private statQrDim: HTMLElement;

  // Focus Modal elements
  private focusModal: HTMLElement | null;
  private focusQrStage: HTMLElement | null;
  private focusCloseBtn: HTMLButtonElement | null;
  private focusStartPauseBtn: HTMLButtonElement | null;
  private focusFpsSlider: HTMLInputElement | null;
  private focusFpsValue: HTMLElement | null;
  private focusStatusPill: HTMLElement | null;
  private focusStatusText: HTMLElement | null;
  private focusEta: HTMLElement | null;

  private worker: Worker;
  private generation = 0;
  private encoderReady = false;
  private resumeAfterInit = false;

  private currentFile: { bytes: Uint8Array; name: string; mime: string } | null = null;
  private metadata: TxMetadata | null = null;
  private lastFrame: QrFrame | null = null;

  private lookaheadSlots: Array<QrFrame | null> = new Array<QrFrame | null>(
    LOOKAHEAD_CAPACITY,
  ).fill(null);
  private lookaheadHead = 0;
  private lookaheadTail = 0;
  private lookaheadSize = 0;
  private nextPrefetchIndex = 0;
  private batchInFlight = false;

  private pendingInitResolver: ((ready: boolean) => void) | null = null;
  private frameRequestId = 0;
  private latestFrameRequestId = 0;
  private pendingFrameRequests = new Map<
    number,
    { generation: number; resolve: (frame: QrFrame | null) => void }
  >();

  private isPlaying = false;
  private hasActiveSession = false;
  private isFocusOpen = false;
  private currentIndex = 0;
  private targetFps = 10;
  private timerId: number | null = null;
  private lockedNoticeTimerId: number | null = null;
  private resizeRafId: number | null = null;
  private wakeLock: WakeLockSentinel | null = null;

  constructor(options?: TransmitterControllerOptions) {
    this.i18n = options?.i18n ?? new I18nManager();
    this.fileInput = document.getElementById('txFileInput') as HTMLInputElement;
    this.dropzone = document.getElementById('txDropzone') as HTMLElement;
    this.canvas = document.getElementById('txQrCanvas') as HTMLCanvasElement;
    this.standardQrStage = document.getElementById('txStandardQrStage');
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Transmitter canvas 2D context unavailable');
    this.ctx = ctx;

    this.metaCard = document.getElementById('txMetaCard') as HTMLElement;
    this.metaFilename = document.getElementById('txMetaFilename') as HTMLElement;
    this.metaMime = document.getElementById('txMetaMime') as HTMLElement;
    this.metaSize = document.getElementById('txMetaSize') as HTMLElement;
    this.metaCompressed = document.getElementById('txMetaCompressed') as HTMLElement;
    this.metaPackets = document.getElementById('txMetaPackets') as HTMLElement;
    this.metaSha = document.getElementById('txMetaSha') as HTMLElement;

    this.fpsSlider = document.getElementById('txFpsSlider') as HTMLInputElement;
    this.fpsValue = document.getElementById('txFpsValue') as HTMLElement;
    this.lockedSettingsArea = document.getElementById('txLockedSettingsArea');
    this.lockedNotice = document.getElementById('txLockedNotice');
    this.chunkSelect = document.getElementById('txChunkSelect') as HTMLSelectElement;
    this.eccSelect = document.getElementById('txEccSelect') as HTMLSelectElement;

    this.btnStartPause = document.getElementById('txBtnStartPause') as HTMLButtonElement;
    this.btnStepPrev = document.getElementById('txBtnStepPrev') as HTMLButtonElement;
    this.btnStepNext = document.getElementById('txBtnStepNext') as HTMLButtonElement;
    this.btnReset = document.getElementById('txBtnReset') as HTMLButtonElement;
    this.btnMaximizeQr = document.getElementById('txBtnMaximizeQr') as HTMLButtonElement | null;

    this.statusText = document.getElementById('txStatusText') as HTMLElement;
    this.statFrame = document.getElementById('txStatFrame') as HTMLElement;
    this.statMode = document.getElementById('txStatMode') as HTMLElement;
    this.statEta = document.getElementById('txTelemetryEta');
    this.statRate = document.getElementById('txStatRate') as HTMLElement;
    this.statQrDim = document.getElementById('txStatQrDim') as HTMLElement;

    this.focusModal = document.getElementById('qrFocusModal');
    this.focusQrStage = document.getElementById('txFocusQrStage');
    this.focusCloseBtn = document.getElementById('txFocusCloseBtn') as HTMLButtonElement | null;
    this.focusStartPauseBtn = document.getElementById(
      'txFocusStartPauseBtn',
    ) as HTMLButtonElement | null;
    this.focusFpsSlider = document.getElementById('txFocusFpsSlider') as HTMLInputElement | null;
    this.focusFpsValue = document.getElementById('txFocusFpsValue');
    this.focusStatusPill = document.getElementById('txFocusStatusPill');
    this.focusStatusText = document.getElementById('txFocusStatusText');
    this.focusEta = document.getElementById('txFocusEta');

    this.worker = options?.createWorker
      ? options.createWorker()
      : new Worker(new URL('./workers/qr-encode.worker.ts', import.meta.url), {
          type: 'module',
        });
    this.worker.onmessage = (event: MessageEvent<EncodeWorkerResponse>) => {
      this.handleWorkerMessage(event.data);
    };
    this.worker.onerror = (err) => {
      this.batchInFlight = false;
      this.encoderReady = false;
      this.settlePendingRequests(false);
      this.statusText.textContent = `Encoder error: ${err.message || 'Worker error'}`;
    };

    this.targetFps = Number(this.fpsSlider.value) || 10;
    this.syncFpsDisplays();
    this.bindEvents();
    this.updateEncodingLockState();
    this.syncActionButtons();
    this.syncFocusStatusBadge();
    this.drawIdlePlaceholder();

    this.i18n.onChange(() => {
      this.onLanguageChanged();
    });
  }

  private postToWorker(msg: EncodeWorkerRequest, transfer: Transferable[] = []): void {
    this.worker.postMessage(msg, transfer);
  }

  private bindEvents(): void {
    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput.files?.[0];
      if (file) {
        void this.loadFile(file);
      }
    });

    this.dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      this.dropzone.classList.add('dragover');
    });
    this.dropzone.addEventListener('dragleave', () => {
      this.dropzone.classList.remove('dragover');
    });
    this.dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      this.dropzone.classList.remove('dragover');
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        void this.loadFile(file);
      }
    });

    // Support Ctrl+V / Cmd+V clipboard paste when TX tab is active
    window.addEventListener('paste', (e) => {
      const txPanel = document.getElementById('panel-tx');
      if (!txPanel || !txPanel.classList.contains('active')) return;
      const itemFile = e.clipboardData?.files?.[0];
      if (itemFile) {
        void this.loadFile(itemFile);
        return;
      }
      const text = e.clipboardData?.getData('text/plain');
      if (text && text.length > 0) {
        const bytes = new TextEncoder().encode(text);
        void this.loadBytes(bytes, 'clipboard.txt', 'text/plain');
      }
    });

    const handleFpsChange = (rawValue: string) => {
      const parsed = Math.max(1, Math.min(30, Number(rawValue) || 10));
      this.targetFps = parsed;
      this.syncFpsDisplays();
      if (this.isPlaying) {
        this.restartTimer();
        this.statusText.textContent = this.i18n.t('statusStreaming', { fps: this.targetFps });
      }
      this.updateThroughputAndEta();
    };

    this.fpsSlider.addEventListener('input', () => {
      handleFpsChange(this.fpsSlider.value);
    });

    this.focusFpsSlider?.addEventListener('input', () => {
      if (this.focusFpsSlider) {
        handleFpsChange(this.focusFpsSlider.value);
      }
    });

    this.lockedSettingsArea?.addEventListener('click', () => {
      if (this.hasActiveSession) {
        this.showLockedNotice();
      }
    });

    const rebuildEncoder = () => {
      if (this.hasActiveSession) {
        this.showLockedNotice();
        return;
      }
      if (this.currentFile) {
        const shouldResume = this.isPlaying || this.resumeAfterInit;
        this.pause();
        this.resumeAfterInit = shouldResume;
        const expectedGen = this.generation + 1;
        void this.initializeEncoder().then((ready) => {
          if (ready && this.generation === expectedGen && this.resumeAfterInit) {
            this.resumeAfterInit = false;
            this.start();
          }
        });
      }
    };
    this.chunkSelect.addEventListener('change', rebuildEncoder);
    this.eccSelect.addEventListener('change', rebuildEncoder);

    const togglePlayPause = () => {
      if (this.isPlaying) {
        this.pause();
      } else {
        this.start();
      }
    };

    this.btnStartPause.addEventListener('click', togglePlayPause);
    this.focusStartPauseBtn?.addEventListener('click', togglePlayPause);

    this.btnStepPrev.addEventListener('click', () => {
      if (!this.encoderReady) return;
      this.pause();
      this.currentIndex = Math.max(0, this.currentIndex - 1);
      void this.renderFrameAt(this.currentIndex);
    });

    this.btnStepNext.addEventListener('click', () => {
      if (!this.encoderReady) return;
      this.pause();
      this.currentIndex += 1;
      void this.renderFrameAt(this.currentIndex);
    });

    this.btnReset.addEventListener('click', () => {
      this.reset();
    });

    this.btnMaximizeQr?.addEventListener('click', () => {
      this.openFocusModal();
    });

    this.focusCloseBtn?.addEventListener('click', () => {
      this.closeFocusModal();
    });

    this.focusModal?.addEventListener('click', (e) => {
      if (e.target === this.focusModal) {
        this.closeFocusModal();
      }
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isFocusOpen) {
        e.preventDefault();
        this.closeFocusModal();
      }
    });

    window.addEventListener('resize', () => {
      if (typeof window.requestAnimationFrame !== 'function') return;
      if (this.resizeRafId !== null && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(this.resizeRafId);
      }
      this.resizeRafId = window.requestAnimationFrame(() => {
        this.resizeRafId = null;
        this.redrawCurrentOrPlaceholder();
      });
    });
  }

  private onLanguageChanged(): void {
    this.syncActionButtons();
    this.syncFocusStatusBadge();
    if (this.lockedNotice && !this.lockedNotice.hidden) {
      this.lockedNotice.textContent = this.i18n.t('settingsLockedToast');
    }
    if (!this.encoderReady) {
      this.statusText.textContent = this.i18n.t('statusIdle');
      this.drawIdlePlaceholder();
    } else if (this.isPlaying) {
      this.statusText.textContent = this.i18n.t('statusStreaming', { fps: this.targetFps });
    } else if (this.hasActiveSession) {
      this.statusText.textContent = this.i18n.t('statusPaused', { index: this.currentIndex });
    } else if (this.metadata) {
      this.statusText.textContent = this.i18n.t('statusReady', {
        k: this.metadata.totalSourcePackets,
      });
    }
  }

  private syncFpsDisplays(): void {
    const valStr = String(this.targetFps);
    const label = `${this.targetFps} FPS`;
    this.fpsSlider.value = valStr;
    if (this.focusFpsSlider) this.focusFpsSlider.value = valStr;
    this.fpsValue.textContent = label;
    if (this.focusFpsValue) this.focusFpsValue.textContent = label;
  }

  private updateEncodingLockState(): void {
    const locked = this.hasActiveSession;
    this.chunkSelect.disabled = locked;
    this.eccSelect.disabled = locked;
    if (this.lockedSettingsArea) {
      this.lockedSettingsArea.classList.toggle('is-locked', locked);
      this.lockedSettingsArea.setAttribute?.('aria-disabled', String(locked));
    }
    if (!locked) {
      this.hideLockedNotice();
    }
  }

  private showLockedNotice(): void {
    if (!this.lockedNotice) return;
    this.lockedNotice.textContent = this.i18n.t('settingsLockedToast');
    this.lockedNotice.hidden = false;
    if (this.lockedNoticeTimerId !== null && typeof window.clearTimeout === 'function') {
      window.clearTimeout(this.lockedNoticeTimerId);
    }
    if (typeof window.setTimeout === 'function') {
      this.lockedNoticeTimerId = window.setTimeout(() => {
        this.hideLockedNotice();
      }, 5000);
    }
  }

  private hideLockedNotice(): void {
    if (this.lockedNotice) {
      this.lockedNotice.hidden = true;
    }
    if (this.lockedNoticeTimerId !== null && typeof window.clearTimeout === 'function') {
      window.clearTimeout(this.lockedNoticeTimerId);
      this.lockedNoticeTimerId = null;
    }
  }

  private syncActionButtons(): void {
    const hasEncoder = this.encoderReady;
    this.btnStartPause.disabled = !hasEncoder;
    if (this.focusStartPauseBtn) {
      this.focusStartPauseBtn.disabled = !hasEncoder;
    }

    let label: string;
    if (this.isPlaying) {
      label = this.i18n.t('btnPauseFreeze');
    } else if (this.hasActiveSession && hasEncoder) {
      label = this.i18n.t('btnResumeStream');
    } else {
      label = this.i18n.t('btnStartStream');
    }

    this.btnStartPause.textContent = label;
    this.btnStartPause.classList.toggle('active-stream', this.isPlaying);
    if (this.focusStartPauseBtn) {
      this.focusStartPauseBtn.textContent = label;
    }
  }

  private syncFocusStatusBadge(): void {
    if (!this.focusStatusPill || !this.focusStatusText) return;
    let state: 'streaming' | 'paused' | 'ready' | 'idle' = 'idle';
    let prefix = this.i18n.t('badgeIdle');

    if (this.isPlaying) {
      state = 'streaming';
      prefix = this.i18n.t('badgeStreaming');
    } else if (this.hasActiveSession && this.encoderReady) {
      state = 'paused';
      prefix = this.i18n.t('badgePaused');
    } else if (this.encoderReady) {
      state = 'ready';
      prefix = this.i18n.t('badgeReady');
    }

    this.focusStatusPill.dataset.state = state;

    if (this.lastFrame && this.metadata) {
      const k = Math.max(1, this.metadata.totalSourcePackets);
      const frameNum = this.lastFrame.packetIndex + 1;
      const pct = this.lastFrame.isRepair
        ? 100
        : Math.min(100, Math.round((frameNum / k) * 100));
      this.focusStatusText.textContent = `${prefix} · #${frameNum} (${pct}%)`;
    } else {
      this.focusStatusText.textContent = prefix;
    }
  }

  openFocusModal(): void {
    if (this.isFocusOpen || !this.focusModal || !this.focusQrStage) return;
    this.isFocusOpen = true;
    this.focusModal.hidden = false;
    document.body?.classList.add('qr-focus-open');
    this.focusQrStage.appendChild(this.canvas);
    this.syncFpsDisplays();
    this.syncActionButtons();
    this.syncFocusStatusBadge();
    this.updateThroughputAndEta();
    this.redrawCurrentOrPlaceholder();
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        if (this.isFocusOpen) {
          this.redrawCurrentOrPlaceholder();
        }
      });
    }
  }

  closeFocusModal(): void {
    if (!this.isFocusOpen || !this.focusModal || !this.standardQrStage) return;
    this.isFocusOpen = false;
    this.standardQrStage.appendChild(this.canvas);
    this.focusModal.hidden = true;
    document.body?.classList.remove('qr-focus-open');
    this.redrawCurrentOrPlaceholder();
    this.btnMaximizeQr?.focus();
  }

  isFocusModalOpen(): boolean {
    return this.isFocusOpen;
  }

  async loadFile(file: File): Promise<void> {
    const buffer = await file.arrayBuffer();
    await this.loadBytes(
      new Uint8Array(buffer),
      file.name,
      file.type || 'application/octet-stream',
    );
  }

  async loadBytes(bytes: Uint8Array, name: string, mime: string): Promise<void> {
    this.resumeAfterInit = false;
    this.pause();
    this.hasActiveSession = false;
    this.updateEncodingLockState();
    this.currentFile = { bytes, name, mime };
    this.statusText.textContent = this.i18n.t('statusPackaging');
    await this.initializeEncoder();
  }

  private initializeEncoder(): Promise<boolean> {
    if (!this.currentFile) return Promise.resolve(false);

    this.settlePendingRequests(false);
    this.clearLookaheadBuffer();
    this.encoderReady = false;
    this.metadata = null;
    this.lastFrame = null;
    this.currentIndex = 0;

    const generation = ++this.generation;
    const chunkSize = Number(this.chunkSelect.value) || 650;
    const eccLevel = (this.eccSelect.value || 'L') as EccLevel;

    this.btnStartPause.disabled = true;
    if (this.focusStartPauseBtn) this.focusStartPauseBtn.disabled = true;
    this.btnStepPrev.disabled = true;
    this.btnStepNext.disabled = true;
    this.btnReset.disabled = false;
    this.statusText.textContent = this.i18n.t('statusPackaging');

    // Copy into a dedicated ArrayBuffer so currentFile.bytes remains intact for
    // subsequent chunk/ECC changes while transferring ownership to the worker.
    const transferableBytes = this.currentFile.bytes.slice().buffer;

    return new Promise<boolean>((resolve) => {
      this.pendingInitResolver = resolve;
      this.postToWorker(
        {
          type: 'init',
          generation,
          fileBytes: transferableBytes,
          filename: this.currentFile!.name,
          mimeType: this.currentFile!.mime,
          chunkSize,
          eccLevel,
        },
        [transferableBytes],
      );
    });
  }

  private handleWorkerMessage(msg: EncodeWorkerResponse): void {
    if (msg.generation !== this.generation) {
      // Stale response from an earlier load, chunk/ECC change, or reset.
      const staleReqId =
        msg.type === 'frame-result'
          ? msg.requestId
          : msg.type === 'error'
            ? msg.requestId
            : undefined;
      if (staleReqId !== undefined) {
        const pending = this.pendingFrameRequests.get(staleReqId);
        if (pending) {
          this.pendingFrameRequests.delete(staleReqId);
          pending.resolve(null);
        }
      }
      return;
    }

    if (msg.type === 'ready') {
      this.metadata = msg.metadata;
      this.encoderReady = true;
      this.currentIndex = 0;
      this.hasActiveSession = false;
      this.updateEncodingLockState();
      this.clearLookaheadBuffer();

      const frame0 = fromTransferableFrame(msg.initialFrame);
      this.enqueueFrame(frame0);
      this.nextPrefetchIndex = 1;

      this.renderMetadata(this.metadata);
      this.btnStepPrev.disabled = false;
      this.btnStepNext.disabled = false;
      this.btnReset.disabled = false;
      this.syncActionButtons();

      // Render frame 0 immediately so the user can align the receiver camera.
      this.renderFrame(frame0);
      this.statusText.textContent = this.i18n.t('statusReady', {
        k: this.metadata.totalSourcePackets,
      });

      const resolveInit = this.pendingInitResolver;
      this.pendingInitResolver = null;
      resolveInit?.(true);
      return;
    }

    if (msg.type === 'batch-result') {
      this.batchInFlight = false;
      for (const wireFrame of msg.frames) {
        const frame = fromTransferableFrame(wireFrame);
        if (frame.packetIndex < this.currentIndex) continue;
        if (!this.enqueueFrame(frame)) break;
      }
      if (this.isPlaying) {
        this.maybeRefillBuffer();
      }
      return;
    }

    if (msg.type === 'frame-result') {
      const pending = this.pendingFrameRequests.get(msg.requestId);
      if (pending) {
        this.pendingFrameRequests.delete(msg.requestId);
      }

      const frame = fromTransferableFrame(msg.frame);
      if (msg.requestId === this.latestFrameRequestId) {
        this.renderFrame(frame);
      }
      pending?.resolve(frame);
      return;
    }

    if (msg.type === 'error') {
      if (msg.requestId !== undefined) {
        const pending = this.pendingFrameRequests.get(msg.requestId);
        if (pending) {
          this.pendingFrameRequests.delete(msg.requestId);
          pending.resolve(null);
        }
      } else {
        this.batchInFlight = false;
        this.encoderReady = false;
        this.settlePendingRequests(false);
      }
      this.statusText.textContent = `Encoder error: ${msg.message}`;
    }
  }

  private settlePendingRequests(initResult: boolean): void {
    if (this.pendingInitResolver) {
      const resolveInit = this.pendingInitResolver;
      this.pendingInitResolver = null;
      resolveInit(initResult);
    }
    if (this.pendingFrameRequests.size > 0) {
      for (const pending of this.pendingFrameRequests.values()) {
        pending.resolve(null);
      }
      this.pendingFrameRequests.clear();
    }
  }

  private enqueueFrame(frame: QrFrame): boolean {
    if (this.lookaheadSize >= LOOKAHEAD_CAPACITY) {
      return false;
    }
    this.lookaheadSlots[this.lookaheadTail] = frame;
    this.lookaheadTail = (this.lookaheadTail + 1) % LOOKAHEAD_CAPACITY;
    this.lookaheadSize += 1;
    return true;
  }

  private dequeueFrame(): QrFrame | null {
    if (this.lookaheadSize === 0) {
      return null;
    }
    const frame = this.lookaheadSlots[this.lookaheadHead];
    this.lookaheadSlots[this.lookaheadHead] = null;
    this.lookaheadHead = (this.lookaheadHead + 1) % LOOKAHEAD_CAPACITY;
    this.lookaheadSize -= 1;
    return frame;
  }

  private peekFrame(): QrFrame | null {
    if (this.lookaheadSize === 0) {
      return null;
    }
    return this.lookaheadSlots[this.lookaheadHead];
  }

  private clearLookaheadBuffer(): void {
    this.lookaheadSlots.fill(null);
    this.lookaheadHead = 0;
    this.lookaheadTail = 0;
    this.lookaheadSize = 0;
    this.nextPrefetchIndex = this.currentIndex;
    this.batchInFlight = false;
  }

  private maybeRefillBuffer(): void {
    if (!this.encoderReady || !this.isPlaying || this.batchInFlight) {
      return;
    }
    if (this.lookaheadSize > LOOKAHEAD_LOW_WATER) {
      return;
    }
    const availableSpace = LOOKAHEAD_CAPACITY - this.lookaheadSize;
    if (availableSpace <= 0) {
      return;
    }
    const desired =
      this.lookaheadSize < 4 ? LOOKAHEAD_RAMP_BATCH_SIZE : LOOKAHEAD_BATCH_SIZE;
    const count = Math.min(desired, availableSpace);
    const startIndex = this.nextPrefetchIndex;
    this.nextPrefetchIndex += count;
    this.batchInFlight = true;

    this.postToWorker({
      type: 'encode-batch',
      generation: this.generation,
      startIndex,
      count,
    });
  }

  private renderMetadata(meta: TxMetadata): void {
    this.metaCard.style.display = 'block';
    this.metaFilename.textContent = meta.filename;
    this.metaMime.textContent = meta.mimeType;
    this.metaSize.textContent = `${formatBytes(meta.originalSize)} (${meta.originalSize.toLocaleString()} B)`;

    if (meta.compressed && meta.originalSize > 0) {
      const savedPct = Math.max(
        0,
        Math.round((1 - meta.compressedSize / meta.originalSize) * 100),
      );
      this.metaCompressed.textContent = `${formatBytes(meta.compressedSize)} (LZ4 -${savedPct}%)`;
    } else {
      this.metaCompressed.textContent = `${formatBytes(meta.compressedSize)} (Raw — incompressible)`;
    }

    this.metaPackets.textContent = `${meta.totalSourcePackets} source blocks (Session #${meta.sessionId.toString(16).toUpperCase()})`;
    this.metaSha.textContent = meta.sha256;
    this.updateThroughputAndEta();
  }

  private updateThroughputAndEta(): void {
    if (!this.metadata) {
      this.statRate.textContent = '0.0 KB/s';
      if (this.statEta) this.statEta.textContent = '0:00';
      if (this.focusEta) this.focusEta.textContent = '0:00';
      return;
    }
    const kbps = (this.metadata.symbolSize * this.targetFps) / 1024;
    this.statRate.textContent = `${kbps.toFixed(1)} KB/s`;

    const etaStr = formatDuration(this.metadata.totalSourcePackets / this.targetFps);
    if (this.statEta) this.statEta.textContent = etaStr;
    if (this.focusEta) this.focusEta.textContent = etaStr;
  }

  start(): void {
    if (!this.encoderReady || this.isPlaying) return;
    this.resumeAfterInit = false;
    this.isPlaying = true;
    this.hasActiveSession = true;
    this.updateEncodingLockState();
    this.syncActionButtons();
    this.syncFocusStatusBadge();
    this.statusText.textContent = this.i18n.t('statusStreaming', { fps: this.targetFps });
    void this.requestWakeLock();

    // Align lookahead buffer with currentIndex before starting ticks.
    while (this.lookaheadSize > 0) {
      const head = this.peekFrame();
      if (head && head.packetIndex < this.currentIndex) {
        this.dequeueFrame();
      } else {
        break;
      }
    }
    const head = this.peekFrame();
    if (!head) {
      this.nextPrefetchIndex = this.currentIndex;
    } else if (head.packetIndex !== this.currentIndex) {
      this.clearLookaheadBuffer();
      this.nextPrefetchIndex = this.currentIndex;
    }

    this.maybeRefillBuffer();
    this.restartTimer();
  }

  pause(): void {
    this.isPlaying = false;
    this.resumeAfterInit = false;
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    this.releaseWakeLock();
    if (this.encoderReady) {
      this.syncActionButtons();
      this.syncFocusStatusBadge();
      this.statusText.textContent = this.i18n.t('statusPaused', { index: this.currentIndex });
    }
  }

  reset(): void {
    this.resumeAfterInit = false;
    this.pause();
    const generation = ++this.generation;
    this.encoderReady = false;
    this.settlePendingRequests(false);
    this.clearLookaheadBuffer();
    this.postToWorker({
      type: 'dispose',
      generation,
    });

    this.currentFile = null;
    this.metadata = null;
    this.lastFrame = null;
    this.currentIndex = 0;
    this.hasActiveSession = false;
    this.updateEncodingLockState();
    this.fileInput.value = '';
    this.metaCard.style.display = 'none';
    this.btnStepPrev.disabled = true;
    this.btnStepNext.disabled = true;
    this.btnReset.disabled = true;
    this.syncActionButtons();
    this.syncFocusStatusBadge();
    this.statFrame.textContent = '—';
    this.statMode.textContent = 'IDLE';
    if (this.statEta) this.statEta.textContent = '0:00';
    if (this.focusEta) this.focusEta.textContent = '0:00';
    this.statRate.textContent = '0.0 KB/s';
    this.statQrDim.textContent = '—';
    this.statusText.textContent = this.i18n.t('statusIdle');
    this.drawIdlePlaceholder();
  }

  private restartTimer(): void {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
    }
    const intervalMs = Math.max(16, Math.round(1000 / this.targetFps));
    this.timerId = window.setInterval(() => {
      if (!this.isPlaying || !this.encoderReady || !this.metadata) return;

      while (this.lookaheadSize > 0) {
        const head = this.peekFrame();
        if (head && head.packetIndex < this.currentIndex) {
          this.dequeueFrame();
        } else {
          break;
        }
      }

      const next = this.peekFrame();
      if (!next || next.packetIndex !== this.currentIndex) {
        // Buffer empty or misaligned: skip advancing currentIndex without blocking UI thread.
        if (next && next.packetIndex > this.currentIndex) {
          this.clearLookaheadBuffer();
          this.nextPrefetchIndex = this.currentIndex;
        }
        this.maybeRefillBuffer();
        return;
      }

      const frame = this.dequeueFrame()!;
      this.renderFrame(frame);
      this.currentIndex += 1;
      this.maybeRefillBuffer();
    }, intervalMs);
  }

  async renderFrameAt(index: number): Promise<QrFrame | null> {
    if (!this.encoderReady || !this.metadata) return null;

    // Serve directly from lookahead buffer if the requested index is already queued.
    while (this.lookaheadSize > 0) {
      const head = this.peekFrame();
      if (!head) break;
      if (head.packetIndex < index) {
        this.dequeueFrame();
      } else if (head.packetIndex === index) {
        const buffered = this.dequeueFrame()!;
        this.latestFrameRequestId = ++this.frameRequestId;
        this.renderFrame(buffered);
        return buffered;
      } else {
        // Seeking backward before the buffered window; drop stale forward frames.
        this.clearLookaheadBuffer();
        this.nextPrefetchIndex = index + 1;
        break;
      }
    }

    if (this.lookaheadSize === 0) {
      this.nextPrefetchIndex = index + 1;
    }

    const generation = this.generation;
    const requestId = ++this.frameRequestId;
    this.latestFrameRequestId = requestId;

    return new Promise<QrFrame | null>((resolve) => {
      this.pendingFrameRequests.set(requestId, { generation, resolve });
      this.postToWorker({
        type: 'encode-frame',
        generation,
        index,
        requestId,
      });
    });
  }

  private renderFrame(frame: QrFrame): void {
    if (!this.metadata) return;
    this.lastFrame = frame;
    this.drawQrMatrix(frame);

    const k = this.metadata.totalSourcePackets;
    this.statFrame.textContent = frame.isRepair
      ? `#${frame.packetIndex} (R+${frame.packetIndex - k + 1})`
      : `#${frame.packetIndex + 1} / ${k}`;
    this.statMode.textContent = frame.isRepair ? 'RAPTORQ REPAIR' : 'SYSTEMATIC';
    this.statMode.dataset.mode = frame.isRepair ? 'repair' : 'systematic';
    this.statQrDim.textContent = `${frame.width}×${frame.width} (${frame.wireBytes} B)`;
    this.syncFocusStatusBadge();
  }

  private getTargetCanvasSize(): number {
    const container = this.canvas.parentElement;
    const fallback = this.isFocusOpen ? 560 : 420;
    if (!container) return fallback;

    const rect = container.getBoundingClientRect();
    const styles = window.getComputedStyle(container);
    const padX =
      (Number.parseFloat(styles.paddingLeft) || 0) + (Number.parseFloat(styles.paddingRight) || 0);
    const padY =
      (Number.parseFloat(styles.paddingTop) || 0) + (Number.parseFloat(styles.paddingBottom) || 0);
    const innerWidth = Math.floor(rect.width - padX);
    const innerHeight = Math.floor(rect.height - padY);
    const measured = Math.min(innerWidth, innerHeight > 0 ? innerHeight : innerWidth);

    if (!Number.isFinite(measured) || measured < 120) {
      return fallback;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const minSize = this.isFocusOpen ? 580 : 420;
    return Math.min(1200, Math.max(minSize, Math.round(measured * dpr)));
  }

  private redrawCurrentOrPlaceholder(): void {
    if (this.lastFrame) {
      this.drawQrMatrix(this.lastFrame);
    } else {
      this.drawIdlePlaceholder();
    }
  }

  private drawQrMatrix(frame: QrFrame): void {
    const quietZone = 4; // Spec-compliant 4-module pure white quiet zone
    const totalModules = frame.width + quietZone * 2;
    const targetPx = this.getTargetCanvasSize();
    const scale = Math.max(2, Math.floor(targetPx / totalModules));
    const canvasDim = totalModules * scale;

    if (this.canvas.width !== canvasDim || this.canvas.height !== canvasDim) {
      this.canvas.width = canvasDim;
      this.canvas.height = canvasDim;
    }

    this.ctx.imageSmoothingEnabled = false;
    this.ctx.fillStyle = '#FFFFFF';
    this.ctx.fillRect(0, 0, canvasDim, canvasDim);

    this.ctx.fillStyle = '#000000';
    const modules = frame.modules;
    const w = frame.width;
    for (let y = 0; y < w; y++) {
      const rowOffset = y * w;
      const py = (y + quietZone) * scale;
      for (let x = 0; x < w; x++) {
        if (modules[rowOffset + x] === 1) {
          this.ctx.fillRect((x + quietZone) * scale, py, scale, scale);
        }
      }
    }
  }

  private drawIdlePlaceholder(): void {
    const dim = this.getTargetCanvasSize();
    this.canvas.width = dim;
    this.canvas.height = dim;
    this.ctx.fillStyle = '#FFFFFF';
    this.ctx.fillRect(0, 0, dim, dim);

    const inset = Math.round(dim * 0.06);
    this.ctx.strokeStyle = '#d0d7de';
    this.ctx.lineWidth = 2;
    this.ctx.setLineDash([8, 8]);
    this.ctx.strokeRect(inset, inset, dim - inset * 2, dim - inset * 2);
    this.ctx.setLineDash([]);

    this.ctx.fillStyle = '#24292f';
    this.ctx.font = '600 16px ui-monospace, SFMono-Regular, Menlo, monospace';
    this.ctx.textAlign = 'center';
    this.ctx.fillText(this.i18n.t('placeholderTitle'), dim / 2, dim / 2 - 10);
    this.ctx.fillStyle = '#57606a';
    this.ctx.font = '13px ui-monospace, SFMono-Regular, Menlo, monospace';
    this.ctx.fillText(this.i18n.t('placeholderSubtitle'), dim / 2, dim / 2 + 16);
  }

  getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  getMetadata(): TxMetadata | null {
    return this.metadata;
  }

  getCurrentIndex(): number {
    return this.currentIndex;
  }

  getTargetFps(): number {
    return this.targetFps;
  }

  destroy(): void {
    this.reset();
    this.worker.terminate();
  }

  private async requestWakeLock(): Promise<void> {
    try {
      if ('wakeLock' in navigator && navigator.wakeLock) {
        this.wakeLock = await navigator.wakeLock.request('screen');
      }
    } catch {
      this.wakeLock = null;
    }
  }

  private releaseWakeLock(): void {
    if (this.wakeLock) {
      void this.wakeLock.release().catch(() => undefined);
      this.wakeLock = null;
    }
  }
}
