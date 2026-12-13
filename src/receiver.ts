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
  ReceiverState,
  ReconstructedFile,
} from './types.ts';
import { ensureWasmReady, WasmReceiver } from './wasm-bridge.ts';

export type RxState = ReceiverState;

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
  private reticle: HTMLElement;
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
  private btnInvert: HTMLButtonElement;
  private btnReset: HTMLButtonElement;
  private btnNewTransfer: HTMLButtonElement;
  private snapshotInput: HTMLInputElement;
  private snapshotFeedback: HTMLElement;
  private snapshotSummary: HTMLElement;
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
  private constellationCanvas: HTMLCanvasElement;

  private completionCard: HTMLElement;
  private completionHeader: HTMLElement;
  private completionFile: HTMLElement;
  private completionMime: HTMLElement;
  private completionSize: HTMLElement;
  private completionSha: HTMLElement;
  private completionComputedRow: HTMLElement;
  private completionComputedSha: HTMLElement;
  private textPreviewSection: HTMLElement;
  private textPreviewLabel: HTMLElement;
  private textPreview: HTMLElement;
  private textTruncationNote: HTMLElement;
  private completionActions: HTMLElement;
  private btnCopyText: HTMLButtonElement;
  private btnCopyLabel: HTMLElement;
  private btnDownload: HTMLButtonElement;
  private btnDownloadLabel: HTMLElement;

  private scanner: OpticalScanner;
  private wasmRx: WasmReceiver | null = null;
  private rxState: ReceiverState = 'STANDBY';
  private reconstructed: ReconstructedFile | null = null;
  private decodedText: string | null = null;
  private copyFeedbackTimer: number | null = null;
  private lastDownloadUrl: string | null = null;
  private blockStates: Uint8Array = new Uint8Array(0);
  private constellationRafId: number | null = null;
  private audioCtx: AudioContext | null = null;
  private lastBatchStats: { total: number; decoded: number; failed: number } | null = null;
  private cameraState: CameraState = { status: 'idle', reason: 'initial' };
  private cameraRequestSeq = 0;

  constructor() {
    this.cameraStage = (document.getElementById('rxCameraStage') ??
      document.querySelector('.camera-stage')) as HTMLElement;
    this.video = document.getElementById('rxVideo') as HTMLVideoElement;
    this.reticle = document.getElementById('rxCameraReticle') as HTMLElement;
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
    this.btnInvert = document.getElementById('rxBtnInvert') as HTMLButtonElement;
    this.btnReset = document.getElementById('rxBtnReset') as HTMLButtonElement;
    this.btnNewTransfer = document.getElementById('rxBtnNewTransfer') as HTMLButtonElement;
    this.snapshotInput = document.getElementById('rxSnapshotInput') as HTMLInputElement;
    this.snapshotFeedback = document.getElementById('rxSnapshotFeedback') as HTMLElement;
    this.snapshotSummary = document.getElementById('rxSnapshotSummary') as HTMLElement;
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
    this.constellationCanvas = document.getElementById('rxConstellationCanvas') as HTMLCanvasElement;

    this.completionCard = document.getElementById('rxCompletionCard') as HTMLElement;
    this.completionHeader = document.getElementById('rxCompletionHeader') as HTMLElement;
    this.completionFile = document.getElementById('rxCompletionFile') as HTMLElement;
    this.completionMime = document.getElementById('rxCompletionMime') as HTMLElement;
    this.completionSize = document.getElementById('rxCompletionSize') as HTMLElement;
    this.completionSha = document.getElementById('rxCompletionSha') as HTMLElement;
    this.completionComputedRow = document.getElementById('rxCompletionComputedRow') as HTMLElement;
    this.completionComputedSha = document.getElementById('rxCompletionComputedSha') as HTMLElement;
    this.textPreviewSection = document.getElementById('rxTextPreviewSection') as HTMLElement;
    this.textPreviewLabel = document.getElementById('rxTextPreviewLabel') as HTMLElement;
    this.textPreview = document.getElementById('rxTextPreview') as HTMLElement;
    this.textTruncationNote = document.getElementById('rxTextTruncationNote') as HTMLElement;
    this.completionActions = document.getElementById('rxCompletionActions') as HTMLElement;
    this.btnCopyText = document.getElementById('rxBtnCopyText') as HTMLButtonElement;
    this.btnCopyLabel = document.getElementById('rxBtnCopyLabel') as HTMLElement;
    this.btnDownload = document.getElementById('rxBtnDownload') as HTMLButtonElement;
    this.btnDownloadLabel = document.getElementById('rxBtnDownloadLabel') as HTMLElement;

    this.scanner = new OpticalScanner(this.video, {
      onQrDecoded: (text, backend, durationMs) => {
        if (this.isCompleted()) return;
        this.updateBackendBadge(backend);
        void this.ingestQrText(text, backend, durationMs);
      },
      onBackendChange: (backend, nativeSupported) => {
        this.updateBackendBadge(backend, nativeSupported);
      },
      onScanMetrics: (scanFps, lastDecodeMs) => {
        if (this.isCompleted() || this.cameraState.status !== 'active') return;
        this.statScanFps.textContent = `${scanFps} FPS (${lastDecodeMs.toFixed(1)} ms)`;
      },
      onError: () => {
        this.transitionState(
          'ERROR',
          'QR decoder encountered an issue. Retry scanning or upload a QR snapshot image.',
        );
      },
    });

    this.bindEvents();
    this.renderCameraState();
    this.scheduleConstellationRender();
    void this.initWasmReceiver();
  }

  private isCompleted(): boolean {
    return this.rxState === 'COMPLETED_VERIFIED' || this.rxState === 'COMPLETED_MISMATCH';
  }

  getState(): ReceiverState {
    return this.rxState;
  }

  private transitionState(next: ReceiverState, statusMessage?: string): void {
    this.rxState = next;
    this.cameraStage.dataset.state = next;

    const scanningActive =
      this.cameraState.status === 'active' && (next === 'SCANNING' || next === 'RECEIVING');
    this.cameraStage.classList.toggle('is-scanning', scanningActive);
    this.scanline.classList.toggle('active', scanningActive);
    this.syncInvertControlAvailability();

    if (statusMessage) {
      this.statusText.textContent = statusMessage;
      return;
    }

    switch (next) {
      case 'STANDBY':
        this.statusText.textContent = IDLE_STATUS_TEXT;
        break;
      case 'SCANNING':
        this.statusText.textContent = ACTIVE_STATUS_TEXT;
        break;
      case 'RECEIVING':
        this.statusText.textContent = 'Receiving optical fountain packets...';
        break;
      case 'COMPLETED_VERIFIED':
        this.statusText.textContent = appI18n.t('rxStatusComplete');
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

  private syncInvertControlAvailability(): void {
    const disabled = this.cameraState.status !== 'active';
    this.btnInvert.disabled = disabled;
    this.btnInvert.setAttribute('aria-disabled', String(disabled));
    if (disabled) {
      this.btnInvert.classList.remove('active-toggle');
    }
  }

  private playTone(freq: number, type: OscillatorType, duration: number, gainPeak: number): void {
    try {
      const AudioCtor = window.AudioContext;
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

  private setCameraState(next: CameraState): void {
    this.cameraState = next;
    this.renderCameraState();
  }

  private renderCameraState(): void {
    const state = this.cameraState;
    this.cameraStage.dataset.cameraState = state.status;
    this.cameraStage.dataset.cameraReason = state.status === 'idle' ? state.reason : '';
    this.cameraStage.classList.toggle('is-scanning', state.status === 'active');
    this.syncInvertControlAvailability();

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

    this.btnInvert.addEventListener('click', () => {
      if (this.cameraState.status !== 'active') return;
      const next = !this.scanner.isInverted();
      this.scanner.setInverted(next);
      this.btnInvert.classList.toggle('active-toggle', next);
    });

    if (this.btnErrorSnapshot) {
      this.btnErrorSnapshot.addEventListener('click', () => {
        this.snapshotInput.click();
      });
    }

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

    this.btnCopyText.addEventListener('click', () => {
      void this.copyDecodedText();
    });

    this.btnDownload.addEventListener('click', () => {
      this.downloadReconstructed();
    });

    window.addEventListener('resize', () => {
      this.scheduleConstellationRender();
    });

    window.addEventListener('airgap:langchange', () => {
      this.refreshLocalizedDynamicText();
    });
  }

  private refreshLocalizedDynamicText(): void {
    if (this.lastBatchStats) {
      const { total, decoded, failed } = this.lastBatchStats;
      if (decoded === 0) {
        this.snapshotSummary.textContent = appI18n.t('rxSnapshotBatchZero', { total });
      } else {
        this.snapshotSummary.textContent = appI18n.t('rxSnapshotBatchSummary', {
          total,
          decoded,
          failed,
        });
      }
    }
    if (this.rxState === 'COMPLETED_VERIFIED') {
      this.statusText.textContent = appI18n.t('rxStatusComplete');
    } else if (this.rxState === 'STANDBY' && !this.lastBatchStats) {
      this.statusText.textContent = appI18n.t('rxStatusWaiting');
    }
  }

  async startCamera(deviceId?: string): Promise<void> {
    const reqId = ++this.cameraRequestSeq;
    const wasActive = this.scanner.hasActiveStream();
    const prevMeta = wasActive ? this.scanner.getActiveCameraMetadata() : null;

    this.setCameraState({ status: 'requesting', switchingFromActive: wasActive });

    try {
      await this.initWasmReceiver();
      if (reqId !== this.cameraRequestSeq) return;

      this.statusText.classList.remove('warn');
      const selectedDeviceId =
        deviceId ??
        (this.cameraSelect.style.display !== 'none' && this.cameraSelect.value
          ? this.cameraSelect.value
          : undefined);

      const meta = await this.scanner.startCamera(selectedDeviceId);
      if (reqId !== this.cameraRequestSeq) return;

      this.reticle.classList.remove('completed');
      if (this.errorBanner) {
        this.errorBanner.style.display = 'none';
      }
      this.setCameraState({
        status: 'active',
        deviceId: meta.deviceId,
        torchSupported: meta.torchSupported,
        torchOn: meta.torchOn,
      });
      this.transitionState(
        this.rxState === 'RECEIVING' ? 'RECEIVING' : 'SCANNING',
        ACTIVE_STATUS_TEXT,
      );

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
      this.transitionState('ERROR', errorInfo.statusMessage);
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
    if (reason !== 'completed') {
      this.rxState = 'STANDBY';
      this.cameraStage.dataset.state = 'STANDBY';
    }
    this.reticle.classList.toggle('completed', reason === 'completed');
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
        if (res.text && res.text.startsWith('AG1:')) {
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
    this.lastBatchStats = { total, decoded: decodedCount, failed: failedCount };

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

    if (decodedCount === 0) {
      const warnMsg = appI18n.t('rxSnapshotBatchZero', { total });
      this.snapshotSummary.textContent = appI18n.t('rxSnapshotBatchSummary', {
        total,
        decoded: 0,
        failed: failedCount,
      });
      this.snapshotSummary.classList.add('warn');
      this.statusText.textContent = warnMsg;
      this.statusText.classList.add('warn');
    } else {
      const summary = appI18n.t('rxSnapshotBatchSummary', {
        total,
        decoded: decodedCount,
        failed: failedCount,
      });
      this.snapshotSummary.textContent = summary;
      this.snapshotSummary.classList.remove('warn');
      this.statusText.classList.remove('warn');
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
        this.rxState = 'RECEIVING';
        this.reticle.classList.remove('completed');
      } else if (this.rxState === 'STANDBY' || this.rxState === 'SCANNING') {
        this.rxState = 'RECEIVING';
      }

      if (status.blockStates && status.blockStates.length > 0) {
        if (this.blockStates.length !== status.blockStates.length) {
          this.blockStates = new Uint8Array(status.blockStates.length);
        }
        this.blockStates.set(status.blockStates);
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
        this.statusText.classList.remove('warn');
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
    const cssWidth = Math.max(canvas.clientWidth || 420, 1);
    const cssHeight = Math.max(canvas.clientHeight || 124, 1);
    canvas.width = Math.max(1, Math.round(cssWidth * dpr));
    canvas.height = Math.max(1, Math.round(cssHeight * dpr));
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
    const gap = k > 256 ? 1 : 2;
    const cellW = Math.max(2, (cssWidth - gap * (cols - 1)) / cols);
    const cellH = Math.max(2, (cssHeight - gap * (rows - 1)) / rows);

    for (let i = 0; i < k; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = col * (cellW + gap);
      const y = row * (cellH + gap);
      const state = this.blockStates[i];

      if (state === 1) {
        ctx.fillStyle = '#22c55e';
      } else if (state === 2) {
        ctx.fillStyle = '#00e5ff';
      } else {
        ctx.fillStyle = '#1e293b';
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
    this.stopCamera('completed');

    this.progressBar.style.width = '100%';
    this.progressLabel.textContent = '100%';
    this.completionCard.style.display = 'block';
    this.completionFile.textContent = file.filename;
    this.completionMime.textContent = file.mimeType;
    this.completionSize.textContent = `${formatBytes(file.originalSize)} (${file.originalSize.toLocaleString()} B)`;
    this.completionSha.textContent = file.sha256;

    if (file.verified) {
      this.completionCard.classList.remove('mismatch');
      this.completionHeader.textContent = appI18n.t('rxCompletionHeader');
      this.completionComputedRow.style.display = 'none';
      this.renderInlineTextPreview(file);
      this.statusText.classList.remove('warn');
      this.playSuccessChime();
      this.transitionState('COMPLETED_VERIFIED', appI18n.t('rxStatusComplete'));
    } else {
      this.resetTextPreviewUi();
      this.completionCard.classList.add('mismatch');
      this.completionHeader.textContent = 'CRITICAL: SHA-256 INTEGRITY MISMATCH!';
      this.completionComputedRow.style.display = 'flex';
      this.completionComputedSha.textContent = file.computedSha256 || 'Unavailable';
      this.btnDownloadLabel.textContent = 'DOWNLOAD UNVERIFIED FILE (CORRUPTED)';
      this.btnDownload.className = 'btn-primary btn-danger completion-btn';
      this.statusText.classList.add('warn');
      this.playErrorTone();
      console.error(
        `[RX] CRITICAL SHA-256 integrity mismatch for ${file.filename}: expected=${file.sha256}, computed=${file.computedSha256 || 'unknown'}`,
      );
      this.transitionState('COMPLETED_MISMATCH');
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
    this.completionCard.classList.remove('mismatch');
    this.completionComputedRow.style.display = 'none';
    if (this.lastDownloadUrl) {
      URL.revokeObjectURL(this.lastDownloadUrl);
      this.lastDownloadUrl = null;
    }
  }

  resetSession(): void {
    if (this.cameraState.status !== 'idle' || this.scanner.hasActiveStream()) {
      this.stopCamera('stopped');
    } else {
      this.reticle.classList.remove('completed');
      this.setCameraState({ status: 'idle', reason: 'initial' });
    }
    this.wasmRx?.reset();
    this.clearReconstructed();
    this.blockStates = new Uint8Array(0);
    this.scheduleConstellationRender();
    this.setSnapshotFeedback('', null);
    this.lastBatchStats = null;
    this.progressBar.style.width = '0%';
    this.progressLabel.textContent = '0%';
    this.statScanFps.textContent = '0 FPS';
    this.statUnique.textContent = '0 / 0';
    this.statDuplicates.textContent = '0';
    this.statSession.textContent = '—';
    if (this.errorBanner) {
      this.errorBanner.style.display = 'none';
    }
    this.snapshotSummary.textContent = appI18n.t('rxSnapshotHint');
    this.snapshotSummary.classList.remove('warn');
    this.statusText.classList.remove('warn');
    this.transitionState('STANDBY', appI18n.t('rxStatusReset'));
  }

  getReconstructedFile(): ReconstructedFile | null {
    return this.reconstructed;
  }

  getBlockStates(): Uint8Array {
    return this.blockStates.slice();
  }

  getRxState(): RxState {
    return this.rxState;
  }

  getCameraState(): CameraState {
    return this.cameraState;
  }
}
