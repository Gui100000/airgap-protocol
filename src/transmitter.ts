import type {
  EccLevel,
  EncodeWorkerRequest,
  EncodeWorkerResponse,
  QrFrame,
  TransferableQrFrame,
  TxMetadata,
} from './types.ts';
import { prepareTransmitterPayload, type ZipEntrySummary } from './zip-bundle.ts';

const LOOKAHEAD_CAPACITY = 16;
const LOOKAHEAD_LOW_WATER = 8;
const LOOKAHEAD_BATCH_SIZE = 4;
const LOOKAHEAD_RAMP_BATCH_SIZE = 2;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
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
  private bundleNotice: HTMLElement | null;
  private bundleTitle: HTMLElement | null;
  private bundleFileList: HTMLElement | null;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;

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

  private worker: Worker;
  private generation = 0;
  private encoderReady = false;
  private resumeAfterInit = false;

  private currentFile: { bytes: Uint8Array; name: string; mime: string } | null = null;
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
    { generation: number; resolve: (frame: QrFrame | null) => void }
  >();

  private isPlaying = false;
  private currentIndex = 0;
  private targetFps = 10;
  private timerId: number | null = null;
  private wakeLock: WakeLockSentinel | null = null;

  constructor(options?: TransmitterControllerOptions) {
    this.fileInput = document.getElementById('txFileInput') as HTMLInputElement;
    this.dropzone = document.getElementById('txDropzone') as HTMLElement;
    this.bundleNotice = document.getElementById('txBundleNotice');
    this.bundleTitle = document.getElementById('txBundleTitle');
    this.bundleFileList = document.getElementById('txBundleFileList');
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
    this.bindEvents();
    this.drawIdlePlaceholder();
  }

  private postToWorker(msg: EncodeWorkerRequest, transfer: Transferable[] = []): void {
    this.worker.postMessage(msg, transfer);
  }

  private bindEvents(): void {
    this.fileInput.addEventListener('change', () => {
      const files = Array.from(this.fileInput.files ?? []);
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
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length > 0) {
        void this.loadFiles(files);
      }
    });

    // Support Ctrl+V / Cmd+V clipboard paste when TX tab is active
    window.addEventListener('paste', (e) => {
      const txPanel = document.getElementById('panel-tx');
      if (!txPanel || !txPanel.classList.contains('active')) return;
      const files = Array.from(e.clipboardData?.files ?? []);
      if (files.length > 0) {
        void this.loadFiles(files);
        return;
      }
      const text = e.clipboardData?.getData('text/plain');
      if (text && text.length > 0) {
        this.hideBundleNotice();
        const bytes = new TextEncoder().encode(text);
        void this.loadBytes(bytes, 'clipboard.txt', 'text/plain');
      }
    });

    this.fpsSlider.addEventListener('input', () => {
      this.targetFps = Number(this.fpsSlider.value) || 10;
      this.fpsValue.textContent = `${this.targetFps} FPS`;
      if (this.isPlaying) {
        this.restartTimer();
      }
      this.updateThroughputEstimate();
    });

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

  async loadFiles(files: File[]): Promise<void> {
    if (files.length === 0) return;

    if (files.length === 1) {
      this.hideBundleNotice();
      await this.loadFile(files[0]);
      return;
    }

    this.pause();
    this.statusText.textContent = `Bundling ${files.length} files into a ZIP archive...`;

    const entries: Array<{ name: string; bytes: Uint8Array; mime: string; modifiedAt: Date }> = [];
    for (const file of files) {
      try {
        const buffer = await file.arrayBuffer();
        entries.push({
          name: file.name || 'file',
          bytes: new Uint8Array(buffer),
          mime: file.type || 'application/octet-stream',
          modifiedAt: file.lastModified ? new Date(file.lastModified) : new Date(),
        });
      } catch {
        this.hideBundleNotice();
        this.statusText.textContent = `Unable to read "${file.name || 'dropped item'}" — folders cannot be bundled directly. Select individual files instead.`;
        return;
      }
    }

    const payload = prepareTransmitterPayload(entries);
    if (!payload) return;

    this.renderBundleNotice(payload.name, payload.bundledFiles);
    await this.loadBytes(payload.bytes, payload.name, payload.mime);
  }

  async loadFile(file: File): Promise<void> {
    this.hideBundleNotice();
    try {
      const buffer = await file.arrayBuffer();
      await this.loadBytes(
        new Uint8Array(buffer),
        file.name,
        file.type || 'application/octet-stream',
      );
    } catch {
      this.statusText.textContent = `Unable to read "${file.name || 'dropped item'}" — folders cannot be transmitted directly. Select individual files instead.`;
    }
  }

  private renderBundleNotice(archiveName: string, files: ZipEntrySummary[]): void {
    if (!this.bundleNotice || !this.bundleTitle || !this.bundleFileList) return;
    this.bundleTitle.textContent = `Bundled ${files.length} files into ${archiveName}`;
    this.bundleFileList.textContent = '';

    files.forEach((entry, index) => {
      if (index > 0) {
        const sep = document.createElement('span');
        sep.className = 'bundle-notice-sep';
        sep.textContent = '·';
        sep.setAttribute('aria-hidden', 'true');
        this.bundleFileList!.appendChild(sep);
      }
      const item = document.createElement('span');
      item.textContent = `${entry.name} (${formatBytes(entry.size)})`;
      this.bundleFileList!.appendChild(item);
    });

    this.bundleNotice.classList.add('visible');
  }

  private hideBundleNotice(): void {
    if (this.bundleNotice) {
      this.bundleNotice.classList.remove('visible');
    }
    if (this.bundleTitle) {
      this.bundleTitle.textContent = '';
    }
    if (this.bundleFileList) {
      this.bundleFileList.textContent = '';
    }
  }

  async loadBytes(bytes: Uint8Array, name: string, mime: string): Promise<void> {
    this.resumeAfterInit = false;
    this.pause();
    this.currentFile = { bytes, name, mime };
    this.statusText.textContent = 'Packaging file & initializing RaptorQ WASM encoder...';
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
    this.statusText.textContent = 'Packaging file & initializing RaptorQ WASM encoder...';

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
      this.clearLookaheadBuffer();

      const frame0 = fromTransferableFrame(msg.initialFrame);
      this.enqueueFrame(frame0);
      this.nextPrefetchIndex = 1;

      this.renderMetadata(this.metadata);
      this.btnStartPause.disabled = false;
      this.btnStepPrev.disabled = false;
      this.btnStepNext.disabled = false;
      this.btnReset.disabled = false;
      this.btnStartPause.textContent = 'START QR STREAM';

      // Render frame 0 immediately so the user can align the receiver camera.
      this.renderFrame(frame0);
      this.statusText.textContent = `Ready to stream ${this.metadata.totalSourcePackets} source blocks + unlimited RaptorQ repair packets.`;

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

  start(): void {
    if (!this.encoderReady || this.isPlaying) return;
    this.resumeAfterInit = false;
    this.isPlaying = true;
    this.btnStartPause.textContent = 'PAUSE STREAM';
    this.btnStartPause.classList.add('active-stream');
    this.statusText.textContent = `Streaming RaptorQ fountain codes at ${this.targetFps} FPS. Receiver can join at any frame.`;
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
      this.btnStartPause.textContent = 'RESUME STREAM';
      this.btnStartPause.classList.remove('active-stream');
      this.statusText.textContent = `Paused at frame #${this.currentIndex}.`;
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
    this.currentIndex = 0;
    this.fileInput.value = '';
    this.hideBundleNotice();
    this.metaCard.style.display = 'none';
    this.btnStartPause.disabled = true;
    this.btnStepPrev.disabled = true;
    this.btnStepNext.disabled = true;
    this.btnReset.disabled = true;
    this.btnStartPause.textContent = 'START QR STREAM';
    this.btnStartPause.classList.remove('active-stream');
    this.statFrame.textContent = '—';
    this.statMode.textContent = 'IDLE';
    this.statRate.textContent = '0.0 KB/s';
    this.statQrDim.textContent = '—';
    this.statusText.textContent = 'Select or drop any file to initialize the Rust/WASM RaptorQ fountain encoder.';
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
