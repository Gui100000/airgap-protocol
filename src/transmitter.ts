import { announceAssertive, announcePolite, updateCanvasDescription } from './a11y.ts';
import type { EccLevel, QrFrame, TxMetadata } from './types.ts';
import { ensureWasmReady, WasmTransmitter } from './wasm-bridge.ts';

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
  private highFpsWarned = false;
  private lastCanvasPhase: string | null = null;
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

  async loadFile(file: File): Promise<void> {
    const buffer = await file.arrayBuffer();
    await this.loadBytes(
      new Uint8Array(buffer),
      file.name,
      file.type || 'application/octet-stream',
    );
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
    this.pause();
    this.currentFile = { bytes, name, mime };
    this.setStatus('Packaging file & initializing RaptorQ WASM encoder...', 'polite', 'tx-status');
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
      this.lastCanvasPhase = null;

      this.renderMetadata(this.metadata);
      this.btnStartPause.disabled = false;
      this.btnStepPrev.disabled = false;
      this.btnStepNext.disabled = false;
      this.btnReset.disabled = false;
      this.btnStartPause.textContent = 'START QR STREAM';

      // Render frame 0 immediately so the user can align the receiver camera.
      this.renderFrameAt(0);
      this.updateCanvasA11y(
        'ready',
        `Showing frame #1 of ${this.metadata.totalSourcePackets} source blocks.`,
      );
      this.setStatus(
        `Ready to stream ${this.metadata.totalSourcePackets} source blocks + unlimited RaptorQ repair packets.`,
        'polite',
        'tx-status',
      );
    } catch (err) {
      this.setStatus(
        `Encoder error: ${err instanceof Error ? err.message : String(err)}`,
        'assertive',
        'tx-error',
      );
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
    this.setStatus(
      `Streaming RaptorQ fountain codes at ${this.targetFps} FPS. Receiver can join at any frame.`,
      'polite',
      'tx-status',
    );
    this.updateCanvasA11y('streaming');
    void this.requestWakeLock();
    this.restartTimer();
  }

  pause(): void {
    const wasPlaying = this.isPlaying;
    this.isPlaying = false;
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    this.releaseWakeLock();
    if (this.wasmTx) {
      this.btnStartPause.textContent = 'RESUME STREAM';
      this.btnStartPause.classList.remove('active-stream');
      if (wasPlaying) {
        this.setStatus(`Paused at frame #${this.currentIndex}.`, 'polite', 'tx-status');
        this.updateCanvasA11y('paused');
      } else {
        this.statusText.textContent = `Paused at frame #${this.currentIndex}.`;
      }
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
    this.lastCanvasPhase = null;
    this.fileInput.value = '';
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
    this.setStatus(
      'Select or drop any file to initialize the Rust/WASM RaptorQ fountain encoder.',
      'polite',
      'tx-status',
    );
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
      const phaseLabel = frame.isRepair ? 'RaptorQ repair frame' : `source block #${frame.packetIndex + 1} of ${k}`;
      this.updateCanvasA11y('paused', `Displaying ${phaseLabel}.`);
    }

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
    this.updateCanvasA11y('idle');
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
