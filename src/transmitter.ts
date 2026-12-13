import { announceAssertive, announcePolite, updateCanvasDescription } from './a11y.ts';
import { appI18n } from './i18n.ts';
import { showToast } from './toast.ts';
import {
  createInitialTransmitterState,
  formatFrameLabel,
  getTransmitterViewModel,
  transitionLoad,
  transitionPause,
  transitionReset,
  transitionStart,
  transitionStep,
  transitionTick,
  type TransmitterState,
} from './transmitter-state.ts';
import type {
  EccLevel,
  EncodeWorkerRequest,
  EncodeWorkerResponse,
  QrFrame,
  TransferableQrFrame,
  TxMetadata,
} from './types.ts';
import { WakeLockManager } from './wake-lock.ts';
import { createZipBundle } from './zip.ts';

export const SOFT_LIMIT_BYTES = 512 * 1024; // 512 KB
export const HARD_LIMIT_BYTES = 10 * 1024 * 1024; // 10 MB

const LOOKAHEAD_CAPACITY = 16;
const LOOKAHEAD_LOW_WATER = 8;
const LOOKAHEAD_BATCH_SIZE = 4;
const LOOKAHEAD_RAMP_BATCH_SIZE = 2;

const WHITE_PIXEL_U32 = 0xffffffff;
const BLACK_PIXEL_U32 = new Uint32Array(new Uint8ClampedArray([0, 0, 0, 255]).buffer)[0];

const WARNING_ICON_SVG =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';

const ERROR_ICON_SVG =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>';

const ENCODING_SPINNER_HTML = '<span class="guardrail-spinner"></span>';

