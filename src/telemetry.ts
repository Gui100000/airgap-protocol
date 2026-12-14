export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return '—';
  }
  const totalSeconds = Math.max(0, Math.ceil(seconds));
  if (totalSeconds < 60) {
    return `~${totalSeconds}s`;
  }
  if (totalSeconds < 3600) {
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return secs > 0 ? `~${mins}m ${secs}s` : `~${mins}m`;
  }
  const hours = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  return mins > 0 ? `~${hours}h ${mins}m` : `~${hours}h`;
}

export type EtaState = 'idle' | 'calculating' | 'ready' | 'complete';

export interface EtaSnapshot {
  state: EtaState;
  seconds: number | null;
  formatted: string;
}

export class RxEtaEstimator {
  private sessionStartMs: number | null = null;
  private smoothedEtaSeconds: number | null = null;
  private readonly warmupPackets: number;
  private readonly smoothingAlpha: number;

  constructor(warmupPackets = 3, smoothingAlpha = 0.35) {
    this.warmupPackets = warmupPackets;
    this.smoothingAlpha = smoothingAlpha;
  }

  reset(): void {
    this.sessionStartMs = null;
    this.smoothedEtaSeconds = null;
  }

  getSessionStartMs(): number | null {
    return this.sessionStartMs;
  }

  update(
    uniquePackets: number,
    estimatedTotal: number,
    nowMs: number = Date.now(),
    complete = false,
  ): EtaSnapshot {
    if (complete || (estimatedTotal > 0 && uniquePackets >= estimatedTotal)) {
      return { state: 'complete', seconds: 0, formatted: '0s' };
    }

    if (uniquePackets <= 0 || estimatedTotal <= 0) {
      return { state: 'idle', seconds: null, formatted: '—' };
    }

    if (this.sessionStartMs === null) {
      this.sessionStartMs = nowMs;
    }

    if (uniquePackets < this.warmupPackets) {
      return { state: 'calculating', seconds: null, formatted: 'Calculating...' };
    }

    const elapsedSeconds = Math.max(0.05, (nowMs - this.sessionStartMs) / 1000);
    const packetsPerSecond = uniquePackets / elapsedSeconds;
    const remainingPackets = Math.max(0, estimatedTotal - uniquePackets);
    const rawSeconds = remainingPackets / packetsPerSecond;

    if (this.smoothedEtaSeconds === null) {
      this.smoothedEtaSeconds = rawSeconds;
    } else {
      this.smoothedEtaSeconds =
        this.smoothingAlpha * rawSeconds + (1 - this.smoothingAlpha) * this.smoothedEtaSeconds;
    }

    return {
      state: 'ready',
      seconds: this.smoothedEtaSeconds,
      formatted: formatDuration(this.smoothedEtaSeconds),
    };
  }
}

export interface AudioOscillatorLike {
  type: string;
  frequency: { setValueAtTime(value: number, startTime: number): void };
  connect(destination: unknown): void;
  start(when?: number): void;
  stop(when?: number): void;
}

export interface AudioGainLike {
  gain: {
    setValueAtTime(value: number, startTime: number): void;
    exponentialRampToValueAtTime(value: number, endTime: number): void;
  };
  connect(destination: unknown): void;
}

export interface AudioContextLike {
  readonly state: string;
  readonly currentTime: number;
  readonly destination: unknown;
  resume(): Promise<void>;
  createOscillator(): AudioOscillatorLike;
  createGain(): AudioGainLike;
}

export type AudioContextCtorLike = new () => AudioContextLike;

export interface CompletionCueEnv {
  navigator?: { vibrate?: (pattern: number | number[]) => boolean } | null;
  AudioContextCtor?: AudioContextCtorLike | null;
}

export class CompletionCuePlayer {
  private audioCtx: AudioContextLike | null = null;
  private readonly env: CompletionCueEnv;

  constructor(env: CompletionCueEnv = {}) {
    this.env = env;
  }

  unlockAudio(): void {
    try {
      const ctx = this.ensureAudioContext();
      if (ctx && ctx.state === 'suspended') {
        void ctx.resume().catch(() => undefined);
      }
    } catch {
      // Ignore unsupported or restricted Web Audio environments
    }
  }

  play(): void {
    this.triggerVibration();
    this.playConfirmationChime();
  }

  private triggerVibration(): void {
    try {
      const nav =
        this.env.navigator !== undefined
          ? this.env.navigator
          : typeof navigator !== 'undefined'
            ? navigator
            : null;
      if (nav && typeof nav.vibrate === 'function') {
        nav.vibrate([80, 60, 120]);
      }
    } catch {
      // Ignore unsupported or blocked vibration
    }
  }

  private playConfirmationChime(): void {
    try {
      const ctx = this.ensureAudioContext();
      if (!ctx) return;
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => undefined);
      }

      const now = ctx.currentTime;
      const notes = [
        { freq: 659.25, start: now, duration: 0.11 }, // E5
        { freq: 880.0, start: now + 0.12, duration: 0.18 }, // A5
      ];

      for (const note of notes) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(note.freq, note.start);
        gain.gain.setValueAtTime(0.0001, note.start);
        gain.gain.exponentialRampToValueAtTime(0.14, note.start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, note.start + note.duration);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(note.start);
        osc.stop(note.start + note.duration + 0.01);
      }
    } catch {
      // Ignore muted, suspended, or unsupported Web Audio
    }
  }

  private ensureAudioContext(): AudioContextLike | null {
    if (this.audioCtx) return this.audioCtx;
    const Ctor = this.resolveAudioContextCtor();
    if (!Ctor) return null;
    this.audioCtx = new Ctor();
    return this.audioCtx;
  }

  private resolveAudioContextCtor(): AudioContextCtorLike | null {
    if (this.env.AudioContextCtor !== undefined) {
      return this.env.AudioContextCtor;
    }
    const g = globalThis as unknown as {
      AudioContext?: AudioContextCtorLike;
      webkitAudioContext?: AudioContextCtorLike;
    };
    return g.AudioContext ?? g.webkitAudioContext ?? null;
  }
}
