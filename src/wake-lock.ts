export type WakeLockStatus = 'active' | 'off' | 'unsupported';

export interface WakeLockSentinelLike {
  readonly released?: boolean;
  release(): Promise<void>;
  addEventListener?(
    type: 'release',
    listener: () => void,
    options?: { once?: boolean },
  ): void;
  removeEventListener?(type: 'release', listener: () => void): void;
}

export interface WakeLockNavigatorLike {
  wakeLock?: {
    request(type: 'screen'): Promise<WakeLockSentinelLike>;
  };
}

export interface WakeLockDocumentLike {
  readonly visibilityState: DocumentVisibilityState | string;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

export type VisibilityDocumentLike = WakeLockDocumentLike;

export interface ScreenWakeLockOptions {
  onStatusChange?: (status: WakeLockStatus) => void;
  navigator?: WakeLockNavigatorLike | null;
  document?: WakeLockDocumentLike | null;
}

export type WakeLockManagerOptions = ScreenWakeLockOptions;

export class ScreenWakeLockManager {
  private sentinel: WakeLockSentinelLike | null = null;
  private shouldHold = false;
  private listeningVisibility = false;
  private requestVersion = 0;
  private inFlight = false;
  private status: WakeLockStatus;
  private readonly onStatusChange?: (status: WakeLockStatus) => void;
  private readonly nav: WakeLockNavigatorLike | null;
  private readonly doc: WakeLockDocumentLike | null;

  private readonly handleVisibilityChange = (): void => {
    if (!this.shouldHold || !this.doc) return;
    if (this.isDocumentVisible() && (!this.sentinel || this.sentinel.released)) {
      void this.requestLock();
    }
  };

  private readonly handleSentinelRelease = (): void => {
    this.sentinel = null;
    this.setStatus(this.isSupported() ? 'off' : 'unsupported');
  };

  constructor(options: ScreenWakeLockOptions = {}) {
    this.onStatusChange = options.onStatusChange;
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
          ? (document as unknown as WakeLockDocumentLike)
          : null;
    this.status = this.isSupported() ? 'off' : 'unsupported';
  }

  private isDocumentVisible(): boolean {
    if (!this.doc) return true;
    return this.doc.visibilityState === 'visible';
  }

  isSupported(): boolean {
    return Boolean(
      this.nav &&
        'wakeLock' in this.nav &&
        this.nav.wakeLock &&
        typeof this.nav.wakeLock.request === 'function',
    );
  }

  getStatus(): WakeLockStatus {
    return this.status;
  }

  isActive(): boolean {
    return Boolean(this.sentinel && !this.sentinel.released);
  }

  async acquire(): Promise<boolean> {
    this.shouldHold = true;
    this.attachVisibilityListener();
    return this.requestLock();
  }

  async release(): Promise<void> {
    this.shouldHold = false;
    this.requestVersion += 1;
    this.inFlight = false;
    this.detachVisibilityListener();

    const current = this.sentinel;
    this.sentinel = null;
    this.setStatus(this.isSupported() ? 'off' : 'unsupported');

    if (current) {
      current.removeEventListener?.('release', this.handleSentinelRelease);
      try {
        await current.release();
      } catch {
        // Ignore release errors from already-released sentinels
      }
    }
  }

  destroy(): void {
    void this.release();
  }

  dispose(): void {
    void this.release();
  }

  private async requestLock(): Promise<boolean> {
    if (!this.isSupported() || !this.nav?.wakeLock) {
      this.setStatus('unsupported');
      return false;
    }

    if (this.sentinel && !this.sentinel.released) {
      this.setStatus('active');
      return true;
    }

    if (this.inFlight || !this.isDocumentVisible()) {
      return false;
    }

    const version = ++this.requestVersion;
    this.inFlight = true;

    try {
      const sentinel = await this.nav.wakeLock.request('screen');
      if (!this.shouldHold || version !== this.requestVersion) {
        try {
          await sentinel.release();
        } catch {
          // Ignore release failure if lock was released concurrently
        }
        if (version === this.requestVersion) {
          this.setStatus('off');
        }
        return false;
      }

      this.sentinel = sentinel;
      sentinel.addEventListener?.('release', this.handleSentinelRelease, { once: true });
      this.setStatus('active');
      return true;
    } catch {
      if (version === this.requestVersion) {
        this.sentinel = null;
        this.setStatus('off');
      }
      return false;
    } finally {
      if (version === this.requestVersion) {
        this.inFlight = false;
      }
    }
  }

  private attachVisibilityListener(): void {
    if (this.listeningVisibility || !this.doc || typeof this.doc.addEventListener !== 'function') {
      return;
    }
    this.doc.addEventListener('visibilitychange', this.handleVisibilityChange);
    this.listeningVisibility = true;
  }

  private detachVisibilityListener(): void {
    if (
      !this.listeningVisibility ||
      !this.doc ||
      typeof this.doc.removeEventListener !== 'function'
    ) {
      return;
    }
    this.doc.removeEventListener('visibilitychange', this.handleVisibilityChange);
    this.listeningVisibility = false;
  }

  private setStatus(next: WakeLockStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.onStatusChange?.(next);
  }
}

export { ScreenWakeLockManager as WakeLockManager };
