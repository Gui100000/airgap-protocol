import { OpticalScanner } from './scanner.ts';
import type {
  ActiveDecoderBackend,
  DecoderPreference,
  IngestStatus,
  ReconstructedFile,
} from './types.ts';
import { ensureWasmReady, WasmReceiver } from './wasm-bridge.ts';
import { extractZipBundle, type ExtractedZipEntry } from './zip.ts';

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
  private extractedSection: HTMLElement;
  private extractedHeading: HTMLElement;
  private extractedFileList: HTMLElement;
  private btnDownload: HTMLButtonElement;

  private scanner: OpticalScanner;
  private wasmRx: WasmReceiver | null = null;
  private reconstructed: ReconstructedFile | null = null;
  private extractedEntries: ExtractedZipEntry[] = [];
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
    this.extractedSection = document.getElementById('rxExtractedSection') as HTMLElement;
    this.extractedHeading = document.getElementById('rxExtractedHeading') as HTMLElement;
    this.extractedFileList = document.getElementById('rxExtractedFileList') as HTMLElement;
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
        this.statusText.textContent = msg;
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

  async startCamera(deviceId?: string): Promise<void> {
    try {
      await this.initWasmReceiver();
      this.statusText.textContent = 'Requesting rear camera (720p, continuous autofocus)...';
      await this.scanner.startCamera(deviceId || this.cameraSelect.value || undefined);
      this.isCameraActive = true;
      this.btnStartCam.style.display = 'none';
      this.btnStopCam.style.display = 'block';
      this.scanline.classList.add('active');
      this.statusText.textContent = 'Scanning optical QR stream — align QR inside the reticle.';
      await this.populateCameras();
    } catch (err) {
      this.statusText.textContent = `Camera error: ${err instanceof Error ? err.message : String(err)}`;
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
      this.statusText.textContent = 'No valid AirGap QR code detected in uploaded image(s).';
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

      this.renderExtractedZipIfApplicable(file);

      this.statusText.textContent =
        'File reconstructed bit-for-bit and SHA-256 integrity verified!';
    } catch (err) {
      this.statusText.textContent = `Reconstruction failed: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  private renderExtractedZipIfApplicable(file: ReconstructedFile): void {
    this.extractedEntries = [];
    this.extractedFileList.textContent = '';
    this.extractedHeading.textContent = '';
    this.extractedSection.style.display = 'none';
    this.btnDownload.textContent = 'DOWNLOAD RECONSTRUCTED FILE';
    this.btnDownload.classList.add('btn-success');
    this.btnDownload.classList.remove('btn-save-all-zip');

    const isZip =
      file.filename.toLowerCase().endsWith('.zip') || file.mimeType === 'application/zip';
    if (!isZip) return;

    const bytes =
      file.data instanceof Uint8Array ? file.data : new Uint8Array(file.data);

    let entries: ExtractedZipEntry[];
    try {
      entries = extractZipBundle(bytes);
    } catch (err) {
      console.warn(
        `[AirGap RX] ZIP auto-extraction skipped (${err instanceof Error ? err.message : String(err)}); falling back to single-file archive download.`,
      );
      return;
    }

    if (entries.length === 0) return;

    this.extractedEntries = entries;

    const prefix = document.createTextNode(`Extracted Files (${entries.length}) · `);
    const archiveSpan = document.createElement('span');
    archiveSpan.className = 'rx-archive-meta';
    archiveSpan.textContent = `${file.filename} (${formatBytes(file.originalSize)})`;
    this.extractedHeading.appendChild(prefix);
    this.extractedHeading.appendChild(archiveSpan);

    for (const entry of entries) {
      const row = document.createElement('div');
      row.className = 'rx-extracted-row';

      const info = document.createElement('div');
      info.className = 'rx-extracted-info';

      const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      icon.setAttribute('class', 'rx-file-icon');
      icon.setAttribute('viewBox', '0 0 24 24');
      icon.setAttribute('fill', 'none');
      icon.setAttribute('stroke', 'currentColor');
      icon.setAttribute('stroke-width', '2');
      icon.setAttribute('stroke-linecap', 'round');
      icon.setAttribute('stroke-linejoin', 'round');
      icon.setAttribute('aria-hidden', 'true');

      const docPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      docPath.setAttribute(
        'd',
        'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z',
      );
      const foldLine = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
      foldLine.setAttribute('points', '14 2 14 8 20 8');
      icon.appendChild(docPath);
      icon.appendChild(foldLine);

      const nameSpan = document.createElement('span');
      nameSpan.className = 'rx-extracted-name';
      nameSpan.setAttribute('title', entry.name);
      nameSpan.textContent = entry.name;

      const sizeSpan = document.createElement('span');
      sizeSpan.className = 'rx-extracted-size';
      sizeSpan.textContent = formatBytes(entry.size);

      info.appendChild(icon);
      info.appendChild(nameSpan);
      info.appendChild(sizeSpan);

      const saveBtn = document.createElement('button');
      saveBtn.className = 'btn-save-extracted';
      saveBtn.setAttribute('type', 'button');
      saveBtn.textContent = 'SAVE';
      saveBtn.addEventListener('click', () => {
        this.triggerBlobDownload(entry.blob, entry.name);
      });

      row.appendChild(info);
      row.appendChild(saveBtn);
      this.extractedFileList.appendChild(row);
    }

    this.extractedSection.style.display = 'block';
    this.btnDownload.textContent = 'SAVE ALL (.ZIP)';
    this.btnDownload.classList.remove('btn-success');
    this.btnDownload.classList.add('btn-save-all-zip');
  }

  private triggerBlobDownload(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 250);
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
    this.extractedEntries = [];
    this.extractedFileList.textContent = '';
    this.extractedHeading.textContent = '';
    this.extractedSection.style.display = 'none';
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
    this.statusText.textContent = 'Session cleared. Awaiting AirGap QR frames...';
  }

  getReconstructedFile(): ReconstructedFile | null {
    return this.reconstructed;
  }

  getExtractedEntries(): ReadonlyArray<ExtractedZipEntry> {
    return this.extractedEntries;
  }
}
