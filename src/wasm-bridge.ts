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
    initPromise = initWasm().then(() => undefined);
  }
  return initPromise;
}

export { WasmQrDecoder, WasmReceiver, WasmTransmitter };
