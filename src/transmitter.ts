import { i18n } from './i18n.ts';
import { logger } from './logger.ts';
import type { EccLevel, QrFrame, TxMetadata } from './types.ts';
import { ensureWasmReady, WasmTransmitter } from './wasm-bridge.ts';

export type TxState = 'IDLE' | 'READY' | 'STREAMING' | 'PAUSED';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function isEditableElement(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  return tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT';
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

  private txState: TxState = 'IDLE';
  private isPlaying = false;
  private currentIndex = 0;
  private targetFps = 10;
  private timerId: number | null = null;
  private wakeLock: WakeLockSentinel | null = null;
  private textEncoder = new TextEncoder();

  constructor() {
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
    this.updateTextControlsState();
    this.drawIdlePlaceholder();

    i18n.subscribe(() => {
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
      if (this.isLocked()) return;
      if (isEditableElement(e.target) || isEditableElement(document.activeElement)) return;

      const itemFile = e.clipboardData?.files?.[0];
      if (itemFile) {
        void this.loadFile(itemFile);
        return;
      }
      const text = e.clipboardData?.getData('text/plain');
      if (text && text.length > 0) {
        const bytes = this.textEncoder.encode(text);
        void this.loadBytes(bytes, 'clipboard.txt', 'text/plain;charset=utf-8').then(() => {
          this.statusText.textContent = i18n.t('clipboardLoadedNotice', { bytes: bytes.length });
          logger.info('TX', `Loaded pasted clipboard payload (${bytes.length} bytes).`);
        });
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

  async loadBytes(bytes: Uint8Array, name: string, mime: string): Promise<void> {
    this.stopTimerAndWakeLock();
    this.txState = 'READY';
    this.currentFile = { bytes, name, mime };
    this.statusText.textContent = i18n.t('txStatusEncoding');
    this.updateTextControlsState();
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
      this.txState = 'READY';

      this.renderMetadata(this.metadata);
      this.btnStartPause.disabled = false;
      this.btnStepPrev.disabled = false;
      this.btnStepNext.disabled = false;
      this.btnReset.disabled = false;
      this.btnStartPause.textContent = i18n.t('btnStartStream');
      this.btnStartPause.classList.remove('active-stream');
      this.updateTextControlsState();

      // Render frame 0 immediately so the user can align the receiver camera.
      this.renderFrameAt(0);
      this.statusText.textContent = i18n.t('txStatusReady', {
        packets: this.metadata.totalSourcePackets,
      });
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

  private stopTimerAndWakeLock(): void {
    this.isPlaying = false;
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    this.releaseWakeLock();
  }

  start(): void {
    if (!this.wasmTx || this.isPlaying) return;
    this.isPlaying = true;
    this.txState = 'STREAMING';
    this.btnStartPause.textContent = i18n.t('btnPauseStream');
    this.btnStartPause.classList.add('active-stream');
    this.statusText.textContent = i18n.t('txStatusStreaming', { fps: this.targetFps });
    this.updateTextControlsState();
    void this.requestWakeLock();
    this.restartTimer();
  }

  pause(): void {
    const wasActive = this.isPlaying || this.txState === 'PAUSED';
    this.stopTimerAndWakeLock();
    if (this.wasmTx && wasActive) {
      this.txState = 'PAUSED';
      this.btnStartPause.textContent = i18n.t('btnResumeStream');
      this.btnStartPause.classList.remove('active-stream');
      this.statusText.textContent = i18n.t('txStatusPaused', { frame: this.currentIndex });
      this.updateTextControlsState();
    }
  }

  reset(): void {
    this.stopTimerAndWakeLock();
    if (this.wasmTx) {
      this.wasmTx.free();
      this.wasmTx = null;
    }
    this.currentFile = null;
    this.metadata = null;
    this.currentIndex = 0;
    this.txState = 'IDLE';
    this.fileInput.value = '';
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
    this.statusText.textContent = i18n.t('txStatusIdle');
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
