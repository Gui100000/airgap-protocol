export type EccLevel = 'L' | 'M' | 'Q' | 'H';

export type DecoderPreference = 'auto' | 'wasm';

export type ActiveDecoderBackend = 'BarcodeDetector' | 'Rust/WASM (rqrr)';

export interface TxMetadata {
  filename: string;
  mimeType: string;
  originalSize: number;
  compressedSize: number;
  containerSize: number;
  compressed: boolean;
  sha256: string;
  sessionId: number;
  totalSourcePackets: number;
  symbolSize: number;
}

export interface QrFrame {
  packetIndex: number;
  sessionId: number;
  sourceBlock: number;
  esi: number;
  isRepair: boolean;
  wireBytes: number;
  width: number;
  modules: Uint8Array;
  qrText: string;
}

export interface TransferredQrFrame {
  packetIndex: number;
  sessionId: number;
  sourceBlock: number;
  esi: number;
  isRepair: boolean;
  wireBytes: number;
  width: number;
  modulesBuffer: ArrayBuffer;
  qrText: string;
}

export interface TxWorkerLoadMsg {
  type: 'load';
  generationId: number;
  buffer: ArrayBuffer;
  filename: string;
  mimeType: string;
  chunkSize: number;
  eccLevel: EccLevel;
}

export interface TxWorkerRebuildMsg {
  type: 'rebuild';
  generationId: number;
  chunkSize: number;
  eccLevel: EccLevel;
}

export interface TxWorkerFrameAtMsg {
  type: 'frame-at';
  generationId: number;
  index: number;
  requestId: number;
}

export interface TxWorkerResetMsg {
  type: 'reset';
  generationId: number;
}

export type TxEncodeWorkerRequest =
  | TxWorkerLoadMsg
  | TxWorkerRebuildMsg
  | TxWorkerFrameAtMsg
  | TxWorkerResetMsg;

export interface TxWorkerLoadedMsg {
  type: 'loaded';
  generationId: number;
  metadata: TxMetadata;
}

export interface TxWorkerFrameMsg {
  type: 'frame';
  generationId: number;
  requestId: number;
  frame: TransferredQrFrame;
}

export interface TxWorkerErrorMsg {
  type: 'error';
  generationId: number;
  phase: 'load' | 'rebuild' | 'frame';
  message: string;
  requestId?: number;
}

export type TxEncodeWorkerResponse =
  | TxWorkerLoadedMsg
  | TxWorkerFrameMsg
  | TxWorkerErrorMsg;

export interface IngestStatus {
  accepted: boolean;
  duplicate: boolean;
  sessionChanged: boolean;
  sessionId: number;
  uniquePackets: number;
  duplicatePackets: number;
  estimatedTotal: number;
  progress: number;
  complete: boolean;
  isRepair: boolean;
}

export interface ReconstructedFile {
  filename: string;
  mimeType: string;
  originalSize: number;
  sha256: string;
  compressed: boolean;
  verified: boolean;
  data: Uint8Array | number[];
}

export interface DecodeWorkerInitMsg {
  type: 'init';
  preference: DecoderPreference;
}

export interface DecodeWorkerSetPrefMsg {
  type: 'set-preference';
  preference: DecoderPreference;
}

export interface DecodeWorkerFrameMsg {
  type: 'decode-frame';
  id: number;
  width: number;
  height: number;
  rgbaBuffer: ArrayBuffer;
}

export type DecodeWorkerRequest =
  | DecodeWorkerInitMsg
  | DecodeWorkerSetPrefMsg
  | DecodeWorkerFrameMsg;

export interface DecodeWorkerReadyMsg {
  type: 'ready';
  nativeSupported: boolean;
  activeBackend: ActiveDecoderBackend;
}

export interface DecodeWorkerResultMsg {
  type: 'decode-result';
  id: number;
  text: string | null;
  backend: ActiveDecoderBackend;
  durationMs: number;
  rgbaBuffer: ArrayBuffer;
}

export interface DecodeWorkerErrorMsg {
  type: 'error';
  message: string;
}

export type DecodeWorkerResponse =
  | DecodeWorkerReadyMsg
  | DecodeWorkerResultMsg
  | DecodeWorkerErrorMsg;
