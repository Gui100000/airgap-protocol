import initWasm, {
  WasmQrDecoder,
  WasmReceiver,
  WasmTransmitter,
} from '../wasm/pkg/airgap_wasm.js';

let initPromise: Promise<void> | null = null;

/**
 * Ensures the Rust/WebAssembly binary is instantiated exactly once.
 */
export function ensureWasmReady(): Promise<void> {
  if (!initPromise) {
    initPromise = Promise.resolve()
      .then(() => initWasm())
      .then(() => undefined)
      .catch((err) => {
        initPromise = null;
        throw err;
      });
  }
  return initPromise;
}

export { WasmQrDecoder, WasmReceiver, WasmTransmitter };
