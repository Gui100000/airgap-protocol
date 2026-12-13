import assert from 'node:assert/strict';
import test from 'node:test';
import {
  WakeLockManager,
  type VisibilityDocumentLike,
  type WakeLockSentinelLike,
} from '../src/wake-lock.ts';

interface FakeSentinel extends WakeLockSentinelLike {
  released: boolean;
  releaseCount: number;
  emitRelease(): void;
}

function createFakeSentinel(): FakeSentinel {
  const listeners = new Set<() => void>();
  const sentinel: FakeSentinel = {
    released: false,
    releaseCount: 0,
    async release() {
      if (!sentinel.released) {
        sentinel.released = true;
        sentinel.releaseCount += 1;
        sentinel.emitRelease();
      }
    },
    addEventListener(type, listener) {
      if (type === 'release') {
        listeners.add(listener);
      }
    },
    emitRelease() {
      sentinel.released = true;
      for (const fn of Array.from(listeners)) {
        listeners.delete(fn);
        fn();
      }
    },
  };
  return sentinel;
}

function createFakeDocument(initialState: DocumentVisibilityState = 'visible') {
  let state: DocumentVisibilityState = initialState;
  const listeners = new Set<() => void>();

  const doc: VisibilityDocumentLike & {
    setVisibilityState(next: DocumentVisibilityState): void;
  } = {
    get visibilityState() {
      return state;
    },
    addEventListener(type, listener) {
      if (type === 'visibilitychange') {
        listeners.add(listener);
      }
    },
    removeEventListener(type, listener) {
      if (type === 'visibilitychange') {
        listeners.delete(listener);
      }
    },
    setVisibilityState(next) {
      state = next;
      for (const fn of Array.from(listeners)) {
        fn();
      }
    },
  };

  return doc;
}

test('acquires and releases screen wake lock cleanly', async () => {
  const sentinels: FakeSentinel[] = [];
  const doc = createFakeDocument('visible');
  const manager = new WakeLockManager({
    document: doc,
    navigator: {
      wakeLock: {
        async request() {
          const s = createFakeSentinel();
          sentinels.push(s);
          return s;
        },
      },
    },
  });

  await manager.acquire();
  assert.equal(sentinels.length, 1);
  assert.equal(manager.isActive(), true);

  // Duplicate acquire while active does not request a second sentinel
  await manager.acquire();
  assert.equal(sentinels.length, 1);

  manager.release();
  assert.equal(manager.isActive(), false);
  assert.equal(sentinels[0].releaseCount, 1);

  manager.dispose();
});

test('re-acquires wake lock on visibilitychange when returning to visible tab while playing', async () => {
  const sentinels: FakeSentinel[] = [];
  const doc = createFakeDocument('visible');
  const manager = new WakeLockManager({
    document: doc,
    navigator: {
      wakeLock: {
        async request() {
          const s = createFakeSentinel();
          sentinels.push(s);
          return s;
        },
      },
    },
  });

  await manager.acquire();
  assert.equal(sentinels.length, 1);
  assert.equal(manager.isActive(), true);

  // Browser hides tab and releases sentinel
  doc.setVisibilityState('hidden');
  sentinels[0].emitRelease();
  assert.equal(manager.isActive(), false);

  // Returning to visible tab automatically re-acquires
  doc.setVisibilityState('visible');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(sentinels.length, 2);
  assert.equal(manager.isActive(), true);

  // After explicit release, visibilitychange does NOT re-acquire
  manager.release();
  doc.setVisibilityState('hidden');
  doc.setVisibilityState('visible');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(sentinels.length, 2);
  assert.equal(manager.isActive(), false);

  manager.dispose();
});

test('releases sentinel immediately if playback stops while request is pending', async () => {
  let resolveRequest!: (sentinel: WakeLockSentinelLike) => void;
  const doc = createFakeDocument('visible');
  const manager = new WakeLockManager({
    document: doc,
    navigator: {
      wakeLock: {
        request() {
          return new Promise<WakeLockSentinelLike>((resolve) => {
            resolveRequest = resolve;
          });
        },
      },
    },
  });

  const pendingAcquire = manager.acquire();
  // User pauses/resets before wakeLock.request resolves
  manager.release();

  const lateSentinel = createFakeSentinel();
  resolveRequest(lateSentinel);
  await pendingAcquire;

  assert.equal(lateSentinel.released, true);
  assert.equal(lateSentinel.releaseCount, 1);
  assert.equal(manager.isActive(), false);

  manager.dispose();
});

test('degrades safely when navigator.wakeLock is unsupported or throws permission errors', async () => {
  const doc = createFakeDocument('visible');

  const unsupported = new WakeLockManager({
    document: doc,
    navigator: {},
  });
  await unsupported.acquire();
  assert.equal(unsupported.isActive(), false);
  unsupported.release();
  unsupported.dispose();

  const throwing = new WakeLockManager({
    document: doc,
    navigator: {
      wakeLock: {
        async request() {
          throw new Error('NotAllowedError');
        },
      },
    },
  });
  await throwing.acquire();
  assert.equal(throwing.isActive(), false);
  throwing.release();
  throwing.dispose();
});
