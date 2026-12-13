import {
  compressImageFile,
  createZipBundle,
  splitFileIntoParts,
  type OptimizedImageResult,
  type SplitPart,
  type SplitResult,
} from './file-recovery.ts';
import { i18n } from './i18n.ts';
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

export type TxState = 'IDLE' | 'READY' | 'STREAMING' | 'PAUSED';
export type TransferProfileId = 'fast' | 'balanced' | 'reliable';

interface TransferProfileConfig {
  fps: number;
  chunkSize: number;
  ecc: EccLevel;
  autoStopAt100: boolean;
}

const TRANSFER_PROFILES: Record<TransferProfileId, TransferProfileConfig> = {
  fast: { fps: 20, chunkSize: 800, ecc: 'L', autoStopAt100: true },
  balanced: { fps: 15, chunkSize: 650, ecc: 'L', autoStopAt100: true },
  reliable: { fps: 8, chunkSize: 500, ecc: 'M', autoStopAt100: false },
};

const WARN_FILE_SIZE_BYTES = 30 * 1024 * 1024; // 30 MB
const MAX_FILE_SIZE_BYTES = 100 * 1024 * 1024; // 100 MB

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDuration(totalSeconds: number): string {
  const secs = Math.max(0, Math.ceil(totalSeconds));
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return `${mins}:${rem.toString().padStart(2, '0')}`;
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
}

export class TransmitterController {
  private fileInput: HTMLInputElement;
  private dropzone: HTMLElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;

  private metaCard: HTMLElement;
  private metaFilename: HTMLElement;
  private metaMime: HTMLElement;
  private metaSize: HTMLElement;
  private metaCompressed: HTMLElement;
  private metaPackets: HTMLElement;
  private metaSha: HTMLElement;

  // Profile & Advanced Settings
  private profileButtons: HTMLButtonElement[];
  private profileSummary: HTMLElement;
  private advancedToggle: HTMLButtonElement;
  private advancedPanel: HTMLElement;
  private fpsSlider: HTMLInputElement;
  private fpsValue: HTMLElement;
  private chunkSelect: HTMLSelectElement;
  private eccSelect: HTMLSelectElement;
  private stopAt100Toggle: HTMLInputElement;
  private settingsLockedHint: HTMLElement;

  // Progressive Playback Controls
  private btnStartPause: HTMLButtonElement;
  private secondaryControls: HTMLElement;
  private btnStop: HTMLButtonElement;
  private btnReset: HTMLButtonElement;
  private stepControls: HTMLElement;
  private btnStepPrev: HTMLButtonElement;
  private btnStepNext: HTMLButtonElement;

  // Status & 4-card Telemetry
  private statusText: HTMLElement;
  private statFrame: HTMLElement;
  private statProgress: HTMLElement;
  private statEta: HTMLElement;
  private statRate: HTMLElement;

  // Inline Oversized File Recovery
  private recoveryBanner: HTMLElement;
  private recoveryTitle: HTMLElement;
  private recoveryDesc: HTMLElement;
  private btnSplitFile: HTMLButtonElement;
  private btnCompressImage: HTMLButtonElement;
  private recoveryStatus: HTMLElement;
  private recoveryResults: HTMLElement;

  private worker: Worker;
  private generation = 0;
  private encoderReady = false;
  private resumeAfterInit = false;

  private currentFile: { bytes: Uint8Array; name: string; mime: string } | null = null;
  private oversizedFile: File | null = null;
  private oversizedSeverity: 'warning' | 'error' | null = null;
  private lastSplitResult: SplitResult | null = null;
  private lastCompressedResult: OptimizedImageResult | null = null;
  private lastZipUrl: string | null = null;

  private metadata: TxMetadata | null = null;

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
    { generation: number; isInitialPreview: boolean; resolve: (frame: QrFrame | null) => void }
  >();

  private txState: TxState = 'IDLE';
  private activeProfile: TransferProfileId | 'custom' = 'balanced';
  private currentIndex = 0;
  private targetFps = 15;
  private autoStopAt100 = true;
  private timerId: number | null = null;
  private wakeLock: WakeLockSentinel | null = null;
  private pausedAt100 = false;

