import type {
  ActiveDecoderBackend,
  DecoderPreference,
  DecodeWorkerResponse,
} from './types.ts';

export interface ScannerCallbacks {
  onQrDecoded: (text: string, backend: ActiveDecoderBackend, durationMs: number) => void;
  onBackendChange: (backend: ActiveDecoderBackend, nativeSupported: boolean) => void;
  onScanMetrics: (scanFps: number, lastDecodeMs: number) => void;
  onError: (message: string) => void;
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

  private worker: Worker;
  private workerReady = false;
  private workerBusy = false;
  private reusableBuffer: ArrayBuffer | null = null;
  private frameId = 0;

  private stream: MediaStream | null = null;
  private track: MediaStreamTrack | null = null;
  private rafId: number | null = null;
  private scanning = false;
  private torchOn = false;
  private inverted = false;

  // Sliding window for scan FPS telemetry
  private processedTimestamps: number[] = [];
  private snapshotResolvers = new Map<
    number,
    (res: { text: string | null; backend: ActiveDecoderBackend; durationMs: number }) => void
  >();

  constructor(video: HTMLVideoElement, callbacks: ScannerCallbacks) {
    this.video = video;
    this.callbacks = callbacks;

    this.cropCanvas = document.createElement('canvas');
    const ctx = this.cropCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('Failed to acquire 2D canvas context for optical scanner');
    }
    this.cropCtx = ctx;

    this.worker = new Worker(new URL('./workers/qr-decode.worker.ts', import.meta.url), {
      type: 'module',
    });
    this.worker.onmessage = (event: MessageEvent<DecodeWorkerResponse>) => {
      this.handleWorkerMessage(event.data);
    };
    this.worker.onerror = (err) => {
      this.callbacks.onError(`Decode worker error: ${err.message}`);
    };

    this.worker.postMessage({ type: 'init', preference: 'auto' });
  }

  setDecoderPreference(preference: DecoderPreference): void {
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

  private dispatchSingleBuffer(
    rgbaBuffer: ArrayBuffer,
    width: number,
    height: number,
  ): Promise<{ text: string | null; backend: ActiveDecoderBackend; durationMs: number }> {
    return new Promise((resolve) => {
      const id = ++this.frameId;
      this.snapshotResolvers.set(id, resolve);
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
      this.callbacks.onBackendChange(msg.activeBackend, msg.nativeSupported);
      return;
    }

    if (msg.type === 'error') {
      this.workerBusy = false;
      this.callbacks.onError(msg.message);
      return;
    }

    if (msg.type === 'decode-result') {
      // Check if this was a one-shot snapshot/canvas decode
      const resolver = this.snapshotResolvers.get(msg.id);
      if (resolver) {
        this.snapshotResolvers.delete(msg.id);
        resolver({
          text: msg.text,
          backend: msg.backend,
          durationMs: msg.durationMs,
        });
        return;
      }

      // Reclaim transferred ArrayBuffer for zero-allocation reuse on next camera frame.
      this.reusableBuffer = msg.rgbaBuffer;
      this.workerBusy = false;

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
    this.worker.terminate();
  }
}
