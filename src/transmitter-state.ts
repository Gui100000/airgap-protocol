export type TransmitterPhase = 'idle' | 'ready' | 'playing' | 'paused';

export type StreamModeDataset = 'systematic' | 'repair' | null;

export interface TransmitterState {
  readonly phase: TransmitterPhase;
  readonly currentIndex: number;
  readonly totalSourcePackets: number;
}

export interface TransmitterViewModel {
  readonly startPauseLabel: 'START QR STREAM' | 'PAUSE STREAM' | 'RESUME STREAM';
  readonly startPauseDisabled: boolean;
  readonly activeStream: boolean;
  readonly stepPrevDisabled: boolean;
  readonly stepNextDisabled: boolean;
  readonly resetDisabled: boolean;
  readonly modeLabel: 'IDLE' | 'SYSTEMATIC' | 'RAPTORQ REPAIR';
  readonly modeDataset: StreamModeDataset;
  readonly statusText: string;
}

export const IDLE_STATUS_TEXT =
  'Select or drop any file to initialize the Rust/WASM RaptorQ fountain encoder.';

export function createInitialTransmitterState(): TransmitterState {
  return {
    phase: 'idle',
    currentIndex: 0,
    totalSourcePackets: 0,
  };
}

export function transitionLoad(totalSourcePackets: number): TransmitterState {
  const normalizedPackets = Number.isFinite(totalSourcePackets)
    ? Math.max(0, Math.floor(totalSourcePackets))
    : 0;
  return {
    phase: 'ready',
    currentIndex: 0,
    totalSourcePackets: normalizedPackets,
  };
}

export function transitionStart(state: TransmitterState): TransmitterState {
  if (state.phase !== 'ready' && state.phase !== 'paused') {
    return state;
  }
  return {
    ...state,
    phase: 'playing',
  };
}

export function transitionPause(state: TransmitterState): TransmitterState {
  if (state.phase !== 'playing') {
    return state;
  }
  return {
    ...state,
    phase: 'paused',
  };
}

export function transitionTick(state: TransmitterState): TransmitterState {
  if (state.phase !== 'playing') {
    return state;
  }
  return {
    ...state,
    currentIndex: state.currentIndex + 1,
  };
}

export function transitionStep(state: TransmitterState, delta: number): TransmitterState {
  if (state.phase === 'idle') {
    return state;
  }
  const stepDelta = Number.isFinite(delta) ? Math.trunc(delta) : 0;
  const nextIndex = Math.max(0, state.currentIndex + stepDelta);
  if (state.phase === 'ready' && nextIndex === state.currentIndex) {
    return state;
  }
  return {
    ...state,
    phase: 'paused',
    currentIndex: nextIndex,
  };
}

export function transitionReset(): TransmitterState {
  return createInitialTransmitterState();
}

export function toDisplayFrameNumber(packetIndex: number): number {
  return packetIndex + 1;
}

export function formatFrameLabel(
  packetIndex: number,
  totalSourcePackets: number,
  isRepair: boolean,
): string {
  const displayNumber = toDisplayFrameNumber(packetIndex);
  if (isRepair) {
    const repairOffset = packetIndex - totalSourcePackets + 1;
    return `#${displayNumber} (R+${repairOffset})`;
  }
  return `#${displayNumber} / ${totalSourcePackets}`;
}

export function getTransmitterViewModel(
  state: TransmitterState,
  targetFps: number,
  isRepairFrame?: boolean,
): TransmitterViewModel {
  if (state.phase === 'idle') {
    return {
      startPauseLabel: 'START QR STREAM',
      startPauseDisabled: true,
      activeStream: false,
      stepPrevDisabled: true,
      stepNextDisabled: true,
      resetDisabled: true,
      modeLabel: 'IDLE',
      modeDataset: null,
      statusText: IDLE_STATUS_TEXT,
    };
  }

  const isRepair =
    isRepairFrame !== undefined
      ? isRepairFrame
      : state.currentIndex >= state.totalSourcePackets;
  const modeLabel = isRepair ? 'RAPTORQ REPAIR' : 'SYSTEMATIC';
  const modeDataset: StreamModeDataset = isRepair ? 'repair' : 'systematic';
  const stepPrevDisabled = state.currentIndex === 0;

  if (state.phase === 'playing') {
    return {
      startPauseLabel: 'PAUSE STREAM',
      startPauseDisabled: false,
      activeStream: true,
      stepPrevDisabled,
      stepNextDisabled: false,
      resetDisabled: false,
      modeLabel,
      modeDataset,
      statusText: `Streaming RaptorQ fountain codes at ${targetFps} FPS. Receiver can join at any frame.`,
    };
  }

  if (state.phase === 'paused') {
    return {
      startPauseLabel: 'RESUME STREAM',
      startPauseDisabled: false,
      activeStream: false,
      stepPrevDisabled,
      stepNextDisabled: false,
      resetDisabled: false,
      modeLabel,
      modeDataset,
      statusText: `Paused at frame #${toDisplayFrameNumber(state.currentIndex)}.`,
    };
  }

  return {
    startPauseLabel: 'START QR STREAM',
    startPauseDisabled: false,
    activeStream: false,
    stepPrevDisabled,
    stepNextDisabled: false,
    resetDisabled: false,
    modeLabel,
    modeDataset,
    statusText: `Ready to stream ${state.totalSourcePackets} source blocks + unlimited RaptorQ repair packets.`,
  };
}
