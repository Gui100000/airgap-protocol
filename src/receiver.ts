import { i18n } from './i18n.ts';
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
  private lastBackend: ActiveDecoderBackend | null = null;
  private torchOn = false;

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
      onBackendChange: (backend) => {
        this.updateBackendBadge(backend);
      },
      onScanMetrics: (scanFps, lastDecodeMs) => {
        this.statScanFps.textContent = `${scanFps} FPS (${lastDecodeMs.toFixed(1)} ms)`;
      },
      onError: (msg) => {
        this.statusText.textContent = msg;
      },
    });

    this.bindEvents();
    void this.initWasmReceiver();

    i18n.onChange(() => {
      this.refreshLocalizedText();
    });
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
        this.torchOn = on;
        this.btnTorch.textContent = on ? i18n.t('rxBtnTorchOn') : i18n.t('rxBtnTorch');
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

  async startCamera(deviceId?: string): Promise<void> {
    try {
      await this.initWasmReceiver();
      this.statusText.textContent = i18n.t('rxStatusRequestingCam');
      await this.scanner.startCamera(deviceId || this.cameraSelect.value || undefined);
      this.isCameraActive = true;
      this.btnStartCam.style.display = 'none';
      this.btnStopCam.style.display = 'block';
      this.scanline.classList.add('active');
      this.statusText.textContent = i18n.t('rxStatusScanning');
      await this.populateCameras();
    } catch (err) {
      this.statusText.textContent = i18n.t('rxStatusCameraErr', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  stopCamera(): void {
    this.scanner.stopCamera();
    this.isCameraActive = false;
    this.torchOn = false;
    this.btnStartCam.style.display = 'block';
    this.btnStopCam.style.display = 'none';
    this.btnTorch.textContent = i18n.t('rxBtnTorch');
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

  private updateBackendBadge(backend: ActiveDecoderBackend): void {
    this.lastBackend = backend;
    const isNative = backend === 'BarcodeDetector';
    this.backendBadge.textContent = isNative
      ? i18n.t('rxEngineNative')
      : i18n.t('rxEngineOffline');
    this.backendBadge.dataset.backend = isNative ? 'native' : 'wasm';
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
      this.statusText.textContent = i18n.t('rxStatusNoQrInPhoto');
    }
  }

  async decodeAndIngestCanvas(canvas: HTMLCanvasElement): Promise<IngestStatus | null> {
    await this.initWasmReceiver();
    const res = await this.scanner.decodeCanvas(canvas);
    if (!res.text) return null;
    this.updateBackendBadge(res.backend);
    return this.ingestQrText(res.text, res.backend, res.durationMs);
  }

  async ingestQrText(
    text: string,
    _backend: ActiveDecoderBackend,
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
        this.statusText.textContent = i18n.t('rxStatusReceiving', {
          ms: durationMs.toFixed(1),
        });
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
      this.statusText.textContent = i18n.t('rxStatusComplete');
    } catch (err) {
      this.statusText.textContent = i18n.t('rxStatusFailed', {
        error: err instanceof Error ? err.message : String(err),
      });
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
    this.statusText.textContent = i18n.t('rxStatusCleared');
  }

  private refreshLocalizedText(): void {
    if (this.lastBackend) {
      this.updateBackendBadge(this.lastBackend);
    }
    this.btnTorch.textContent = this.torchOn ? i18n.t('rxBtnTorchOn') : i18n.t('rxBtnTorch');
    if (this.reconstructed) {
      this.statusText.textContent = i18n.t('rxStatusComplete');
    } else if (this.isCameraActive) {
      this.statusText.textContent = i18n.t('rxStatusScanning');
    } else {
      this.statusText.textContent = i18n.t('rxStatusWaiting');
    }
  }

  getReconstructedFile(): ReconstructedFile | null {
    return this.reconstructed;
  }
}
