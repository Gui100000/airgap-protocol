import assert from 'node:assert/strict';
import {
  CompletionCuePlayer,
  formatDuration,
  RxEtaEstimator,
  type AudioContextLike,
} from '../src/telemetry.ts';
import {
  ScreenWakeLockManager,
  type WakeLockDocumentLike,
  type WakeLockNavigatorLike,
  type WakeLockSentinelLike,
  type WakeLockStatus,
} from '../src/wake-lock.ts';

let passed = 0;

async function runTest(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    console.log(`✅ ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`❌ ${name}`);
    throw err;
  }
}

function createMockDocument(initialVisibility = 'visible') {
  let visibilityState = initialVisibility;
  const listeners = new Set<() => void>();

  const doc: WakeLockDocumentLike & {
    setVisibility(next: string): void;
    listenerCount(): number;
  } = {
    get visibilityState() {
      return visibilityState;
    },
    addEventListener(type, listener) {
      if (type === 'visibilitychange') listeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === 'visibilitychange') listeners.delete(listener);
    },
    setVisibility(next: string) {
      visibilityState = next;
      for (const listener of Array.from(listeners)) {
        listener();
      }
    },
    listenerCount() {
      return listeners.size;
    },
  };

  return doc;
}

function createMockSentinel() {
  let released = false;
  let releaseCalls = 0;
  const listeners = new Set<() => void>();

  const sentinel: WakeLockSentinelLike & {
    triggerExternalRelease(): void;
    getReleaseCalls(): number;
  } = {
    get released() {
      return released;
    },
    async release() {
      releaseCalls += 1;
      if (!released) {
        released = true;
        for (const listener of Array.from(listeners)) {
          listener();
        }
      }
    },
    addEventListener(type, listener) {
      if (type === 'release') listeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === 'release') listeners.delete(listener);
    },
    triggerExternalRelease() {
      released = true;
      for (const listener of Array.from(listeners)) {
        listener();
      }
    },
    getReleaseCalls() {
      return releaseCalls;
    },
  };

  return sentinel;
}

async function main(): Promise<void> {
  console.log('====================================================');
  console.log('🧪 AIRGAP PROTOCOL - WAKE LOCK, ETA & CUES SUITE');
  console.log('====================================================\n');

  await runTest('formatDuration formats seconds, minutes, hours, and edge inputs', () => {
    assert.equal(formatDuration(0), '~0s');
    assert.equal(formatDuration(0.4), '~1s');
    assert.equal(formatDuration(18), '~18s');
    assert.equal(formatDuration(59.1), '~1m');
    assert.equal(formatDuration(60), '~1m');
    assert.equal(formatDuration(72), '~1m 12s');
    assert.equal(formatDuration(84), '~1m 24s');
    assert.equal(formatDuration(3600), '~1h');
    assert.equal(formatDuration(3900), '~1h 5m');
    assert.equal(formatDuration(-5), '—');
    assert.equal(formatDuration(Number.NaN), '—');
    assert.equal(formatDuration(Number.POSITIVE_INFINITY), '—');
  });

  await runTest('RxEtaEstimator enforces 3-packet warmup and resets on session change', () => {
    const estimator = new RxEtaEstimator();
    assert.deepEqual(estimator.update(0, 100, 1000), {
      state: 'idle',
      seconds: null,
      formatted: '—',
    });

    const p1 = estimator.update(1, 100, 1000);
    assert.equal(p1.state, 'calculating');
    assert.equal(p1.formatted, 'Calculating...');
    assert.equal(estimator.getSessionStartMs(), 1000);

    const p2 = estimator.update(2, 100, 1500);
    assert.equal(p2.state, 'calculating');
    assert.equal(p2.formatted, 'Calculating...');

    // 3rd unique packet after 1.5s => rate = 2 pkt/s, 97 remaining => ~48.5s -> ~49s
    const p3 = estimator.update(3, 100, 2500);
    assert.equal(p3.state, 'ready');
    assert.equal(p3.formatted, '~49s');

    // Reset simulates status.sessionChanged or resetSession()
    estimator.reset();
    assert.equal(estimator.getSessionStartMs(), null);
    const afterReset = estimator.update(1, 50, 9000);
    assert.equal(afterReset.state, 'calculating');
    assert.equal(afterReset.formatted, 'Calculating...');
    assert.equal(estimator.getSessionStartMs(), 9000);
  });

  await runTest('RxEtaEstimator smooths ETA against packet bursts', () => {
    const estimator = new RxEtaEstimator(3, 0.35);
    estimator.update(1, 100, 0);
    estimator.update(2, 100, 500);
    // At t=1000ms, 3 packets => 3 pkt/s, 97 left => raw 32.333s
    const initial = estimator.update(3, 100, 1000);
    assert.equal(initial.state, 'ready');
    assert.ok(initial.seconds !== null);
    const firstEstimate = initial.seconds;

    // Sudden burst: 10 more packets arrive in just 100ms (t=1100ms, 13 packets total)
    // Raw ETA drops sharply to (87 / (13 / 1.1)) = 7.36s, but EMA smoothing should dampen the jump
    const burst = estimator.update(13, 100, 1100);
    assert.equal(burst.state, 'ready');
    assert.ok(burst.seconds !== null);
    assert.ok(
      burst.seconds > 15 && burst.seconds < firstEstimate,
      `Expected smoothed ETA between 15s and ${firstEstimate.toFixed(1)}s, got ${burst.seconds.toFixed(1)}s`,
    );

    const done = estimator.update(100, 100, 5000, true);
    assert.deepEqual(done, { state: 'complete', seconds: 0, formatted: '0s' });
  });

  await runTest('ScreenWakeLockManager acquires, re-acquires on visibilitychange, and releases cleanly', async () => {
    const doc = createMockDocument('visible');
    const sentinels: ReturnType<typeof createMockSentinel>[] = [];
    let requestCalls = 0;
    const nav: WakeLockNavigatorLike = {
      wakeLock: {
        async request(type) {
          assert.equal(type, 'screen');
          requestCalls += 1;
          const s = createMockSentinel();
          sentinels.push(s);
          return s;
        },
      },
    };

    const statuses: WakeLockStatus[] = [];
    const manager = new ScreenWakeLockManager({
      navigator: nav,
      document: doc,
      onStatusChange: (s) => statuses.push(s),
    });

    assert.equal(manager.isSupported(), true);
    assert.equal(manager.getStatus(), 'off');

    const acquired = await manager.acquire();
    assert.equal(acquired, true);
    assert.equal(requestCalls, 1);
    assert.equal(manager.getStatus(), 'active');
    assert.equal(doc.listenerCount(), 1);

    // Tab goes hidden and OS releases the sentinel
    sentinels[0].triggerExternalRelease();
    doc.setVisibility('hidden');
    assert.equal(manager.getStatus(), 'off');

    // Tab returns to visible => automatically re-acquires
    doc.setVisibility('visible');
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(requestCalls, 2);
    assert.equal(manager.getStatus(), 'active');

    // Explicit release detaches visibility listener and does not re-acquire
    await manager.release();
    assert.equal(manager.getStatus(), 'off');
    assert.equal(doc.listenerCount(), 0);
    assert.equal(sentinels[1].getReleaseCalls(), 1);

    doc.setVisibility('visible');
    await Promise.resolve();
    assert.equal(requestCalls, 2);
    assert.deepEqual(statuses, ['active', 'off', 'active', 'off']);
  });

  await runTest('ScreenWakeLockManager degrades silently when unsupported or rejected', async () => {
    const doc = createMockDocument('visible');

    // Absent navigator.wakeLock
    const unsupported = new ScreenWakeLockManager({ navigator: {}, document: doc });
    assert.equal(unsupported.isSupported(), false);
    assert.equal(unsupported.getStatus(), 'unsupported');
    assert.equal(await unsupported.acquire(), false);
    assert.equal(unsupported.getStatus(), 'unsupported');
    await unsupported.release();

    // Rejected wake lock request (e.g., low battery mode)
    const rejectedNav: WakeLockNavigatorLike = {
      wakeLock: {
        async request() {
          throw new Error('NotAllowedError');
        },
      },
    };
    const rejected = new ScreenWakeLockManager({ navigator: rejectedNav, document: doc });
    assert.equal(rejected.isSupported(), true);
    assert.equal(await rejected.acquire(), false);
    assert.equal(rejected.getStatus(), 'off');
    await rejected.release();
  });

  await runTest('CompletionCuePlayer plays vibration + two-tone chime and safely falls back when APIs are absent', () => {
    const vibrated: Array<number | number[]> = [];
    const frequencies: number[] = [];
    let resumeCalls = 0;

    class MockAudioContext implements AudioContextLike {
      state = 'suspended';
      currentTime = 1.0;
      destination = {};
      async resume() {
        resumeCalls += 1;
        this.state = 'running';
      }
      createOscillator() {
        return {
          type: 'sine',
          frequency: {
            setValueAtTime(val: number) {
              frequencies.push(val);
            },
          },
          connect() {},
          start() {},
          stop() {},
        };
      }
      createGain() {
        return {
          gain: {
            setValueAtTime() {},
            exponentialRampToValueAtTime() {},
          },
          connect() {},
        };
      }
    }

    const player = new CompletionCuePlayer({
      navigator: {
        vibrate(pattern) {
          vibrated.push(pattern);
          return true;
        },
      },
      AudioContextCtor: MockAudioContext,
    });

    player.unlockAudio();
    assert.equal(resumeCalls, 1);

    player.play();
    assert.deepEqual(vibrated, [[80, 60, 120]]);
    assert.deepEqual(frequencies, [659.25, 880.0]);

    // Missing APIs must not throw
    const absent = new CompletionCuePlayer({ navigator: null, AudioContextCtor: null });
    assert.doesNotThrow(() => {
      absent.unlockAudio();
      absent.play();
    });

    // Throwing APIs must not throw
    const broken = new CompletionCuePlayer({
      navigator: {
        vibrate() {
          throw new Error('Blocked');
        },
      },
      AudioContextCtor: class BrokenCtx {
        constructor() {
          throw new Error('AudioContext blocked');
        }
      } as unknown as new () => AudioContextLike,
    });
    assert.doesNotThrow(() => {
      broken.unlockAudio();
      broken.play();
    });
  });

  console.log(`\n📊 PASSED: ${passed} / ${passed} tests`);
}

void main();
