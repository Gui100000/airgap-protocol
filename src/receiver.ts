import {
  formatCameraSwitchFallbackMessage,
  mapCameraError,
} from './camera-errors.ts';
import { appI18n } from './i18n.ts';
import { OpticalScanner } from './scanner.ts';
import { copyTextToClipboard, decodeInlineTextPreview } from './text-preview.ts';
import { showToast } from './toast.ts';
import type {
  ActiveDecoderBackend,
  CameraIdleReason,
  CameraState,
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

const IDLE_OVERLAY_TITLE = 'Camera scanner is off';
const IDLE_OVERLAY_DESC =
  'Start the camera to scan live QR frames, or decode QR snapshot images directly.';
const REQUESTING_OVERLAY_TITLE = 'Starting camera...';
const REQUESTING_OVERLAY_DESC =
  'Approve camera access if prompted by your browser.';
const SWITCHING_OVERLAY_TITLE = 'Switching camera...';
const SWITCHING_OVERLAY_DESC =
  'Opening the selected camera while keeping the current session ready.';
const IDLE_STATUS_TEXT =
  'Camera ready. Start the camera scanner or decode QR snapshot images.';
const ACTIVE_STATUS_TEXT =
  'Scanning optical QR stream — align QR inside the reticle.';
const REQUESTING_STATUS_TEXT = 'Requesting camera access...';
const SWITCHING_STATUS_TEXT = 'Switching camera source...';

export class ReceiverController {
  private cameraStage: HTMLElement;
  private video: HTMLVideoElement;
  private scanline: HTMLElement;
  private overlayTitle: HTMLElement;
  private overlayDesc: HTMLElement;
  private btnOverlayStart: HTMLButtonElement;
  private btnOverlayRetry: HTMLButtonElement;
  private btnOverlaySnapshot: HTMLButtonElement;
  private cameraSelectGroup: HTMLElement | null;
  private cameraSelect: HTMLSelectElement;
  private backendSelect: HTMLSelectElement;
  private btnStartCam: HTMLButtonElement;
  private btnStopCam: HTMLButtonElement;
  private btnTorch: HTMLButtonElement;
  private btnReset: HTMLButtonElement;
  private snapshotInput: HTMLInputElement;
  private errorBanner: HTMLElement | null;
  private btnErrorSnapshot: HTMLButtonElement | null;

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
  private textPreviewSection: HTMLElement;
  private textPreviewLabel: HTMLElement;
  private textPreview: HTMLElement;
  private textTruncationNote: HTMLElement;
  private completionActions: HTMLElement;
  private btnCopyText: HTMLButtonElement;
  private btnCopyLabel: HTMLElement;
  private btnDownload: HTMLButtonElement;
  private btnDownloadLabel: HTMLElement;
  private btnNewTransfer: HTMLButtonElement;

  private scanner: OpticalScanner;
  private wasmRx: WasmReceiver | null = null;
  private reconstructed: ReconstructedFile | null = null;
  private decodedText: string | null = null;
  private copyFeedbackTimer: number | null = null;
  private lastDownloadUrl: string | null = null;
  private cameraState: CameraState = { status: 'idle', reason: 'initial' };
  private cameraRequestSeq = 0;

  constructor() {
    this.cameraStage = (document.getElementById('rxCameraStage') ??
      document.querySelector('.camera-stage')) as HTMLElement;
    this.video = document.getElementById('rxVideo') as HTMLVideoElement;
    this.scanline = document.getElementById('rxScanline') as HTMLElement;
    this.overlayTitle = document.getElementById('rxOverlayTitle') as HTMLElement;
    this.overlayDesc = document.getElementById('rxOverlayDesc') as HTMLElement;
    this.btnOverlayStart = document.getElementById('rxBtnOverlayStart') as HTMLButtonElement;
    this.btnOverlayRetry = document.getElementById('rxBtnOverlayRetry') as HTMLButtonElement;
    this.btnOverlaySnapshot = document.getElementById('rxBtnOverlaySnapshot') as HTMLButtonElement;
    this.cameraSelectGroup = document.getElementById('rxCameraSelectGroup');
    this.cameraSelect = document.getElementById('rxCameraSelect') as HTMLSelectElement;
    this.backendSelect = document.getElementById('rxBackendSelect') as HTMLSelectElement;
    this.btnStartCam = document.getElementById('rxBtnStartCam') as HTMLButtonElement;
    this.btnStopCam = document.getElementById('rxBtnStopCam') as HTMLButtonElement;
    this.btnTorch = document.getElementById('rxBtnTorch') as HTMLButtonElement;
    this.btnReset = document.getElementById('rxBtnReset') as HTMLButtonElement;
    this.snapshotInput = document.getElementById('rxSnapshotInput') as HTMLInputElement;
    this.errorBanner = document.getElementById('rxErrorBanner');
    this.btnErrorSnapshot = document.getElementById('rxBtnErrorSnapshot') as HTMLButtonElement | null;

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
    this.textPreviewSection = document.getElementById('rxTextPreviewSection') as HTMLElement;
    this.textPreviewLabel = document.getElementById('rxTextPreviewLabel') as HTMLElement;
    this.textPreview = document.getElementById('rxTextPreview') as HTMLElement;
    this.textTruncationNote = document.getElementById('rxTextTruncationNote') as HTMLElement;
    this.completionActions = document.getElementById('rxCompletionActions') as HTMLElement;
    this.btnCopyText = document.getElementById('rxBtnCopyText') as HTMLButtonElement;
    this.btnCopyLabel = document.getElementById('rxBtnCopyLabel') as HTMLElement;
    this.btnDownload = document.getElementById('rxBtnDownload') as HTMLButtonElement;
    this.btnDownloadLabel = document.getElementById('rxBtnDownloadLabel') as HTMLElement;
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
        if (this.cameraState.status !== 'active') return;
        this.statScanFps.textContent = `${scanFps} FPS (${lastDecodeMs.toFixed(1)} ms)`;
      },
      onError: (msg, fatal) => {
        if (fatal) {
          this.setBackendErrorState();
        }
        this.statusText.textContent = msg;
      },
    });

    this.bindEvents();
    this.renderCameraState();
    void this.initWasmReceiver();
  }

  private async initWasmReceiver(): Promise<void> {
    await ensureWasmReady();
    if (!this.wasmRx) {
      this.wasmRx = new WasmReceiver();
    }
  }

  private setCameraState(next: CameraState): void {
    this.cameraState = next;
    this.renderCameraState();
  }

  private renderCameraState(): void {
    const state = this.cameraState;
    this.cameraStage.dataset.cameraState = state.status;

    switch (state.status) {
      case 'idle': {
        this.overlayTitle.textContent = IDLE_OVERLAY_TITLE;
        this.overlayDesc.textContent = IDLE_OVERLAY_DESC;
        this.btnStartCam.style.display = 'block';
        this.btnStartCam.disabled = false;
        this.btnStopCam.style.display = 'none';
        this.btnTorch.disabled = true;
        this.btnTorch.textContent = 'TORCH';
        this.btnTorch.title = 'Start the camera to use the torch';
        this.btnTorch.classList.remove('active-toggle');
        this.cameraSelect.disabled = false;
        this.scanline.classList.remove('active');
        this.statScanFps.textContent = '0 FPS';
        if (!this.reconstructed) {
          this.statusText.textContent = IDLE_STATUS_TEXT;
        }
        break;
      }
      case 'requesting': {
        this.overlayTitle.textContent = state.switchingFromActive
          ? SWITCHING_OVERLAY_TITLE
          : REQUESTING_OVERLAY_TITLE;
        this.overlayDesc.textContent = state.switchingFromActive
          ? SWITCHING_OVERLAY_DESC
          : REQUESTING_OVERLAY_DESC;
        this.btnStartCam.style.display = state.switchingFromActive ? 'none' : 'block';
        this.btnStartCam.disabled = true;
        this.btnStopCam.style.display = state.switchingFromActive ? 'block' : 'none';
        this.btnTorch.disabled = true;
        this.btnTorch.textContent = 'TORCH';
        this.btnTorch.title = 'Waiting for camera';
        this.btnTorch.classList.remove('active-toggle');
        this.cameraSelect.disabled = true;
        this.scanline.classList.remove('active');
        if (!state.switchingFromActive) {
          this.statScanFps.textContent = '0 FPS';
        }
        this.statusText.textContent = state.switchingFromActive
          ? SWITCHING_STATUS_TEXT
          : REQUESTING_STATUS_TEXT;
        break;
      }
      case 'active': {
        this.btnStartCam.style.display = 'none';
        this.btnStartCam.disabled = false;
        this.btnStopCam.style.display = 'block';
        this.cameraSelect.disabled = false;
        this.scanline.classList.add('active');

        if (state.torchSupported) {
          this.btnTorch.disabled = false;
          this.btnTorch.textContent = state.torchOn ? 'TORCH: ON' : 'TORCH';
          this.btnTorch.title = state.torchOn ? 'Turn off camera torch' : 'Turn on camera torch';
          this.btnTorch.classList.toggle('active-toggle', state.torchOn);
        } else {
          this.btnTorch.disabled = true;
          this.btnTorch.textContent = 'TORCH (UNAVAILABLE)';
          this.btnTorch.title = 'Torch is not supported by this camera';
          this.btnTorch.classList.remove('active-toggle');
        }

        this.statusText.textContent = state.notice ?? ACTIVE_STATUS_TEXT;
        break;
      }
      case 'error': {
        this.overlayTitle.textContent = state.error.title;
        this.overlayDesc.textContent = state.error.detail;
        this.btnStartCam.style.display = 'block';
        this.btnStartCam.disabled = false;
        this.btnStopCam.style.display = 'none';
        this.btnTorch.disabled = true;
        this.btnTorch.textContent = 'TORCH (UNAVAILABLE)';
        this.btnTorch.title = 'Camera is unavailable';
        this.btnTorch.classList.remove('active-toggle');
        this.cameraSelect.disabled = false;
        this.scanline.classList.remove('active');
        this.statScanFps.textContent = '0 FPS';
        this.statusText.textContent = state.error.statusMessage;
        break;
      }
    }
  }

  private bindEvents(): void {
    this.btnStartCam.addEventListener('click', () => {
      void this.startCamera();
    });

    this.btnOverlayStart.addEventListener('click', () => {
      void this.startCamera();
    });

    this.btnOverlayRetry.addEventListener('click', () => {
      void this.startCamera();
    });

    this.btnOverlaySnapshot.addEventListener('click', () => {
      this.snapshotInput.click();
    });

    this.btnStopCam.addEventListener('click', () => {
      this.stopCamera('stopped');
    });

    this.cameraSelect.addEventListener('change', () => {
      if (this.cameraState.status === 'active') {
        void this.startCamera(this.cameraSelect.value || undefined);
      }
    });

    this.backendSelect.addEventListener('change', () => {
      const pref = this.backendSelect.value as DecoderPreference;
      this.scanner.setDecoderPreference(pref);
    });

    this.btnTorch.addEventListener('click', () => {
      if (this.cameraState.status !== 'active') {
        return;
      }
      if (!this.cameraState.torchSupported) {
        showToast(appI18n.t('torchNotAvailable'), 'warn');
        return;
      }
      const wasOn = this.cameraState.torchOn;
      void this.scanner.toggleTorch().then((on) => {
        if (this.cameraState.status !== 'active') return;
        this.setCameraState({
          ...this.cameraState,
          torchOn: on,
        });
        if (!on && !wasOn) {
          showToast(appI18n.t('torchNotAvailable'), 'warn');
        }
      });
    });

    if (this.btnErrorSnapshot) {
      this.btnErrorSnapshot.addEventListener('click', () => {
        this.snapshotInput.click();
      });
    }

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

    this.btnCopyText.addEventListener('click', () => {
      void this.copyDecodedText();
    });

    this.btnDownload.addEventListener('click', () => {
      this.downloadReconstructed();
    });

    this.btnNewTransfer.addEventListener('click', () => {
      this.resetSession();
      this.btnStartCam.focus();
    });
  }

  async startCamera(deviceId?: string): Promise<void> {
    const reqId = ++this.cameraRequestSeq;
    const wasActive = this.scanner.hasActiveStream();
    const prevMeta = wasActive ? this.scanner.getActiveCameraMetadata() : null;

    this.setCameraState({ status: 'requesting', switchingFromActive: wasActive });

    try {
      await this.initWasmReceiver();
      if (reqId !== this.cameraRequestSeq) return;

      const selectedDeviceId =
        deviceId ??
        (this.cameraSelect.style.display !== 'none' && this.cameraSelect.value
          ? this.cameraSelect.value
          : undefined);

      const meta = await this.scanner.startCamera(selectedDeviceId);
      if (reqId !== this.cameraRequestSeq) return;

      if (this.errorBanner) {
        this.errorBanner.style.display = 'none';
      }

      this.setCameraState({
        status: 'active',
        deviceId: meta.deviceId,
        torchSupported: meta.torchSupported,
        torchOn: meta.torchOn,
      });

      await this.populateCameras(meta.deviceId);
    } catch (err) {
      if (reqId !== this.cameraRequestSeq) return;

      const errorInfo = mapCameraError(err);

      if (wasActive && this.scanner.hasActiveStream()) {
        const currentMeta = this.scanner.getActiveCameraMetadata();
        const fallbackDeviceId = currentMeta.deviceId ?? prevMeta?.deviceId ?? null;
        this.syncCameraSelectValue(fallbackDeviceId);
        const notice = formatCameraSwitchFallbackMessage(errorInfo);
        this.setCameraState({
          status: 'active',
          deviceId: fallbackDeviceId,
          torchSupported: currentMeta.torchSupported,
          torchOn: currentMeta.torchOn,
          notice,
        });
        showToast(notice, 'warn');
        return;
      }

      this.scanner.stopCamera();
      this.setCameraState({
        status: 'error',
        error: errorInfo,
      });
      if (this.errorBanner) {
        const msgEl = this.errorBanner.querySelector<HTMLElement>('[data-banner-message]');
        if (msgEl) {
          msgEl.textContent = appI18n.t('errorCameraHttpsGuidance');
        }
        this.errorBanner.style.display = 'flex';
      }
      showToast(appI18n.t('errorCameraPermission'), 'error');
    }
  }

  stopCamera(reason: CameraIdleReason = 'stopped'): void {
    this.cameraRequestSeq += 1;
    this.scanner.stopCamera();
    this.setCameraState({ status: 'idle', reason });
  }

  private syncCameraSelectValue(deviceId: string | null): void {
    if (!deviceId) return;
    const hasOption = Array.from(this.cameraSelect.options).some(
      (opt) => opt.value === deviceId,
    );
    if (hasOption) {
      this.cameraSelect.value = deviceId;
    }
  }

  private async populateCameras(activeDeviceId?: string | null): Promise<void> {
    const cams = await this.scanner.listCameras();
    if (cams.length <= 1) {
      this.cameraSelect.style.display = 'none';
      if (this.cameraSelectGroup) {
        this.cameraSelectGroup.style.display = 'none';
      }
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

    if (activeDeviceId && cams.some((cam) => cam.deviceId === activeDeviceId)) {
      this.cameraSelect.value = activeDeviceId;
    } else if (prev && cams.some((cam) => cam.deviceId === prev)) {
      this.cameraSelect.value = prev;
    }

    this.cameraSelect.style.display = 'block';
    if (this.cameraSelectGroup) {
      this.cameraSelectGroup.style.display = 'block';
    }
  }

  private updateBackendBadge(backend: ActiveDecoderBackend, nativeSupported?: boolean): void {
    const suffix =
      nativeSupported === false && backend === 'Rust/WASM (rqrr)' ? ' (Fallback)' : '';
    this.backendBadge.textContent = `${backend}${suffix}`;
    this.backendBadge.dataset.backend =
      backend === 'BarcodeDetector' ? 'native' : 'wasm';
  }

  private setBackendErrorState(): void {
    this.backendBadge.textContent = 'Decoder Unavailable';
    this.backendBadge.dataset.backend = 'error';
  }

  private async processSnapshotFiles(files: File[]): Promise<void> {
    if (this.cameraState.status === 'active' || this.cameraState.status === 'requesting') {
      this.stopCamera('stopped');
    }

    await this.initWasmReceiver();

    let validAirGapCount = 0;
    let nonAirGapCount = 0;
    let noQrCount = 0;
    let failedCount = 0;
    let completed = false;
    let lastErrorMessage: string | null = null;

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      this.statusText.textContent = `Decoding snapshot ${i + 1} / ${files.length} (${file.name})...`;

      let res: { text: string | null; backend: ActiveDecoderBackend; durationMs: number };
      try {
        res = await this.scanner.decodeImageFile(file);
      } catch (err) {
        failedCount += 1;
        lastErrorMessage = err instanceof Error ? err.message : String(err);
        continue;
      }

      this.updateBackendBadge(res.backend);

      if (!res.text) {
        noQrCount += 1;
        continue;
      }

      const trimmed = res.text.trim();
      if (!trimmed.startsWith('AG1:')) {
        nonAirGapCount += 1;
        continue;
      }

      const status = await this.ingestQrText(trimmed, res.backend, res.durationMs);
      if (!status) {
        nonAirGapCount += 1;
        continue;
      }

      validAirGapCount += 1;
      if (status.complete) {
        completed = true;
        break;
      }
    }

    if (completed) {
      const baseMsg = 'File reconstructed bit-for-bit and SHA-256 integrity verified!';
      if (failedCount > 0 || nonAirGapCount > 0 || noQrCount > 0) {
        const skippedParts: string[] = [];
        if (failedCount > 0) skippedParts.push(`${failedCount} failed to decode`);
        if (nonAirGapCount > 0) skippedParts.push(`${nonAirGapCount} non-AirGap QR`);
        if (noQrCount > 0) skippedParts.push(`${noQrCount} without QR`);
        this.statusText.textContent = `${baseMsg} (${skippedParts.join(', ')} skipped)`;
      } else {
        this.statusText.textContent = baseMsg;
      }
      return;
    }

    const issueParts: string[] = [];
    if (failedCount > 0) {
      issueParts.push(
        `${failedCount} unreadable image${failedCount === 1 ? '' : 's'} failed to decode`,
      );
    }
    if (nonAirGapCount > 0) {
      issueParts.push(
        `${nonAirGapCount} non-AirGap QR code${nonAirGapCount === 1 ? '' : 's'}`,
      );
    }
    if (noQrCount > 0) {
      issueParts.push(
        `${noQrCount} image${noQrCount === 1 ? '' : 's'} without a QR code`,
      );
    }

    if (validAirGapCount === 0) {
      if (failedCount > 0 && nonAirGapCount === 0 && noQrCount === 0) {
        const detail = lastErrorMessage ? ` (${lastErrorMessage})` : '';
        this.statusText.textContent = `Failed to decode ${failedCount} uploaded image${failedCount === 1 ? '' : 's'}${detail}.`;
      } else {
        const detail = issueParts.length > 0 ? ` (${issueParts.join(', ')})` : '';
        this.statusText.textContent = `No valid AirGap QR code found in uploaded image(s)${detail}.`;
      }
    } else if (issueParts.length > 0) {
      this.statusText.textContent = `Ingested ${validAirGapCount} AirGap frame${validAirGapCount === 1 ? '' : 's'}; skipped ${issueParts.join(', ')}.`;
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

      if (this.reconstructed) {
        return status;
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
      this.stopCamera('completed');

      this.progressBar.style.width = '100%';
      this.progressLabel.textContent = '100%';
      this.completionCard.style.display = 'block';
      this.completionFile.textContent = file.filename;
      this.completionMime.textContent = file.mimeType;
      this.completionSize.textContent = `${formatBytes(file.originalSize)} (${file.originalSize.toLocaleString()} B)`;
      this.completionSha.textContent = file.sha256;

      this.renderInlineTextPreview(file);
      this.statusText.textContent =
        'File reconstructed bit-for-bit and SHA-256 integrity verified!';
      this.completionCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (err) {
      this.statusText.textContent = `Reconstruction failed: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  private renderInlineTextPreview(file: ReconstructedFile): void {
    this.resetTextPreviewUi();
    const preview = decodeInlineTextPreview(file);
    if (!preview) return;

    this.decodedText = preview.fullText;
    const lineUnit = preview.lineCount === 1 ? 'line' : 'lines';
    this.textPreviewLabel.textContent = `Text Preview (UTF-8 · ${preview.lineCount.toLocaleString()} ${lineUnit})`;
    this.textPreview.textContent = preview.displayText;
    this.textPreviewSection.style.display = 'block';

    if (preview.truncated) {
      this.textTruncationNote.textContent = `Preview truncated to first 64 KB — COPY TEXT copies full payload (${formatBytes(preview.byteLength)}).`;
      this.textTruncationNote.style.display = 'block';
    }

    this.completionActions.classList.add('has-text-preview');
    this.btnCopyText.style.display = 'inline-flex';
    this.btnDownload.className = 'btn-secondary completion-btn';
    this.btnDownloadLabel.textContent = 'DOWNLOAD FILE';
  }

  private resetTextPreviewUi(): void {
    this.decodedText = null;
    if (this.copyFeedbackTimer !== null) {
      window.clearTimeout(this.copyFeedbackTimer);
      this.copyFeedbackTimer = null;
    }
    this.textPreviewSection.style.display = 'none';
    this.textPreviewLabel.textContent = 'Text Preview (UTF-8)';
    this.textPreview.textContent = '';
    this.textTruncationNote.textContent = '';
    this.textTruncationNote.style.display = 'none';
    this.completionActions.classList.remove('has-text-preview');
    this.btnCopyText.style.display = 'none';
    this.btnCopyLabel.textContent = 'COPY TEXT';
    this.btnDownload.className = 'btn-primary btn-success completion-btn';
    this.btnDownloadLabel.textContent = 'DOWNLOAD RECONSTRUCTED FILE';
  }

  private async copyDecodedText(): Promise<void> {
    if (this.decodedText === null) return;
    const copied = await copyTextToClipboard(this.decodedText);
    if (copied) {
      this.btnCopyLabel.textContent = 'COPIED';
      this.statusText.textContent = 'Copied decoded UTF-8 text to clipboard.';
      if (this.copyFeedbackTimer !== null) {
        window.clearTimeout(this.copyFeedbackTimer);
      }
      this.copyFeedbackTimer = window.setTimeout(() => {
        this.btnCopyLabel.textContent = 'COPY TEXT';
        this.copyFeedbackTimer = null;
      }, 1500);
    } else {
      this.btnCopyLabel.textContent = 'COPY TEXT';
      this.statusText.textContent =
        'Clipboard access unavailable — select and copy the text manually from the preview.';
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
    this.resetTextPreviewUi();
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

  getCameraState(): CameraState {
    return this.cameraState;
  }
}
