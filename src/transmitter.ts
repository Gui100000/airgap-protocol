import { announceAssertive, announcePolite, updateCanvasDescription } from './a11y.ts';
import {
  compressImageFile,
  createZipBundle as createSplitZipBundle,
  splitFileIntoParts,
  type OptimizedImageResult,
  type SplitPart,
  type SplitResult,
} from './file-recovery.ts';
import { appI18n, appI18n as i18n } from './i18n.ts';
import { logger } from './logger.ts';
import { showToast } from './toast.ts';
import {
  createInitialTransmitterState,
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

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function isEditableElement(el: EventTarget | null): boolean {
  if (!el || typeof el !== 'object') return false;
  const candidate = el as { isContentEditable?: boolean; tagName?: string };
  if (candidate.isContentEditable) return true;
  const tag = candidate.tagName?.toUpperCase();
  return tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT';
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

  // Touch & Inline Text / Secret Input controls
  private btnPasteClipboard: HTMLButtonElement | null;
  private btnToggleTextInput: HTMLButtonElement | null;
  private textDrawer: HTMLElement | null;
  private textInput: HTMLTextAreaElement | null;
  private maskSecretToggle: HTMLInputElement | null;
  private textByteCount: HTMLElement | null;
  private btnLoadText: HTMLButtonElement | null;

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

  // Profile & Advanced Settings
  private profileButtons: HTMLButtonElement[];
  private profileSummary: HTMLElement | null;
  private advancedToggle: HTMLButtonElement | null;
  private advancedPanel: HTMLElement | null;
  private fpsSlider: HTMLInputElement;
  private fpsValue: HTMLElement;
  private fpsWarning: HTMLElement | null;
  private chunkSelect: HTMLSelectElement;
  private eccSelect: HTMLSelectElement;
  private stopAt100Toggle: HTMLInputElement | null;
  private settingsLockedHint: HTMLElement | null;

  // Progressive Playback Controls
  private btnStartPause: HTMLButtonElement;
  private secondaryControls: HTMLElement | null;
  private btnStop: HTMLButtonElement | null;
  private btnReset: HTMLButtonElement;
  private stepControls: HTMLElement | null;
  private btnStepPrev: HTMLButtonElement;
  private btnStepNext: HTMLButtonElement;
  private btnMaximizeQr: HTMLButtonElement | null;

  // Status & 4-card Telemetry
  private statusText: HTMLElement;
  private statFrame: HTMLElement;
  private statProgress: HTMLElement | null;
  private statEta: HTMLElement | null;
  private statRate: HTMLElement;

  // Inline Oversized File Recovery
  private recoveryBanner: HTMLElement | null;
  private recoveryTitle: HTMLElement | null;
  private recoveryDesc: HTMLElement | null;
  private btnSplitFile: HTMLButtonElement | null;
  private btnCompressImage: HTMLButtonElement | null;
  private recoveryStatus: HTMLElement | null;
  private recoveryResults: HTMLElement | null;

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
  private oversizedFile: File | null = null;
  private oversizedSeverity: 'warning' | 'error' | null = null;
  private lastSplitResult: SplitResult | null = null;
  private lastCompressedResult: OptimizedImageResult | null = null;
  private lastZipUrl: string | null = null;

  private metadata: TxMetadata | null = null;
  private pendingInput: PendingInput | null = null;
  private lastFrame: QrFrame | null = null;

  private state: TransmitterState = createInitialTransmitterState();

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
  private activeProfile: TransferProfileId | 'custom' = 'balanced';
  private isFocusOpen = false;
  private targetFps = 15;
  private autoStopAt100 = true;
  private highFpsWarned = false;
  private lastCanvasPhase: string | null = null;
  private timerId: number | null = null;
  private resizeRafId: number | null = null;
  private wakeLockManager = new WakeLockManager();
  private textEncoder = new TextEncoder();
  private pausedAt100 = false;
  private handleLangChange = () => {
    this.refreshLocalizedText();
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

    this.btnPasteClipboard = document.getElementById('txBtnPasteClipboard') as HTMLButtonElement | null;
    this.btnToggleTextInput = document.getElementById('txBtnToggleTextInput') as HTMLButtonElement | null;
    this.textDrawer = document.getElementById('txTextDrawer');
    this.textInput = document.getElementById('txTextInput') as HTMLTextAreaElement | null;
    this.maskSecretToggle = document.getElementById('txMaskSecretToggle') as HTMLInputElement | null;
    this.textByteCount = document.getElementById('txTextByteCount');
    this.btnLoadText = document.getElementById('txBtnLoadText') as HTMLButtonElement | null;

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

    this.profileButtons =
      typeof document.querySelectorAll === 'function'
        ? Array.from(document.querySelectorAll<HTMLButtonElement>('.profile-btn[data-profile]'))
        : [];
    this.profileSummary = document.getElementById('txProfileSummary');
    this.advancedToggle = document.getElementById('txAdvancedToggle') as HTMLButtonElement | null;
    this.advancedPanel = document.getElementById('txAdvancedPanel');
    this.fpsSlider = document.getElementById('txFpsSlider') as HTMLInputElement;
    this.fpsValue = document.getElementById('txFpsValue') as HTMLElement;
    this.fpsWarning = document.getElementById('txFpsWarning');
    this.chunkSelect = document.getElementById('txChunkSelect') as HTMLSelectElement;
    this.eccSelect = document.getElementById('txEccSelect') as HTMLSelectElement;
    this.stopAt100Toggle = document.getElementById('txStopAt100Toggle') as HTMLInputElement | null;
    this.settingsLockedHint = document.getElementById('txSettingsLockedHint');

    this.btnStartPause = document.getElementById('txBtnStartPause') as HTMLButtonElement;
    this.secondaryControls = document.getElementById('txSecondaryControls');
    this.btnStop = document.getElementById('txBtnStop') as HTMLButtonElement | null;
    this.btnReset = document.getElementById('txBtnReset') as HTMLButtonElement;
    this.stepControls = document.getElementById('txStepControls');
    this.btnStepPrev = document.getElementById('txBtnStepPrev') as HTMLButtonElement;
    this.btnStepNext = document.getElementById('txBtnStepNext') as HTMLButtonElement;
    this.btnMaximizeQr = document.getElementById('txBtnMaximizeQr') as HTMLButtonElement | null;

    this.statusText = document.getElementById('txStatusText') as HTMLElement;
    this.statFrame = document.getElementById('txStatFrame') as HTMLElement;
    this.statProgress = document.getElementById('txStatProgress');
    this.statEta = document.getElementById('txStatEta');
    this.statRate = document.getElementById('txStatRate') as HTMLElement;

    this.recoveryBanner = document.getElementById('txRecoveryBanner');
    this.recoveryTitle = document.getElementById('txRecoveryTitle');
    this.recoveryDesc = document.getElementById('txRecoveryDesc');
    this.btnSplitFile = document.getElementById('txBtnSplitFile') as HTMLButtonElement | null;
    this.btnCompressImage = document.getElementById('txBtnCompressImage') as HTMLButtonElement | null;
    this.recoveryStatus = document.getElementById('txRecoveryStatus');
    this.recoveryResults = document.getElementById('txRecoveryResults');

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

    this.spawnWorker();
    this.applyProfile('balanced', false);
    this.syncFpsDisplays();
    this.updateFpsWarning();
    this.bindEvents();
    this.updateUiState();
    this.updateTextControlsState();
    this.drawIdlePlaceholder();

    window.addEventListener('airgap:langchange', this.handleLangChange);
  }

  private isLocked(): boolean {
    return this.state.phase === 'playing' || this.state.phase === 'paused';
  }

  private setTextDrawerOpen(open: boolean): void {
    if (!this.textDrawer || !this.btnToggleTextInput) return;
    this.textDrawer.classList.toggle('open', open);
    this.textDrawer.hidden = !open;
    this.btnToggleTextInput.classList.toggle('active', open);
    this.btnToggleTextInput.setAttribute('aria-expanded', String(open));
  }

  private updateTextByteCounter(): void {
    if (!this.textByteCount || !this.textInput) return;
    const byteLen = this.textEncoder.encode(this.textInput.value).length;
    this.textByteCount.textContent = `${byteLen} ${i18n.t('bytesUnit')}`;
    this.updateTextControlsState();
  }

  private updateTextControlsState(): void {
    const locked = this.isLocked();
    if (this.btnPasteClipboard) {
      this.btnPasteClipboard.disabled = locked;
    }
    if (this.btnLoadText) {
      const hasText = Boolean(this.textInput && this.textInput.value.length > 0);
      this.btnLoadText.disabled = locked || !hasText;
    }
  }

  private async handlePasteClipboardClick(): Promise<void> {
    if (this.isLocked()) {
      this.statusText.textContent = i18n.t('txLockedNotice');
      return;
    }

    if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
      this.fallbackToInlineTextInput();
      return;
    }

    try {
      const text = await navigator.clipboard.readText();
      if (!text || text.length === 0) {
        this.statusText.textContent = i18n.t('clipboardEmptyNotice');
        return;
      }
      const bytes = this.textEncoder.encode(text);
      const suffix = String(Date.now()).slice(-4);
      const file = new File([bytes], `clipboard_${suffix}.txt`, {
        type: 'text/plain;charset=utf-8',
      });
      await this.loadFile(file);
      if (this.encoderReady) {
        this.statusText.textContent = i18n.t('clipboardLoadedNotice', { bytes: bytes.length });
        logger.info('TX', `Loaded clipboard payload (${bytes.length} bytes).`);
      }
    } catch {
      this.fallbackToInlineTextInput();
    }
  }

  private fallbackToInlineTextInput(): void {
    this.setTextDrawerOpen(true);
    this.textInput?.focus();
    this.statusText.textContent = i18n.t('clipboardDeniedFallback');
    logger.warn('TX', 'Clipboard read permission unavailable; focused inline text input.');
  }

  private async handleLoadInlineText(): Promise<void> {
    if (this.isLocked()) {
      this.statusText.textContent = i18n.t('txLockedNotice');
      return;
    }
    if (!this.textInput) return;
    const text = this.textInput.value;
    if (!text || text.length === 0) {
      this.statusText.textContent = i18n.t('textEmptyNotice');
      return;
    }

    const bytes = this.textEncoder.encode(text);
    const suffix = String(Date.now()).slice(-4);
    const file = new File([bytes], `text_payload_${suffix}.txt`, {
      type: 'text/plain;charset=utf-8',
    });
    await this.loadFile(file);
    if (this.encoderReady) {
      this.statusText.textContent = i18n.t('textLoadedNotice', { bytes: bytes.length });
      logger.info('TX', `Loaded inline text payload (${bytes.length} bytes).`);
    }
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

    // Touch-friendly Paste Clipboard button
    this.btnPasteClipboard?.addEventListener('click', () => {
      void this.handlePasteClipboardClick();
    });

    // Collapsible Text / Secret Input drawer toggle
    this.btnToggleTextInput?.addEventListener('click', () => {
      const isOpen = Boolean(this.textDrawer && !this.textDrawer.hidden);
      this.setTextDrawerOpen(!isOpen);
      if (!isOpen) {
        this.textInput?.focus();
      }
    });

    // Live UTF-8 byte counter
    this.textInput?.addEventListener('input', () => {
      this.updateTextByteCounter();
    });

    // Optional mask toggle for sensitive text / seed phrases
    this.maskSecretToggle?.addEventListener('change', () => {
      if (!this.textInput || !this.maskSecretToggle) return;
      this.textInput.classList.toggle('masked', this.maskSecretToggle.checked);
    });

    // Load Text to TX button
    this.btnLoadText?.addEventListener('click', () => {
      void this.handleLoadInlineText();
    });

    // Support Ctrl+V / Cmd+V clipboard paste when TX tab is active,
    // ignoring paste events when focus is inside the inline text input or any editable control.
    window.addEventListener('paste', (e) => {
      const txPanel = document.getElementById('panel-tx');
      if (!txPanel || !txPanel.classList.contains('active')) return;
      if (isEditableElement(e.target) || isEditableElement(document.activeElement)) return;
      if (this.state.phase === 'playing') {
        this.setStatus(
          'Stream is active — pause the QR stream before pasting new content.',
          'polite',
          'tx-status',
        );
        return;
      }
      if (this.isLocked()) {
        this.statusText.textContent = i18n.t('txLockedNotice');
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
        const bytes = this.textEncoder.encode(text);
        this.hideRecoveryBanner();
        this.loadBytes(bytes, 'clipboard.txt', 'text/plain;charset=utf-8')
          .then(() => {
            if (this.encoderReady) {
              this.statusText.textContent = i18n.t('clipboardLoadedNotice', {
                bytes: bytes.length,
              });
              logger.info('TX', `Loaded pasted clipboard payload (${bytes.length} bytes).`);
            }
          })
          .catch((err) => {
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
    if (this.advancedToggle && this.advancedPanel) {
      this.advancedToggle.addEventListener('click', () => {
        if (!this.advancedToggle || !this.advancedPanel) return;
        const isExpanded = this.advancedToggle.getAttribute('aria-expanded') === 'true';
        const next = !isExpanded;
        this.advancedToggle.setAttribute('aria-expanded', String(next));
        this.advancedPanel.hidden = !next;
      });
    }

    // Granular FPS controls (main panel + Focus Mode live slider)
    const handleFpsChange = (rawValue: string) => {
      const parsed = Math.max(1, Math.min(30, Number(rawValue) || 15));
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
      this.syncProfileSelectionFromControls();
      if (this.state.phase === 'playing') {
        this.restartTimer();
        this.setStatus(
          appI18n.t('txStatusStreaming', { fps: this.targetFps }),
          'silent',
          'tx-status',
        );
      }
    };

    this.fpsSlider.addEventListener('input', () => {
      if (this.isSettingsLocked()) return;
      handleFpsChange(this.fpsSlider.value);
    });

    this.focusFpsSlider?.addEventListener('input', () => {
      if (this.focusFpsSlider) {
        handleFpsChange(this.focusFpsSlider.value);
      }
    });

    const onEncoderParamChanged = () => {
      if (this.isSettingsLocked()) return;
      this.syncProfileSelectionFromControls();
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
    this.chunkSelect.addEventListener('change', onEncoderParamChanged);
    this.eccSelect.addEventListener('change', onEncoderParamChanged);

    if (this.stopAt100Toggle) {
      this.stopAt100Toggle.addEventListener('change', () => {
        if (this.isSettingsLocked() || !this.stopAt100Toggle) return;
        this.autoStopAt100 = this.stopAt100Toggle.checked;
        this.syncProfileSelectionFromControls();
      });
    }

    // Playback controls
    const togglePlayPause = () => {
      if (this.state.phase === 'playing') {
        this.pause();
      } else if (this.state.phase === 'ready' || this.state.phase === 'paused') {
        this.start();
      }
    };

    this.btnStartPause.addEventListener('click', togglePlayPause);
    this.focusStartPauseBtn?.addEventListener('click', togglePlayPause);

    if (this.btnStop) {
      this.btnStop.addEventListener('click', () => {
        this.stop();
      });
    }

    this.btnReset.addEventListener('click', () => {
      this.reset();
    });

    this.btnStepPrev.addEventListener('click', () => {
      this.step(-1);
    });

    this.btnStepNext.addEventListener('click', () => {
      this.step(1);
    });

    // Inline recovery buttons
    if (this.btnSplitFile) {
      this.btnSplitFile.addEventListener('click', () => {
        void this.handleInlineSplit();
      });
    }

    if (this.btnCompressImage) {
      this.btnCompressImage.addEventListener('click', () => {
        void this.handleInlineCompress();
      });
    }

    // Optical QR Focus Mode modal controls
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

  private isSettingsLocked(): boolean {
    return this.state.phase === 'playing' || this.state.phase === 'paused';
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
    if (this.stopAt100Toggle) {
      this.stopAt100Toggle.checked = cfg.autoStopAt100;
    }

    this.updateProfileButtonsUI();
    this.updateProfileSummary();
    this.updateFpsWarning();
    this.updateThroughputAndEta();

    if (rebuildIfLoaded && this.currentFile && !this.isSettingsLocked()) {
      void this.initializeEncoder();
    }
  }

  private syncProfileSelectionFromControls(): void {
    const fps = Number(this.fpsSlider.value) || 15;
    const chunkSize = Number(this.chunkSelect.value) || 650;
    const ecc = (this.eccSelect.value || 'L') as EccLevel;
    const autoStopAt100 = this.stopAt100Toggle ? this.stopAt100Toggle.checked : this.autoStopAt100;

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
    if (!this.profileSummary) return;
    if (this.activeProfile === 'fast') {
      this.profileSummary.textContent = appI18n.t('profileSummaryFast');
      return;
    }
    if (this.activeProfile === 'balanced') {
      this.profileSummary.textContent = appI18n.t('profileSummaryBalanced');
      return;
    }
    if (this.activeProfile === 'reliable') {
      this.profileSummary.textContent = appI18n.t('profileSummaryReliable');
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

    this.profileSummary.textContent = appI18n.t('profileSummaryCustom', {
      fps: this.targetFps,
      density: appI18n.t(densityKey),
      mode: appI18n.t(modeKey),
    });
  }

  private syncFpsDisplays(): void {
    const valStr = String(this.targetFps);
    const label = `${this.targetFps} FPS`;
    this.fpsSlider.value = valStr;
    if (this.focusFpsSlider) this.focusFpsSlider.value = valStr;
    this.fpsValue.textContent = label;
    if (this.focusFpsValue) this.focusFpsValue.textContent = label;
  }

  private syncFocusStatusBadge(): void {
    if (!this.focusStatusPill || !this.focusStatusText) return;
    let state: 'streaming' | 'paused' | 'ready' | 'idle' = 'idle';
    let prefix = i18n.t('badgeIdle');

    if (this.state.phase === 'playing') {
      state = 'streaming';
      prefix = i18n.t('badgeStreaming');
    } else if (this.state.phase === 'paused' && this.encoderReady) {
      state = 'paused';
      prefix = i18n.t('badgePaused');
    } else if (this.encoderReady) {
      state = 'ready';
      prefix = i18n.t('badgeReady');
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
    this.updateUiState();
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

    this.hideRecoveryBanner();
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
        'Idle placeholder displayed. Select or drop a file to prepare your offline QR transfer.';
      fallbackText =
        'AirGap optical transmitter QR code viewport. Select a file to generate an animated QR stream.';
    } else if (state === 'ready') {
      description = `Ready to transmit ${filename ?? 'file'}. ${detail ?? 'Showing initial QR frame for camera alignment.'}`;
      fallbackText = `QR code ready for ${filename ?? 'selected file'}.`;
    } else if (state === 'streaming') {
      description = `Actively streaming QR frames for ${filename ?? 'file'} at ${this.targetFps} FPS.${detail ? ` ${detail}` : ''}`;
      fallbackText = `Streaming QR frames for ${filename ?? 'selected file'}.`;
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
    this.stopTimer();
    this.wakeLockManager.release();
    this.currentFile = { bytes, name, mime };
    this.hideRecoveryBanner();
    this.updateTextControlsState();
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
    this.state = transitionReset();
    this.updateUiState();

    const generation = ++this.generation;
    const chunkSize = this.getChunkSize();
    const eccLevel = this.getEccLevel();

    this.beginEncodingUi(
      this.currentFile.name,
      this.currentFile.bytes.byteLength,
      isRebuild
        ? 'Re-encoding in background worker...'
        : appI18n.t('txStatusPreparing'),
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
      this.btnStartPause.textContent = appI18n.t('btnStartTransfer');
      this.btnStartPause.classList.remove('active-stream');
      this.statFrame.textContent = appI18n.t('statFrameReady');
      if (this.statProgress) this.statProgress.textContent = '0%';
      this.updateThroughputAndEta();
      this.drawIdlePlaceholder('Encoding in background worker...');
    }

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
      this.pausedAt100 = false;
      this.lastCanvasPhase = null;
      this.clearLookaheadBuffer();

      const frame0 = fromTransferableFrame(msg.initialFrame);
      this.nextPrefetchIndex = 1;

      this.hideBanner();
      this.renderMetadata(this.metadata);
      this.updateUiState();

      try {
        // Render frame 0 immediately so the user can align the receiver camera.
        this.renderFrame(frame0, true);
        this.updateCanvasA11y(
          'ready',
          `Showing frame #1 of ${this.metadata.totalSourcePackets} frames.`,
        );
        this.setStatus(
          appI18n.t('txStatusReady', {
            count: this.metadata.totalSourcePackets,
          }),
          'polite',
          'tx-status',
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
          this.renderFrame(frame, pending?.isInitialPreview ?? false);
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
    this.setStatus(appI18n.t('txStatusError', { error: message }), 'assertive', 'tx-status');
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
    this.pausedAt100 = false;
    this.lastFrame = null;
    this.pendingInput = null;
    this.lastCanvasPhase = null;
    this.fileInput.value = '';
    if (this.fileListContainer) {
      this.fileListContainer.textContent = '';
    }
    if (this.fileListSection) {
      this.fileListSection.style.display = 'none';
    }

    this.metaCard.style.display = 'none';
    this.hideRecoveryBanner();
    this.updateUiState();
    this.statFrame.textContent = appI18n.t('statFrameReady');
    if (this.statProgress) this.statProgress.textContent = '0%';
    if (this.statEta) this.statEta.textContent = '0:00';
    if (this.focusEta) this.focusEta.textContent = '0:00';
    this.statRate.textContent = '0.0 KB/s';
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
      this.metaCompressed.textContent = `${formatBytes(meta.compressedSize)} (${appI18n.t('metaCompressedTag', { pct: savedPct })})`;
    } else {
      this.metaCompressed.textContent = `${formatBytes(meta.compressedSize)} (${appI18n.t('metaUncompressedTag')})`;
    }

    this.metaPackets.textContent = appI18n.t('metaFramesCount', {
      count: meta.totalSourcePackets,
      id: meta.sessionId.toString(16).toUpperCase(),
    });
    this.metaSha.textContent = meta.sha256;
    this.updateThroughputAndEta();
  }

  private updateThroughputAndEta(): void {
    if (this.metadata) {
      const kbps = (this.metadata.symbolSize * this.targetFps) / 1024;
      this.statRate.textContent = `${kbps.toFixed(1)} KB/s`;

      const k = this.metadata.totalSourcePackets;
      const remainingFrames =
        this.state.phase === 'ready' ? k : Math.max(0, k - (this.state.currentIndex + 1));
      const etaSeconds = this.targetFps > 0 ? remainingFrames / this.targetFps : 0;
      const etaStr = formatDuration(etaSeconds);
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

  private updateUiState(): void {
    const locked = this.isSettingsLocked();
    this.profileButtons.forEach((btn) => {
      btn.disabled = locked;
    });
    this.fpsSlider.disabled = locked;
    this.chunkSelect.disabled = locked;
    this.eccSelect.disabled = locked;
    if (this.stopAt100Toggle) this.stopAt100Toggle.disabled = locked;
    if (this.settingsLockedHint) this.settingsLockedHint.hidden = !locked;
    this.updateTextControlsState();

    const syncFocusAction = (disabled: boolean, label: string) => {
      if (this.focusStartPauseBtn) {
        this.focusStartPauseBtn.disabled = disabled;
        this.focusStartPauseBtn.textContent = label;
      }
      this.syncFocusStatusBadge();
    };

    if (this.state.phase === 'idle') {
      const label = appI18n.t('btnStartTransfer');
      this.btnStartPause.disabled = true;
      this.btnStartPause.textContent = label;
      this.btnStartPause.classList.remove('active-stream');
      if (this.secondaryControls) this.secondaryControls.hidden = true;
      if (this.btnStop) this.btnStop.hidden = true;
      this.btnReset.hidden = true;
      if (this.stepControls) this.stepControls.hidden = true;
      syncFocusAction(true, label);
      return;
    }

    if (this.state.phase === 'ready') {
      const label = appI18n.t('btnStartTransfer');
      this.btnStartPause.disabled = false;
      this.btnStartPause.textContent = label;
      this.btnStartPause.classList.remove('active-stream');
      if (this.secondaryControls) {
        this.secondaryControls.hidden = false;
        this.secondaryControls.classList.add('single-visible');
      }
      if (this.btnStop) this.btnStop.hidden = true;
      this.btnReset.hidden = false;
      if (this.stepControls) this.stepControls.hidden = true;
      syncFocusAction(false, label);
      return;
    }

    if (this.state.phase === 'playing') {
      const label = appI18n.t('btnPause');
      this.btnStartPause.disabled = false;
      this.btnStartPause.textContent = label;
      this.btnStartPause.classList.add('active-stream');
      if (this.secondaryControls) {
        this.secondaryControls.hidden = false;
        this.secondaryControls.classList.add('single-visible');
      }
      if (this.btnStop) this.btnStop.hidden = false;
      this.btnReset.hidden = true;
      if (this.stepControls) this.stepControls.hidden = true;
      syncFocusAction(false, label);
      return;
    }

    // PAUSED
    const label = appI18n.t('btnResumeTransfer');
    this.btnStartPause.disabled = false;
    this.btnStartPause.textContent = label;
    this.btnStartPause.classList.remove('active-stream');
    if (this.secondaryControls) {
      this.secondaryControls.hidden = false;
      this.secondaryControls.classList.remove('single-visible');
    }
    if (this.btnStop) this.btnStop.hidden = false;
    this.btnReset.hidden = false;
    if (this.stepControls) this.stepControls.hidden = false;
    this.btnStepPrev.disabled = this.state.currentIndex === 0;
    syncFocusAction(false, label);
  }

  start(): void {
    if (!this.encoderReady || this.isEncoding) return;
    const next = transitionStart(this.state);
    if (next === this.state) return;
    this.hideBanner();
    this.resumeAfterInit = false;
    this.state = next;
    this.pausedAt100 = false;
    this.updateUiState();
    this.setStatus(
      appI18n.t('txStatusStreaming', { fps: this.targetFps }),
      'polite',
      'tx-status',
    );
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
    this.updateUiState();
    this.setStatus(
      appI18n.t('txStatusPaused', {
        frame: this.state.currentIndex + 1,
      }),
      'polite',
      'tx-status',
    );
    this.updateCanvasA11y('paused');
  }

  stop(): void {
    if (!this.encoderReady) return;
    this.resumeAfterInit = false;
    this.stopTimer();
    this.wakeLockManager.release();
    this.state = transitionLoad(this.metadata ? this.metadata.totalSourcePackets : 0);
    this.pausedAt100 = false;
    this.lastCanvasPhase = null;
    this.clearLookaheadBuffer();
    this.updateUiState();
    void this.renderFrameAt(0, true);
    if (this.metadata) {
      this.setStatus(
        appI18n.t('txStatusReady', {
          count: this.metadata.totalSourcePackets,
        }),
        'polite',
        'tx-status',
      );
      this.updateCanvasA11y('ready');
    }
  }

  private step(delta: -1 | 1): void {
    if (!this.encoderReady || this.isEncoding || this.state.phase !== 'paused') return;
    const next = transitionStep(this.state, delta);
    if (next === this.state) return;
    this.resumeAfterInit = false;
    this.stopTimer();
    this.wakeLockManager.release();
    this.state = next;
    this.pausedAt100 = false;
    this.updateUiState();
    this.updateCanvasA11y('paused');
    void this.renderFrameAt(this.state.currentIndex).catch((err) => {
      this.handleRenderFailure(err instanceof Error ? err.message : String(err));
    });
    this.statusText.textContent = appI18n.t('txStatusPaused', {
      frame: this.state.currentIndex + 1,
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
    this.setStatus(appI18n.t('txStatusIdle'), 'polite', 'tx-status');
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
        this.renderFrame(frame, false);
      } catch (err) {
        this.handleRenderFailure(err instanceof Error ? err.message : String(err));
        return;
      }

      if (this.autoStopAt100 && frame.packetIndex === this.metadata.totalSourcePackets - 1) {
        this.stopTimer();
        this.wakeLockManager.release();
        this.state = transitionPause(this.state);
        this.pausedAt100 = true;
        this.updateUiState();
        this.setStatus(appI18n.t('txStatusComplete100'), 'polite', 'tx-status');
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
    this.lastFrame = frame;
    this.drawQrMatrix(frame);

    const k = Math.max(1, this.metadata.totalSourcePackets);
    if (frame.isRepair) {
      this.statFrame.textContent = appI18n.t('statFrameRecovery', {
        num: frame.packetIndex - k + 1,
      });
    } else {
      this.statFrame.textContent = `${frame.packetIndex + 1} / ${k}`;
    }

    const progressPct = isInitialPreview
      ? 0
      : Math.min(100, Math.round(((frame.packetIndex + 1) / k) * 100));
    if (this.statProgress) this.statProgress.textContent = `${progressPct}%`;

    const remainingFrames = isInitialPreview ? k : Math.max(0, k - (frame.packetIndex + 1));
    const etaSeconds = this.targetFps > 0 ? remainingFrames / this.targetFps : 0;
    const etaStr = formatDuration(etaSeconds);
    if (this.statEta) this.statEta.textContent = etaStr;
    if (this.focusEta) this.focusEta.textContent = etaStr;

    const kbps = (this.metadata.symbolSize * this.targetFps) / 1024;
    this.statRate.textContent = `${kbps.toFixed(1)} KB/s`;

    const phase = frame.isRepair ? 'repair' : 'systematic';
    this.syncFocusStatusBadge();
    // Update canvas description only on phase transition (never every 60 FPS frame)
    if (this.state.phase === 'playing' && phase !== this.lastCanvasPhase) {
      this.lastCanvasPhase = phase;
      const phaseDetail = frame.isRepair
        ? 'Sending recovery frames.'
        : `Sending frames (${k} total).`;
      this.updateCanvasA11y('streaming', phaseDetail);
    } else if (this.state.phase === 'paused') {
      this.lastCanvasPhase = phase;
      const phaseLabel = frame.isRepair
        ? `recovery frame #${frame.packetIndex - k + 1}`
        : `frame #${frame.packetIndex + 1} of ${k}`;
      this.updateCanvasA11y('paused', `Displaying ${phaseLabel}.`);
    }
  }

  // ---- Inline Oversized File Recovery ----

  private renderRecoveryBanner(): void {
    if (
      !this.recoveryBanner ||
      !this.recoveryTitle ||
      !this.recoveryDesc ||
      !this.btnSplitFile ||
      !this.btnCompressImage ||
      !this.recoveryStatus ||
      !this.recoveryResults
    ) {
      return;
    }
    if (!this.oversizedFile || !this.oversizedSeverity) {
      this.recoveryBanner.hidden = true;
      return;
    }

    const isError = this.oversizedSeverity === 'error';
    const sizeText = formatBytes(this.oversizedFile.size);
    const isImage = this.oversizedFile.type.startsWith('image/');

    this.recoveryBanner.hidden = false;
    this.recoveryBanner.dataset.severity = this.oversizedSeverity;
    this.recoveryTitle.textContent = appI18n.t(
      isError ? 'recoveryErrTitle' : 'recoveryWarnTitle',
      { size: sizeText },
    );
    this.recoveryDesc.textContent = appI18n.t(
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
    if (this.recoveryBanner) this.recoveryBanner.hidden = true;
    if (this.recoveryStatus) this.recoveryStatus.hidden = true;
    if (this.recoveryResults) {
      this.recoveryResults.hidden = true;
      this.recoveryResults.replaceChildren();
    }
    if (this.lastZipUrl) {
      URL.revokeObjectURL(this.lastZipUrl);
      this.lastZipUrl = null;
    }
  }

  private async handleInlineSplit(): Promise<void> {
    if (
      !this.oversizedFile ||
      !this.btnSplitFile ||
      !this.btnCompressImage ||
      !this.recoveryStatus
    ) {
      return;
    }
    this.btnSplitFile.disabled = true;
    this.btnCompressImage.disabled = true;
    this.recoveryStatus.hidden = false;
    this.recoveryStatus.textContent = appI18n.t('recoveryWorkingSplit');

    try {
      const result = splitFileIntoParts(this.oversizedFile, 25);
      this.lastSplitResult = result;
      this.lastCompressedResult = null;
      this.renderSplitResults(result);
    } catch (err) {
      this.recoveryStatus.textContent = appI18n.t('recoveryError', {
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.btnSplitFile.disabled = false;
      this.btnCompressImage.disabled = false;
    }
  }

  private renderSplitResults(result: SplitResult): void {
    if (!this.recoveryStatus || !this.recoveryResults) return;
    this.recoveryStatus.hidden = false;
    this.recoveryStatus.textContent = appI18n.t('recoverySplitReady', {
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
    btnQueueFirst.textContent = appI18n.t('btnQueuePart1');
    btnQueueFirst.addEventListener('click', () => {
      void this.queueSplitPart(result.parts[0]);
    });

    const btnDownloadZip = document.createElement('button');
    btnDownloadZip.type = 'button';
    btnDownloadZip.className = 'btn-recovery-secondary';
    btnDownloadZip.textContent = appI18n.t('btnDownloadAllZip');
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
        chip.textContent = `${appI18n.t('btnQueuePartN', { n: part.index })} (${formatBytes(part.size)})`;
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
    if (this.recoveryStatus) {
      this.recoveryStatus.hidden = false;
      this.recoveryStatus.textContent = appI18n.t('recoveryQueuedNotice', { name: part.name });
    }
  }

  private async downloadSplitZip(result: SplitResult): Promise<void> {
    const zipBlob = await createSplitZipBundle(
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
    if (
      !this.oversizedFile ||
      !this.btnSplitFile ||
      !this.btnCompressImage ||
      !this.recoveryStatus
    ) {
      return;
    }
    this.btnSplitFile.disabled = true;
    this.btnCompressImage.disabled = true;
    this.recoveryStatus.hidden = false;
    this.recoveryStatus.textContent = appI18n.t('recoveryWorkingCompress');

    try {
      const optimized = await compressImageFile(this.oversizedFile, 80, 'image/webp', 1920);
      this.lastCompressedResult = optimized;
      this.lastSplitResult = null;
      this.renderCompressedResults(optimized);
    } catch (err) {
      this.recoveryStatus.textContent = appI18n.t('recoveryError', {
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.btnSplitFile.disabled = false;
      this.btnCompressImage.disabled = false;
    }
  }

  private renderCompressedResults(result: OptimizedImageResult): void {
    if (!this.recoveryStatus || !this.recoveryResults) return;
    this.recoveryStatus.hidden = false;
    this.recoveryStatus.textContent = result.isReduced
      ? appI18n.t('recoveryCompressReady', {
          before: formatBytes(result.originalSize),
          after: formatBytes(result.optimizedSize),
          pct: result.percentChange,
        })
      : appI18n.t('recoveryCompressNoGain', {
          after: formatBytes(result.optimizedSize),
        });

    this.recoveryResults.hidden = false;
    this.recoveryResults.replaceChildren();

    const btnQueue = document.createElement('button');
    btnQueue.type = 'button';
    btnQueue.className = 'btn-recovery-primary';
    btnQueue.textContent = appI18n.t('btnQueueCompressed');
    btnQueue.addEventListener('click', () => {
      void result.blob.arrayBuffer().then(async (buf) => {
        await this.loadBytes(new Uint8Array(buf), result.name, result.mimeType);
        if (this.recoveryStatus) {
          this.recoveryStatus.textContent = appI18n.t('recoveryQueuedNotice', {
            name: result.name,
          });
        }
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
    this.updateTextByteCounter();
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

    if (this.state.phase === 'idle') {
      this.statFrame.textContent = appI18n.t('statFrameReady');
      this.statusText.textContent = appI18n.t('txStatusIdle');
    } else if (this.state.phase === 'ready' && this.metadata) {
      this.statusText.textContent = appI18n.t('txStatusReady', {
        count: this.metadata.totalSourcePackets,
      });
    } else if (this.state.phase === 'playing') {
      this.statusText.textContent = appI18n.t('txStatusStreaming', { fps: this.targetFps });
    } else if (this.state.phase === 'paused') {
      this.statusText.textContent = this.pausedAt100
        ? appI18n.t('txStatusComplete100')
        : appI18n.t('txStatusPaused', { frame: this.state.currentIndex + 1 });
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

  /**
   * Draws a crisp sample QR pattern when idle, or a status message while awaiting
   * confirmation / background encoding.
   */
  private drawIdlePlaceholder(subtitle?: string): void {
    this.qrImageData = null;
    this.qrImageDataU32 = null;

    if (subtitle) {
      const dim = this.getTargetCanvasSize();
      this.canvas.width = dim;
      this.canvas.height = dim;
      this.ctx.imageSmoothingEnabled = false;
      this.ctx.fillStyle = '#FFFFFF';
      this.ctx.fillRect(0, 0, dim, dim);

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
      return;
    }

    const size = 25;
    const quiet = 2;
    const total = size + quiet * 2;
    const targetPx = this.getTargetCanvasSize();
    const scale = Math.max(10, Math.floor(targetPx / total));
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
    this.updateCanvasA11y('idle');
  }

  getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  getMetadata(): TxMetadata | null {
    return this.metadata;
  }

  getState(): TxState {
    switch (this.state.phase) {
      case 'idle':
        return 'IDLE';
      case 'ready':
        return 'READY';
      case 'playing':
        return 'STREAMING';
      case 'paused':
        return 'PAUSED';
    }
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
