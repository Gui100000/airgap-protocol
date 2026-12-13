import { announceAssertive, announcePolite, updateCanvasDescription } from './a11y.ts';
import { appI18n as i18n } from './i18n.ts';
import { logger } from './logger.ts';
import { showToast } from './toast.ts';
import type {
  EccLevel,
  EncodeWorkerRequest,
  EncodeWorkerResponse,
  QrFrame,
  TransferableQrFrame,
  TxMetadata,
} from './types.ts';
import { createZipBundle } from './zip.ts';

const LOOKAHEAD_CAPACITY = 16;
const LOOKAHEAD_LOW_WATER = 8;
const LOOKAHEAD_BATCH_SIZE = 4;
const LOOKAHEAD_RAMP_BATCH_SIZE = 2;

export type TxState = 'IDLE' | 'READY' | 'STREAMING' | 'PAUSED';

const MAX_TX_BYTES = 100 * 1024 * 1024;
const WARN_TX_BYTES = 30 * 1024 * 1024;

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

  // Touch & Inline Text / Secret Input controls
  private btnPasteClipboard: HTMLButtonElement | null;
  private btnToggleTextInput: HTMLButtonElement | null;
  private textDrawer: HTMLElement | null;
  private textInput: HTMLTextAreaElement | null;
  private maskSecretToggle: HTMLInputElement | null;
  private textByteCount: HTMLElement | null;
  private btnLoadText: HTMLButtonElement | null;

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
  private fpsWarning: HTMLElement | null;
  private sizeErrorBanner: HTMLElement | null;
  private sizeErrorDismiss: HTMLButtonElement | null;
  private sizeWarningBanner: HTMLElement | null;
  private chunkSelect: HTMLSelectElement;
  private eccSelect: HTMLSelectElement;

  private btnStartPause: HTMLButtonElement;
  private btnStepPrev: HTMLButtonElement;
  private btnStepNext: HTMLButtonElement;
  private btnReset: HTMLButtonElement;

  private statusText: HTMLElement;
  private statFrame: HTMLElement;
  private statMode: HTMLElement;
  private statRate: HTMLElement;
  private statQrDim: HTMLElement;

  private selectedFiles: File[] = [];
  private worker: Worker;
  private generation = 0;
  private encoderReady = false;
  private resumeAfterInit = false;
  private currentFile: { bytes: Uint8Array; name: string; mime: string } | null = null;
  private metadata: TxMetadata | null = null;

  private txState: TxState = 'IDLE';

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
  private currentIndex = 0;
  private targetFps = 10;
  private highFpsWarned = false;
  private lastCanvasPhase: string | null = null;
  private timerId: number | null = null;
  private wakeLock: WakeLockSentinel | null = null;
  private textEncoder = new TextEncoder();

  constructor(options?: TransmitterControllerOptions) {
    this.fileInput = document.getElementById('txFileInput') as HTMLInputElement;
    this.dropzone = document.getElementById('txDropzone') as HTMLElement;
    this.canvas = document.getElementById('txQrCanvas') as HTMLCanvasElement;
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
    this.fpsWarning = document.getElementById('txFpsWarning');
    this.sizeErrorBanner = document.getElementById('txSizeErrorBanner');
    this.sizeErrorDismiss = document.getElementById('txSizeErrorDismiss') as HTMLButtonElement | null;
    this.sizeWarningBanner = document.getElementById('txSizeWarningBanner');
    this.chunkSelect = document.getElementById('txChunkSelect') as HTMLSelectElement;
    this.eccSelect = document.getElementById('txEccSelect') as HTMLSelectElement;

    this.btnStartPause = document.getElementById('txBtnStartPause') as HTMLButtonElement;
    this.btnStepPrev = document.getElementById('txBtnStepPrev') as HTMLButtonElement;
    this.btnStepNext = document.getElementById('txBtnStepNext') as HTMLButtonElement;
    this.btnReset = document.getElementById('txBtnReset') as HTMLButtonElement;

    this.statusText = document.getElementById('txStatusText') as HTMLElement;
    this.statFrame = document.getElementById('txStatFrame') as HTMLElement;
    this.statMode = document.getElementById('txStatMode') as HTMLElement;
    this.statRate = document.getElementById('txStatRate') as HTMLElement;
    this.statQrDim = document.getElementById('txStatQrDim') as HTMLElement;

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
    this.updateFpsWarning();
    this.bindEvents();
    this.updateTextControlsState();
    this.drawIdlePlaceholder();

    window.addEventListener('airgap:langchange', () => {
      this.updateTextByteCounter();
    });
  }

  private isLocked(): boolean {
    return this.txState === 'STREAMING' || this.txState === 'PAUSED';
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
      this.statusText.textContent = i18n.t('clipboardLoadedNotice', { bytes: bytes.length });
      logger.info('TX', `Loaded clipboard payload (${bytes.length} bytes).`);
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
    this.statusText.textContent = i18n.t('textLoadedNotice', { bytes: bytes.length });
    logger.info('TX', `Loaded inline text payload (${bytes.length} bytes).`);
  }

  private postToWorker(msg: EncodeWorkerRequest, transfer: Transferable[] = []): void {
    this.worker.postMessage(msg, transfer);
  }

  private bindEvents(): void {
    this.fileInput.addEventListener('change', () => {
      const files = this.fileInput.files ? Array.from(this.fileInput.files) : [];
      this.fileInput.value = '';
      if (files.length > 0) {
        void this.loadFiles(files);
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
        this.statusText.textContent =
          'No file detected in drop. Drop file(s), click to browse, or paste (Ctrl+V).';
        return;
      }
      void this.loadFiles(Array.from(files));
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
      if (this.isPlaying) {
        this.statusText.textContent =
          'Stream is active — pause the QR stream before pasting new content.';
        return;
      }
      if (this.isLocked()) {
        this.statusText.textContent = i18n.t('txLockedNotice');
        return;
      }
      const itemFiles = e.clipboardData?.files;
      if (itemFiles && itemFiles.length > 0) {
        void this.loadFiles(Array.from(itemFiles));
        return;
      }
      const text = e.clipboardData?.getData('text/plain');
      if (text && text.length > 0) {
        this.selectedFiles = [];
        const bytes = this.textEncoder.encode(text);
        void this.loadBytes(bytes, 'clipboard.txt', 'text/plain;charset=utf-8').then(() => {
          this.statusText.textContent = i18n.t('clipboardLoadedNotice', { bytes: bytes.length });
          logger.info('TX', `Loaded pasted clipboard payload (${bytes.length} bytes).`);
        });
        return;
      }
      this.statusText.textContent =
        'Clipboard does not contain a supported file or plain text.';
    });

    this.fpsSlider.addEventListener('input', () => {
      this.targetFps = Number(this.fpsSlider.value) || 10;
      this.fpsValue.textContent = `${this.targetFps} FPS`;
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
      if (this.isPlaying) {
        this.restartTimer();
      }
      this.updateThroughputEstimate();
    });

    if (this.sizeErrorDismiss && this.sizeErrorBanner) {
      this.sizeErrorDismiss.addEventListener('click', () => {
        if (this.sizeErrorBanner) {
          this.sizeErrorBanner.style.display = 'none';
        }
      });
    }

    const rebuildEncoder = () => {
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

    this.btnStartPause.addEventListener('click', () => {
      if (this.isPlaying) {
        this.pause();
      } else {
        this.start();
      }
    });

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
  }

  private updateFpsWarning(): void {
    if (!this.fpsWarning) return;
    this.fpsWarning.style.display = this.targetFps > 25 ? 'block' : 'none';
  }

  private showSizeError(byteSize: number): void {
    const formatted = formatBytes(byteSize);
    const bannerMsg = i18n.t('errorOver100Mb', { size: formatted });
    const toastMsg = i18n.t('toastUploadSkipped', { size: formatted });

    if (this.sizeErrorBanner) {
      const msgEl = this.sizeErrorBanner.querySelector<HTMLElement>('[data-banner-message]');
      if (msgEl) {
        msgEl.textContent = bannerMsg;
      } else {
        this.sizeErrorBanner.textContent = bannerMsg;
      }
      this.sizeErrorBanner.style.display = 'flex';
    }
    this.fileInput.value = '';
    showToast(toastMsg, 'error');
  }

  private clearSizeBanners(): void {
    if (this.sizeErrorBanner) this.sizeErrorBanner.style.display = 'none';
    if (this.sizeWarningBanner) this.sizeWarningBanner.style.display = 'none';
  }

  async loadFile(file: File): Promise<void> {
    await this.loadFiles([file]);
  }

  async loadFiles(files: File[]): Promise<void> {
    if (files.length === 0) return;

    const totalSize = files.reduce((sum, f) => sum + f.size, 0);
    if (totalSize > MAX_TX_BYTES) {
      this.showSizeError(totalSize);
      return;
    }

    this.selectedFiles = [...files];

    if (files.length === 1) {
      const file = files[0];
      const buffer = await file.arrayBuffer();
      await this.loadBytes(
        new Uint8Array(buffer),
        file.name,
        file.type || 'application/octet-stream',
      );
      return;
    }

    this.pause();
    this.statusText.textContent = `Packing ${files.length} files into standard Store-mode ZIP archive...`;
    const zipBytes = await createZipBundle(files);
    const bundleName = `bundle_${files.length}_files.zip`;
    await this.loadBytes(zipBytes, bundleName, 'application/zip');
  }

  private removeSelectedFileAt(index: number): void {
    const remaining = this.selectedFiles.filter((_, idx) => idx !== index);
    if (remaining.length === 0) {
      this.reset();
    } else {
      void this.loadFiles(remaining);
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
      description = `Transmission paused for ${filename ?? 'file'} at frame #${this.currentIndex + 1}.${detail ? ` ${detail}` : ''}`;
      fallbackText = `Paused QR code frame #${this.currentIndex + 1} for ${filename ?? 'selected file'}.`;
    }

    updateCanvasDescription(this.canvas, {
      label: 'Optical transmitter QR code display',
      descriptionId: 'txQrCanvasDesc',
      description,
      fallbackText,
    });
  }

  async loadBytes(bytes: Uint8Array, name: string, mime: string): Promise<void> {
    if (bytes.byteLength > MAX_TX_BYTES) {
      this.showSizeError(bytes.byteLength);
      return;
    }

    this.clearSizeBanners();
    if (bytes.byteLength > WARN_TX_BYTES && this.sizeWarningBanner) {
      const msgEl = this.sizeWarningBanner.querySelector<HTMLElement>('[data-banner-message]');
      const warnText = i18n.t('warnOver30Mb');
      if (msgEl) {
        msgEl.textContent = warnText;
      } else {
        this.sizeWarningBanner.textContent = warnText;
      }
      this.sizeWarningBanner.style.display = 'flex';
    }

    this.resumeAfterInit = false;
    this.stopTimerAndWakeLock();
    this.txState = 'READY';
    this.currentFile = { bytes, name, mime };
    this.setStatus(i18n.t('txStatusEncoding'), 'polite', 'tx-status');
    this.updateTextControlsState();
    await this.initializeEncoder();
  }

  async retryPendingFile(): Promise<void> {
    if (this.currentFile && !this.encoderReady) {
      await this.initializeEncoder();
    }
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
    this.statusText.textContent = i18n.t('txStatusEncoding');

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
      this.txState = 'READY';
      this.lastCanvasPhase = null;
      this.clearLookaheadBuffer();

      const frame0 = fromTransferableFrame(msg.initialFrame);
      this.enqueueFrame(frame0);
      this.nextPrefetchIndex = 1;

      this.renderMetadata(this.metadata);
      this.btnStartPause.disabled = false;
      this.btnStepPrev.disabled = false;
      this.btnStepNext.disabled = false;
      this.btnReset.disabled = false;
      this.btnStartPause.textContent = i18n.t('btnStartStream');
      this.btnStartPause.classList.remove('active-stream');
      this.updateTextControlsState();

      // Render frame 0 immediately so the user can align the receiver camera.
      this.renderFrame(frame0);
      this.updateCanvasA11y(
        'ready',
        `Showing frame #1 of ${this.metadata.totalSourcePackets} source blocks.`,
      );
      this.setStatus(
        i18n.t('txStatusReady', { packets: this.metadata.totalSourcePackets }),
        'polite',
        'tx-status',
      );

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
    this.updateThroughputEstimate();
  }

  private updateThroughputEstimate(): void {
    if (!this.metadata) {
      this.statRate.textContent = '0.0 KB/s';
      return;
    }
    const kbps = (this.metadata.symbolSize * this.targetFps) / 1024;
    this.statRate.textContent = `${kbps.toFixed(1)} KB/s`;
  }

  private stopTimerAndWakeLock(): void {
    this.isPlaying = false;
    this.resumeAfterInit = false;
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    this.releaseWakeLock();
  }

  start(): void {
    if (!this.encoderReady || this.isPlaying) return;
    this.resumeAfterInit = false;
    this.isPlaying = true;
    this.txState = 'STREAMING';
    this.btnStartPause.textContent = i18n.t('btnPauseStream');
    this.btnStartPause.classList.add('active-stream');
    this.setStatus(
      i18n.t('txStatusStreaming', { fps: this.targetFps }),
      'polite',
      'tx-status',
    );
    this.updateCanvasA11y('streaming');
    this.updateTextControlsState();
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
    const wasPlaying = this.isPlaying;
    const wasActive = this.isPlaying || this.txState === 'PAUSED';
    this.stopTimerAndWakeLock();
    if (this.encoderReady && wasActive) {
      this.txState = 'PAUSED';
      this.btnStartPause.textContent = i18n.t('btnResumeStream');
      this.btnStartPause.classList.remove('active-stream');
      if (wasPlaying) {
        this.setStatus(i18n.t('txStatusPaused', { frame: this.currentIndex }), 'polite', 'tx-status');
        this.updateCanvasA11y('paused');
      } else {
        this.statusText.textContent = i18n.t('txStatusPaused', { frame: this.currentIndex });
      }
      this.updateTextControlsState();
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
    this.selectedFiles = [];

    this.currentFile = null;
    this.metadata = null;
    this.currentIndex = 0;
    this.txState = 'IDLE';
    this.lastCanvasPhase = null;
    this.fileInput.value = '';
    if (this.fileListContainer) {
      this.fileListContainer.textContent = '';
    }
    if (this.fileListSection) {
      this.fileListSection.style.display = 'none';
    }
    this.clearSizeBanners();
    this.metaCard.style.display = 'none';
    this.btnStartPause.disabled = true;
    this.btnStepPrev.disabled = true;
    this.btnStepNext.disabled = true;
    this.btnReset.disabled = true;
    this.btnStartPause.textContent = i18n.t('btnStartStream');
    this.btnStartPause.classList.remove('active-stream');
    this.statFrame.textContent = '—';
    this.statMode.textContent = 'IDLE';
    this.statRate.textContent = '0.0 KB/s';
    this.statQrDim.textContent = '—';
    this.setStatus(i18n.t('txStatusIdle'), 'polite', 'tx-status');
    this.updateTextControlsState();
    this.drawIdlePlaceholder();
  }

  getState(): TxState {
    return this.txState;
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
    this.drawQrMatrix(frame);

    const k = this.metadata.totalSourcePackets;
    this.statFrame.textContent = frame.isRepair
      ? `#${frame.packetIndex} (R+${frame.packetIndex - k + 1})`
      : `#${frame.packetIndex + 1} / ${k}`;
    const phase = frame.isRepair ? 'repair' : 'systematic';
    this.statMode.textContent = frame.isRepair ? 'RAPTORQ REPAIR' : 'SYSTEMATIC';
    this.statMode.dataset.mode = phase;
    this.statQrDim.textContent = `${frame.width}×${frame.width} (${frame.wireBytes} B)`;
    // Update canvas description only on phase transition (never every 60 FPS frame)
    if (this.isPlaying && phase !== this.lastCanvasPhase) {
      this.lastCanvasPhase = phase;
      const phaseDetail = frame.isRepair
        ? 'Emitting RaptorQ repair packets.'
        : `Emitting systematic source blocks (${k} total).`;
      this.updateCanvasA11y('streaming', phaseDetail);
    } else if (!this.isPlaying) {
      this.lastCanvasPhase = phase;
      const phaseLabel = frame.isRepair
        ? 'RaptorQ repair frame'
        : `source block #${frame.packetIndex + 1} of ${k}`;
      this.updateCanvasA11y('paused', `Displaying ${phaseLabel}.`);
    }
  }

  private drawQrMatrix(frame: QrFrame): void {
    const quietZone = 4; // Spec-compliant 4-module pure white quiet zone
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

  private drawIdlePlaceholder(): void {
    const dim = 420;
    this.canvas.width = dim;
    this.canvas.height = dim;
    this.ctx.fillStyle = '#FFFFFF';
    this.ctx.fillRect(0, 0, dim, dim);

    this.ctx.strokeStyle = '#d0d7de';
    this.ctx.lineWidth = 2;
    this.ctx.setLineDash([8, 8]);
    this.ctx.strokeRect(24, 24, dim - 48, dim - 48);
    this.ctx.setLineDash([]);

    this.ctx.fillStyle = '#24292f';
    this.ctx.font = '600 16px ui-monospace, SFMono-Regular, Menlo, monospace';
    this.ctx.textAlign = 'center';
    this.ctx.fillText('AIRGAP OPTICAL VIEWPORT', dim / 2, dim / 2 - 10);
    this.ctx.fillStyle = '#57606a';
    this.ctx.font = '13px ui-monospace, SFMono-Regular, Menlo, monospace';
    this.ctx.fillText('Select a file to emit RaptorQ QR stream', dim / 2, dim / 2 + 16);
    this.updateCanvasA11y('idle');
  }

  getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  getMetadata(): TxMetadata | null {
    return this.metadata;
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
