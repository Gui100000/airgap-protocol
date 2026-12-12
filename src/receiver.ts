import { OpticalScanner } from './scanner.ts';
import type {
  ActiveDecoderBackend,
  DecoderPreference,
  IngestStatus,
  ReceiverState,
  ReconstructedFile,
} from './types.ts';
import { ensureWasmReady, WasmReceiver } from './wasm-bridge.ts';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export class ReceiverController {
  private cameraStage: HTMLElement;
  private video: HTMLVideoElement;
  private scanline: HTMLElement;
  private cameraSelect: HTMLSelectElement;
  private backendSelect: HTMLSelectElement;
  private btnStartCam: HTMLButtonElement;
  private btnStopCam: HTMLButtonElement;
  private btnTorch: HTMLButtonElement;
  private btnInvert: HTMLButtonElement;
  private btnReset: HTMLButtonElement;
  private snapshotInput: HTMLInputElement;
  private snapshotFeedback: HTMLElement;

  private statusText: HTMLElement;
  private backendBadge: HTMLElement;
  private statScanFps: HTMLElement;
  private statUnique: HTMLElement;
  private statDuplicates: HTMLElement;
  private statSession: HTMLElement;
  private progressBar: HTMLElement;
  private progressLabel: HTMLElement;
  private constellationCanvas: HTMLCanvasElement;

  private completionCard: HTMLElement;
  private completionHeader: HTMLElement;
  private completionFile: HTMLElement;
  private completionMime: HTMLElement;
  private completionSize: HTMLElement;
  private completionSha: HTMLElement;
  private completionComputedRow: HTMLElement;
  private completionComputedSha: HTMLElement;
  private btnDownload: HTMLButtonElement;
  private btnNewTransfer: HTMLButtonElement;

  private scanner: OpticalScanner;
  private wasmRx: WasmReceiver | null = null;
  private rxState: ReceiverState = 'STANDBY';
  private reconstructed: ReconstructedFile | null = null;
  private lastDownloadUrl: string | null = null;
  private isCameraActive = false;
  private blockStates: Uint8Array = new Uint8Array(0);
  private constellationRafId: number | null = null;
  private audioCtx: AudioContext | null = null;

  constructor() {
    this.cameraStage = document.getElementById('rxCameraStage') as HTMLElement;
    this.video = document.getElementById('rxVideo') as HTMLVideoElement;
    this.scanline = document.getElementById('rxScanline') as HTMLElement;
    this.cameraSelect = document.getElementById('rxCameraSelect') as HTMLSelectElement;
    this.backendSelect = document.getElementById('rxBackendSelect') as HTMLSelectElement;
    this.btnStartCam = document.getElementById('rxBtnStartCam') as HTMLButtonElement;
    this.btnStopCam = document.getElementById('rxBtnStopCam') as HTMLButtonElement;
    this.btnTorch = document.getElementById('rxBtnTorch') as HTMLButtonElement;
    this.btnInvert = document.getElementById('rxBtnInvert') as HTMLButtonElement;
    this.btnReset = document.getElementById('rxBtnReset') as HTMLButtonElement;
    this.snapshotInput = document.getElementById('rxSnapshotInput') as HTMLInputElement;
    this.snapshotFeedback = document.getElementById('rxSnapshotFeedback') as HTMLElement;

    this.statusText = document.getElementById('rxStatusText') as HTMLElement;
    this.backendBadge = document.getElementById('rxBackendBadge') as HTMLElement;
    this.statScanFps = document.getElementById('rxStatScanFps') as HTMLElement;
    this.statUnique = document.getElementById('rxStatUnique') as HTMLElement;
    this.statDuplicates = document.getElementById('rxStatDuplicates') as HTMLElement;
    this.statSession = document.getElementById('rxStatSession') as HTMLElement;
    this.progressBar = document.getElementById('rxProgressBar') as HTMLElement;
    this.progressLabel = document.getElementById('rxProgressLabel') as HTMLElement;
    this.constellationCanvas = document.getElementById('rxConstellationCanvas') as HTMLCanvasElement;

    this.completionCard = document.getElementById('rxCompletionCard') as HTMLElement;
    this.completionHeader = document.getElementById('rxCompletionHeader') as HTMLElement;
    this.completionFile = document.getElementById('rxCompletionFile') as HTMLElement;
    this.completionMime = document.getElementById('rxCompletionMime') as HTMLElement;
    this.completionSize = document.getElementById('rxCompletionSize') as HTMLElement;
    this.completionSha = document.getElementById('rxCompletionSha') as HTMLElement;
    this.completionComputedRow = document.getElementById('rxCompletionComputedRow') as HTMLElement;
    this.completionComputedSha = document.getElementById('rxCompletionComputedSha') as HTMLElement;
    this.btnDownload = document.getElementById('rxBtnDownload') as HTMLButtonElement;
    this.btnNewTransfer = document.getElementById('rxBtnNewTransfer') as HTMLButtonElement;

    this.scanner = new OpticalScanner(this.video, {
      onQrDecoded: (text, backend, durationMs) => {
        this.updateBackendBadge(backend);
        void this.ingestQrText(text, backend, durationMs);
      },
      onBackendChange: (backend, nativeSupported) => {
        this.updateBackendBadge(backend, nativeSupported);
      },
      onScanMetrics: (scanFps, lastDecodeMs) => {
        this.statScanFps.textContent = `${scanFps} FPS (${lastDecodeMs.toFixed(1)} ms)`;
      },
      onError: (msg) => {
        this.transitionState('ERROR', msg);
      },
    });

    this.bindEvents();
    this.syncCameraControlAvailability();
    this.scheduleConstellationRender();
    void this.initWasmReceiver();
  }

  getState(): ReceiverState {
    return this.rxState;
  }

  private transitionState(next: ReceiverState, statusMessage?: string): void {
    this.rxState = next;
    this.cameraStage.dataset.state = next;

    const scanningActive = this.isCameraActive && (next === 'SCANNING' || next === 'RECEIVING');
    this.cameraStage.classList.toggle('is-scanning', scanningActive);
    this.scanline.classList.toggle('active', scanningActive);
    this.syncCameraControlAvailability();

    if (statusMessage) {
      this.statusText.textContent = statusMessage;
      return;
    }

    switch (next) {
      case 'STANDBY':
        this.statusText.textContent = 'Awaiting AirGap QR frames...';
        break;
      case 'SCANNING':
        this.statusText.textContent =
          'Scanning optical QR stream — align QR inside the reticle.';
        break;
      case 'RECEIVING':
        this.statusText.textContent = 'Receiving optical fountain packets...';
        break;
      case 'COMPLETED_VERIFIED':
        this.statusText.textContent =
          'File reconstructed bit-for-bit and SHA-256 integrity verified!';
        break;
      case 'COMPLETED_MISMATCH':
        this.statusText.textContent =
          'CRITICAL: SHA-256 integrity mismatch! Reconstructed file may be corrupted.';
        break;
      case 'ERROR':
        this.statusText.textContent = 'Receiver error encountered. Click Reset Session to recover.';
        break;
    }
  }

  private syncCameraControlAvailability(): void {
    const disabled = !this.isCameraActive;
    this.btnTorch.disabled = disabled;
    this.btnTorch.setAttribute('aria-disabled', String(disabled));
    this.btnInvert.disabled = disabled;
    this.btnInvert.setAttribute('aria-disabled', String(disabled));
  }

  private playTone(freq: number, type: OscillatorType, duration: number, gainPeak: number): void {
    try {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;
      if (!this.audioCtx) {
        this.audioCtx = new AudioCtor();
      }
      const ctx = this.audioCtx;
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, ctx.currentTime);
      gain.gain.setValueAtTime(gainPeak, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + duration);
    } catch {
      // Audio playback is best-effort and may be blocked before user gesture.
    }
  }

  private playSuccessChime(): void {
    this.playTone(523.25, 'triangle', 0.12, 0.12);
    setTimeout(() => this.playTone(659.25, 'triangle', 0.12, 0.12), 110);
    setTimeout(() => this.playTone(783.99, 'triangle', 0.15, 0.14), 220);
    setTimeout(() => this.playTone(1046.5, 'triangle', 0.3, 0.16), 330);
  }

  private playErrorTone(): void {
    this.playTone(220, 'sawtooth', 0.22, 0.14);
    setTimeout(() => this.playTone(165, 'sawtooth', 0.32, 0.16), 240);
  }

  private async initWasmReceiver(): Promise<void> {
    await ensureWasmReady();
    if (!this.wasmRx) {
      this.wasmRx = new WasmReceiver();
    }
  }

  private bindEvents(): void {
    this.btnStartCam.addEventListener('click', () => {
      void this.startCamera();
    });

    this.btnStopCam.addEventListener('click', () => {
      this.stopCamera();
    });

    this.cameraSelect.addEventListener('change', () => {
      if (this.isCameraActive) {
        void this.startCamera(this.cameraSelect.value || undefined);
      }
    });

    this.backendSelect.addEventListener('change', () => {
      const pref = this.backendSelect.value as DecoderPreference;
      this.scanner.setDecoderPreference(pref);
    });

    this.btnTorch.addEventListener('click', () => {
      if (!this.isCameraActive) return;
      void this.scanner.toggleTorch().then((on) => {
        this.btnTorch.textContent = on ? 'TORCH / FLASH: ON' : 'TORCH / FLASH';
        this.btnTorch.classList.toggle('active-toggle', on);
      });
    });

    this.btnInvert.addEventListener('click', () => {
      if (!this.isCameraActive) return;
      const next = !this.scanner.isInverted();
      this.scanner.setInverted(next);
      this.btnInvert.classList.toggle('active-toggle', next);
    });

    this.btnReset.addEventListener('click', () => {
      this.resetSession();
    });

    this.btnNewTransfer.addEventListener('click', () => {
      this.resetSession();
    });

    this.snapshotInput.addEventListener('change', () => {
      const files = this.snapshotInput.files;
      if (files && files.length > 0) {
        void this.processSnapshotFiles(Array.from(files));
      }
      this.snapshotInput.value = '';
    });

    this.btnDownload.addEventListener('click', () => {
      this.downloadReconstructed();
    });

    window.addEventListener('resize', () => {
      this.scheduleConstellationRender();
    });
  }

  async startCamera(deviceId?: string): Promise<void> {
    try {
      await this.initWasmReceiver();
      this.statusText.textContent = 'Requesting rear camera (720p, continuous autofocus)...';
      await this.scanner.startCamera(deviceId || this.cameraSelect.value || undefined);
      this.isCameraActive = true;
      this.btnStartCam.style.display = 'none';
      this.btnStopCam.style.display = 'block';
      this.transitionState(
        this.rxState === 'RECEIVING' ? 'RECEIVING' : 'SCANNING',
        'Scanning optical QR stream — align QR inside the reticle.',
      );
      await this.populateCameras();
    } catch (err) {
      this.isCameraActive = false;
      this.transitionState(
        'ERROR',
        `Camera error: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  stopCamera(): void {
    this.scanner.stopCamera();
    this.isCameraActive = false;
    this.btnStartCam.style.display = 'block';
    this.btnStopCam.style.display = 'none';
    this.btnTorch.textContent = 'TORCH / FLASH';
    this.btnTorch.classList.remove('active-toggle');
    this.btnInvert.classList.remove('active-toggle');
    this.statScanFps.textContent = '0 FPS';
    if (this.rxState === 'SCANNING' || this.rxState === 'RECEIVING') {
      this.transitionState('STANDBY');
    } else {
      this.cameraStage.classList.remove('is-scanning');
      this.scanline.classList.remove('active');
      this.syncCameraControlAvailability();
    }
  }

  private async populateCameras(): Promise<void> {
    const cams = await this.scanner.listCameras();
    if (cams.length <= 1) {
      this.cameraSelect.style.display = 'none';
      return;
    }
    const prev = this.cameraSelect.value;
    this.cameraSelect.innerHTML = '';
    cams.forEach((cam, idx) => {
      const opt = document.createElement('option');
      opt.value = cam.deviceId;
      opt.textContent = cam.label || `Camera ${idx + 1}`;
      this.cameraSelect.appendChild(opt);
    });
    if (prev) this.cameraSelect.value = prev;
    this.cameraSelect.style.display = 'block';
  }

  private updateBackendBadge(backend: ActiveDecoderBackend, nativeSupported?: boolean): void {
    const suffix =
      nativeSupported === false && backend === 'Rust/WASM (rqrr)' ? ' (Fallback)' : '';
    this.backendBadge.textContent = `${backend}${suffix}`;
    this.backendBadge.dataset.backend =
      backend === 'BarcodeDetector' ? 'native' : 'wasm';
  }

  private setSnapshotFeedback(message: string, variant: 'warning' | 'success' | null): void {
    if (!message || !variant) {
      this.snapshotFeedback.textContent = '';
      this.snapshotFeedback.className = 'snapshot-feedback';
      return;
    }
    this.snapshotFeedback.textContent = message;
    this.snapshotFeedback.className = `snapshot-feedback visible ${variant}`;
  }

  private async processSnapshotFiles(files: File[]): Promise<void> {
    await this.initWasmReceiver();
    let decodedCount = 0;
    let failedCount = 0;

    for (const file of files) {
      try {
        const res = await this.scanner.decodeImageFile(file);
        if (res.text) {
          const status = await this.ingestQrText(res.text, res.backend, res.durationMs);
          if (status) {
            decodedCount += 1;
          } else {
            failedCount += 1;
          }
        } else {
          failedCount += 1;
        }
      } catch {
        failedCount += 1;
      }
    }

    const total = files.length;
    if (failedCount === 0 && decodedCount > 0) {
      this.setSnapshotFeedback(
        `${decodedCount} of ${total} snapshot(s) decoded successfully.`,
        'success',
      );
    } else if (decodedCount > 0 && failedCount > 0) {
      this.setSnapshotFeedback(
        `${failedCount} of ${total} snapshots failed to decode (${decodedCount} decoded) — ensure QR code is sharp and fully framed.`,
        'warning',
      );
    } else {
      this.setSnapshotFeedback(
        `${failedCount} of ${total} snapshots failed to decode — ensure QR code is sharp and fully framed.`,
        'warning',
      );
    }
  }

  /**
   * Decodes a canvas element via the Receiver's dedicated Web Worker and feeds it
   * into the RaptorQ WASM receiver. Useful for loopback self-tests and verification.
   */
  async decodeAndIngestCanvas(canvas: HTMLCanvasElement): Promise<IngestStatus | null> {
    await this.initWasmReceiver();
    const res = await this.scanner.decodeCanvas(canvas);
    if (!res.text) return null;
    this.updateBackendBadge(res.backend);
    return this.ingestQrText(res.text, res.backend, res.durationMs);
  }

  async ingestQrText(
    text: string,
    backend: ActiveDecoderBackend,
    durationMs = 0,
  ): Promise<IngestStatus | null> {
    await this.initWasmReceiver();
    if (!this.wasmRx) return null;
    if (!text.startsWith('AG1:')) return null;

    try {
      const status = this.wasmRx.ingest_qr_text(text) as IngestStatus;

      if (status.sessionChanged) {
        this.clearReconstructed();
      }

      if (status.blockStates && status.blockStates.length > 0) {
        this.blockStates =
          status.blockStates instanceof Uint8Array
            ? new Uint8Array(status.blockStates)
            : Uint8Array.from(status.blockStates);
        this.scheduleConstellationRender();
      }

      const pct = Math.min(100, Math.round(status.progress * 100));
      this.progressBar.style.width = `${pct}%`;
      this.progressLabel.textContent = `${pct}%`;
      this.statUnique.textContent = `${status.uniquePackets} / ${status.estimatedTotal}`;
      this.statDuplicates.textContent = String(status.duplicatePackets);
      this.statSession.textContent = `#${status.sessionId.toString(16).toUpperCase()}`;

      if (status.complete && !this.reconstructed) {
        this.finalizeReconstruction();
      } else if (status.accepted) {
        const kind = status.isRepair ? 'repair' : 'source';
        this.transitionState(
          'RECEIVING',
          `Receiving ${kind} packets via ${backend} (${durationMs.toFixed(1)} ms)...`,
        );
      }

      return status;
    } catch {
      return null;
    }
  }

  private scheduleConstellationRender(): void {
    if (this.constellationRafId !== null) return;
    this.constellationRafId = requestAnimationFrame(() => {
      this.constellationRafId = null;
      this.renderConstellation();
    });
  }

  renderConstellation(): void {
    const canvas = this.constellationCanvas;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssWidth = Math.max(canvas.clientWidth || 320, 1);
    const cssHeight = Math.max(canvas.clientHeight || 112, 1);
    canvas.width = Math.round(cssWidth * dpr);
    canvas.height = Math.round(cssHeight * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    const k = this.blockStates.length;
    if (k === 0) {
      // Draw a subtle placeholder 64-cell pending grid when idle
      const cols = 16;
      const rows = 4;
      const gap = 4;
      const cellW = (cssWidth - gap * (cols - 1)) / cols;
      const cellH = (cssHeight - gap * (rows - 1)) / rows;
      ctx.fillStyle = '#141b26';
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          ctx.fillRect(c * (cellW + gap), r * (cellH + gap), Math.max(2, cellW), Math.max(2, cellH));
        }
      }
      return;
    }

    const cols = Math.max(1, Math.ceil(Math.sqrt(k * (cssWidth / cssHeight))));
    const rows = Math.max(1, Math.ceil(k / cols));
    const gap = k > 256 ? 1 : 3;
    const cellW = Math.max(2, (cssWidth - gap * (cols - 1)) / cols);
    const cellH = Math.max(2, (cssHeight - gap * (rows - 1)) / rows);

    for (let i = 0; i < k; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = col * (cellW + gap);
      const y = row * (cellH + gap);
      const state = this.blockStates[i];

      if (state === 1) {
        ctx.fillStyle = '#39ff14';
      } else if (state === 2) {
        ctx.fillStyle = '#00f0ff';
      } else {
        ctx.fillStyle = '#1c2128';
      }
      ctx.fillRect(x, y, cellW, cellH);
    }
  }

  private finalizeReconstruction(): void {
    if (!this.wasmRx) return;
    try {
      const file = this.wasmRx.take_reconstructed_file() as ReconstructedFile;
      this.applyCompletionResult(file);
    } catch (err) {
      this.playErrorTone();
      const msg = `Reconstruction failed: ${err instanceof Error ? err.message : String(err)}`;
      console.error('[RX]', msg);
      this.transitionState('ERROR', msg);
    }
  }

  /**
   * Renders a verified or mismatched reconstruction result and transitions the Receiver state machine.
   */
  applyCompletionResult(file: ReconstructedFile): void {
    this.reconstructed = file;
    this.stopCamera();

    this.progressBar.style.width = '100%';
    this.progressLabel.textContent = '100%';
    this.completionCard.style.display = 'block';
    this.completionFile.textContent = file.filename;
    this.completionMime.textContent = file.mimeType;
    this.completionSize.textContent = `${formatBytes(file.originalSize)} (${file.originalSize.toLocaleString()} B)`;
    this.completionSha.textContent = file.sha256;

    if (file.verified) {
      this.completionCard.classList.remove('mismatch');
      this.completionHeader.textContent = 'SHA-256 VERIFIED — BIT-EXACT RECONSTRUCTION';
      this.completionComputedRow.style.display = 'none';
      this.btnDownload.textContent = 'DOWNLOAD RECONSTRUCTED FILE';
      this.btnDownload.classList.remove('btn-danger');
      this.btnDownload.classList.add('btn-success');
      this.playSuccessChime();
      this.transitionState('COMPLETED_VERIFIED');
    } else {
      this.completionCard.classList.add('mismatch');
      this.completionHeader.textContent = 'CRITICAL: SHA-256 INTEGRITY MISMATCH!';
      this.completionComputedRow.style.display = 'flex';
      this.completionComputedSha.textContent = file.computedSha256 || 'Unavailable';
      this.btnDownload.textContent = 'DOWNLOAD UNVERIFIED FILE (CORRUPTED)';
      this.btnDownload.classList.remove('btn-success');
      this.btnDownload.classList.add('btn-danger');
      this.playErrorTone();
      console.error(
        `[RX] CRITICAL SHA-256 integrity mismatch for ${file.filename}: expected=${file.sha256}, computed=${file.computedSha256 || 'unknown'}`,
      );
      this.transitionState('COMPLETED_MISMATCH');
    }
  }

  private downloadReconstructed(): void {
    if (!this.reconstructed) return;
    if (this.lastDownloadUrl) {
      URL.revokeObjectURL(this.lastDownloadUrl);
    }
    const bytes =
      this.reconstructed.data instanceof Uint8Array
        ? this.reconstructed.data
        : new Uint8Array(this.reconstructed.data);
    const arrayBuffer = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;
    const blob = new Blob([arrayBuffer], {
      type: this.reconstructed.mimeType || 'application/octet-stream',
    });
    const url = URL.createObjectURL(blob);
    this.lastDownloadUrl = url;

    const link = document.createElement('a');
    link.href = url;
    link.download = this.reconstructed.filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  private clearReconstructed(): void {
    this.reconstructed = null;
    this.completionCard.style.display = 'none';
    this.completionCard.classList.remove('mismatch');
    this.completionComputedRow.style.display = 'none';
    this.btnDownload.textContent = 'DOWNLOAD RECONSTRUCTED FILE';
    this.btnDownload.classList.remove('btn-danger');
    this.btnDownload.classList.add('btn-success');
    if (this.lastDownloadUrl) {
      URL.revokeObjectURL(this.lastDownloadUrl);
      this.lastDownloadUrl = null;
    }
  }

  resetSession(): void {
    this.wasmRx?.reset();
    this.clearReconstructed();
    this.blockStates = new Uint8Array(0);
    this.scheduleConstellationRender();
    this.setSnapshotFeedback('', null);
    this.progressBar.style.width = '0%';
    this.progressLabel.textContent = '0%';
    this.statUnique.textContent = '0 / 0';
    this.statDuplicates.textContent = '0';
    this.statSession.textContent = '—';
    this.transitionState(
      this.isCameraActive ? 'SCANNING' : 'STANDBY',
      'Session cleared. Awaiting AirGap QR frames...',
    );
  }

  getReconstructedFile(): ReconstructedFile | null {
    return this.reconstructed;
  }
}
