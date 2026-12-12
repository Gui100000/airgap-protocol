import type {
  EccLevel,
  QrFrame,
  TxEncodeWorkerRequest,
  TxEncodeWorkerResponse,
  TxMetadata,
} from './types.ts';

export const SOFT_LIMIT_BYTES = 512 * 1024; // 512 KB
export const HARD_LIMIT_BYTES = 10 * 1024 * 1024; // 10 MB

const WHITE_PIXEL_U32 = 0xffffffff;
const BLACK_PIXEL_U32 = new Uint32Array(new Uint8ClampedArray([0, 0, 0, 255]).buffer)[0];

const WARNING_ICON_SVG =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';

const ERROR_ICON_SVG =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>';

const ENCODING_SPINNER_HTML = '<span class="guardrail-spinner"></span>';

type PendingInput =
  | { kind: 'file'; file: File }
  | { kind: 'bytes'; bytes: Uint8Array; name: string; mime: string };

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDuration(totalSeconds: number): string {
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

export class TransmitterController {
  private fileInput: HTMLInputElement;
  private dropzone: HTMLElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;

  private guardrailBanner: HTMLElement;
  private bannerIcon: HTMLElement;
  private bannerTitle: HTMLElement;
  private bannerBody: HTMLElement;
  private bannerActions: HTMLElement;
  private bannerPrimaryBtn: HTMLButtonElement;
  private bannerSecondaryBtn: HTMLButtonElement;

  private metaCard: HTMLElement;
  private metaFilename: HTMLElement;
  private metaMime: HTMLElement;
  private metaSize: HTMLElement;
  private metaCompressed: HTMLElement;
  private metaPackets: HTMLElement;
  private metaSha: HTMLElement;

  private fpsSlider: HTMLInputElement;
  private fpsValue: HTMLElement;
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

  private worker!: Worker;
  private generationId = 0;
  private frameRequestId = 0;

  private metadata: TxMetadata | null = null;
  private hasLoadedFile = false;
  private isEncoding = false;
  private resumeAfterRebuild = false;
  private pendingInput: PendingInput | null = null;

  private isPlaying = false;
  private currentIndex = 0;
  private targetFps = 10;
  private rafId: number | null = null;
  private lastFrameTime = 0;
  private frameInFlight = false;
  private wakeLock: WakeLockSentinel | null = null;

  private qrImageData: ImageData | null = null;
  private qrImageDataU32: Uint32Array | null = null;

  private bannerPrimaryAction: (() => void) | null = null;
  private bannerSecondaryAction: (() => void) | null = null;

  private pendingLoadResolvers = new Map<number, () => void>();
  private pendingFrameResolvers = new Map<number, (frame: QrFrame | null) => void>();

  constructor() {
    this.fileInput = document.getElementById('txFileInput') as HTMLInputElement;
    this.dropzone = document.getElementById('txDropzone') as HTMLElement;
    this.canvas = document.getElementById('txQrCanvas') as HTMLCanvasElement;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Transmitter canvas 2D context unavailable');
    this.ctx = ctx;

    this.guardrailBanner = document.getElementById('txGuardrailBanner') as HTMLElement;
    this.bannerIcon = document.getElementById('txBannerIcon') as HTMLElement;
    this.bannerTitle = document.getElementById('txBannerTitle') as HTMLElement;
    this.bannerBody = document.getElementById('txBannerBody') as HTMLElement;
    this.bannerActions = document.getElementById('txBannerActions') as HTMLElement;
    this.bannerPrimaryBtn = document.getElementById('txBannerPrimaryBtn') as HTMLButtonElement;
    this.bannerSecondaryBtn = document.getElementById('txBannerSecondaryBtn') as HTMLButtonElement;

    this.metaCard = document.getElementById('txMetaCard') as HTMLElement;
    this.metaFilename = document.getElementById('txMetaFilename') as HTMLElement;
    this.metaMime = document.getElementById('txMetaMime') as HTMLElement;
    this.metaSize = document.getElementById('txMetaSize') as HTMLElement;
    this.metaCompressed = document.getElementById('txMetaCompressed') as HTMLElement;
    this.metaPackets = document.getElementById('txMetaPackets') as HTMLElement;
    this.metaSha = document.getElementById('txMetaSha') as HTMLElement;

    this.fpsSlider = document.getElementById('txFpsSlider') as HTMLInputElement;
    this.fpsValue = document.getElementById('txFpsValue') as HTMLElement;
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

    this.targetFps = Number(this.fpsSlider.value) || 10;
    this.spawnWorker();
    this.bindEvents();
    this.drawIdlePlaceholder();
  }

  private spawnWorker(): void {
    const worker = new Worker(new URL('./workers/tx-encode.worker.ts', import.meta.url), {
      type: 'module',
    });
    worker.onmessage = (event: MessageEvent<TxEncodeWorkerResponse>) => {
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

  private postToWorker(msg: TxEncodeWorkerRequest, transfer: Transferable[] = []): void {
    this.worker.postMessage(msg, transfer);
  }

  private getChunkSize(): number {
    return Number(this.chunkSelect.value) || 650;
  }

  private getEccLevel(): EccLevel {
    return (this.eccSelect.value || 'L') as EccLevel;
  }

  private bindEvents(): void {
    this.bannerPrimaryBtn.addEventListener('click', () => {
      this.bannerPrimaryAction?.();
    });

    this.bannerSecondaryBtn.addEventListener('click', () => {
      this.bannerSecondaryAction?.();
    });

    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput.files?.[0];
      this.fileInput.value = '';
      if (file) {
        this.loadFile(file).catch((err) => {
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
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        this.loadFile(file).catch((err) => {
          this.handleEncoderFailure(err instanceof Error ? err.message : String(err));
        });
      }
    });

    // Support Ctrl+V / Cmd+V clipboard paste when TX tab is active
    window.addEventListener('paste', (e) => {
      const txPanel = document.getElementById('panel-tx');
      if (!txPanel || !txPanel.classList.contains('active')) return;
      const itemFile = e.clipboardData?.files?.[0];
      if (itemFile) {
        this.loadFile(itemFile).catch((err) => {
          this.handleEncoderFailure(err instanceof Error ? err.message : String(err));
        });
        return;
      }
      const text = e.clipboardData?.getData('text/plain');
      if (text && text.length > 0) {
        const bytes = new TextEncoder().encode(text);
        this.loadBytes(bytes, 'clipboard.txt', 'text/plain').catch((err) => {
          this.handleEncoderFailure(err instanceof Error ? err.message : String(err));
        });
      }
    });

    this.fpsSlider.addEventListener('input', () => {
      this.targetFps = Number(this.fpsSlider.value) || 10;
      this.fpsValue.textContent = `${this.targetFps} FPS`;
      if (this.pendingInput) {
        this.refreshSoftWarningBanner();
      }
      this.updateThroughputEstimate();
    });

    const handleEncoderSettingChange = () => {
      if (this.pendingInput) {
        this.refreshSoftWarningBanner();
        this.updateThroughputEstimate();
        return;
      }
      if (this.hasLoadedFile) {
        this.rebuildInWorker();
      }
    };
    this.chunkSelect.addEventListener('change', handleEncoderSettingChange);
    this.eccSelect.addEventListener('change', handleEncoderSettingChange);

    this.btnStartPause.addEventListener('click', () => {
      if (this.isPlaying) {
        this.pause();
      } else {
        this.start();
      }
    });

    this.btnStepPrev.addEventListener('click', () => {
      if (!this.hasLoadedFile || this.isEncoding) return;
      this.pause();
      this.currentIndex = Math.max(0, this.currentIndex - 1);
      void this.renderFrameAt(this.currentIndex).catch((err) => {
        this.handleRenderFailure(err instanceof Error ? err.message : String(err));
      });
    });

    this.btnStepNext.addEventListener('click', () => {
      if (!this.hasLoadedFile || this.isEncoding) return;
      this.pause();
      this.currentIndex += 1;
      void this.renderFrameAt(this.currentIndex).catch((err) => {
        this.handleRenderFailure(err instanceof Error ? err.message : String(err));
      });
    });

    this.btnReset.addEventListener('click', () => {
      this.reset();
    });
  }

  async loadFile(file: File): Promise<void> {
    if (file.size > HARD_LIMIT_BYTES) {
      this.rejectOversizedFile(file.name, file.size);
      return;
    }

    if (file.size >= SOFT_LIMIT_BYTES) {
      this.promptSoftSizeWarning({ kind: 'file', file });
      return;
    }

    await this.readAndDispatchFile(file);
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

    await this.dispatchBytesToWorker(bytes, name, mime);
  }

  private rejectOversizedFile(filename: string, sizeBytes: number): void {
    const gen = ++this.generationId;
    if (this.isEncoding) {
      this.respawnWorker();
    } else {
      this.postToWorker({ type: 'reset', generationId: gen });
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
    this.statusText.textContent = `Rejected "${filename}" (${sizeLabel}): exceeds ${limitLabel} hard limit.`;
  }

  private promptSoftSizeWarning(input: PendingInput): void {
    const gen = ++this.generationId;
    if (this.isEncoding) {
      this.respawnWorker();
    } else {
      this.postToWorker({ type: 'reset', generationId: gen });
    }
    this.clearLoadedState();
    this.pendingInput = input;

    this.refreshSoftWarningBanner();
    this.statMode.textContent = 'AWAITING CONFIRM';
    this.statMode.dataset.mode = 'warning';
    this.updateThroughputEstimate();
    this.drawIdlePlaceholder('Confirm file size warning to begin background encoding');
    this.statusText.textContent = 'STATUS: AWAITING_CONFIRMATION · WORKER_IDLE';
  }

  private refreshSoftWarningBanner(): void {
    if (!this.pendingInput) return;
    const sizeBytes =
      this.pendingInput.kind === 'file'
        ? this.pendingInput.file.size
        : this.pendingInput.bytes.byteLength;
    const chunkSize = this.getChunkSize();
    const estSeconds = estimateTransferSeconds(sizeBytes, this.targetFps, chunkSize);
    const durationLabel = formatDuration(estSeconds);

    this.showBanner({
      variant: 'warning',
      title: `Large file selected (${formatBytes(sizeBytes)})`,
      body: `Estimated optical transfer time is ${durationLabel} at ${this.targetFps} FPS (${chunkSize} B / frame). Encoding runs in a background worker so the app stays responsive.`,
      primaryLabel: 'ENCODE IN BACKGROUND',
      onPrimary: () => {
        const pending = this.pendingInput;
        if (!pending) return;
        this.pendingInput = null;
        if (pending.kind === 'file') {
          this.readAndDispatchFile(pending.file).catch((err) => {
            this.handleEncoderFailure(err instanceof Error ? err.message : String(err));
          });
        } else {
          this.dispatchBytesToWorker(pending.bytes, pending.name, pending.mime).catch((err) => {
            this.handleEncoderFailure(err instanceof Error ? err.message : String(err));
          });
        }
      },
      secondaryLabel: 'CHOOSE SMALLER FILE',
      onSecondary: () => {
        this.pendingInput = null;
        this.hideBanner();
        this.clearLoadedState();
        this.statusText.textContent =
          'Select or drop any file to initialize the Rust/WASM RaptorQ fountain encoder.';
        this.openFilePicker();
      },
    });
  }

  private openFilePicker(): void {
    this.fileInput.value = '';
    this.fileInput.click();
  }

  private async readAndDispatchFile(file: File): Promise<void> {
    this.pendingInput = null;
    if (this.isEncoding) {
      this.respawnWorker();
    }
    const gen = ++this.generationId;
    this.beginEncodingUi(file.name, file.size, 'Reading file & starting background worker...');

    let buffer: ArrayBuffer;
    try {
      buffer = await file.arrayBuffer();
    } catch (err) {
      if (gen !== this.generationId) return;
      this.handleEncoderFailure(
        `Unable to read "${file.name}": ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }

    if (gen !== this.generationId) return;

    await this.dispatchBufferToWorker(
      gen,
      buffer,
      file.name,
      file.type || 'application/octet-stream',
    );
  }

  private async dispatchBytesToWorker(
    bytes: Uint8Array,
    name: string,
    mime: string,
  ): Promise<void> {
    this.pendingInput = null;
    if (this.isEncoding) {
      this.respawnWorker();
    }
    const gen = ++this.generationId;
    this.beginEncodingUi(name, bytes.byteLength, 'Packaging & encoding in background worker...');

    let transferableBuffer: ArrayBuffer;
    if (
      bytes.buffer instanceof ArrayBuffer &&
      bytes.byteOffset === 0 &&
      bytes.byteLength === bytes.buffer.byteLength
    ) {
      transferableBuffer = bytes.buffer;
    } else {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      transferableBuffer = copy.buffer;
    }

    await this.dispatchBufferToWorker(gen, transferableBuffer, name, mime);
  }

  private dispatchBufferToWorker(
    generationId: number,
    buffer: ArrayBuffer,
    filename: string,
    mimeType: string,
  ): Promise<void> {
    return new Promise<void>((resolve) => {
      this.pendingLoadResolvers.set(generationId, resolve);
      this.postToWorker(
        {
          type: 'load',
          generationId,
          buffer,
          filename,
          mimeType,
          chunkSize: this.getChunkSize(),
          eccLevel: this.getEccLevel(),
        },
        [buffer],
      );
    });
  }

  private rebuildInWorker(): void {
    const wasPlaying = this.isPlaying;
    const filename = this.metadata?.filename ?? 'current file';
    const size = this.metadata?.originalSize ?? 0;

    this.pause();
    this.resumeAfterRebuild = wasPlaying;

    const gen = ++this.generationId;
    this.resolveAllPendingFrames(null);
    this.isEncoding = true;
    this.setPlaybackControlsEnabled(false);

    this.showBanner({
      variant: 'encoding',
      title: 'Re-encoding with updated settings…',
      body: `Rebuilding RaptorQ fountain matrix for "${filename}" (${formatBytes(size)}) at ${this.getChunkSize()} B / frame (ECC ${this.getEccLevel()}).`,
      primaryLabel: 'CANCEL ENCODING',
      onPrimary: () => this.cancelEncoding(),
    });
    this.statMode.textContent = 'ENCODING...';
    this.statMode.dataset.mode = 'encoding';
    this.statusText.textContent = 'Re-encoding in background worker...';

    this.postToWorker({
      type: 'rebuild',
      generationId: gen,
      chunkSize: this.getChunkSize(),
      eccLevel: this.getEccLevel(),
    });
  }

  private beginEncodingUi(filename: string, sizeBytes: number, statusMessage: string): void {
    this.pause();
    this.resolveAllPendingLoads();
    this.resolveAllPendingFrames(null);
    this.metadata = null;
    this.hasLoadedFile = false;
    this.resumeAfterRebuild = false;
    this.isEncoding = true;
    this.currentIndex = 0;

    this.metaCard.style.display = 'none';
    this.setPlaybackControlsEnabled(false);
    this.btnStartPause.textContent = 'START QR STREAM';
    this.btnStartPause.classList.remove('active-stream');
    this.statFrame.textContent = '—';
    this.statMode.textContent = 'ENCODING...';
    this.statMode.dataset.mode = 'encoding';
    this.statQrDim.textContent = '—';
    this.updateThroughputEstimate();
    this.drawIdlePlaceholder('Encoding in background worker...');

    this.showBanner({
      variant: 'encoding',
      title: `Encoding in background worker (${formatBytes(sizeBytes)})`,
      body: `Packaging "${filename}", compressing with LZ4, and initializing RaptorQ fountain codes without blocking the UI.`,
      primaryLabel: 'CANCEL ENCODING',
      onPrimary: () => this.cancelEncoding(),
    });
    this.statusText.textContent = statusMessage;
  }

  cancelEncoding(): void {
    if (!this.isEncoding) return;
    this.generationId += 1;
    this.respawnWorker();
    this.hideBanner();
    this.clearLoadedState();
    this.statusText.textContent = 'Encoding cancelled. Select a file to begin.';
  }

  private handleWorkerMessage(msg: TxEncodeWorkerResponse): void {
    if (msg.generationId !== this.generationId) {
      // Stale response from an outdated load/rebuild/cancelled generation.
      this.resolvePendingLoad(msg.generationId);
      if (msg.type === 'frame' || (msg.type === 'error' && msg.requestId !== undefined)) {
        const reqId = msg.requestId;
        if (reqId !== undefined) {
          this.resolvePendingFrame(reqId, null);
        }
      }
      return;
    }

    if (msg.type === 'loaded') {
      this.isEncoding = false;
      this.hasLoadedFile = true;
      this.metadata = msg.metadata;
      this.currentIndex = 0;

      this.hideBanner();
      this.renderMetadata(msg.metadata);
      this.setPlaybackControlsEnabled(true);
      this.btnStartPause.textContent = 'START QR STREAM';
      this.btnStartPause.classList.remove('active-stream');
      this.statusText.textContent = `Ready to stream ${msg.metadata.totalSourcePackets} source blocks + unlimited RaptorQ repair packets.`;

      const shouldResume = this.resumeAfterRebuild;
      this.resumeAfterRebuild = false;

      // Render frame 0 immediately so the user can align the receiver camera.
      void this.renderFrameAt(0)
        .then(() => {
          if (shouldResume && this.hasLoadedFile && !this.isEncoding) {
            this.start();
          }
        })
        .catch((err) => {
          this.handleRenderFailure(err instanceof Error ? err.message : String(err));
        });

      this.resolvePendingLoad(msg.generationId);
      return;
    }

    if (msg.type === 'frame') {
      this.frameInFlight = false;
      const frame: QrFrame = {
        packetIndex: msg.frame.packetIndex,
        sessionId: msg.frame.sessionId,
        sourceBlock: msg.frame.sourceBlock,
        esi: msg.frame.esi,
        isRepair: msg.frame.isRepair,
        wireBytes: msg.frame.wireBytes,
        width: msg.frame.width,
        modules: new Uint8Array(msg.frame.modulesBuffer),
        qrText: msg.frame.qrText,
      };

      try {
        this.applyRenderedFrame(frame);
        this.resolvePendingFrame(msg.requestId, frame);
      } catch (err) {
        this.resolvePendingFrame(msg.requestId, null);
        this.handleRenderFailure(err instanceof Error ? err.message : String(err));
      }
      return;
    }

    if (msg.type === 'error') {
      if (msg.phase === 'frame') {
        this.frameInFlight = false;
        if (msg.requestId !== undefined) {
          this.resolvePendingFrame(msg.requestId, null);
        }
        this.handleRenderFailure(msg.message);
        return;
      }

      this.resolvePendingLoad(msg.generationId);
      this.handleEncoderFailure(msg.message);
    }
  }

  private handleEncoderFailure(message: string): void {
    this.generationId += 1;
    this.clearLoadedState();
    const cleanMsg = /[.!?]$/.test(message.trim()) ? message.trim() : `${message.trim()}.`;
    this.showBanner({
      variant: 'error',
      title: 'Encoder error — file could not be prepared',
      body: `${cleanMsg} Choose another file or adjust payload density to retry.`,
      primaryLabel: 'CHOOSE ANOTHER FILE',
      onPrimary: () => this.openFilePicker(),
    });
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
    this.pause();
    this.resolveAllPendingLoads();
    this.resolveAllPendingFrames(null);
    this.metadata = null;
    this.hasLoadedFile = false;
    this.isEncoding = false;
    this.resumeAfterRebuild = false;
    this.pendingInput = null;
    this.currentIndex = 0;
    this.frameInFlight = false;
    this.fileInput.value = '';

    this.metaCard.style.display = 'none';
    this.setPlaybackControlsEnabled(false);
    this.btnStartPause.textContent = 'START QR STREAM';
    this.btnStartPause.classList.remove('active-stream');

    this.statFrame.textContent = '—';
    this.statMode.textContent = 'IDLE';
    delete this.statMode.dataset.mode;
    this.statRate.textContent = '0.0 KB/s';
    this.statQrDim.textContent = '—';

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
    this.guardrailBanner.hidden = true;
    this.bannerPrimaryAction = null;
    this.bannerSecondaryAction = null;
  }

  private resolvePendingLoad(generationId: number): void {
    const resolver = this.pendingLoadResolvers.get(generationId);
    if (resolver) {
      this.pendingLoadResolvers.delete(generationId);
      resolver();
    }
  }

  private resolveAllPendingLoads(): void {
    for (const resolver of this.pendingLoadResolvers.values()) {
      resolver();
    }
    this.pendingLoadResolvers.clear();
  }

  private resolvePendingFrame(requestId: number, frame: QrFrame | null): void {
    const resolver = this.pendingFrameResolvers.get(requestId);
    if (resolver) {
      this.pendingFrameResolvers.delete(requestId);
      resolver(frame);
    }
  }

  private resolveAllPendingFrames(frame: QrFrame | null): void {
    for (const resolver of this.pendingFrameResolvers.values()) {
      resolver(frame);
    }
    this.pendingFrameResolvers.clear();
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
    this.updateThroughputEstimate();
  }

  private updateThroughputEstimate(): void {
    if (this.metadata) {
      const kbps = (this.metadata.symbolSize * this.targetFps) / 1024;
      this.statRate.textContent = `${kbps.toFixed(1)} KB/s`;
      return;
    }
    if (this.pendingInput) {
      const kbps = (this.getChunkSize() * this.targetFps) / 1024;
      this.statRate.textContent = `${kbps.toFixed(1)} KB/s`;
      return;
    }
    this.statRate.textContent = '0.0 KB/s';
  }

  start(): void {
    if (!this.hasLoadedFile || this.isEncoding || this.isPlaying) return;
    this.hideBanner();
    this.isPlaying = true;
    this.lastFrameTime = 0;
    this.frameInFlight = false;
    this.btnStartPause.textContent = 'PAUSE STREAM';
    this.btnStartPause.classList.add('active-stream');
    this.statusText.textContent = `Streaming RaptorQ fountain codes at ${this.targetFps} FPS. Receiver can join at any frame.`;
    void this.requestWakeLock();
    this.schedulePlaybackLoop();
  }

  pause(): void {
    this.isPlaying = false;
    this.frameInFlight = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.releaseWakeLock();
    if (this.hasLoadedFile && !this.isEncoding) {
      this.btnStartPause.textContent = 'RESUME STREAM';
      this.btnStartPause.classList.remove('active-stream');
      this.statusText.textContent = `Paused at frame #${this.currentIndex}.`;
    }
  }

  reset(): void {
    const gen = ++this.generationId;
    if (this.isEncoding) {
      this.respawnWorker();
    } else {
      this.postToWorker({ type: 'reset', generationId: gen });
    }
    this.hideBanner();
    this.clearLoadedState();
    this.statusText.textContent =
      'Select or drop any file to initialize the Rust/WASM RaptorQ fountain encoder.';
  }

  private schedulePlaybackLoop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
    }
    const tick = (now: number) => {
      if (!this.isPlaying || !this.hasLoadedFile || this.isEncoding) {
        this.rafId = null;
        return;
      }

      const intervalMs = 1000 / Math.max(1, this.targetFps);
      if (!this.frameInFlight && (this.lastFrameTime === 0 || now - this.lastFrameTime >= intervalMs)) {
        this.lastFrameTime = now;
        const indexToRender = this.currentIndex;
        this.currentIndex += 1;
        this.requestFrameFromWorker(indexToRender);
      }

      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  private requestFrameFromWorker(index: number): Promise<QrFrame | null> {
    if (!this.hasLoadedFile || this.isEncoding) {
      return Promise.resolve(null);
    }

    const requestId = ++this.frameRequestId;
    this.frameInFlight = true;

    return new Promise<QrFrame | null>((resolve) => {
      this.pendingFrameResolvers.set(requestId, resolve);
      this.postToWorker({
        type: 'frame-at',
        generationId: this.generationId,
        index,
        requestId,
      });
    });
  }

  renderFrameAt(index: number): Promise<QrFrame | null> {
    return this.requestFrameFromWorker(index);
  }

  private applyRenderedFrame(frame: QrFrame): void {
    if (!this.metadata) return;
    this.drawQrMatrix(frame);

    const k = this.metadata.totalSourcePackets;
    this.statFrame.textContent = frame.isRepair
      ? `#${frame.packetIndex} (R+${frame.packetIndex - k + 1})`
      : `#${frame.packetIndex + 1} / ${k}`;
    this.statMode.textContent = frame.isRepair ? 'RAPTORQ REPAIR' : 'SYSTEMATIC';
    this.statMode.dataset.mode = frame.isRepair ? 'repair' : 'systematic';
    this.statQrDim.textContent = `${frame.width}×${frame.width} (${frame.wireBytes} B)`;
  }

  private drawQrMatrix(frame: QrFrame): void {
    const quietZone = 4; // Spec-compliant 4-module pure white quiet zone
    const w = frame.width;
    const totalModules = w + quietZone * 2;
    const targetPx = 480;
    const scale = Math.max(2, Math.floor(targetPx / totalModules));
    const canvasDim = totalModules * scale;

    if (this.canvas.width !== canvasDim || this.canvas.height !== canvasDim) {
      this.canvas.width = canvasDim;
      this.canvas.height = canvasDim;
      this.qrImageData = null;
      this.qrImageDataU32 = null;
    }

    if (!this.qrImageData || !this.qrImageDataU32 || this.qrImageData.width !== canvasDim) {
      this.qrImageData = this.ctx.createImageData(canvasDim, canvasDim);
      this.qrImageDataU32 = new Uint32Array(this.qrImageData.data.buffer);
    }

    const pixels = this.qrImageDataU32;
    pixels.fill(WHITE_PIXEL_U32);

    const modules = frame.modules;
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
  }

  private drawIdlePlaceholder(
    subtitle = 'Select a file to emit RaptorQ QR stream',
  ): void {
    const dim = 420;
    this.canvas.width = dim;
    this.canvas.height = dim;
    this.qrImageData = null;
    this.qrImageDataU32 = null;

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
    this.ctx.fillText('AIRGAP OPTICAL VIEWPORT', dim / 2, dim / 2 - 14);
    this.ctx.fillStyle = '#57606a';
    this.ctx.font = '13px ui-monospace, SFMono-Regular, Menlo, monospace';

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
  }

  getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  getMetadata(): TxMetadata | null {
    return this.metadata;
  }

  destroy(): void {
    this.pause();
    this.resolveAllPendingLoads();
    this.resolveAllPendingFrames(null);
    try {
      this.worker.terminate();
    } catch {
      // Ignore
    }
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
