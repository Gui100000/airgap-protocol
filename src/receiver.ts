import { announceAssertive, announcePolite } from './a11y.ts';
import { OpticalScanner } from './scanner.ts';
import type {
  ActiveDecoderBackend,
  DecoderPreference,
  IngestStatus,
  ReconstructedFile,
} from './types.ts';
import { ensureWasmReady, WasmReceiver } from './wasm-bridge.ts';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export class ReceiverController {
  private video: HTMLVideoElement;
  private scanline: HTMLElement;
  private cameraSelect: HTMLSelectElement;
  private backendSelect: HTMLSelectElement;
  private btnStartCam: HTMLButtonElement;
  private btnStopCam: HTMLButtonElement;
  private btnTorch: HTMLButtonElement;
  private btnReset: HTMLButtonElement;
  private snapshotInput: HTMLInputElement;

  private statusText: HTMLElement;
  private backendBadge: HTMLElement;
  private statScanFps: HTMLElement;
  private statUnique: HTMLElement;
  private statDuplicates: HTMLElement;
  private statSession: HTMLElement;
  private progressBar: HTMLElement;
  private progressLabel: HTMLElement;

  private completionCard: HTMLElement;
  private completionFile: HTMLElement;
  private completionMime: HTMLElement;
  private completionSize: HTMLElement;
  private completionSha: HTMLElement;
  private btnDownload: HTMLButtonElement;

  private scanner: OpticalScanner;
  private wasmRx: WasmReceiver | null = null;
  private reconstructed: ReconstructedFile | null = null;
  private lastDownloadUrl: string | null = null;
  private isCameraActive = false;

  constructor() {
    this.video = document.getElementById('rxVideo') as HTMLVideoElement;
    this.scanline = document.getElementById('rxScanline') as HTMLElement;
    this.cameraSelect = document.getElementById('rxCameraSelect') as HTMLSelectElement;
    this.backendSelect = document.getElementById('rxBackendSelect') as HTMLSelectElement;
    this.btnStartCam = document.getElementById('rxBtnStartCam') as HTMLButtonElement;
    this.btnStopCam = document.getElementById('rxBtnStopCam') as HTMLButtonElement;
    this.btnTorch = document.getElementById('rxBtnTorch') as HTMLButtonElement;
    this.btnReset = document.getElementById('rxBtnReset') as HTMLButtonElement;
    this.snapshotInput = document.getElementById('rxSnapshotInput') as HTMLInputElement;

    this.statusText = document.getElementById('rxStatusText') as HTMLElement;
    this.backendBadge = document.getElementById('rxBackendBadge') as HTMLElement;
    this.statScanFps = document.getElementById('rxStatScanFps') as HTMLElement;
    this.statUnique = document.getElementById('rxStatUnique') as HTMLElement;
    this.statDuplicates = document.getElementById('rxStatDuplicates') as HTMLElement;
    this.statSession = document.getElementById('rxStatSession') as HTMLElement;
    this.progressBar = document.getElementById('rxProgressBar') as HTMLElement;
    this.progressLabel = document.getElementById('rxProgressLabel') as HTMLElement;

    this.completionCard = document.getElementById('rxCompletionCard') as HTMLElement;
    this.completionFile = document.getElementById('rxCompletionFile') as HTMLElement;
    this.completionMime = document.getElementById('rxCompletionMime') as HTMLElement;
    this.completionSize = document.getElementById('rxCompletionSize') as HTMLElement;
    this.completionSha = document.getElementById('rxCompletionSha') as HTMLElement;
    this.btnDownload = document.getElementById('rxBtnDownload') as HTMLButtonElement;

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
        this.setStatus(msg, 'assertive', 'rx-error');
      },
    });

    this.bindEvents();
    void this.initWasmReceiver();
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
      void this.scanner.toggleTorch().then((on) => {
        this.btnTorch.textContent = on ? 'TORCH: ON' : 'TORCH';
        this.btnTorch.classList.toggle('active-toggle', on);
      });
    });

    this.btnReset.addEventListener('click', () => {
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
  }

  private setStatus(
    message: string,
    politeness: 'polite' | 'assertive' | 'silent' = 'polite',
    key = 'rx-status',
    throttleMs?: number,
  ): void {
    this.statusText.textContent = message;
    if (politeness === 'assertive') {
      announceAssertive(message, key, { throttleMs });
    } else if (politeness === 'polite') {
      announcePolite(message, key, { throttleMs });
    }
  }

  async startCamera(deviceId?: string): Promise<void> {
    try {
      await this.initWasmReceiver();
      this.setStatus('Requesting rear camera (720p, continuous autofocus)...', 'polite', 'rx-status');
      await this.scanner.startCamera(deviceId || this.cameraSelect.value || undefined);
      this.isCameraActive = true;
      this.btnStartCam.style.display = 'none';
      this.btnStopCam.style.display = 'block';
      this.scanline.classList.add('active');
      this.setStatus('Scanning optical QR stream — align QR inside the reticle.', 'polite', 'rx-status');
      await this.populateCameras();
    } catch (err) {
      this.setStatus(
        `Camera error: ${err instanceof Error ? err.message : String(err)}`,
        'assertive',
        'rx-error',
      );
    }
  }

  stopCamera(): void {
    this.scanner.stopCamera();
    this.isCameraActive = false;
    this.btnStartCam.style.display = 'block';
    this.btnStopCam.style.display = 'none';
    this.btnTorch.textContent = 'TORCH';
    this.btnTorch.classList.remove('active-toggle');
    this.scanline.classList.remove('active');
    this.statScanFps.textContent = '0 FPS';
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

  private async processSnapshotFiles(files: File[]): Promise<void> {
    await this.initWasmReceiver();
    let decodedCount = 0;
    for (const file of files) {
      const res = await this.scanner.decodeImageFile(file);
      if (res.text) {
        decodedCount += 1;
        await this.ingestQrText(res.text, res.backend, res.durationMs);
      }
    }
    if (decodedCount === 0) {
      this.setStatus('No valid AirGap QR code detected in uploaded image(s).', 'assertive', 'rx-error');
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
        this.statusText.textContent = `Receiving ${kind} packets via ${backend} (${durationMs.toFixed(1)} ms)...`;
        announcePolite(
          `Receiving optical stream: ${pct}% complete, ${status.uniquePackets} of ${status.estimatedTotal} packets.`,
          'rx-progress',
          { throttleMs: 2000 },
        );
      }

      return status;
    } catch {
      return null;
    }
  }

  private finalizeReconstruction(): void {
    if (!this.wasmRx) return;
    try {
      const file = this.wasmRx.take_reconstructed_file() as ReconstructedFile;
      this.reconstructed = file;
      this.stopCamera();

      this.progressBar.style.width = '100%';
      this.progressLabel.textContent = '100%';
      this.completionCard.style.display = 'block';
      this.completionFile.textContent = file.filename;
      this.completionMime.textContent = file.mimeType;
      this.completionSize.textContent = `${formatBytes(file.originalSize)} (${file.originalSize.toLocaleString()} B)`;
      this.completionSha.textContent = file.sha256;
      this.statusText.textContent =
        'File reconstructed bit-for-bit and SHA-256 integrity verified!';
      announcePolite(
        `Reconstruction complete for ${file.filename} (${formatBytes(file.originalSize)}). SHA-256 integrity verified bit-exact.`,
        'rx-complete',
      );
    } catch (err) {
      this.setStatus(
        `Reconstruction failed: ${err instanceof Error ? err.message : String(err)}`,
        'assertive',
        'rx-error',
      );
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
    if (this.lastDownloadUrl) {
      URL.revokeObjectURL(this.lastDownloadUrl);
      this.lastDownloadUrl = null;
    }
  }

  resetSession(): void {
    this.wasmRx?.reset();
    this.clearReconstructed();
    this.progressBar.style.width = '0%';
    this.progressLabel.textContent = '0%';
    this.statUnique.textContent = '0 / 0';
    this.statDuplicates.textContent = '0';
    this.statSession.textContent = '—';
    this.setStatus('Session cleared. Awaiting AirGap QR frames...', 'polite', 'rx-status');
  }

  getReconstructedFile(): ReconstructedFile | null {
    return this.reconstructed;
  }
}
