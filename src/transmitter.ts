import type { I18nManager } from './i18n.ts';
import type { EccLevel, QrFrame, TxMetadata } from './types.ts';
import { ensureWasmReady, WasmTransmitter } from './wasm-bridge.ts';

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

export class TransmitterController {
  private i18n: I18nManager;
  private fileInput: HTMLInputElement;
  private dropzone: HTMLElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private standardQrStage: HTMLElement;

  private metaCard: HTMLElement;
  private metaFilename: HTMLElement;
  private metaMime: HTMLElement;
  private metaSize: HTMLElement;
  private metaCompressed: HTMLElement;
  private metaPackets: HTMLElement;
  private metaSha: HTMLElement;

  private fpsSlider: HTMLInputElement;
  private fpsValue: HTMLElement;
  private lockedSettingsArea: HTMLElement;
  private lockedNotice: HTMLElement;
  private chunkSelect: HTMLSelectElement;
  private eccSelect: HTMLSelectElement;

  private btnStartPause: HTMLButtonElement;
  private btnStepPrev: HTMLButtonElement;
  private btnStepNext: HTMLButtonElement;
  private btnReset: HTMLButtonElement;
  private btnMaximizeQr: HTMLButtonElement;

  private statusText: HTMLElement;
  private statFrame: HTMLElement;
  private statMode: HTMLElement;
  private statEta: HTMLElement;
  private statRate: HTMLElement;
  private statQrDim: HTMLElement;

  // Focus Modal elements
  private focusModal: HTMLElement;
  private focusQrStage: HTMLElement;
  private focusCloseBtn: HTMLButtonElement;
  private focusStartPauseBtn: HTMLButtonElement;
  private focusFpsSlider: HTMLInputElement;
  private focusFpsValue: HTMLElement;
  private focusStatusPill: HTMLElement;
  private focusStatusText: HTMLElement;
  private focusEta: HTMLElement;

  private currentFile: { bytes: Uint8Array; name: string; mime: string } | null = null;
  private wasmTx: WasmTransmitter | null = null;
  private metadata: TxMetadata | null = null;
  private lastFrame: QrFrame | null = null;

  private isPlaying = false;
  private hasActiveSession = false;
  private isFocusOpen = false;
  private currentIndex = 0;
  private targetFps = 10;
  private timerId: number | null = null;
  private lockedNoticeTimerId: number | null = null;
  private resizeRafId: number | null = null;
  private wakeLock: WakeLockSentinel | null = null;

