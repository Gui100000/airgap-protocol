/// <reference lib="webworker" />

import initWasm, { WasmQrDecoder } from '../../wasm/pkg/airgap_wasm.js';
import type {
  ActiveDecoderBackend,
  DecoderPreference,
  DecodeWorkerRequest,
  DecodeWorkerResponse,
} from '../types.ts';

interface BarcodeDetectorLike {
  detect(image: ImageBitmapSource): Promise<Array<{ rawValue?: string }>>;
}

interface BarcodeDetectorCtor {
  new (options?: { formats?: string[] }): BarcodeDetectorLike;
  getSupportedFormats?: () => Promise<string[]>;
}

const workerScope = self as unknown as DedicatedWorkerGlobalScope & {
  BarcodeDetector?: BarcodeDetectorCtor;
};

const MISS_PROBE_INTERVAL = 8;

let wasmDecoder: WasmQrDecoder | null = null;
let barcodeDetector: BarcodeDetectorLike | null = null;
let nativeSupported = false;
let preference: DecoderPreference = 'auto';
let initPromise: Promise<void> | null = null;
let consecutiveMisses = 0;

function getActiveBackend(): ActiveDecoderBackend {
  if (preference === 'auto' && nativeSupported && barcodeDetector) {
    return 'BarcodeDetector';
  }
  return 'Rust/WASM (rqrr)';
}

function post(msg: DecodeWorkerResponse, transfer: Transferable[] = []): void {
  workerScope.postMessage(msg, transfer);
}

async function initDecoders(pref: DecoderPreference): Promise<void> {
  preference = pref;
  consecutiveMisses = 0;

  // 1. Always initialize Rust/WASM rqrr decoder so fallback is instant and offline-ready.
  if (!wasmDecoder) {
    await initWasm();
    wasmDecoder = new WasmQrDecoder();
  }

  // 2. Detect native BarcodeDetector support for qr_code.
  nativeSupported = false;
  barcodeDetector = null;
  if (typeof workerScope.BarcodeDetector === 'function') {
    try {
      const supported = workerScope.BarcodeDetector.getSupportedFormats
        ? await workerScope.BarcodeDetector.getSupportedFormats()
        : ['qr_code'];
      if (supported.includes('qr_code')) {
        barcodeDetector = new workerScope.BarcodeDetector({ formats: ['qr_code'] });
        nativeSupported = true;
      }
    } catch {
      nativeSupported = false;
      barcodeDetector = null;
    }
  }

  post({
    type: 'ready',
    nativeSupported,
    activeBackend: getActiveBackend(),
  });
}

function startInit(pref: DecoderPreference): Promise<void> {
  if (!initPromise) {
    initPromise = initDecoders(pref);
  }
  return initPromise;
}

async function handleDecodeFrame(
  id: number,
  width: number,
  height: number,
  rgbaBuffer: ArrayBuffer,
  tryInverted = false,
): Promise<void> {
  try {
    await startInit(preference);
  } catch (err) {
    post({
      type: 'error',
      id,
      fatal: true,
      message: err instanceof Error ? err.message : String(err),
    });
    return;
  }

  const t0 = performance.now();
  let decodedText: string | null = null;
  let usedBackend: ActiveDecoderBackend = getActiveBackend();
  const nativeActive = preference === 'auto' && nativeSupported && barcodeDetector !== null;
  let nativeThrew = false;

  try {
    const rgba = new Uint8ClampedArray(rgbaBuffer);

    // Hybrid path 1: Try native BarcodeDetector first when enabled & available.
    if (nativeActive && barcodeDetector) {
      try {
        const imgData = new ImageData(rgba, width, height);
        const results = await barcodeDetector.detect(imgData);
        if (results && results.length > 0) {
          for (const item of results) {
            if (item.rawValue && item.rawValue.startsWith('AG1:')) {
              decodedText = item.rawValue;
              usedBackend = 'BarcodeDetector';
              break;
            }
          }
          if (!decodedText && results[0]?.rawValue) {
            decodedText = results[0].rawValue;
            usedBackend = 'BarcodeDetector';
          }
        }
      } catch {
        // Native BarcodeDetector threw on this frame — seamlessly fall back to WASM below.
        nativeThrew = true;
      }
    }

    // Hybrid path 2: Rust/WASM rqrr fallback (or primary when BarcodeDetector is unavailable).
    // Throttle redundant WASM fallback on empty native frames and gate inverted polarity probes.
    if (!decodedText && wasmDecoder) {
      const isProbeFrame = (consecutiveMisses + 1) % MISS_PROBE_INTERVAL === 0;
      const shouldRunWasm = !nativeActive || nativeThrew || tryInverted || isProbeFrame;
      if (shouldRunWasm) {
        const shouldTryInverted = tryInverted || isProbeFrame;
        const wasmResult = wasmDecoder.decode_rgba(
          new Uint8Array(rgbaBuffer),
          width,
          height,
          shouldTryInverted,
        );
        if (wasmResult) {
          decodedText = wasmResult;
          usedBackend = 'Rust/WASM (rqrr)';
        }
      }
    }
  } catch (err) {
    post({
      type: 'error',
      id,
      message: err instanceof Error ? err.message : String(err),
    });
    return;
  }

  if (decodedText) {
    consecutiveMisses = 0;
  } else {
    consecutiveMisses += 1;
  }

  const durationMs = performance.now() - t0;

  // Ping-pong the ArrayBuffer back to main thread to avoid per-frame allocations/GC.
  post(
    {
      type: 'decode-result',
      id,
      text: decodedText,
      backend: usedBackend,
      durationMs,
      rgbaBuffer,
    },
    [rgbaBuffer],
  );
}

workerScope.onmessage = (event: MessageEvent<DecodeWorkerRequest>) => {
  const msg = event.data;
  if (msg.type === 'init') {
    void startInit(msg.preference).catch((err) => {
      post({
        type: 'error',
        fatal: true,
        message: err instanceof Error ? err.message : String(err),
      });
    });
  } else if (msg.type === 'set-preference') {
    preference = msg.preference;
    consecutiveMisses = 0;
    const readyTask = initPromise ? initPromise : startInit(preference);
    void readyTask
      .then(() => {
        post({
          type: 'ready',
          nativeSupported,
          activeBackend: getActiveBackend(),
        });
      })
      .catch(() => {
        // Fatal init error already reported to the main thread.
      });
  } else if (msg.type === 'decode-frame') {
    void handleDecodeFrame(
      msg.id,
      msg.width,
      msg.height,
      msg.rgbaBuffer,
      Boolean(msg.tryInverted),
    );
  }
};