  constructor(options?: TransmitterControllerOptions) {
    this.fileInput = document.getElementById('txFileInput') as HTMLInputElement;
    this.dropzone = document.getElementById('txDropzone') as HTMLElement;
    this.canvas = document.getElementById('txQrCanvas') as HTMLCanvasElement;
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

    this.profileButtons = Array.from(
      document.querySelectorAll<HTMLButtonElement>('.profile-btn[data-profile]'),
    );
    this.profileSummary = document.getElementById('txProfileSummary') as HTMLElement;
    this.advancedToggle = document.getElementById('txAdvancedToggle') as HTMLButtonElement;
    this.advancedPanel = document.getElementById('txAdvancedPanel') as HTMLElement;
    this.fpsSlider = document.getElementById('txFpsSlider') as HTMLInputElement;
    this.fpsValue = document.getElementById('txFpsValue') as HTMLElement;
    this.chunkSelect = document.getElementById('txChunkSelect') as HTMLSelectElement;
    this.eccSelect = document.getElementById('txEccSelect') as HTMLSelectElement;
    this.stopAt100Toggle = document.getElementById('txStopAt100Toggle') as HTMLInputElement;
    this.settingsLockedHint = document.getElementById('txSettingsLockedHint') as HTMLElement;

    this.btnStartPause = document.getElementById('txBtnStartPause') as HTMLButtonElement;
    this.secondaryControls = document.getElementById('txSecondaryControls') as HTMLElement;
    this.btnStop = document.getElementById('txBtnStop') as HTMLButtonElement;
    this.btnReset = document.getElementById('txBtnReset') as HTMLButtonElement;
    this.stepControls = document.getElementById('txStepControls') as HTMLElement;
    this.btnStepPrev = document.getElementById('txBtnStepPrev') as HTMLButtonElement;
    this.btnStepNext = document.getElementById('txBtnStepNext') as HTMLButtonElement;

    this.statusText = document.getElementById('txStatusText') as HTMLElement;
    this.statFrame = document.getElementById('txStatFrame') as HTMLElement;
    this.statProgress = document.getElementById('txStatProgress') as HTMLElement;
    this.statEta = document.getElementById('txStatEta') as HTMLElement;
    this.statRate = document.getElementById('txStatRate') as HTMLElement;

    this.recoveryBanner = document.getElementById('txRecoveryBanner') as HTMLElement;
    this.recoveryTitle = document.getElementById('txRecoveryTitle') as HTMLElement;
    this.recoveryDesc = document.getElementById('txRecoveryDesc') as HTMLElement;
    this.btnSplitFile = document.getElementById('txBtnSplitFile') as HTMLButtonElement;
    this.btnCompressImage = document.getElementById('txBtnCompressImage') as HTMLButtonElement;
    this.recoveryStatus = document.getElementById('txRecoveryStatus') as HTMLElement;
    this.recoveryResults = document.getElementById('txRecoveryResults') as HTMLElement;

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
      this.txState = 'IDLE';
      this.settlePendingRequests(false);
      this.updateUiState();
      this.statusText.textContent = i18n.t('txStatusError', {
        error: err.message || 'Worker error',
      });
    };

    this.applyProfile('balanced', false);
    this.bindEvents();
    this.updateUiState();
    this.drawIdlePlaceholder();

