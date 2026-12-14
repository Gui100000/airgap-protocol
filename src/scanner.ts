import { CameraUnavailableError, isOverconstrainedError } from './camera-errors.ts';
import type {
  ActiveCameraMetadata,
  ActiveDecoderBackend,
  DecoderPreference,
  DecodeWorkerResponse,
} from './types.ts';

export interface ScannerCallbacks {
  onQrDecoded: (text: string, backend: ActiveDecoderBackend, durationMs: number) => void;
  onBackendChange: (backend: ActiveDecoderBackend, nativeSupported: boolean) => void;
  onScanMetrics: (scanFps: number, lastDecodeMs: number) => void;
  onError: (message: string, fatal?: boolean) => void;
}

type DecodeResult = {
  text: string | null;
  backend: ActiveDecoderBackend;
  durationMs: number;
};

interface SnapshotResolver {
  resolve: (res: DecodeResult) => void;
  reject: (err: Error) => void;
}

/** Central square crop ratio matching the on-screen reticle. */
const CROP_RATIO = 0.78;
/** Maximum square crop side sent to the decode worker to keep latency low. */
const MAX_CROP_DIM = 640;

export class OpticalScanner {
  private video: HTMLVideoElement;
  private cropCanvas: HTMLCanvasElement;
  private cropCtx: CanvasRenderingContext2D;
  private callbacks: ScannerCallbacks;

  private worker!: Worker;
  private workerReady = false;
  private workerBusy = false;
  private workerFailed = false;
  private workerReadyPromise!: Promise<void>;
  private resolveWorkerReady: (() => void) | null = null;
  private rejectWorkerReady: ((err: Error) => void) | null = null;
  private currentPreference: DecoderPreference = 'auto';
  private reusableBuffer: ArrayBuffer | null = null;
  private frameId = 0;

  private stream: MediaStream | null = null;
  private track: MediaStreamTrack | null = null;
  private rafId: number | null = null;
  private scanning = false;
  private torchOn = false;
  private inverted = false;
  private cameraRequestSeq = 0;

  // Sliding window for scan FPS telemetry
  private processedTimestamps: number[] = [];
  private snapshotResolvers = new Map<number, SnapshotResolver>();

  constructor(video: HTMLVideoElement, callbacks: ScannerCallbacks) {
    this.video = video;
    this.callbacks = callbacks;

    this.cropCanvas = document.createElement('canvas');
    const ctx = this.cropCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('Failed to acquire 2D canvas context for optical scanner');
    }
    this.cropCtx = ctx;

