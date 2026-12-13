/// <reference lib="webworker" />

import initWasm, { WasmTransmitter } from '../../wasm/pkg/airgap_wasm.js';
import type {
  EncodeWorkerInitMsg,
  EncodeWorkerRequest,
  EncodeWorkerResponse,
  QrFrame,
  TransferableQrFrame,
  TxMetadata,
} from '../types.ts';

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

let wasmReadyPromise: Promise<void> | null = null;
let wasmTx: WasmTransmitter | null = null;
let activeGeneration = 0;

function ensureWorkerWasmReady(): Promise<void> {
  if (!wasmReadyPromise) {
    wasmReadyPromise = Promise.resolve()
      .then(() => initWasm())
      .then(() => undefined)
      .catch((err) => {
        wasmReadyPromise = null;
        throw err;
      });
  }
  return wasmReadyPromise;
}

function post(msg: EncodeWorkerResponse, transfer: Transferable[] = []): void {
  workerScope.postMessage(msg, transfer);
}

function freeEncoder(): void {
  if (wasmTx) {
    wasmTx.free();
    wasmTx = null;
  }
}

function toTransferableFrame(frame: QrFrame): {
  transferableFrame: TransferableQrFrame;
  modulesBuffer: ArrayBuffer;
} {
  let modulesBytes: Uint8Array;
  if (frame.modules instanceof Uint8Array) {
    if (
      frame.modules.byteOffset === 0 &&
      frame.modules.byteLength === frame.modules.buffer.byteLength &&
      frame.modules.buffer instanceof ArrayBuffer
    ) {
      modulesBytes = frame.modules;
    } else {
      modulesBytes = frame.modules.slice();
    }
  } else {
    modulesBytes = Uint8Array.from(frame.modules);
  }

  const modulesBuffer = modulesBytes.buffer as ArrayBuffer;
  return {
    transferableFrame: {
      packetIndex: frame.packetIndex,
      sessionId: frame.sessionId,
      sourceBlock: frame.sourceBlock,
      esi: frame.esi,
      isRepair: frame.isRepair,
      wireBytes: frame.wireBytes,
      width: frame.width,
      modulesBuffer,
      qrText: frame.qrText,
    },
    modulesBuffer,
  };
}

function encodeTransferableFrame(index: number): {
  transferableFrame: TransferableQrFrame;
  modulesBuffer: ArrayBuffer;
} {
  if (!wasmTx) {
    throw new Error('Transmitter encoder is not initialized');
  }
  const frame = wasmTx.frame_at(index) as QrFrame;
  return toTransferableFrame(frame);
}

async function handleInit(msg: EncodeWorkerInitMsg): Promise<void> {
  if (msg.generation < activeGeneration) {
    return;
  }
  activeGeneration = msg.generation;

  try {
    await ensureWorkerWasmReady();

    // Another init or dispose may have arrived while awaiting WASM instantiation.
    if (msg.generation !== activeGeneration) {
      return;
    }

    freeEncoder();

    const fileBytes = new Uint8Array(msg.fileBytes);
    wasmTx = new WasmTransmitter(
      fileBytes,
      msg.filename,
      msg.mimeType,
      msg.chunkSize,
      msg.eccLevel,
    );

    const metadata = wasmTx.metadata() as TxMetadata;
    const { transferableFrame: initialFrame, modulesBuffer } = encodeTransferableFrame(0);

    post(
      {
        type: 'ready',
        generation: msg.generation,
        metadata,
        initialFrame,
      },
      [modulesBuffer],
    );
  } catch (err) {
    freeEncoder();
    post({
      type: 'error',
      generation: msg.generation,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

function handleEncodeBatch(generation: number, startIndex: number, count: number): void {
  if (generation !== activeGeneration || !wasmTx || count <= 0) {
    return;
  }

  try {
    const frames: TransferableQrFrame[] = [];
    const transfers: Transferable[] = [];

    for (let i = 0; i < count; i++) {
      const { transferableFrame, modulesBuffer } = encodeTransferableFrame(startIndex + i);
      frames.push(transferableFrame);
      transfers.push(modulesBuffer);
    }

    post(
      {
        type: 'batch-result',
        generation,
        startIndex,
        frames,
      },
      transfers,
    );
  } catch (err) {
    post({
      type: 'error',
      generation,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

function handleEncodeFrame(generation: number, index: number, requestId: number): void {
  if (generation !== activeGeneration || !wasmTx) {
    return;
  }

  try {
    const { transferableFrame, modulesBuffer } = encodeTransferableFrame(index);
    post(
      {
        type: 'frame-result',
        generation,
        requestId,
        frame: transferableFrame,
      },
      [modulesBuffer],
    );
  } catch (err) {
    post({
      type: 'error',
      generation,
      requestId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

function handleDispose(generation: number): void {
  if (generation < activeGeneration) {
    return;
  }
  activeGeneration = generation;
  freeEncoder();
  post({
    type: 'disposed',
    generation,
  });
}

workerScope.onmessage = (event: MessageEvent<EncodeWorkerRequest>) => {
  const msg = event.data;
  if (msg.type === 'init') {
    void handleInit(msg);
  } else if (msg.type === 'encode-batch') {
    handleEncodeBatch(msg.generation, msg.startIndex, msg.count);
  } else if (msg.type === 'encode-frame') {
    handleEncodeFrame(msg.generation, msg.index, msg.requestId);
  } else if (msg.type === 'dispose') {
    handleDispose(msg.generation);
  }
};