    i18n.onChange(() => {
      this.refreshLocalizedText();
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
        this.hideRecoveryBanner();
        void this.loadBytes(bytes, 'clipboard.txt', 'text/plain');
      }
    });

    // Transfer Profile segmented buttons
    this.profileButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.isSettingsLocked()) return;
        const profile = btn.dataset.profile as TransferProfileId | undefined;
        if (profile && profile in TRANSFER_PROFILES) {
          this.applyProfile(profile, true);
        }
      });
    });

    // Advanced Settings disclosure toggle
    this.advancedToggle.addEventListener('click', () => {
      const isExpanded = this.advancedToggle.getAttribute('aria-expanded') === 'true';
      const next = !isExpanded;
      this.advancedToggle.setAttribute('aria-expanded', String(next));
      this.advancedPanel.hidden = !next;
    });

    // Granular controls inside Advanced Settings
    this.fpsSlider.addEventListener('input', () => {
      if (this.isSettingsLocked()) return;
      this.targetFps = Number(this.fpsSlider.value) || 15;
      this.fpsValue.textContent = `${this.targetFps} FPS`;
      this.syncProfileSelectionFromControls();
      this.updateThroughputAndEta();
    });

    const onEncoderParamChanged = () => {
      if (this.isSettingsLocked()) return;
      this.syncProfileSelectionFromControls();
      if (this.currentFile) {
        const shouldResume = this.txState === 'STREAMING' || this.resumeAfterInit;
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
    this.chunkSelect.addEventListener('change', onEncoderParamChanged);
    this.eccSelect.addEventListener('change', onEncoderParamChanged);

    this.stopAt100Toggle.addEventListener('change', () => {
      if (this.isSettingsLocked()) return;
      this.autoStopAt100 = this.stopAt100Toggle.checked;
      this.syncProfileSelectionFromControls();
    });

    // Playback controls
    this.btnStartPause.addEventListener('click', () => {
      if (this.txState === 'STREAMING') {
        this.pause();
      } else if (this.txState === 'READY' || this.txState === 'PAUSED') {
        this.start();
      }
    });

    this.btnStop.addEventListener('click', () => {
      this.stop();
    });

    this.btnReset.addEventListener('click', () => {
      this.reset();
    });

    this.btnStepPrev.addEventListener('click', () => {
      if (!this.encoderReady || this.txState !== 'PAUSED') return;
      this.currentIndex = Math.max(0, this.currentIndex - 1);
      this.pausedAt100 = false;
      void this.renderFrameAt(this.currentIndex);
      this.statusText.textContent = i18n.t('txStatusPaused', { frame: this.currentIndex + 1 });
    });

    this.btnStepNext.addEventListener('click', () => {
      if (!this.encoderReady || this.txState !== 'PAUSED') return;
      this.currentIndex += 1;
      this.pausedAt100 = false;
      void this.renderFrameAt(this.currentIndex);
      this.statusText.textContent = i18n.t('txStatusPaused', { frame: this.currentIndex + 1 });
    });

    // Inline recovery buttons
    this.btnSplitFile.addEventListener('click', () => {
      void this.handleInlineSplit();
    });

    this.btnCompressImage.addEventListener('click', () => {
      void this.handleInlineCompress();
    });
  }

  private isSettingsLocked(): boolean {
    return this.txState === 'STREAMING' || this.txState === 'PAUSED';
  }

  applyProfile(profile: TransferProfileId, rebuildIfLoaded = true): void {
    const cfg = TRANSFER_PROFILES[profile];
    this.activeProfile = profile;
    this.targetFps = cfg.fps;
    this.autoStopAt100 = cfg.autoStopAt100;

    this.fpsSlider.value = String(cfg.fps);
    this.fpsValue.textContent = `${cfg.fps} FPS`;
    this.chunkSelect.value = String(cfg.chunkSize);
    this.eccSelect.value = cfg.ecc;
    this.stopAt100Toggle.checked = cfg.autoStopAt100;

    this.updateProfileButtonsUI();
    this.updateProfileSummary();
    this.updateThroughputAndEta();

    if (rebuildIfLoaded && this.currentFile && !this.isSettingsLocked()) {
      void this.initializeEncoder();
    }
  }

  private syncProfileSelectionFromControls(): void {
    const fps = Number(this.fpsSlider.value) || 15;
    const chunkSize = Number(this.chunkSelect.value) || 650;
    const ecc = (this.eccSelect.value || 'L') as EccLevel;
    const autoStopAt100 = this.stopAt100Toggle.checked;

    let matched: TransferProfileId | 'custom' = 'custom';
    for (const [id, cfg] of Object.entries(TRANSFER_PROFILES) as Array<
      [TransferProfileId, TransferProfileConfig]
    >) {
      if (
        cfg.fps === fps &&
        cfg.chunkSize === chunkSize &&
        cfg.ecc === ecc &&
        cfg.autoStopAt100 === autoStopAt100
      ) {
        matched = id;
        break;
      }
    }

    this.activeProfile = matched;
    this.updateProfileButtonsUI();
    this.updateProfileSummary();
  }

  private updateProfileButtonsUI(): void {
    this.profileButtons.forEach((btn) => {
      const isActive = btn.dataset.profile === this.activeProfile;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));
    });
  }

  private updateProfileSummary(): void {
    if (this.activeProfile === 'fast') {
      this.profileSummary.textContent = i18n.t('profileSummaryFast');
      return;
    }
    if (this.activeProfile === 'balanced') {
      this.profileSummary.textContent = i18n.t('profileSummaryBalanced');
      return;
    }
    if (this.activeProfile === 'reliable') {
      this.profileSummary.textContent = i18n.t('profileSummaryReliable');
      return;
    }

    const chunk = Number(this.chunkSelect.value) || 650;
    const densityKey =
      chunk <= 500
        ? 'densityEasy'
        : chunk <= 650
          ? 'densityBalanced'
          : chunk <= 800
            ? 'densityHigh'
            : 'densityMax';
    const modeKey = this.autoStopAt100 ? 'modeAutoStop' : 'modeContinuous';

    this.profileSummary.textContent = i18n.t('profileSummaryCustom', {
      fps: this.targetFps,
      density: i18n.t(densityKey),
      mode: i18n.t(modeKey),
    });
  }

  async loadFile(file: File): Promise<void> {
    if (file.size > MAX_FILE_SIZE_BYTES) {
      this.stopTimerAndWakeLock();
      this.oversizedFile = file;
      this.oversizedSeverity = 'error';
      this.lastSplitResult = null;
      this.lastCompressedResult = null;
      this.renderRecoveryBanner();
      return;
    }

    if (file.size > WARN_FILE_SIZE_BYTES) {
      this.oversizedFile = file;
      this.oversizedSeverity = 'warning';
      this.lastSplitResult = null;
      this.lastCompressedResult = null;
      this.renderRecoveryBanner();
    } else {
      this.hideRecoveryBanner();
    }

    const buffer = await file.arrayBuffer();
    await this.loadBytes(
      new Uint8Array(buffer),
      file.name,
      file.type || 'application/octet-stream',
    );
  }

  async loadBytes(bytes: Uint8Array, name: string, mime: string): Promise<void> {
    this.resumeAfterInit = false;
    this.stopTimerAndWakeLock();
    this.currentFile = { bytes, name, mime };
    this.statusText.textContent = i18n.t('txStatusPreparing');
    await this.initializeEncoder();
  }

  private initializeEncoder(): Promise<boolean> {
    if (!this.currentFile) return Promise.resolve(false);

    this.settlePendingRequests(false);
    this.clearLookaheadBuffer();
    this.encoderReady = false;
    this.metadata = null;
    this.currentIndex = 0;

    const generation = ++this.generation;
    const chunkSize = Number(this.chunkSelect.value) || 650;
    const eccLevel = (this.eccSelect.value || 'L') as EccLevel;

    this.btnStartPause.disabled = true;
    this.btnStepPrev.disabled = true;
    this.btnStepNext.disabled = true;
    this.btnReset.disabled = false;
    this.statusText.textContent = i18n.t('txStatusPreparing');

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
      this.pausedAt100 = false;
      this.txState = 'READY';
      this.clearLookaheadBuffer();

      const frame0 = fromTransferableFrame(msg.initialFrame);
      this.enqueueFrame(frame0);
      this.nextPrefetchIndex = 1;

      this.renderMetadata(this.metadata);
      this.updateUiState();

      // Render frame 0 immediately so the user can align the receiver camera.
      this.renderFrame(frame0, true);
      this.statusText.textContent = i18n.t('txStatusReady', {
        count: this.metadata.totalSourcePackets,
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
      if (this.txState === 'STREAMING') {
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
        this.renderFrame(frame, pending?.isInitialPreview ?? false);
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
        this.txState = 'IDLE';
        this.settlePendingRequests(false);
        this.updateUiState();
      }
      this.statusText.textContent = i18n.t('txStatusError', { error: msg.message });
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
    if (!this.encoderReady || this.txState !== 'STREAMING' || this.batchInFlight) {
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
      this.metaCompressed.textContent = `${formatBytes(meta.compressedSize)} (${i18n.t('metaCompressedTag', { pct: savedPct })})`;
    } else {
      this.metaCompressed.textContent = `${formatBytes(meta.compressedSize)} (${i18n.t('metaUncompressedTag')})`;
    }

    this.metaPackets.textContent = i18n.t('metaFramesCount', {
      count: meta.totalSourcePackets,
      id: meta.sessionId.toString(16).toUpperCase(),
    });
    this.metaSha.textContent = meta.sha256;
    this.updateThroughputAndEta();
  }

  private updateThroughputAndEta(): void {
    if (!this.metadata) {
      this.statRate.textContent = '0.0 KB/s';
      this.statEta.textContent = '0:00';
      return;
    }
    const kbps = (this.metadata.symbolSize * this.targetFps) / 1024;
    this.statRate.textContent = `${kbps.toFixed(1)} KB/s`;

    const k = this.metadata.totalSourcePackets;
    const remainingFrames =
      this.txState === 'READY' ? k : Math.max(0, k - (this.currentIndex + 1));
    const etaSeconds = this.targetFps > 0 ? remainingFrames / this.targetFps : 0;
    this.statEta.textContent = formatDuration(etaSeconds);
  }

  private updateUiState(): void {
    const locked = this.isSettingsLocked();
    this.profileButtons.forEach((btn) => {
      btn.disabled = locked;
    });
    this.fpsSlider.disabled = locked;
    this.chunkSelect.disabled = locked;
    this.eccSelect.disabled = locked;
    this.stopAt100Toggle.disabled = locked;
    this.settingsLockedHint.hidden = !locked;

    if (this.txState === 'IDLE') {
      this.btnStartPause.disabled = true;
      this.btnStartPause.textContent = i18n.t('btnStartTransfer');
      this.btnStartPause.classList.remove('active-stream');
      this.secondaryControls.hidden = true;
      this.btnStop.hidden = true;
      this.btnReset.hidden = true;
      this.stepControls.hidden = true;
      return;
    }

    if (this.txState === 'READY') {
      this.btnStartPause.disabled = false;
      this.btnStartPause.textContent = i18n.t('btnStartTransfer');
      this.btnStartPause.classList.remove('active-stream');
      this.secondaryControls.hidden = false;
      this.secondaryControls.classList.add('single-visible');
      this.btnStop.hidden = true;
      this.btnReset.hidden = false;
      this.stepControls.hidden = true;
      return;
    }

    if (this.txState === 'STREAMING') {
      this.btnStartPause.disabled = false;
      this.btnStartPause.textContent = i18n.t('btnPause');
      this.btnStartPause.classList.add('active-stream');
      this.secondaryControls.hidden = false;
      this.secondaryControls.classList.add('single-visible');
      this.btnStop.hidden = false;
      this.btnReset.hidden = true;
      this.stepControls.hidden = true;
      return;
    }

    // PAUSED
    this.btnStartPause.disabled = false;
    this.btnStartPause.textContent = i18n.t('btnResumeTransfer');
    this.btnStartPause.classList.remove('active-stream');
    this.secondaryControls.hidden = false;
    this.secondaryControls.classList.remove('single-visible');
    this.btnStop.hidden = false;
    this.btnReset.hidden = false;
    this.stepControls.hidden = false;
  }

  start(): void {
    if (!this.encoderReady || this.txState === 'STREAMING') return;
    this.resumeAfterInit = false;
    this.txState = 'STREAMING';
    this.pausedAt100 = false;
    this.updateUiState();
    this.statusText.textContent = i18n.t('txStatusStreaming', { fps: this.targetFps });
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
    this.resumeAfterInit = false;
    if (this.txState !== 'STREAMING') return;
    this.stopTimerAndWakeLock();
    this.txState = 'PAUSED';
    this.updateUiState();
    this.statusText.textContent = i18n.t('txStatusPaused', {
      frame: Math.max(1, this.currentIndex),
    });
  }

  stop(): void {
    if (!this.encoderReady) return;
    this.resumeAfterInit = false;
    this.stopTimerAndWakeLock();
    this.currentIndex = 0;
    this.pausedAt100 = false;
    this.txState = 'READY';
    this.clearLookaheadBuffer();
    this.nextPrefetchIndex = 0;
    this.updateUiState();
    void this.renderFrameAt(0, true);
    if (this.metadata) {
      this.statusText.textContent = i18n.t('txStatusReady', {
        count: this.metadata.totalSourcePackets,
      });
    }
  }

  reset(): void {
    this.resumeAfterInit = false;
    this.stopTimerAndWakeLock();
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
    this.currentIndex = 0;
    this.pausedAt100 = false;
    this.txState = 'IDLE';
    this.fileInput.value = '';
    this.metaCard.style.display = 'none';
    this.hideRecoveryBanner();
    this.updateUiState();
    this.statFrame.textContent = i18n.t('statFrameReady');
    this.statProgress.textContent = '0%';
    this.statEta.textContent = '0:00';
    this.statRate.textContent = '0.0 KB/s';
    this.statusText.textContent = i18n.t('txStatusIdle');
    this.drawIdlePlaceholder();
  }

  private stopTimerAndWakeLock(): void {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    this.releaseWakeLock();
  }

  private restartTimer(): void {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
    }
    const intervalMs = Math.max(16, Math.round(1000 / this.targetFps));
    this.timerId = window.setInterval(() => {
      if (this.txState !== 'STREAMING' || !this.encoderReady || !this.metadata) return;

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
      this.renderFrame(frame, false);
      this.currentIndex += 1;

      if (this.autoStopAt100 && frame.packetIndex === this.metadata.totalSourcePackets - 1) {
        this.stopTimerAndWakeLock();
        this.txState = 'PAUSED';
        this.pausedAt100 = true;
        this.updateUiState();
        this.statusText.textContent = i18n.t('txStatusComplete100');
        return;
      }

      this.maybeRefillBuffer();
    }, intervalMs);
  }

  async renderFrameAt(index: number, isInitialPreview = false): Promise<QrFrame | null> {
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
        this.renderFrame(buffered, isInitialPreview);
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
      this.pendingFrameRequests.set(requestId, { generation, isInitialPreview, resolve });
      this.postToWorker({
        type: 'encode-frame',
        generation,
        index,
        requestId,
      });
    });
  }

  private renderFrame(frame: QrFrame, isInitialPreview = false): void {
    if (!this.metadata) return;
    this.drawQrMatrix(frame);

    const k = Math.max(1, this.metadata.totalSourcePackets);
    if (frame.isRepair) {
      this.statFrame.textContent = i18n.t('statFrameRecovery', {
        num: frame.packetIndex - k + 1,
      });
    } else {
      this.statFrame.textContent = `${frame.packetIndex + 1} / ${k}`;
    }

    const progressPct = isInitialPreview
      ? 0
      : Math.min(100, Math.round(((frame.packetIndex + 1) / k) * 100));
    this.statProgress.textContent = `${progressPct}%`;

    const remainingFrames = isInitialPreview ? k : Math.max(0, k - (frame.packetIndex + 1));
    const etaSeconds = this.targetFps > 0 ? remainingFrames / this.targetFps : 0;
    this.statEta.textContent = formatDuration(etaSeconds);

    const kbps = (this.metadata.symbolSize * this.targetFps) / 1024;
    this.statRate.textContent = `${kbps.toFixed(1)} KB/s`;
  }

  // ---- Inline Oversized File Recovery ----

  private renderRecoveryBanner(): void {
    if (!this.oversizedFile || !this.oversizedSeverity) {
      this.recoveryBanner.hidden = true;
      return;
    }

    const isError = this.oversizedSeverity === 'error';
    const sizeText = formatBytes(this.oversizedFile.size);
    const isImage = this.oversizedFile.type.startsWith('image/');

    this.recoveryBanner.hidden = false;
    this.recoveryBanner.dataset.severity = this.oversizedSeverity;
    this.recoveryTitle.textContent = i18n.t(
      isError ? 'recoveryErrTitle' : 'recoveryWarnTitle',
      { size: sizeText },
    );
    this.recoveryDesc.textContent = i18n.t(
      isError ? 'recoveryErrDesc' : 'recoveryWarnDesc',
    );
    this.btnCompressImage.hidden = !isImage;
    this.btnSplitFile.disabled = false;
    this.btnCompressImage.disabled = false;

    if (!this.lastSplitResult && !this.lastCompressedResult) {
      this.recoveryStatus.hidden = true;
      this.recoveryResults.hidden = true;
      this.recoveryResults.replaceChildren();
    }
  }

  private hideRecoveryBanner(): void {
    this.oversizedFile = null;
    this.oversizedSeverity = null;
    this.lastSplitResult = null;
    this.lastCompressedResult = null;
    this.recoveryBanner.hidden = true;
    this.recoveryStatus.hidden = true;
    this.recoveryResults.hidden = true;
    this.recoveryResults.replaceChildren();
    if (this.lastZipUrl) {
      URL.revokeObjectURL(this.lastZipUrl);
      this.lastZipUrl = null;
    }
  }

  private async handleInlineSplit(): Promise<void> {
    if (!this.oversizedFile) return;
    this.btnSplitFile.disabled = true;
    this.btnCompressImage.disabled = true;
    this.recoveryStatus.hidden = false;
    this.recoveryStatus.textContent = i18n.t('recoveryWorkingSplit');

    try {
      const result = splitFileIntoParts(this.oversizedFile, 25);
      this.lastSplitResult = result;
      this.lastCompressedResult = null;
      this.renderSplitResults(result);
    } catch (err) {
      this.recoveryStatus.textContent = i18n.t('recoveryError', {
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.btnSplitFile.disabled = false;
      this.btnCompressImage.disabled = false;
    }
  }

  private renderSplitResults(result: SplitResult): void {
    this.recoveryStatus.hidden = false;
    this.recoveryStatus.textContent = i18n.t('recoverySplitReady', {
      count: result.totalParts,
      partSize: formatBytes(result.partSizeBytes),
    });

    this.recoveryResults.hidden = false;
    this.recoveryResults.replaceChildren();

    const actionRow = document.createElement('div');
    actionRow.className = 'recovery-actions';

    const btnQueueFirst = document.createElement('button');
    btnQueueFirst.type = 'button';
    btnQueueFirst.className = 'btn-recovery-primary';
    btnQueueFirst.textContent = i18n.t('btnQueuePart1');
    btnQueueFirst.addEventListener('click', () => {
      void this.queueSplitPart(result.parts[0]);
    });

    const btnDownloadZip = document.createElement('button');
    btnDownloadZip.type = 'button';
    btnDownloadZip.className = 'btn-recovery-secondary';
    btnDownloadZip.textContent = i18n.t('btnDownloadAllZip');
    btnDownloadZip.addEventListener('click', () => {
      void this.downloadSplitZip(result);
    });

    actionRow.append(btnQueueFirst, btnDownloadZip);
    this.recoveryResults.appendChild(actionRow);

    if (result.parts.length > 1) {
      const chipsWrap = document.createElement('div');
      chipsWrap.className = 'recovery-parts-list';
      for (const part of result.parts) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'btn-part-chip';
        chip.textContent = `${i18n.t('btnQueuePartN', { n: part.index })} (${formatBytes(part.size)})`;
        chip.addEventListener('click', () => {
          void this.queueSplitPart(part);
        });
        chipsWrap.appendChild(chip);
      }
      this.recoveryResults.appendChild(chipsWrap);
    }
  }

  private async queueSplitPart(part: SplitPart): Promise<void> {
    const buffer = await part.blob.arrayBuffer();
    await this.loadBytes(new Uint8Array(buffer), part.name, 'application/octet-stream');
    this.recoveryStatus.hidden = false;
    this.recoveryStatus.textContent = i18n.t('recoveryQueuedNotice', { name: part.name });
  }

  private async downloadSplitZip(result: SplitResult): Promise<void> {
    const zipBlob = await createZipBundle(
      result.parts.map((p) => ({ name: p.name, blob: p.blob })),
    );
    if (this.lastZipUrl) {
      URL.revokeObjectURL(this.lastZipUrl);
    }
    const url = URL.createObjectURL(zipBlob);
    this.lastZipUrl = url;

    const a = document.createElement('a');
    a.href = url;
    a.download = `${result.originalName}_parts.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  private async handleInlineCompress(): Promise<void> {
    if (!this.oversizedFile) return;
    this.btnSplitFile.disabled = true;
    this.btnCompressImage.disabled = true;
    this.recoveryStatus.hidden = false;
    this.recoveryStatus.textContent = i18n.t('recoveryWorkingCompress');

    try {
      const optimized = await compressImageFile(this.oversizedFile, 80, 'image/webp', 1920);
      this.lastCompressedResult = optimized;
      this.lastSplitResult = null;
      this.renderCompressedResults(optimized);
    } catch (err) {
      this.recoveryStatus.textContent = i18n.t('recoveryError', {
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.btnSplitFile.disabled = false;
      this.btnCompressImage.disabled = false;
    }
  }

  private renderCompressedResults(result: OptimizedImageResult): void {
    this.recoveryStatus.hidden = false;
    this.recoveryStatus.textContent = result.isReduced
      ? i18n.t('recoveryCompressReady', {
          before: formatBytes(result.originalSize),
          after: formatBytes(result.optimizedSize),
          pct: result.percentChange,
        })
      : i18n.t('recoveryCompressNoGain', {
          after: formatBytes(result.optimizedSize),
        });

    this.recoveryResults.hidden = false;
    this.recoveryResults.replaceChildren();

    const btnQueue = document.createElement('button');
    btnQueue.type = 'button';
    btnQueue.className = 'btn-recovery-primary';
    btnQueue.textContent = i18n.t('btnQueueCompressed');
    btnQueue.addEventListener('click', () => {
      void result.blob.arrayBuffer().then(async (buf) => {
        await this.loadBytes(new Uint8Array(buf), result.name, result.mimeType);
        this.recoveryStatus.textContent = i18n.t('recoveryQueuedNotice', { name: result.name });
      });
    });

    const row = document.createElement('div');
    row.className = 'recovery-actions';
    row.appendChild(btnQueue);
    this.recoveryResults.appendChild(row);
  }

  private refreshLocalizedText(): void {
    this.updateProfileSummary();
    this.updateUiState();
    if (this.metadata) {
      this.renderMetadata(this.metadata);
    }
    if (this.oversizedFile && this.oversizedSeverity) {
      this.renderRecoveryBanner();
      if (this.lastSplitResult) {
        this.renderSplitResults(this.lastSplitResult);
      } else if (this.lastCompressedResult) {
        this.renderCompressedResults(this.lastCompressedResult);
      }
    }

    if (this.txState === 'IDLE') {
      this.statFrame.textContent = i18n.t('statFrameReady');
      this.statusText.textContent = i18n.t('txStatusIdle');
    } else if (this.txState === 'READY' && this.metadata) {
      this.statusText.textContent = i18n.t('txStatusReady', {
        count: this.metadata.totalSourcePackets,
      });
    } else if (this.txState === 'STREAMING') {
      this.statusText.textContent = i18n.t('txStatusStreaming', { fps: this.targetFps });
    } else if (this.txState === 'PAUSED') {
      this.statusText.textContent = this.pausedAt100
        ? i18n.t('txStatusComplete100')
        : i18n.t('txStatusPaused', { frame: Math.max(1, this.currentIndex) });
    }
  }

  private drawQrMatrix(frame: QrFrame): void {
    const quietZone = 4;
    const totalModules = frame.width + quietZone * 2;
    const targetPx = 480;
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

  /**
   * Draws a crisp sample QR pattern when idle, matching the approved visual preview
   * without displaying protocol jargon.
   */
  private drawIdlePlaceholder(): void {
    const size = 25;
    const quiet = 2;
    const total = size + quiet * 2;
    const scale = 14;
    const dim = total * scale;

    this.canvas.width = dim;
    this.canvas.height = dim;
    this.ctx.imageSmoothingEnabled = false;
    this.ctx.fillStyle = '#FFFFFF';
    this.ctx.fillRect(0, 0, dim, dim);

    const drawFinder = (ox: number, oy: number) => {
      this.ctx.fillStyle = '#000000';
      this.ctx.fillRect((ox + quiet) * scale, (oy + quiet) * scale, 7 * scale, 7 * scale);
      this.ctx.fillStyle = '#FFFFFF';
      this.ctx.fillRect((ox + 1 + quiet) * scale, (oy + 1 + quiet) * scale, 5 * scale, 5 * scale);
      this.ctx.fillStyle = '#000000';
      this.ctx.fillRect((ox + 2 + quiet) * scale, (oy + 2 + quiet) * scale, 3 * scale, 3 * scale);
    };

    drawFinder(0, 0);
    drawFinder(size - 7, 0);
    drawFinder(0, size - 7);

    // Deterministic decorative QR modules in the data region
    this.ctx.fillStyle = '#000000';
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const inTopLeft = x < 8 && y < 8;
        const inTopRight = x >= size - 8 && y < 8;
        const inBottomLeft = x < 8 && y >= size - 8;
        if (inTopLeft || inTopRight || inBottomLeft) continue;

        const hash = ((x * 37 + y * 73 + (x ^ y) * 19) >>> 0) % 11;
        if (hash < 5) {
          this.ctx.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale);
        }
      }
    }
  }

  getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  getMetadata(): TxMetadata | null {
    return this.metadata;
  }

  getState(): TxState {
    return this.txState;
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
