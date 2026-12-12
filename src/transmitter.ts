import { appI18n } from './i18n.ts';
import { showToast } from './toast.ts';
import type { EccLevel, QrFrame, TxMetadata } from './types.ts';
import { ensureWasmReady, WasmTransmitter } from './wasm-bridge.ts';

const MAX_TX_BYTES = 100 * 1024 * 1024;
const WARN_TX_BYTES = 30 * 1024 * 1024;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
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

  private currentFile: { bytes: Uint8Array; name: string; mime: string } | null = null;
  private wasmTx: WasmTransmitter | null = null;
  private metadata: TxMetadata | null = null;

  private isPlaying = false;
  private currentIndex = 0;
  private targetFps = 10;
  private timerId: number | null = null;
  private wakeLock: WakeLockSentinel | null = null;

  constructor() {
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

    this.targetFps = Number(this.fpsSlider.value) || 10;
    this.updateFpsWarning();
    this.bindEvents();
    this.drawIdlePlaceholder();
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

    this.fpsSlider.addEventListener('input', () => {
      this.targetFps = Number(this.fpsSlider.value) || 10;
      this.fpsValue.textContent = `${this.targetFps} FPS`;
      this.updateFpsWarning();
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
        const wasPlaying = this.isPlaying;
        this.pause();
        void this.initializeEncoder().then(() => {
          if (wasPlaying) this.start();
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
      if (!this.wasmTx) return;
      this.pause();
      this.currentIndex = Math.max(0, this.currentIndex - 1);
      this.renderFrameAt(this.currentIndex);
    });

    this.btnStepNext.addEventListener('click', () => {
      if (!this.wasmTx) return;
      this.pause();
      this.currentIndex += 1;
      this.renderFrameAt(this.currentIndex);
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
    const bannerMsg = appI18n.t('errorOver100Mb', { size: formatted });
    const toastMsg = appI18n.t('toastUploadSkipped', { size: formatted });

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
    if (file.size > MAX_TX_BYTES) {
      this.showSizeError(file.size);
      return;
    }

    const buffer = await file.arrayBuffer();
    await this.loadBytes(
      new Uint8Array(buffer),
      file.name,
      file.type || 'application/octet-stream',
    );
  }

  async loadBytes(bytes: Uint8Array, name: string, mime: string): Promise<void> {
    if (bytes.byteLength > MAX_TX_BYTES) {
      this.showSizeError(bytes.byteLength);
      return;
    }

    this.clearSizeBanners();
    if (bytes.byteLength > WARN_TX_BYTES && this.sizeWarningBanner) {
      const msgEl = this.sizeWarningBanner.querySelector<HTMLElement>('[data-banner-message]');
      const warnText = appI18n.t('warnOver30Mb');
      if (msgEl) {
        msgEl.textContent = warnText;
      } else {
        this.sizeWarningBanner.textContent = warnText;
      }
      this.sizeWarningBanner.style.display = 'flex';
    }

    this.pause();
    this.currentFile = { bytes, name, mime };
    this.statusText.textContent = 'Packaging file & initializing RaptorQ WASM encoder...';
    await this.initializeEncoder();
  }

  private async initializeEncoder(): Promise<void> {
    if (!this.currentFile) return;

    try {
      await ensureWasmReady();
      if (this.wasmTx) {
        this.wasmTx.free();
        this.wasmTx = null;
      }

      const chunkSize = Number(this.chunkSelect.value) || 650;
      const ecc = (this.eccSelect.value || 'L') as EccLevel;

      this.wasmTx = new WasmTransmitter(
        this.currentFile.bytes,
        this.currentFile.name,
        this.currentFile.mime,
        chunkSize,
        ecc,
      );

      this.metadata = this.wasmTx.metadata() as TxMetadata;
      this.currentIndex = 0;

      this.renderMetadata(this.metadata);
      this.btnStartPause.disabled = false;
      this.btnStepPrev.disabled = false;
      this.btnStepNext.disabled = false;
      this.btnReset.disabled = false;
      this.btnStartPause.textContent = 'START QR STREAM';

      // Render frame 0 immediately so the user can align the receiver camera.
      this.renderFrameAt(0);
      this.statusText.textContent = `Ready to stream ${this.metadata.totalSourcePackets} source blocks + unlimited RaptorQ repair packets.`;
    } catch (err) {
      this.statusText.textContent = `Encoder error: ${err instanceof Error ? err.message : String(err)}`;
    }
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
    if (!this.wasmTx || this.isPlaying) return;
    this.isPlaying = true;
    this.btnStartPause.textContent = 'PAUSE STREAM';
    this.btnStartPause.classList.add('active-stream');
    this.statusText.textContent = `Streaming RaptorQ fountain codes at ${this.targetFps} FPS. Receiver can join at any frame.`;
    void this.requestWakeLock();
    this.restartTimer();
  }

  pause(): void {
    this.isPlaying = false;
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    this.releaseWakeLock();
    if (this.wasmTx) {
      this.btnStartPause.textContent = 'RESUME STREAM';
      this.btnStartPause.classList.remove('active-stream');
      this.statusText.textContent = `Paused at frame #${this.currentIndex}.`;
    }
  }

  reset(): void {
    this.pause();
    if (this.wasmTx) {
      this.wasmTx.free();
      this.wasmTx = null;
    }
    this.currentFile = null;
    this.metadata = null;
    this.currentIndex = 0;
    this.fileInput.value = '';
    this.clearSizeBanners();
    this.metaCard.style.display = 'none';
    this.btnStartPause.disabled = true;
    this.btnStepPrev.disabled = true;
    this.btnStepNext.disabled = true;
    this.btnReset.disabled = true;
    this.btnStartPause.textContent = 'START QR STREAM';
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
      if (!this.isPlaying || !this.wasmTx) return;
      this.renderFrameAt(this.currentIndex);
      this.currentIndex += 1;
    }, intervalMs);
  }

  renderFrameAt(index: number): QrFrame | null {
    if (!this.wasmTx || !this.metadata) return null;
    const frame = this.wasmTx.frame_at(index) as QrFrame;
    this.drawQrMatrix(frame);

    const k = this.metadata.totalSourcePackets;
    this.statFrame.textContent = frame.isRepair
      ? `#${frame.packetIndex} (R+${frame.packetIndex - k + 1})`
      : `#${frame.packetIndex + 1} / ${k}`;
    this.statMode.textContent = frame.isRepair ? 'RAPTORQ REPAIR' : 'SYSTEMATIC';
    this.statMode.dataset.mode = frame.isRepair ? 'repair' : 'systematic';
    this.statQrDim.textContent = `${frame.width}×${frame.width} (${frame.wireBytes} B)`;
    return frame;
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