type PendingInput =
  | { kind: 'files'; files: File[]; totalSize: number }
  | { kind: 'bytes'; bytes: Uint8Array; name: string; mime: string };

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatReadableDuration(totalSeconds: number): string {
  const secs = Math.max(1, Math.ceil(totalSeconds));
  if (secs < 60) return `${secs} sec`;
  const mins = Math.floor(secs / 60);
  const remSecs = secs % 60;
  if (mins < 60) {
    return remSecs > 0 ? `${mins} min ${remSecs} sec` : `${mins} min`;
  }
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs} hr ${remMins} min` : `${hrs} hr`;
}

function estimateTransferSeconds(byteSize: number, fps: number, chunkSize: number): number {
  const safeBytesPerSec = Math.max(1, fps * chunkSize);
  return byteSize / safeBytesPerSec;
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
}

export class TransmitterController {
  private fileInput: HTMLInputElement;
  private dropzone: HTMLElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private standardQrStage: HTMLElement | null;

  private guardrailBanner: HTMLElement | null;
  private bannerIcon: HTMLElement | null;
  private bannerTitle: HTMLElement | null;
  private bannerBody: HTMLElement | null;
  private bannerActions: HTMLElement | null;
  private bannerPrimaryBtn: HTMLButtonElement | null;
  private bannerSecondaryBtn: HTMLButtonElement | null;

  private metaCard: HTMLElement;
  private fileListSection: HTMLElement | null;
  private fileListContainer: HTMLElement | null;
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
  private fpsWarning: HTMLElement | null;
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

  private selectedFiles: File[] = [];
  private createWorkerFn: () => Worker;
  private worker!: Worker;
  private generation = 0;
  private encoderReady = false;
  private isEncoding = false;
  private resumeAfterInit = false;
  private currentFile: { bytes: Uint8Array; name: string; mime: string } | null = null;
  private metadata: TxMetadata | null = null;
  private pendingInput: PendingInput | null = null;
  private lastFrame: QrFrame | null = null;

  private state: TransmitterState = createInitialTransmitterState();
  private lastFrameIsRepair: boolean | null = null;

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
  private isFocusOpen = false;
  private targetFps = 10;
  private highFpsWarned = false;
  private lastCanvasPhase: string | null = null;
  private timerId: number | null = null;
  private lockedNoticeTimerId: number | null = null;
  private resizeRafId: number | null = null;
  private wakeLockManager = new WakeLockManager();
  private handleLangChange = () => {
    this.onLanguageChanged();
  };

  private qrImageData: ImageData | null = null;
  private qrImageDataU32: Uint32Array | null = null;

  private bannerPrimaryAction: (() => void) | null = null;
  private bannerSecondaryAction: (() => void) | null = null;

  constructor(options?: TransmitterControllerOptions) {
    this.fileInput = document.getElementById('txFileInput') as HTMLInputElement;
    this.dropzone = document.getElementById('txDropzone') as HTMLElement;
    this.canvas = document.getElementById('txQrCanvas') as HTMLCanvasElement;
    this.standardQrStage = document.getElementById('txStandardQrStage');
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Transmitter canvas 2D context unavailable');
    this.ctx = ctx;

    this.guardrailBanner = document.getElementById('txGuardrailBanner');
    this.bannerIcon = document.getElementById('txBannerIcon');
    this.bannerTitle = document.getElementById('txBannerTitle');
    this.bannerBody = document.getElementById('txBannerBody');
    this.bannerActions = document.getElementById('txBannerActions');
    this.bannerPrimaryBtn = document.getElementById(
      'txBannerPrimaryBtn',
    ) as HTMLButtonElement | null;
    this.bannerSecondaryBtn = document.getElementById(
      'txBannerSecondaryBtn',
    ) as HTMLButtonElement | null;

    this.metaCard = document.getElementById('txMetaCard') as HTMLElement;
    this.fileListSection = document.getElementById('txFileListSection');
    this.fileListContainer = document.getElementById('txFileListContainer');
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
    this.fpsWarning = document.getElementById('txFpsWarning');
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

    this.createWorkerFn =
      options?.createWorker ??
      (() =>
        new Worker(new URL('./workers/qr-encode.worker.ts', import.meta.url), {
          type: 'module',
        }));

    this.targetFps = Number(this.fpsSlider.value) || 10;
    this.spawnWorker();
    this.syncFpsDisplays();
    this.updateFpsWarning();
    this.bindEvents();
    this.syncView();
    this.drawIdlePlaceholder();

    window.addEventListener('airgap:langchange', this.handleLangChange);
  }

  private spawnWorker(): void {
    const worker = this.createWorkerFn();
    worker.onmessage = (event: MessageEvent<EncodeWorkerResponse>) => {
      if (worker !== this.worker) return;
      this.handleWorkerMessage(event.data);
    };
    worker.onerror = (err) => {
      if (worker !== this.worker) return;
      const msg = err.message || 'Transmitter background worker crashed unexpectedly.';
      this.respawnWorker();
      this.handleEncoderFailure(`Worker error: ${msg}`);
    };
    this.worker = worker;
  }

  private respawnWorker(): void {
    try {
      this.worker.terminate();
    } catch {
      // Ignore already terminated worker
    }
    this.spawnWorker();
  }

  private postToWorker(msg: EncodeWorkerRequest, transfer: Transferable[] = []): void {
    this.worker.postMessage(msg, transfer);
  }

  private getChunkSize(): number {
    return Number(this.chunkSelect.value) || 650;
  }

  private getEccLevel(): EccLevel {
    return (this.eccSelect.value || 'L') as EccLevel;
  }

  private bindEvents(): void {
    this.bannerPrimaryBtn?.addEventListener('click', () => {
      this.bannerPrimaryAction?.();
    });

    this.bannerSecondaryBtn?.addEventListener('click', () => {
      this.bannerSecondaryAction?.();
    });

    this.fileInput.addEventListener('change', () => {
      const files = this.fileInput.files ? Array.from(this.fileInput.files) : [];
      this.fileInput.value = '';
      if (files.length > 0) {
        this.loadFiles(files).catch((err) => {
          this.handleEncoderFailure(err instanceof Error ? err.message : String(err));
        });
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
      const files = e.dataTransfer?.files;
      if (!files || files.length === 0) {
        this.setStatus(
          'No file detected in drop. Drop file(s), click to browse, or paste (Ctrl+V).',
          'polite',
          'tx-status',
        );
        return;
      }
      this.loadFiles(Array.from(files)).catch((err) => {
        this.handleEncoderFailure(err instanceof Error ? err.message : String(err));
      });
    });

    // Support Ctrl+V / Cmd+V clipboard paste when TX tab is active
    window.addEventListener('paste', (e) => {
      const txPanel = document.getElementById('panel-tx');
      if (!txPanel || !txPanel.classList.contains('active')) return;
      if (this.state.phase === 'playing') {
        this.setStatus(
          'Stream is active — pause the QR stream before pasting new content.',
          'polite',
          'tx-status',
        );
        return;
      }
      const itemFiles = e.clipboardData?.files;
      if (itemFiles && itemFiles.length > 0) {
        this.loadFiles(Array.from(itemFiles)).catch((err) => {
          this.handleEncoderFailure(err instanceof Error ? err.message : String(err));
        });
        return;
      }
      const text = e.clipboardData?.getData('text/plain');
      if (text && text.length > 0) {
        this.selectedFiles = [];
        const bytes = new TextEncoder().encode(text);
        this.loadBytes(bytes, 'clipboard.txt', 'text/plain').catch((err) => {
          this.handleEncoderFailure(err instanceof Error ? err.message : String(err));
        });
        return;
      }
      this.setStatus(
        'Clipboard does not contain a supported file or plain text.',
        'polite',
        'tx-status',
      );
    });

    const handleFpsChange = (rawValue: string) => {
      const parsed = Math.max(1, Math.min(30, Number(rawValue) || 10));
      this.targetFps = parsed;
      this.syncFpsDisplays();
      this.updateFpsWarning();
      if (this.targetFps > 25) {
        if (!this.highFpsWarned) {
          this.highFpsWarned = true;
          announcePolite(
            'High frame rate above 25 FPS selected. Slower smartphone cameras may drop frames.',
            'tx-fps-warning',
            { forceRepeat: true },
          );
        }
      } else {
        this.highFpsWarned = false;
      }
      if (this.pendingInput) {
        this.refreshSoftWarningBanner();
      }
      this.updateThroughputAndEta();
      if (this.state.phase === 'playing') {
        this.restartTimer();
        this.syncView();
      }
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
      if (this.hasActiveSession()) {
        this.showLockedNotice();
      }
    });

    const handleEncoderSettingChange = () => {
      if (this.hasActiveSession()) {
        this.showLockedNotice();
        return;
      }
      if (this.pendingInput) {
        this.refreshSoftWarningBanner();
        this.updateThroughputAndEta();
        return;
      }
      if (this.currentFile) {
        const shouldResume = this.state.phase === 'playing' || this.resumeAfterInit;
        this.pause();
        this.resumeAfterInit = shouldResume;
        const expectedGen = this.generation + 1;
        void this.initializeEncoder(true)
          .then((ready) => {
            if (ready && this.generation === expectedGen && this.resumeAfterInit) {
              this.resumeAfterInit = false;
              this.start();
            }
          })
          .catch((err) => {
            this.handleEncoderFailure(err instanceof Error ? err.message : String(err));
          });
      }
    };
    this.chunkSelect.addEventListener('change', handleEncoderSettingChange);
    this.eccSelect.addEventListener('change', handleEncoderSettingChange);

    const togglePlayPause = () => {
      if (this.state.phase === 'playing') {
        this.pause();
      } else {
        this.start();
      }
    };

    this.btnStartPause.addEventListener('click', togglePlayPause);
    this.focusStartPauseBtn?.addEventListener('click', togglePlayPause);

    this.btnStepPrev.addEventListener('click', () => {
      this.step(-1);
    });

    this.btnStepNext.addEventListener('click', () => {
      this.step(1);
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

  private hasActiveSession(): boolean {
    return this.state.phase === 'playing' || this.state.phase === 'paused';
  }

  private onLanguageChanged(): void {
    this.syncView();
    if (this.lockedNotice && !this.lockedNotice.hidden) {
      this.lockedNotice.textContent = appI18n.t('settingsLockedToast');
    }
    if (!this.encoderReady) {
      this.drawIdlePlaceholder();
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
    const locked = this.hasActiveSession();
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
    this.lockedNotice.textContent = appI18n.t('settingsLockedToast');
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

  private syncFocusStatusBadge(): void {
    if (!this.focusStatusPill || !this.focusStatusText) return;
    let state: 'streaming' | 'paused' | 'ready' | 'idle' = 'idle';
    let prefix = appI18n.t('badgeIdle');

    if (this.state.phase === 'playing') {
      state = 'streaming';
      prefix = appI18n.t('badgeStreaming');
    } else if (this.state.phase === 'paused' && this.encoderReady) {
      state = 'paused';
      prefix = appI18n.t('badgePaused');
    } else if (this.encoderReady) {
      state = 'ready';
      prefix = appI18n.t('badgeReady');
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
    this.syncView();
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

  private updateFpsWarning(): void {
    if (!this.fpsWarning) return;
    this.fpsWarning.style.display = this.targetFps > 25 ? 'block' : 'none';
  }

  async loadFile(file: File): Promise<void> {
    await this.loadFiles([file]);
  }

  async loadFiles(files: File[]): Promise<void> {
    if (files.length === 0) return;

    const totalSize = files.reduce((sum, f) => sum + f.size, 0);
    const displayName =
      files.length === 1 ? files[0].name : `bundle_${files.length}_files.zip`;

    if (totalSize > HARD_LIMIT_BYTES) {
      this.rejectOversizedFile(displayName, totalSize);
      return;
    }

    if (totalSize >= SOFT_LIMIT_BYTES) {
      this.promptSoftSizeWarning({ kind: 'files', files: [...files], totalSize });
      return;
    }

    await this.readAndDispatchFiles(files);
  }

  private removeSelectedFileAt(index: number): void {
    const remaining = this.selectedFiles.filter((_, idx) => idx !== index);
    if (remaining.length === 0) {
      this.reset();
    } else {
      this.loadFiles(remaining).catch((err) => {
        this.handleEncoderFailure(err instanceof Error ? err.message : String(err));
      });
    }
  }

  private renderSelectedFileList(): void {
    if (!this.fileListContainer || !this.fileListSection) return;
    this.fileListContainer.textContent = '';
    if (this.selectedFiles.length <= 1) {
      this.fileListSection.style.display = 'none';
      return;
    }

    this.selectedFiles.forEach((file, idx) => {
      const row = document.createElement('div');
      row.className = 'file-list-item';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'file-list-name';
      nameSpan.setAttribute('title', file.name);
      nameSpan.textContent = file.name;

      const sizeSpan = document.createElement('span');
      sizeSpan.className = 'file-list-size';
      sizeSpan.textContent = formatBytes(file.size);

      const removeBtn = document.createElement('button');
      removeBtn.className = 'btn-remove-file';
      removeBtn.setAttribute('type', 'button');
      removeBtn.setAttribute('title', 'Remove file');
      removeBtn.setAttribute('aria-label', `Remove ${file.name}`);
      removeBtn.textContent = '✕';
      removeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.removeSelectedFileAt(idx);
      });

      row.appendChild(nameSpan);
      row.appendChild(sizeSpan);
      row.appendChild(removeBtn);
      this.fileListContainer!.appendChild(row);
    });

    this.fileListSection.style.display = 'block';
  }

  private setStatus(
    message: string,
    politeness: 'polite' | 'assertive' | 'silent' = 'polite',
    key = 'tx-status',
  ): void {
    this.statusText.textContent = message;
    if (politeness === 'assertive') {
      announceAssertive(message, key);
    } else if (politeness === 'polite') {
      announcePolite(message, key);
    }
  }

  private updateCanvasA11y(
    state: 'idle' | 'ready' | 'streaming' | 'paused',
    detail?: string,
  ): void {
    const filename = this.metadata?.filename;
    let description: string;
    let fallbackText: string;

    if (state === 'idle') {
      description =
        'Idle placeholder displayed. Select or drop a file to initialize the Rust/WASM RaptorQ fountain encoder.';
      fallbackText =
        'AirGap optical transmitter QR code viewport. Select a file to generate a RaptorQ QR stream.';
    } else if (state === 'ready') {
      description = `Ready to transmit ${filename ?? 'file'}. ${detail ?? 'Showing initial QR frame for camera alignment.'}`;
      fallbackText = `QR code ready for ${filename ?? 'selected file'}.`;
    } else if (state === 'streaming') {
      description = `Actively streaming QR fountain packets for ${filename ?? 'file'} at ${this.targetFps} FPS.${detail ? ` ${detail}` : ''}`;
      fallbackText = `Streaming RaptorQ QR frames for ${filename ?? 'selected file'}.`;
    } else {
      description = `Transmission paused for ${filename ?? 'file'} at frame #${this.state.currentIndex + 1}.${detail ? ` ${detail}` : ''}`;
      fallbackText = `Paused QR code frame #${this.state.currentIndex + 1} for ${filename ?? 'selected file'}.`;
    }

    updateCanvasDescription(this.canvas, {
      label: 'Optical transmitter QR code display',
      descriptionId: 'txQrCanvasDesc',
      description,
      fallbackText,
    });
  }

  async loadBytes(bytes: Uint8Array, name: string, mime: string): Promise<void> {
    if (bytes.byteLength > HARD_LIMIT_BYTES) {
      this.rejectOversizedFile(name, bytes.byteLength);
      return;
    }

    if (bytes.byteLength >= SOFT_LIMIT_BYTES) {
      this.promptSoftSizeWarning({ kind: 'bytes', bytes, name, mime });
      return;
    }

    this.pendingInput = null;
    this.resumeAfterInit = false;
    this.pause();
    this.currentFile = { bytes, name, mime };
    await this.initializeEncoder(false);
  }

  async retryPendingFile(): Promise<void> {
    if (this.currentFile && !this.encoderReady) {
      await this.initializeEncoder(false);
    }
  }

  private rejectOversizedFile(filename: string, sizeBytes: number): void {
    const gen = ++this.generation;
    if (this.isEncoding) {
      this.respawnWorker();
    } else {
      this.postToWorker({ type: 'dispose', generation: gen });
    }
    this.clearLoadedState();

    const sizeLabel = formatBytes(sizeBytes);
    const limitLabel = formatBytes(HARD_LIMIT_BYTES);
    this.showBanner({
      variant: 'error',
      title: `File exceeds ${limitLabel} limit (${sizeLabel})`,
      body: `"${filename}" is too large for optical QR transfer and was rejected before reading into memory. Choose a file up to ${limitLabel}.`,
      primaryLabel: 'CHOOSE ANOTHER FILE',
      onPrimary: () => this.openFilePicker(),
    });
    this.statMode.textContent = 'SIZE LIMIT';
    this.statMode.dataset.mode = 'error';
    this.setStatus(
      `Rejected "${filename}" (${sizeLabel}): exceeds ${limitLabel} hard limit.`,
      'assertive',
      'tx-size-error',
    );
    showToast(`Upload skipped: ${sizeLabel} exceeds the ${limitLabel} limit.`, 'error');
  }

  private promptSoftSizeWarning(input: PendingInput): void {
    const gen = ++this.generation;
    if (this.isEncoding) {
      this.respawnWorker();
    } else {
      this.postToWorker({ type: 'dispose', generation: gen });
    }
    this.clearLoadedState();
    this.pendingInput = input;

    this.refreshSoftWarningBanner();
    this.statMode.textContent = 'AWAITING CONFIRM';
    this.statMode.dataset.mode = 'warning';
    this.updateThroughputAndEta();
    this.drawIdlePlaceholder('Confirm file size warning to begin background encoding');
    this.setStatus('STATUS: AWAITING_CONFIRMATION · WORKER_IDLE', 'polite', 'tx-status');
  }

  private refreshSoftWarningBanner(): void {
    if (!this.pendingInput) return;
    const sizeBytes =
      this.pendingInput.kind === 'files'
        ? this.pendingInput.totalSize
        : this.pendingInput.bytes.byteLength;
    const chunkSize = this.getChunkSize();
    const estSeconds = estimateTransferSeconds(sizeBytes, this.targetFps, chunkSize);
    const durationLabel = formatReadableDuration(estSeconds);

    this.showBanner({
      variant: 'warning',
      title: `Large file selected (${formatBytes(sizeBytes)})`,
      body: `Estimated optical transfer time is ${durationLabel} at ${this.targetFps} FPS (${chunkSize} B / frame). Encoding runs in a background worker so the app stays responsive.`,
      primaryLabel: 'ENCODE IN BACKGROUND',
      onPrimary: () => {
        const pending = this.pendingInput;
        if (!pending) return;
        this.pendingInput = null;
        if (pending.kind === 'files') {
          this.readAndDispatchFiles(pending.files).catch((err) => {
            this.handleEncoderFailure(err instanceof Error ? err.message : String(err));
          });
        } else {
          this.resumeAfterInit = false;
          this.pause();
          this.currentFile = {
            bytes: pending.bytes,
            name: pending.name,
            mime: pending.mime,
          };
          this.initializeEncoder(false).catch((err) => {
            this.handleEncoderFailure(err instanceof Error ? err.message : String(err));
          });
        }
      },
      secondaryLabel: 'CHOOSE SMALLER FILE',
      onSecondary: () => {
        this.pendingInput = null;
        this.hideBanner();
        this.clearLoadedState();
        this.setStatus(
          'Select or drop any file to initialize the Rust/WASM RaptorQ fountain encoder.',
          'polite',
          'tx-status',
        );
        this.openFilePicker();
      },
    });
  }

  private openFilePicker(): void {
    this.fileInput.value = '';
    this.fileInput.click();
  }

  private async readAndDispatchFiles(files: File[]): Promise<void> {
    this.pendingInput = null;
    this.resumeAfterInit = false;
    this.pause();
    if (this.isEncoding) {
      this.respawnWorker();
    }
    const readGen = ++this.generation;
    this.selectedFiles = [...files];

    if (files.length === 1) {
      const file = files[0];
      this.beginEncodingUi(
        file.name,
        file.size,
        'Packaging file & initializing RaptorQ WASM encoder...',
        false,
      );

      let buffer: ArrayBuffer;
      try {
        buffer = await file.arrayBuffer();
      } catch (err) {
        if (readGen !== this.generation) return;
        this.handleEncoderFailure(
          `Unable to read "${file.name}": ${err instanceof Error ? err.message : String(err)}`,
        );
        return;
      }

      if (readGen !== this.generation) return;

      this.currentFile = {
        bytes: new Uint8Array(buffer),
        name: file.name,
        mime: file.type || 'application/octet-stream',
      };
      await this.initializeEncoder(false);
      return;
    }

    const totalSize = files.reduce((sum, f) => sum + f.size, 0);
    const bundleName = `bundle_${files.length}_files.zip`;
    this.beginEncodingUi(
      bundleName,
      totalSize,
      `Packing ${files.length} files into standard Store-mode ZIP archive...`,
      false,
    );

    let zipBytes: Uint8Array;
    try {
      zipBytes = await createZipBundle(files);
    } catch (err) {
      if (readGen !== this.generation) return;
      this.handleEncoderFailure(
        `Unable to bundle files: ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }

    if (readGen !== this.generation) return;

    this.currentFile = {
      bytes: zipBytes,
      name: bundleName,
      mime: 'application/zip',
    };
    await this.initializeEncoder(false);
  }

  private initializeEncoder(isRebuild = false): Promise<boolean> {
    if (!this.currentFile) return Promise.resolve(false);

    this.settlePendingRequests(false);
    this.clearLookaheadBuffer();
    this.encoderReady = false;
    this.metadata = null;
    this.lastFrame = null;
    this.lastFrameIsRepair = null;
    this.state = transitionReset();
    this.syncView();

    const generation = ++this.generation;
    const chunkSize = this.getChunkSize();
    const eccLevel = this.getEccLevel();

    this.beginEncodingUi(
      this.currentFile.name,
      this.currentFile.bytes.byteLength,
      isRebuild
        ? 'Re-encoding in background worker...'
        : appI18n.t('statusPackaging'),
      isRebuild,
    );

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

  private beginEncodingUi(
    filename: string,
    sizeBytes: number,
    statusMessage: string,
    isRebuild: boolean,
  ): void {
    this.isEncoding = true;
    this.setPlaybackControlsEnabled(false);
    this.btnReset.disabled = false;

    if (!isRebuild) {
      this.metaCard.style.display = 'none';
      this.btnStartPause.textContent = 'START QR STREAM';
      this.btnStartPause.classList.remove('active-stream');
      this.statFrame.textContent = '—';
      this.statQrDim.textContent = '—';
      this.updateThroughputAndEta();
      this.drawIdlePlaceholder('Encoding in background worker...');
    }

    this.statMode.textContent = 'ENCODING...';
    this.statMode.dataset.mode = 'encoding';

    if (isRebuild) {
      this.showBanner({
        variant: 'encoding',
        title: 'Re-encoding with updated settings…',
        body: `Rebuilding RaptorQ fountain matrix for "${filename}" (${formatBytes(sizeBytes)}) at ${this.getChunkSize()} B / frame (ECC ${this.getEccLevel()}).`,
        primaryLabel: 'CANCEL ENCODING',
        onPrimary: () => this.cancelEncoding(),
      });
    } else {
      this.showBanner({
        variant: 'encoding',
        title: `Encoding in background worker (${formatBytes(sizeBytes)})`,
        body: `Packaging "${filename}", compressing with LZ4, and initializing RaptorQ fountain codes without blocking the UI.`,
        primaryLabel: 'CANCEL ENCODING',
        onPrimary: () => this.cancelEncoding(),
      });
    }

    this.statusText.textContent = statusMessage;
  }

  cancelEncoding(): void {
    if (!this.isEncoding) return;
    this.generation += 1;
    this.respawnWorker();
    this.hideBanner();
    this.clearLoadedState();
    this.statusText.textContent = 'Encoding cancelled. Select a file to begin.';
  }

  private handleWorkerMessage(msg: EncodeWorkerResponse): void {
    if (msg.generation !== this.generation) {
      // Stale response from an earlier load, chunk/ECC change, cancel, or reset.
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
      this.isEncoding = false;
      this.metadata = msg.metadata;
      this.encoderReady = true;
      this.state = transitionLoad(this.metadata.totalSourcePackets);
      this.lastFrameIsRepair = null;
      this.lastCanvasPhase = null;
      this.clearLookaheadBuffer();

      const frame0 = fromTransferableFrame(msg.initialFrame);
      this.nextPrefetchIndex = 1;

      this.hideBanner();
      this.renderMetadata(this.metadata);

      try {
        // Render frame 0 immediately so the user can align the receiver camera.
        this.renderFrame(frame0);
        this.syncView('polite');
        this.updateCanvasA11y(
          'ready',
          `Showing frame #1 of ${this.metadata.totalSourcePackets} source blocks.`,
        );
      } catch (err) {
        this.handleRenderFailure(err instanceof Error ? err.message : String(err));
      }

      const resolveInit = this.pendingInitResolver;
      this.pendingInitResolver = null;
      resolveInit?.(true);
      return;
    }

    if (msg.type === 'batch-result') {
      this.batchInFlight = false;
      for (const wireFrame of msg.frames) {
        const frame = fromTransferableFrame(wireFrame);
        if (frame.packetIndex <= this.state.currentIndex) continue;
        if (!this.enqueueFrame(frame)) break;
      }
      if (this.state.phase === 'playing') {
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
        try {
          this.renderFrame(frame);
        } catch (err) {
          this.handleRenderFailure(err instanceof Error ? err.message : String(err));
          pending?.resolve(null);
          return;
        }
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
        this.handleRenderFailure(msg.message);
      } else {
        this.handleEncoderFailure(msg.message);
      }
    }
  }

  private handleEncoderFailure(message: string): void {
    this.generation += 1;
    this.clearLoadedState();
    const cleanMsg = /[.!?]$/.test(message.trim()) ? message.trim() : `${message.trim()}.`;
    this.showBanner({
      variant: 'error',
      title: 'Encoder error — file could not be prepared',
      body: `${cleanMsg} Choose another file or adjust payload density to retry.`,
      primaryLabel: 'CHOOSE ANOTHER FILE',
      onPrimary: () => this.openFilePicker(),
    });
    this.statMode.textContent = 'ERROR';
    this.statMode.dataset.mode = 'error';
    this.statusText.textContent = `Encoder error: ${message}`;
  }

  private handleRenderFailure(message: string): void {
    this.pause();
    const cleanMsg = /[.!?]$/.test(message.trim()) ? message.trim() : `${message.trim()}.`;
    this.showBanner({
      variant: 'error',
      title: 'Stream paused due to rendering error',
      body: `${cleanMsg} You can resume playback, reset the transmitter, or choose another file.`,
      primaryLabel: 'CHOOSE ANOTHER FILE',
      onPrimary: () => this.openFilePicker(),
      secondaryLabel: 'RESET TRANSMITTER',
      onSecondary: () => this.reset(),
    });
    this.statusText.textContent = `Render error: ${message}`;
  }

  private clearLoadedState(): void {
    this.resumeAfterInit = false;
    this.stopTimer();
    this.wakeLockManager.release();
    this.encoderReady = false;
    this.isEncoding = false;
    this.settlePendingRequests(false);
    this.state = transitionReset();
    this.clearLookaheadBuffer();
    this.currentFile = null;
    this.selectedFiles = [];
    this.metadata = null;
    this.lastFrame = null;
    this.pendingInput = null;
    this.lastFrameIsRepair = null;
    this.lastCanvasPhase = null;
    this.fileInput.value = '';
    if (this.fileListContainer) {
      this.fileListContainer.textContent = '';
    }
    if (this.fileListSection) {
      this.fileListSection.style.display = 'none';
    }

    this.metaCard.style.display = 'none';
    this.statFrame.textContent = '—';
    if (this.statEta) this.statEta.textContent = '0:00';
    if (this.focusEta) this.focusEta.textContent = '0:00';
    this.statRate.textContent = '0.0 KB/s';
    this.statQrDim.textContent = '—';
    this.syncView('silent');
    this.drawIdlePlaceholder();
  }

  private setPlaybackControlsEnabled(enabled: boolean): void {
    this.btnStartPause.disabled = !enabled;
    this.btnStepPrev.disabled = !enabled;
    this.btnStepNext.disabled = !enabled;
    this.btnReset.disabled = !enabled;
  }

  private showBanner(options: {
    variant: 'warning' | 'error' | 'encoding';
    title: string;
    body: string;
    primaryLabel: string;
    onPrimary: () => void;
    secondaryLabel?: string;
    onSecondary?: () => void;
  }): void {
    if (
      !this.guardrailBanner ||
      !this.bannerIcon ||
      !this.bannerTitle ||
      !this.bannerBody ||
      !this.bannerActions ||
      !this.bannerPrimaryBtn ||
      !this.bannerSecondaryBtn
    ) {
      return;
    }

    this.guardrailBanner.dataset.variant = options.variant;
    this.guardrailBanner.setAttribute(
      'role',
      options.variant === 'error' ? 'alert' : 'status',
    );
    this.guardrailBanner.hidden = false;

    if (options.variant === 'warning') {
      this.bannerIcon.innerHTML = WARNING_ICON_SVG;
    } else if (options.variant === 'error') {
      this.bannerIcon.innerHTML = ERROR_ICON_SVG;
    } else {
      this.bannerIcon.innerHTML = ENCODING_SPINNER_HTML;
    }

    this.bannerTitle.textContent = options.title;
    this.bannerBody.textContent = options.body;

    this.bannerPrimaryBtn.textContent = options.primaryLabel;
    this.bannerPrimaryBtn.className =
      options.variant === 'encoding' ? 'btn-secondary' : 'btn-primary';
    this.bannerPrimaryAction = options.onPrimary;

    if (options.secondaryLabel && options.onSecondary) {
      this.bannerSecondaryBtn.hidden = false;
      this.bannerSecondaryBtn.textContent = options.secondaryLabel;
      this.bannerSecondaryAction = options.onSecondary;
      this.bannerActions.classList.remove('single-action');
    } else {
      this.bannerSecondaryBtn.hidden = true;
      this.bannerSecondaryAction = null;
      this.bannerActions.classList.add('single-action');
    }
  }

  private hideBanner(): void {
    if (this.guardrailBanner) {
      this.guardrailBanner.hidden = true;
    }
    this.bannerPrimaryAction = null;
    this.bannerSecondaryAction = null;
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
    this.nextPrefetchIndex = this.state.currentIndex + 1;
    this.batchInFlight = false;
  }

  private maybeRefillBuffer(): void {
    if (!this.encoderReady || this.state.phase !== 'playing' || this.batchInFlight) {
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
    this.renderSelectedFileList();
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
    if (this.metadata) {
      const kbps = (this.metadata.symbolSize * this.targetFps) / 1024;
      this.statRate.textContent = `${kbps.toFixed(1)} KB/s`;

      const etaStr = formatDuration(this.metadata.totalSourcePackets / this.targetFps);
      if (this.statEta) this.statEta.textContent = etaStr;
      if (this.focusEta) this.focusEta.textContent = etaStr;
      return;
    }
    if (this.pendingInput) {
      const chunkSize = this.getChunkSize();
      const kbps = (chunkSize * this.targetFps) / 1024;
      this.statRate.textContent = `${kbps.toFixed(1)} KB/s`;

      const pendingSize =
        this.pendingInput.kind === 'files'
          ? this.pendingInput.totalSize
          : this.pendingInput.bytes.byteLength;
      const etaStr = formatDuration(estimateTransferSeconds(pendingSize, this.targetFps, chunkSize));
      if (this.statEta) this.statEta.textContent = etaStr;
      if (this.focusEta) this.focusEta.textContent = etaStr;
      return;
    }
    this.statRate.textContent = '0.0 KB/s';
    if (this.statEta) this.statEta.textContent = '0:00';
    if (this.focusEta) this.focusEta.textContent = '0:00';
  }

  start(): void {
    if (!this.encoderReady || this.isEncoding) return;
    const next = transitionStart(this.state);
    if (next === this.state) return;
    this.hideBanner();
    this.resumeAfterInit = false;
    this.state = next;
    this.syncView('polite');
    this.updateCanvasA11y('streaming');
    void this.wakeLockManager.acquire();

    // Align lookahead buffer with the next frame to display before starting ticks.
    const targetNextIndex = this.state.currentIndex + 1;
    while (this.lookaheadSize > 0) {
      const head = this.peekFrame();
      if (head && head.packetIndex < targetNextIndex) {
        this.dequeueFrame();
      } else {
        break;
      }
    }
    const head = this.peekFrame();
    if (!head) {
      this.nextPrefetchIndex = targetNextIndex;
    } else if (head.packetIndex !== targetNextIndex) {
      this.clearLookaheadBuffer();
      this.nextPrefetchIndex = targetNextIndex;
    }

    this.maybeRefillBuffer();
    this.restartTimer();
  }

  pause(): void {
    this.resumeAfterInit = false;
    const next = transitionPause(this.state);
    if (next === this.state) return;
    this.stopTimer();
    this.wakeLockManager.release();
    this.state = next;
    this.syncView('polite');
    this.updateCanvasA11y('paused');
  }

  private step(delta: -1 | 1): void {
    if (!this.encoderReady || this.isEncoding) return;
    const next = transitionStep(this.state, delta);
    if (next === this.state) return;
    this.resumeAfterInit = false;
    this.stopTimer();
    this.wakeLockManager.release();
    this.state = next;
    this.lastFrameIsRepair = null;
    this.syncView('polite');
    this.updateCanvasA11y('paused');
    void this.renderFrameAt(this.state.currentIndex).catch((err) => {
      this.handleRenderFailure(err instanceof Error ? err.message : String(err));
    });
  }

  reset(): void {
    const generation = ++this.generation;
    if (this.isEncoding) {
      this.respawnWorker();
    } else {
      this.postToWorker({
        type: 'dispose',
        generation,
      });
    }
    this.hideBanner();
    this.clearLoadedState();
    this.syncView('polite');
  }

  private stopTimer(): void {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
  }

  private restartTimer(): void {
    this.stopTimer();
    const intervalMs = Math.max(16, Math.round(1000 / this.targetFps));
    this.timerId = window.setInterval(() => {
      if (this.state.phase !== 'playing' || !this.encoderReady || !this.metadata) return;

      const nextState = transitionTick(this.state);
      if (nextState === this.state) return;
      const targetIndex = nextState.currentIndex;

      while (this.lookaheadSize > 0) {
        const head = this.peekFrame();
        if (head && head.packetIndex < targetIndex) {
          this.dequeueFrame();
        } else {
          break;
        }
      }

      const next = this.peekFrame();
      if (!next || next.packetIndex !== targetIndex) {
        // Buffer empty or misaligned: skip advancing currentIndex without blocking UI thread.
        if (next && next.packetIndex > targetIndex) {
          this.clearLookaheadBuffer();
          this.nextPrefetchIndex = targetIndex;
        }
        this.maybeRefillBuffer();
        return;
      }

      const frame = this.dequeueFrame()!;
      this.state = nextState;
      try {
        this.renderFrame(frame);
      } catch (err) {
        this.handleRenderFailure(err instanceof Error ? err.message : String(err));
        return;
      }
      this.syncView();
      this.maybeRefillBuffer();
    }, intervalMs);
  }

  private syncView(announce: 'polite' | 'assertive' | 'silent' = 'silent'): void {
    const vm = getTransmitterViewModel(
      this.state,
      this.targetFps,
      this.lastFrameIsRepair ?? undefined,
    );

    const startPauseLabel =
      this.state.phase === 'playing'
        ? appI18n.t('btnPauseFreeze')
        : this.state.phase === 'paused'
          ? appI18n.t('btnResumeStream')
          : appI18n.t('btnStartStream');

    this.btnStartPause.disabled = vm.startPauseDisabled;
    this.btnStartPause.textContent = startPauseLabel;
    this.btnStartPause.classList.toggle('active-stream', vm.activeStream);
    if (this.focusStartPauseBtn) {
      this.focusStartPauseBtn.disabled = vm.startPauseDisabled;
      this.focusStartPauseBtn.textContent = startPauseLabel;
    }
    this.btnStepPrev.disabled = vm.stepPrevDisabled;
    this.btnStepNext.disabled = vm.stepNextDisabled;
    this.btnReset.disabled = vm.resetDisabled;

    this.statMode.textContent = vm.modeLabel;
    if (vm.modeDataset === null) {
      delete this.statMode.dataset.mode;
    } else {
      this.statMode.dataset.mode = vm.modeDataset;
    }

    this.updateEncodingLockState();
    this.syncFocusStatusBadge();

    let statusText: string;
    if (this.state.phase === 'idle') {
      statusText = appI18n.t('statusIdle');
    } else if (this.state.phase === 'playing') {
      statusText = appI18n.t('statusStreaming', { fps: this.targetFps });
    } else if (this.state.phase === 'paused') {
      statusText = appI18n.t('statusPaused', { index: this.state.currentIndex + 1 });
    } else {
      statusText = appI18n.t('statusReady', { k: this.state.totalSourcePackets });
    }

    this.setStatus(statusText, announce, 'tx-status');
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
    this.lastFrameIsRepair = frame.isRepair;
    this.statFrame.textContent = formatFrameLabel(frame.packetIndex, k, frame.isRepair);
    const phase = frame.isRepair ? 'repair' : 'systematic';
    this.statMode.textContent = frame.isRepair ? 'RAPTORQ REPAIR' : 'SYSTEMATIC';
    this.statMode.dataset.mode = phase;
    this.statQrDim.textContent = `${frame.width}×${frame.width} (${frame.wireBytes} B)`;
    this.syncFocusStatusBadge();
    // Update canvas description only on phase transition (never every 60 FPS frame)
    if (this.state.phase === 'playing' && phase !== this.lastCanvasPhase) {
      this.lastCanvasPhase = phase;
      const phaseDetail = frame.isRepair
        ? 'Emitting RaptorQ repair packets.'
        : `Emitting systematic source blocks (${k} total).`;
      this.updateCanvasA11y('streaming', phaseDetail);
    } else if (this.state.phase !== 'playing') {
      this.lastCanvasPhase = phase;
      const phaseLabel = frame.isRepair
        ? 'RaptorQ repair frame'
        : `source block #${frame.packetIndex + 1} of ${k}`;
      this.updateCanvasA11y('paused', `Displaying ${phaseLabel}.`);
    }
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
    const w = frame.width;
    const totalModules = w + quietZone * 2;
    const targetPx = this.getTargetCanvasSize();
    const scale = Math.max(2, Math.floor(targetPx / totalModules));
    const canvasDim = totalModules * scale;

    if (this.canvas.width !== canvasDim || this.canvas.height !== canvasDim) {
      this.canvas.width = canvasDim;
      this.canvas.height = canvasDim;
      this.qrImageData = null;
      this.qrImageDataU32 = null;
    }

    const modules = frame.modules;

    if (
      typeof this.ctx.createImageData === 'function' &&
      typeof this.ctx.putImageData === 'function'
    ) {
      if (!this.qrImageData || !this.qrImageDataU32 || this.qrImageData.width !== canvasDim) {
        this.qrImageData = this.ctx.createImageData(canvasDim, canvasDim);
        this.qrImageDataU32 = new Uint32Array(this.qrImageData.data.buffer);
      }

      const pixels = this.qrImageDataU32;
      pixels.fill(WHITE_PIXEL_U32);

      for (let y = 0; y < w; y++) {
        const rowOffset = y * w;
        const pyStart = (y + quietZone) * scale;
        for (let x = 0; x < w; x++) {
          if (modules[rowOffset + x] === 1) {
            const pxStart = (x + quietZone) * scale;
            for (let dy = 0; dy < scale; dy++) {
              const dstRow = (pyStart + dy) * canvasDim + pxStart;
              pixels.fill(BLACK_PIXEL_U32, dstRow, dstRow + scale);
            }
          }
        }
      }

      this.ctx.putImageData(this.qrImageData, 0, 0);
      return;
    }

    // Fallback for headless test environments without ImageData support
    this.ctx.imageSmoothingEnabled = false;
    this.ctx.fillStyle = '#FFFFFF';
    this.ctx.fillRect(0, 0, canvasDim, canvasDim);
    this.ctx.fillStyle = '#000000';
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

  private drawIdlePlaceholder(
    subtitle = appI18n.t('placeholderSubtitle'),
  ): void {
    const dim = this.getTargetCanvasSize();
    this.canvas.width = dim;
    this.canvas.height = dim;
    this.qrImageData = null;
    this.qrImageDataU32 = null;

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
    this.ctx.fillText(appI18n.t('placeholderTitle'), dim / 2, dim / 2 - 14);
    this.ctx.fillStyle = '#57606a';
    this.ctx.font = '13px ui-monospace, SFMono-Regular, Menlo, monospace';
    if (typeof this.ctx.measureText !== 'function') {
      this.ctx.fillText(subtitle, dim / 2, dim / 2 + 12);
      this.updateCanvasA11y('idle');
      return;
    }

    const maxTextWidth = dim - 80;
    const words = subtitle.split(' ');
    const lines: string[] = [];
    let currentLine = '';
    for (const word of words) {
      const candidate = currentLine ? `${currentLine} ${word}` : word;
      if (this.ctx.measureText(candidate).width > maxTextWidth && currentLine) {
        lines.push(currentLine);
        currentLine = word;
      } else {
        currentLine = candidate;
      }
    }
    if (currentLine) lines.push(currentLine);

    lines.forEach((line, idx) => {
      this.ctx.fillText(line, dim / 2, dim / 2 + 12 + idx * 18);
    });
    this.updateCanvasA11y('idle');
  }

  getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  getMetadata(): TxMetadata | null {
    return this.metadata;
  }

  getCurrentIndex(): number {
    return this.state.currentIndex;
  }

  getTargetFps(): number {
    return this.targetFps;
  }

  destroy(): void {
    if (typeof window.removeEventListener === 'function') {
      window.removeEventListener('airgap:langchange', this.handleLangChange);
    }
    this.reset();
    this.wakeLockManager.dispose();
    try {
      this.worker.terminate();
    } catch {
      // Ignore already terminated worker
    }
  }
}