  constructor(i18n: I18nManager) {
    this.i18n = i18n;
    this.fileInput = document.getElementById('txFileInput') as HTMLInputElement;
    this.dropzone = document.getElementById('txDropzone') as HTMLElement;
    this.canvas = document.getElementById('txQrCanvas') as HTMLCanvasElement;
    this.standardQrStage = document.getElementById('txStandardQrStage') as HTMLElement;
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
    this.lockedSettingsArea = document.getElementById('txLockedSettingsArea') as HTMLElement;
    this.lockedNotice = document.getElementById('txLockedNotice') as HTMLElement;
    this.chunkSelect = document.getElementById('txChunkSelect') as HTMLSelectElement;
    this.eccSelect = document.getElementById('txEccSelect') as HTMLSelectElement;

    this.btnStartPause = document.getElementById('txBtnStartPause') as HTMLButtonElement;
    this.btnStepPrev = document.getElementById('txBtnStepPrev') as HTMLButtonElement;
    this.btnStepNext = document.getElementById('txBtnStepNext') as HTMLButtonElement;
    this.btnReset = document.getElementById('txBtnReset') as HTMLButtonElement;
    this.btnMaximizeQr = document.getElementById('txBtnMaximizeQr') as HTMLButtonElement;

    this.statusText = document.getElementById('txStatusText') as HTMLElement;
    this.statFrame = document.getElementById('txStatFrame') as HTMLElement;
    this.statMode = document.getElementById('txStatMode') as HTMLElement;
    this.statEta = document.getElementById('txTelemetryEta') as HTMLElement;
    this.statRate = document.getElementById('txStatRate') as HTMLElement;
    this.statQrDim = document.getElementById('txStatQrDim') as HTMLElement;

    this.focusModal = document.getElementById('qrFocusModal') as HTMLElement;
    this.focusQrStage = document.getElementById('txFocusQrStage') as HTMLElement;
    this.focusCloseBtn = document.getElementById('txFocusCloseBtn') as HTMLButtonElement;
    this.focusStartPauseBtn = document.getElementById('txFocusStartPauseBtn') as HTMLButtonElement;
    this.focusFpsSlider = document.getElementById('txFocusFpsSlider') as HTMLInputElement;
    this.focusFpsValue = document.getElementById('txFocusFpsValue') as HTMLElement;
    this.focusStatusPill = document.getElementById('txFocusStatusPill') as HTMLElement;
    this.focusStatusText = document.getElementById('txFocusStatusText') as HTMLElement;
    this.focusEta = document.getElementById('txFocusEta') as HTMLElement;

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

    this.focusFpsSlider.addEventListener('input', () => {
      handleFpsChange(this.focusFpsSlider.value);
    });

    this.lockedSettingsArea.addEventListener('click', () => {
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
        void this.initializeEncoder();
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
    this.focusStartPauseBtn.addEventListener('click', togglePlayPause);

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

    this.btnMaximizeQr.addEventListener('click', () => {
      this.openFocusModal();
    });

    this.focusCloseBtn.addEventListener('click', () => {
      this.closeFocusModal();
    });

    this.focusModal.addEventListener('click', (e) => {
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
      if (this.resizeRafId !== null) {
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
    if (!this.lockedNotice.hidden) {
      this.lockedNotice.textContent = this.i18n.t('settingsLockedToast');
    }
    if (!this.wasmTx) {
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
    this.focusFpsSlider.value = valStr;
    this.fpsValue.textContent = label;
    this.focusFpsValue.textContent = label;
  }

  private updateEncodingLockState(): void {
    const locked = this.hasActiveSession;
    this.chunkSelect.disabled = locked;
    this.eccSelect.disabled = locked;
    this.lockedSettingsArea.classList.toggle('is-locked', locked);
    this.lockedSettingsArea.setAttribute('aria-disabled', String(locked));
    if (!locked) {
      this.hideLockedNotice();
    }
  }

  private showLockedNotice(): void {
    this.lockedNotice.textContent = this.i18n.t('settingsLockedToast');
    this.lockedNotice.hidden = false;
    if (this.lockedNoticeTimerId !== null) {
      window.clearTimeout(this.lockedNoticeTimerId);
    }
    this.lockedNoticeTimerId = window.setTimeout(() => {
      this.hideLockedNotice();
    }, 5000);
  }

  private hideLockedNotice(): void {
    this.lockedNotice.hidden = true;
    if (this.lockedNoticeTimerId !== null) {
      window.clearTimeout(this.lockedNoticeTimerId);
      this.lockedNoticeTimerId = null;
    }
  }

  private syncActionButtons(): void {
    const hasEncoder = Boolean(this.wasmTx);
    this.btnStartPause.disabled = !hasEncoder;
    this.focusStartPauseBtn.disabled = !hasEncoder;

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
    this.focusStartPauseBtn.textContent = label;
  }

  private syncFocusStatusBadge(): void {
    let state: 'streaming' | 'paused' | 'ready' | 'idle' = 'idle';
    let prefix = this.i18n.t('badgeIdle');

    if (this.isPlaying) {
      state = 'streaming';
      prefix = this.i18n.t('badgeStreaming');
    } else if (this.hasActiveSession && this.wasmTx) {
      state = 'paused';
      prefix = this.i18n.t('badgePaused');
    } else if (this.wasmTx) {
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
    if (this.isFocusOpen) return;
    this.isFocusOpen = true;
    this.focusModal.hidden = false;
    document.body.classList.add('qr-focus-open');
    this.focusQrStage.appendChild(this.canvas);
    this.syncFpsDisplays();
    this.syncActionButtons();
    this.syncFocusStatusBadge();
    this.updateThroughputAndEta();
    this.redrawCurrentOrPlaceholder();
    window.requestAnimationFrame(() => {
      if (this.isFocusOpen) {
        this.redrawCurrentOrPlaceholder();
      }
    });
  }

  closeFocusModal(): void {
    if (!this.isFocusOpen) return;
    this.isFocusOpen = false;
    this.standardQrStage.appendChild(this.canvas);
    this.focusModal.hidden = true;
    document.body.classList.remove('qr-focus-open');
    this.redrawCurrentOrPlaceholder();
    this.btnMaximizeQr.focus();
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
    this.pause();
    this.hasActiveSession = false;
    this.updateEncodingLockState();
    this.currentFile = { bytes, name, mime };
    this.statusText.textContent = this.i18n.t('statusPackaging');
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
      this.hasActiveSession = false;
      this.updateEncodingLockState();

      this.renderMetadata(this.metadata);
      this.btnStepPrev.disabled = false;
      this.btnStepNext.disabled = false;
      this.btnReset.disabled = false;
      this.syncActionButtons();

      // Render frame 0 immediately so the user can align the receiver camera.
      this.renderFrameAt(0);
      this.statusText.textContent = this.i18n.t('statusReady', {
        k: this.metadata.totalSourcePackets,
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
    this.updateThroughputAndEta();
  }

  private updateThroughputAndEta(): void {
    if (!this.metadata) {
      this.statRate.textContent = '0.0 KB/s';
      this.statEta.textContent = '0:00';
      this.focusEta.textContent = '0:00';
      return;
    }
    const kbps = (this.metadata.symbolSize * this.targetFps) / 1024;
    this.statRate.textContent = `${kbps.toFixed(1)} KB/s`;

    const etaStr = formatDuration(this.metadata.totalSourcePackets / this.targetFps);
    this.statEta.textContent = etaStr;
    this.focusEta.textContent = etaStr;
  }

  start(): void {
    if (!this.wasmTx || this.isPlaying) return;
    this.isPlaying = true;
    this.hasActiveSession = true;
    this.updateEncodingLockState();
    this.syncActionButtons();
    this.syncFocusStatusBadge();
    this.statusText.textContent = this.i18n.t('statusStreaming', { fps: this.targetFps });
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
      this.syncActionButtons();
      this.syncFocusStatusBadge();
      this.statusText.textContent = this.i18n.t('statusPaused', { index: this.currentIndex });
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
    this.statEta.textContent = '0:00';
    this.focusEta.textContent = '0:00';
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
      if (!this.isPlaying || !this.wasmTx) return;
      this.renderFrameAt(this.currentIndex);
      this.currentIndex += 1;
    }, intervalMs);
  }

  renderFrameAt(index: number): QrFrame | null {
    if (!this.wasmTx || !this.metadata) return null;
    const frame = this.wasmTx.frame_at(index) as QrFrame;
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
    return frame;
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
