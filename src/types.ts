export type EccLevel = 'L' | 'M' | 'Q' | 'H';

export type DecoderPreference = 'auto' | 'wasm';

export type ActiveDecoderBackend = 'BarcodeDetector' | 'Rust/WASM (rqrr)';

export type CameraErrorCode =
  | 'permission-denied'
  | 'not-found'
  | 'in-use'
  | 'overconstrained'
  | 'unavailable'
  | 'unknown';

export interface CameraErrorInfo {
  code: CameraErrorCode;
  title: string;
  detail: string;
  statusMessage: string;
}

export interface ActiveCameraMetadata {
  deviceId: string | null;
  label: string | null;
  torchSupported: boolean;
  torchOn: boolean;
}

export type CameraIdleReason = 'initial' | 'stopped' | 'tab-hidden' | 'completed';

export type CameraState =
  | { status: 'idle'; reason: CameraIdleReason }
  | { status: 'requesting'; switchingFromActive: boolean }
  | {
      status: 'active';
      deviceId: string | null;
      torchSupported: boolean;
      torchOn: boolean;
      notice?: string;
    }
  | { status: 'error'; error: CameraErrorInfo };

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
  modules: Uint8Array | number[];
  qrText: string;
}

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