    this.initWorker();
  }

  private initWorker(): void {
    this.workerReady = false;
    this.workerBusy = false;
    this.workerFailed = false;
    this.reusableBuffer = null;

    this.workerReadyPromise = new Promise<void>((resolve, reject) => {
      this.resolveWorkerReady = resolve;
      this.rejectWorkerReady = reject;
    });
    // Prevent unhandled rejection if initialization fails before any caller awaits readiness.
    this.workerReadyPromise.catch(() => {});

    this.worker = new Worker(new URL('./workers/qr-decode.worker.ts', import.meta.url), {
      type: 'module',
    });
    this.worker.onmessage = (event: MessageEvent<DecodeWorkerResponse>) => {
      this.handleWorkerMessage(event.data);
    };
    this.worker.onerror = (err) => {
      const detail = err.message || 'Unexpected decode worker failure';
      this.handleFatalWorkerError(`Decode worker error: ${detail}`);
    };

    this.worker.postMessage({ type: 'init', preference: this.currentPreference });
  }

  private ensureWorkerReady(): Promise<void> {
    if (this.workerFailed) {
      this.initWorker();
    }
    return this.workerReadyPromise;
  }

  private rejectAllSnapshots(err: Error): void {
    for (const resolver of this.snapshotResolvers.values()) {
      resolver.reject(err);
    }
    this.snapshotResolvers.clear();
  }

  private handleFatalWorkerError(message: string): void {
    const wasReady = this.workerReady;
    const error = new Error(message);

    this.workerReady = false;
    this.workerBusy = false;
    this.reusableBuffer = null;

    const rejectReady = this.rejectWorkerReady;
    this.resolveWorkerReady = null;
    this.rejectWorkerReady = null;
    rejectReady?.(error);

    this.rejectAllSnapshots(error);
    this.callbacks.onError(message, true);

    try {
      this.worker.terminate();
    } catch {
      // Ignore termination errors on already-dead workers.
    }

    if (wasReady) {
      // Runtime crash after successful startup: recreate immediately for seamless recovery.
      this.initWorker();
    } else {
      // Startup/WASM init failure: avoid tight restart loops; recreate on next user action.
      this.workerFailed = true;
    }
  }

  setDecoderPreference(preference: DecoderPreference): void {
    this.currentPreference = preference;
    if (this.workerFailed) {
      this.initWorker();
      return;
    }
    this.worker.postMessage({ type: 'set-preference', preference });
  }

  retryWorkerInit(preference: DecoderPreference): void {
    this.currentPreference = preference;
    if (this.workerFailed) {
      this.initWorker();
      return;
    }
    if (!this.workerReady) {
      this.worker.postMessage({ type: 'init', preference });
    }
  }

  async listCameras(): Promise<MediaDeviceInfo[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      return devices.filter((d) => d.kind === 'videoinput');
    } catch {
      return [];
    }
  }

  hasActiveStream(): boolean {
    return Boolean(
      this.stream &&
        this.track &&
        this.track.readyState !== 'ended' &&
        this.scanning,
    );
  }

  getActiveCameraMetadata(): ActiveCameraMetadata {
    if (!this.stream || !this.track) {
      return {
        deviceId: null,
        label: null,
        torchSupported: false,
        torchOn: false,
      };
    }

    let deviceId: string | null = null;
    if (typeof this.track.getSettings === 'function') {
      try {
        const settings = this.track.getSettings();
        if (typeof settings.deviceId === 'string' && settings.deviceId.length > 0) {
          deviceId = settings.deviceId;
        }
      } catch {
        deviceId = null;
      }
    }

    let torchSupported = false;
    if (typeof this.track.getCapabilities === 'function') {
      try {
        const caps = this.track.getCapabilities() as MediaTrackCapabilities & {
          torch?: boolean;
        };
        torchSupported = caps.torch === true;
      } catch {
        torchSupported = false;
      }
    }

    return {
      deviceId,
      label: this.track.label || null,
      torchSupported,
      torchOn: this.torchOn,
    };
  }

  private stopStreamTracks(stream: MediaStream | null): void {
    if (!stream) return;
    for (const track of stream.getTracks()) {
      track.stop();
    }
  }

  private async acquireStream(deviceId?: string): Promise<MediaStream> {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new CameraUnavailableError();
    }

    const primaryConstraints: MediaTrackConstraints = {
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30 },
    };

    if (deviceId) {
      primaryConstraints.deviceId = { exact: deviceId };
    } else {
      primaryConstraints.facingMode = { ideal: 'environment' };
    }

    try {
      return await navigator.mediaDevices.getUserMedia({
        video: primaryConstraints,
        audio: false,
      });
    } catch (err) {
      if (!isOverconstrainedError(err)) {
        throw err;
      }
      // Tiered fallback: relax 720p ideal constraints to basic video constraints.
      const fallbackVideo: boolean | MediaTrackConstraints = deviceId
        ? { deviceId: { exact: deviceId } }
        : true;
      return navigator.mediaDevices.getUserMedia({
        video: fallbackVideo,
        audio: false,
      });
    }
  }

  private async attachAndPlayStream(stream: MediaStream): Promise<void> {
    this.video.srcObject = stream;

    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        this.video.onloadedmetadata = null;
        this.video.onerror = null;
      };

      const startPlayback = () => {
        cleanup();
        Promise.resolve(this.video.play())
          .then(() => resolve())
          .catch((playErr) => reject(playErr));
      };

      if (this.video.readyState >= HTMLMediaElement.HAVE_METADATA) {
        startPlayback();
        return;
      }

      this.video.onloadedmetadata = startPlayback;
      this.video.onerror = () => {
        cleanup();
        reject(new Error('Failed to load camera video stream'));
      };
    });
  }

  async startCamera(deviceId?: string): Promise<ActiveCameraMetadata> {
    if (this.workerFailed) {
      this.initWorker();
    }
    const reqSeq = ++this.cameraRequestSeq;
    const newStream = await this.acquireStream(deviceId);

    if (reqSeq !== this.cameraRequestSeq) {
      this.stopStreamTracks(newStream);
      return this.getActiveCameraMetadata();
    }

    const newTrack = newStream.getVideoTracks()[0] ?? null;
    if (!newTrack || newTrack.readyState === 'ended') {
      this.stopStreamTracks(newStream);
      const err = new Error('No active video track');
      err.name = 'NotReadableError';
      throw err;
    }

    const prevStream = this.stream;

    try {
      await this.attachAndPlayStream(newStream);
    } catch (attachErr) {
      this.stopStreamTracks(newStream);
      this.video.srcObject = prevStream;
      if (prevStream) {
        void Promise.resolve(this.video.play()).catch(() => {});
      }
      throw attachErr;
    }

    if (reqSeq !== this.cameraRequestSeq) {
      this.stopStreamTracks(newStream);
      if (this.video.srcObject === newStream) {
        this.video.srcObject = this.stream;
      }
      return this.getActiveCameraMetadata();
    }

    this.stream = newStream;
    this.track = newTrack;
    this.torchOn = false;

    if (prevStream && prevStream !== newStream) {
      this.stopStreamTracks(prevStream);
    }

    // Enable continuous autofocus when supported by the camera hardware.
    await this.enableContinuousAutofocus();

    if (!this.scanning) {
      this.scanning = true;
      this.processedTimestamps = [];
      this.scheduleNextFrame();
    }

    return this.getActiveCameraMetadata();
  }

  private async enableContinuousAutofocus(): Promise<void> {
    if (!this.track || typeof this.track.getCapabilities !== 'function') return;
    try {
      const caps = this.track.getCapabilities() as MediaTrackCapabilities & {
        focusMode?: string[];
      };
      if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
        await this.track.applyConstraints({
          advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
        });
      }
    } catch {
      // Some browsers report capability but reject constraint; ignore safely.
    }
  }

  stopCamera(): void {
    this.cameraRequestSeq += 1;
    this.scanning = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.stream) {
      this.stopStreamTracks(this.stream);
      this.stream = null;
      this.track = null;
    }
    this.video.onloadedmetadata = null;
    this.video.onerror = null;
    this.video.srcObject = null;
    this.torchOn = false;
    this.setInverted(false);
  }

  setInverted(on: boolean): void {
    this.inverted = on;
    this.video.classList.toggle('inverted', on);
  }

  isInverted(): boolean {
    return this.inverted;
  }

  async toggleTorch(): Promise<boolean> {
    if (!this.track || typeof this.track.getCapabilities !== 'function') {
      return false;
    }
    const caps = this.track.getCapabilities() as MediaTrackCapabilities & {
      torch?: boolean;
    };
    if (!caps.torch) return false;

    this.torchOn = !this.torchOn;
    try {
      await this.track.applyConstraints({
        advanced: [{ torch: this.torchOn } as MediaTrackConstraintSet],
      });
      return this.torchOn;
    } catch {
      this.torchOn = false;
      return false;
    }
  }

  /**
   * Decodes a static image file or canvas frame through the dedicated decode worker.
   */
  async decodeCanvas(sourceCanvas: HTMLCanvasElement): Promise<DecodeResult> {
    const w = sourceCanvas.width;
    const h = sourceCanvas.height;
    const ctx = sourceCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    const imgData = ctx.getImageData(0, 0, w, h);
    const copy = imgData.data.buffer.slice(0);
    return this.dispatchSingleBuffer(copy, w, h);
  }

  async decodeImageFile(file: File): Promise<DecodeResult> {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1024 / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const tmp = document.createElement('canvas');
    tmp.width = w;
    tmp.height = h;
    const ctx = tmp.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      bitmap.close();
      throw new Error('Canvas 2D context unavailable');
    }
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();
    return this.decodeCanvas(tmp);
  }

  private async dispatchSingleBuffer(
    rgbaBuffer: ArrayBuffer,
    width: number,
    height: number,
  ): Promise<DecodeResult> {
    await this.ensureWorkerReady();
    return new Promise((resolve, reject) => {
      this.postDecodeFrame(rgbaBuffer, width, height, { resolve, reject }, true);
    });
  }

  private postDecodeFrame(
    rgbaBuffer: ArrayBuffer,
    width: number,
    height: number,
    resolver?: SnapshotResolver,
    tryInverted?: boolean,
  ): void {
    const id = ++this.frameId;
    if (resolver) {
      this.snapshotResolvers.set(id, resolver);
    }
    this.worker.postMessage(
      {
        type: 'decode-frame',
        id,
        width,
        height,
        rgbaBuffer,
        ...(tryInverted ? { tryInverted: true } : {}),
      },
      [rgbaBuffer],
    );
  }

  private scheduleNextFrame(): void {
    if (!this.scanning) return;
    this.rafId = requestAnimationFrame(() => {
      if (!this.scanning) return;
      this.captureAndSendFrame();
      this.scheduleNextFrame();
    });
  }

  private captureAndSendFrame(): void {
    if (!this.workerReady || this.workerBusy) return;
    if (this.video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;

    const vw = this.video.videoWidth;
    const vh = this.video.videoHeight;
    if (!vw || !vh) return;

    // Central square crop to cut pixel processing and reject background clutter.
    const cropSrcSize = Math.round(Math.min(vw, vh) * CROP_RATIO);
    const sx = Math.round((vw - cropSrcSize) / 2);
    const sy = Math.round((vh - cropSrcSize) / 2);
    const targetDim = Math.min(cropSrcSize, MAX_CROP_DIM);

    if (this.cropCanvas.width !== targetDim || this.cropCanvas.height !== targetDim) {
      this.cropCanvas.width = targetDim;
      this.cropCanvas.height = targetDim;
      this.reusableBuffer = null;
    }

    this.cropCtx.drawImage(
      this.video,
      sx,
      sy,
      cropSrcSize,
      cropSrcSize,
      0,
      0,
      targetDim,
      targetDim,
    );

    const imgData = this.cropCtx.getImageData(0, 0, targetDim, targetDim);
    if (this.inverted) {
      const data = imgData.data;
      for (let i = 0; i < data.length; i += 4) {
        data[i] = 255 - data[i];
        data[i + 1] = 255 - data[i + 1];
        data[i + 2] = 255 - data[i + 2];
      }
    }
    const byteLen = imgData.data.byteLength;

    let transferBuf: ArrayBuffer;
    if (this.reusableBuffer && this.reusableBuffer.byteLength === byteLen) {
      new Uint8Array(this.reusableBuffer).set(imgData.data);
      transferBuf = this.reusableBuffer;
      this.reusableBuffer = null;
    } else {
      transferBuf = imgData.data.buffer.slice(0);
    }

    this.workerBusy = true;
    this.postDecodeFrame(transferBuf, targetDim, targetDim);
  }

  private handleWorkerMessage(msg: DecodeWorkerResponse): void {
    if (msg.type === 'ready') {
      this.workerReady = true;
      this.workerFailed = false;
      const resolveReady = this.resolveWorkerReady;
      this.resolveWorkerReady = null;
      this.rejectWorkerReady = null;
      resolveReady?.();
      this.callbacks.onBackendChange(msg.activeBackend, msg.nativeSupported);
      return;
    }

    if (msg.type === 'error') {
      this.workerBusy = false;
      if (msg.fatal) {
        this.handleFatalWorkerError(msg.message);
        return;
      }

      const error = new Error(msg.message);
      if (msg.id !== undefined) {
        const resolver = this.snapshotResolvers.get(msg.id);
        if (resolver) {
          this.snapshotResolvers.delete(msg.id);
          resolver.reject(error);
        }
      } else {
        this.rejectAllSnapshots(error);
      }

      this.callbacks.onError(msg.message, false);
      return;
    }

    if (msg.type === 'decode-result') {
      // Check if this was a one-shot snapshot/canvas decode
      const resolver = this.snapshotResolvers.get(msg.id);
      if (resolver) {
        this.snapshotResolvers.delete(msg.id);
        resolver.resolve({
          text: msg.text,
          backend: msg.backend,
          durationMs: msg.durationMs,
        });
        return;
      }

      // Reclaim transferred ArrayBuffer for zero-allocation reuse on next camera frame.
      this.reusableBuffer = msg.rgbaBuffer;
      this.workerBusy = false;

      if (!this.scanning) {
        return;
      }

      const now = performance.now();
      this.processedTimestamps.push(now);
      const cutoff = now - 1000;
      while (this.processedTimestamps.length > 0 && this.processedTimestamps[0] < cutoff) {
        this.processedTimestamps.shift();
      }
      this.callbacks.onScanMetrics(this.processedTimestamps.length, msg.durationMs);

      if (msg.text) {
        this.callbacks.onQrDecoded(msg.text, msg.backend, msg.durationMs);
      }
    }
  }
}
