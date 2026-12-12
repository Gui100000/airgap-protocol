/// <reference lib="webworker" />

import initWasm, { WasmTransmitter } from '../../wasm/pkg/airgap_wasm.js';
import type {
  EccLevel,
  QrFrame,
  TxEncodeWorkerRequest,
  TxEncodeWorkerResponse,
  TxMetadata,
} from '../types.ts';

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

interface RetainedSource {
  bytes: Uint8Array;
  filename: string;
  mimeType: string;
}

let wasmInitPromise: Promise<void> | null = null;
let wasmTx: WasmTransmitter | null = null;
let currentSource: RetainedSource | null = null;
let activeGenerationId = 0;

function ensureWorkerWasmReady(): Promise<void> {
  if (!wasmInitPromise) {
    wasmInitPromise = initWasm().then(() => undefined);
  }
  return wasmInitPromise;
}

function post(msg: TxEncodeWorkerResponse, transfer: Transferable[] = []): void {
  workerScope.postMessage(msg, transfer);
}

function freeEncoder(): void {
  if (wasmTx) {
    try {
      wasmTx.free();
    } catch {
      // Ignore double-free or already-dropped WASM handle
    }
    wasmTx = null;
  }
}

function extractTransferableModules(modules: Uint8Array | number[]): ArrayBuffer {
  const bytes = modules instanceof Uint8Array ? modules : new Uint8Array(modules);
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return bytes.buffer;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function buildTransmitter(
  source: RetainedSource,
  chunkSize: number,
  eccLevel: EccLevel,
): TxMetadata {
  freeEncoder();
  wasmTx = new WasmTransmitter(
    source.bytes,
    source.filename,
    source.mimeType,
    chunkSize,
    eccLevel,
  );
  return wasmTx.metadata() as TxMetadata;
}

async function handleLoad(
  generationId: number,
  buffer: ArrayBuffer,
  filename: string,
  mimeType: string,
  chunkSize: number,
  eccLevel: EccLevel,
): Promise<void> {
  activeGenerationId = generationId;
  try {
    await ensureWorkerWasmReady();
    if (generationId !== activeGenerationId) return;

    const source: RetainedSource = {
      bytes: new Uint8Array(buffer),
      filename,
      mimeType,
    };
    currentSource = source;

    const metadata = buildTransmitter(source, chunkSize, eccLevel);
    if (generationId !== activeGenerationId) return;

    post({
      type: 'loaded',
      generationId,
      metadata,
    });
  } catch (err) {
    freeEncoder();
    currentSource = null;
    if (generationId !== activeGenerationId) return;
    post({
      type: 'error',
      generationId,
      phase: 'load',
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

async function handleRebuild(
  generationId: number,
  chunkSize: number,
  eccLevel: EccLevel,
): Promise<void> {
  activeGenerationId = generationId;
  try {
    await ensureWorkerWasmReady();
    if (generationId !== activeGenerationId) return;

    if (!currentSource) {
      throw new Error('No source file is loaded in the encoder worker.');
    }

    const metadata = buildTransmitter(currentSource, chunkSize, eccLevel);
    if (generationId !== activeGenerationId) return;

    post({
      type: 'loaded',
      generationId,
      metadata,
    });
  } catch (err) {
    freeEncoder();
    currentSource = null;
    if (generationId !== activeGenerationId) return;
    post({
      type: 'error',
      generationId,
      phase: 'rebuild',
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

function handleFrameAt(generationId: number, index: number, requestId: number): void {
  if (generationId !== activeGenerationId) return;
  if (!wasmTx) {
    post({
      type: 'error',
      generationId,
      phase: 'frame',
      requestId,
      message: 'Transmitter encoder is not initialized.',
    });
    return;
  }

  try {
    const rawFrame = wasmTx.frame_at(index) as QrFrame;
    const modulesBuffer = extractTransferableModules(rawFrame.modules);

    post(
      {
        type: 'frame',
        generationId,
        requestId,
        frame: {
          packetIndex: rawFrame.packetIndex,
          sessionId: rawFrame.sessionId,
          sourceBlock: rawFrame.sourceBlock,
          esi: rawFrame.esi,
          isRepair: rawFrame.isRepair,
          wireBytes: rawFrame.wireBytes,
          width: rawFrame.width,
          modulesBuffer,
          qrText: rawFrame.qrText,
        },
      },
      [modulesBuffer],
    );
  } catch (err) {
    post({
      type: 'error',
      generationId,
      phase: 'frame',
      requestId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

function handleReset(generationId: number): void {
  activeGenerationId = generationId;
  freeEncoder();
  currentSource = null;
}

workerScope.onmessage = (event: MessageEvent<TxEncodeWorkerRequest>) => {
  const msg = event.data;
  switch (msg.type) {
    case 'load':
      void handleLoad(
        msg.generationId,
        msg.buffer,
        msg.filename,
        msg.mimeType,
        msg.chunkSize,
        msg.eccLevel,
      );
      break;
    case 'rebuild':
      void handleRebuild(msg.generationId, msg.chunkSize, msg.eccLevel);
      break;
    case 'frame-at':
      handleFrameAt(msg.generationId, msg.index, msg.requestId);
      break;
    case 'reset':
      handleReset(msg.generationId);
      break;
  }
};
