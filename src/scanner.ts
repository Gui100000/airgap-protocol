import type {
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

interface SnapshotDecodeResult {
  text: string | null;
  backend: ActiveDecoderBackend;
  durationMs: number;
}

interface SnapshotResolver {
  resolve: (res: SnapshotDecodeResult) => void;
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

  async listCameras(): Promise<MediaDeviceInfo[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      return devices.filter((d) => d.kind === 'videoinput');
    } catch {
      return [];
    }
  }

  async startCamera(deviceId?: string): Promise<void> {
    this.stopCamera();
    if (this.workerFailed) {
      this.initWorker();
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Camera API (getUserMedia) is unavailable in this browser/context.');
    }

    const videoConstraints: MediaTrackConstraints = {
      width: { ideal: 1280, min: 640 },
      height: { ideal: 720, min: 480 },
      frameRate: { ideal: 30 },
    };

    if (deviceId) {
      videoConstraints.deviceId = { exact: deviceId };
    } else {
      videoConstraints.facingMode = { ideal: 'environment' };
    }

    this.stream = await navigator.mediaDevices.getUserMedia({
      video: videoConstraints,
      audio: false,
    });

    this.video.srcObject = this.stream;
    this.track = this.stream.getVideoTracks()[0] ?? null;

    // Enable continuous autofocus when supported by the camera hardware.
    await this.enableContinuousAutofocus();

    await new Promise<void>((resolve) => {
      this.video.onloadedmetadata = () => {
        void this.video.play();
        resolve();
      };
    });

    this.scanning = true;
    this.processedTimestamps = [];
    this.scheduleNextFrame();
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
    this.scanning = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
      this.track = null;
    }
    this.video.srcObject = null;
    this.torchOn = false;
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
  async decodeCanvas(
    sourceCanvas: HTMLCanvasElement,
  ): Promise<{ text: string | null; backend: ActiveDecoderBackend; durationMs: number }> {
    const w = sourceCanvas.width;
    const h = sourceCanvas.height;
    const ctx = sourceCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    const imgData = ctx.getImageData(0, 0, w, h);
    const copy = imgData.data.buffer.slice(0);
    return this.dispatchSingleBuffer(copy, w, h);
  }

  async decodeImageFile(
    file: File,
  ): Promise<{ text: string | null; backend: ActiveDecoderBackend; durationMs: number }> {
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
    const imgData = ctx.getImageData(0, 0, w, h);
    const copy = imgData.data.buffer.slice(0);
    return this.dispatchSingleBuffer(copy, w, h);
  }

  private async dispatchSingleBuffer(
    rgbaBuffer: ArrayBuffer,
    width: number,
    height: number,
  ): Promise<SnapshotDecodeResult> {
    await this.ensureWorkerReady();
    return new Promise((resolve, reject) => {
      const id = ++this.frameId;
      this.snapshotResolvers.set(id, { resolve, reject });
      this.worker.postMessage(
        {
          type: 'decode-frame',
          id,
          width,
          height,
          rgbaBuffer,
        },
        [rgbaBuffer],
      );
    });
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
    const id = ++this.frameId;
    this.worker.postMessage(
      {
        type: 'decode-frame',
        id,
        width: targetDim,
        height: targetDim,
        rgbaBuffer: transferBuf,
      },
      [transferBuf],
    );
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

  destroy(): void {
    this.stopCamera();
    const err = new Error('Scanner destroyed');
    const rejectReady = this.rejectWorkerReady;
    this.resolveWorkerReady = null;
    this.rejectWorkerReady = null;
    rejectReady?.(err);
    this.rejectAllSnapshots(err);
    this.worker.terminate();
  }
}
