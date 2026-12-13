export interface WakeLockSentinelLike {
  readonly released?: boolean;
  release(): Promise<void>;
  addEventListener?(
    type: 'release',
    listener: () => void,
    options?: { once?: boolean },
  ): void;
}

export interface WakeLockNavigatorLike {
  wakeLock?: {
    request(type: 'screen'): Promise<WakeLockSentinelLike>;
  };
}

export interface VisibilityDocumentLike {
  readonly visibilityState: DocumentVisibilityState | string;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

export interface WakeLockManagerOptions {
  navigator?: WakeLockNavigatorLike | null;
  document?: VisibilityDocumentLike | null;
}

export class WakeLockManager {
  private nav: WakeLockNavigatorLike | null;
  private doc: VisibilityDocumentLike | null;
  private sentinel: WakeLockSentinelLike | null = null;
  private desired = false;
  private requestVersion = 0;
  private inFlight = false;
  private readonly handleVisibilityChange: () => void;

  constructor(options: WakeLockManagerOptions = {}) {
    this.nav =
      options.navigator !== undefined
        ? options.navigator
        : typeof navigator !== 'undefined'
          ? (navigator as unknown as WakeLockNavigatorLike)
          : null;
    this.doc =
      options.document !== undefined
        ? options.document
        : typeof document !== 'undefined'
          ? (document as unknown as VisibilityDocumentLike)
          : null;

    this.handleVisibilityChange = () => {
      if (this.desired && !this.sentinel && this.isDocumentVisible()) {
        void this.acquire();
      }
    };

    if (this.doc && typeof this.doc.addEventListener === 'function') {
      this.doc.addEventListener('visibilitychange', this.handleVisibilityChange);
    }
  }

  private isDocumentVisible(): boolean {
    if (!this.doc) return true;
    return this.doc.visibilityState === 'visible';
  }

  async acquire(): Promise<void> {
    this.desired = true;
    if (this.sentinel && !this.sentinel.released) {
      return;
    }
    if (this.inFlight || !this.isDocumentVisible()) {
      return;
    }

    const wakeLockApi = this.nav?.wakeLock;
    if (!wakeLockApi || typeof wakeLockApi.request !== 'function') {
      return;
    }

    const version = ++this.requestVersion;
    this.inFlight = true;

    try {
      const acquired = await wakeLockApi.request('screen');
      if (!this.desired || version !== this.requestVersion) {
        await acquired.release().catch(() => undefined);
        return;
      }

      this.sentinel = acquired;
      if (typeof acquired.addEventListener === 'function') {
        acquired.addEventListener(
          'release',
          () => {
            if (this.sentinel === acquired) {
              this.sentinel = null;
            }
          },
          { once: true },
        );
      }
    } catch {
      if (version === this.requestVersion) {
        this.sentinel = null;
      }
    } finally {
      if (version === this.requestVersion) {
        this.inFlight = false;
      }
    }
  }

  release(): void {
    this.desired = false;
    this.requestVersion += 1;
    this.inFlight = false;

    const active = this.sentinel;
    this.sentinel = null;
    if (active) {
      void active.release().catch(() => undefined);
    }
  }

  isActive(): boolean {
    return Boolean(this.sentinel && !this.sentinel.released);
  }

  dispose(): void {
    this.release();
    if (this.doc && typeof this.doc.removeEventListener === 'function') {
      this.doc.removeEventListener('visibilitychange', this.handleVisibilityChange);
    }
  }
}
