import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createInitialTransmitterState,
  formatFrameLabel,
  getTransmitterViewModel,
  IDLE_STATUS_TEXT,
  toDisplayFrameNumber,
  transitionLoad,
  transitionPause,
  transitionReset,
  transitionStart,
  transitionStep,
  transitionTick,
} from '../src/transmitter-state.ts';

test('initial state is idle with all controls disabled and null mode dataset', () => {
  const state = createInitialTransmitterState();
  assert.deepEqual(state, {
    phase: 'idle',
    currentIndex: 0,
    totalSourcePackets: 0,
  });

  const vm = getTransmitterViewModel(state, 10);
  assert.equal(vm.startPauseLabel, 'START QR STREAM');
  assert.equal(vm.startPauseDisabled, true);
  assert.equal(vm.activeStream, false);
  assert.equal(vm.stepPrevDisabled, true);
  assert.equal(vm.stepNextDisabled, true);
  assert.equal(vm.resetDisabled, true);
  assert.equal(vm.modeLabel, 'IDLE');
  assert.equal(vm.modeDataset, null);
  assert.equal(vm.statusText, IDLE_STATUS_TEXT);
});

test('loading a file transitions to ready at frame 0 with STEP -1 disabled', () => {
  const state = transitionLoad(5);
  assert.deepEqual(state, {
    phase: 'ready',
    currentIndex: 0,
    totalSourcePackets: 5,
  });

  const vm = getTransmitterViewModel(state, 10, false);
  assert.equal(vm.startPauseLabel, 'START QR STREAM');
  assert.equal(vm.startPauseDisabled, false);
  assert.equal(vm.activeStream, false);
  assert.equal(vm.stepPrevDisabled, true);
  assert.equal(vm.stepNextDisabled, false);
  assert.equal(vm.resetDisabled, false);
  assert.equal(vm.modeLabel, 'SYSTEMATIC');
  assert.equal(vm.modeDataset, 'systematic');
  assert.equal(
    vm.statusText,
    'Ready to stream 5 source blocks + unlimited RaptorQ repair packets.',
  );
  assert.equal(formatFrameLabel(state.currentIndex, state.totalSourcePackets, false), '#1 / 5');
});

test('pause is a no-op from idle, ready, and paused; only transitions from playing', () => {
  const idle = createInitialTransmitterState();
  assert.strictEqual(transitionPause(idle), idle);

  const ready = transitionLoad(4);
  assert.strictEqual(transitionPause(ready), ready);

  const playing = transitionStart(ready);
  assert.equal(playing.phase, 'playing');

  const paused = transitionPause(playing);
  assert.equal(paused.phase, 'paused');
  assert.equal(paused.currentIndex, 0);

  // Calling pause again while already paused is a no-op
  assert.strictEqual(transitionPause(paused), paused);

  const vm = getTransmitterViewModel(paused, 10, false);
  assert.equal(vm.startPauseLabel, 'RESUME STREAM');
  assert.equal(vm.activeStream, false);
  assert.equal(vm.statusText, 'Paused at frame #1.');
});

test('tick advances currentIndex before rendering so frame 0 is never rendered twice', () => {
  const ready = transitionLoad(3);
  // Tick while not playing is a no-op
  assert.strictEqual(transitionTick(ready), ready);

  const playing = transitionStart(ready);
  assert.equal(playing.currentIndex, 0);

  // First tick advances to index 1 (frame #2 / 3)
  const tick1 = transitionTick(playing);
  assert.equal(tick1.phase, 'playing');
  assert.equal(tick1.currentIndex, 1);
  assert.equal(formatFrameLabel(tick1.currentIndex, tick1.totalSourcePackets, false), '#2 / 3');
  assert.equal(getTransmitterViewModel(tick1, 12, false).stepPrevDisabled, false);

  // Second tick advances to index 2 (frame #3 / 3)
  const tick2 = transitionTick(tick1);
  assert.equal(tick2.currentIndex, 2);
  assert.equal(formatFrameLabel(tick2.currentIndex, tick2.totalSourcePackets, false), '#3 / 3');

  // Third tick crosses systematic -> repair boundary to index 3 (frame #4 (R+1))
  const tick3 = transitionTick(tick2);
  assert.equal(tick3.currentIndex, 3);
  assert.equal(formatFrameLabel(tick3.currentIndex, tick3.totalSourcePackets, true), '#4 (R+1)');
});

test('manual stepping moves by one frame, pauses playback, clamps at 0, and syncs 1-based status', () => {
  const idle = createInitialTransmitterState();
  assert.strictEqual(transitionStep(idle, 1), idle);

  const ready = transitionLoad(5);
  // Stepping -1 from ready at index 0 is a no-op
  assert.strictEqual(transitionStep(ready, -1), ready);

  // Stepping +1 from ready moves to index 1 and pauses at frame #2
  const steppedForward = transitionStep(ready, 1);
  assert.equal(steppedForward.phase, 'paused');
  assert.equal(steppedForward.currentIndex, 1);
  const vmForward = getTransmitterViewModel(steppedForward, 10, false);
  assert.equal(vmForward.statusText, 'Paused at frame #2.');
  assert.equal(vmForward.stepPrevDisabled, false);

  // Stepping -1 returns to index 0 and disables STEP -1
  const steppedBack = transitionStep(steppedForward, -1);
  assert.equal(steppedBack.phase, 'paused');
  assert.equal(steppedBack.currentIndex, 0);
  const vmBack = getTransmitterViewModel(steppedBack, 10, false);
  assert.equal(vmBack.statusText, 'Paused at frame #1.');
  assert.equal(vmBack.stepPrevDisabled, true);

  // Stepping during active playback pauses and advances cleanly without skipping or repeating
  const playingAt2 = transitionTick(transitionTick(transitionStart(ready)));
  assert.equal(playingAt2.currentIndex, 2);

  const stepPrevPlaying = transitionStep(playingAt2, -1);
  assert.equal(stepPrevPlaying.phase, 'paused');
  assert.equal(stepPrevPlaying.currentIndex, 1);
  assert.equal(getTransmitterViewModel(stepPrevPlaying, 10, false).statusText, 'Paused at frame #2.');

  const stepNextPlaying = transitionStep(playingAt2, 1);
  assert.equal(stepNextPlaying.phase, 'paused');
  assert.equal(stepNextPlaying.currentIndex, 3);
  assert.equal(getTransmitterViewModel(stepNextPlaying, 10, false).statusText, 'Paused at frame #4.');
});

test('formatFrameLabel uses continuous 1-based numbering across systematic-to-repair boundary', () => {
  const k = 4;
  assert.equal(toDisplayFrameNumber(0), 1);
  assert.equal(formatFrameLabel(0, k, false), '#1 / 4');
  assert.equal(formatFrameLabel(k - 1, k, false), '#4 / 4');
  assert.equal(formatFrameLabel(k, k, true), '#5 (R+1)');
  assert.equal(formatFrameLabel(k + 1, k, true), '#6 (R+2)');
  assert.equal(formatFrameLabel(k + 9, k, true), '#14 (R+10)');
});

test('reset returns to idle state with null modeDataset so data-mode is cleared', () => {
  const repairState = transitionTick(transitionTick(transitionStart(transitionLoad(2))));
  assert.equal(repairState.currentIndex, 2);
  const repairVm = getTransmitterViewModel(repairState, 15, true);
  assert.equal(repairVm.modeLabel, 'RAPTORQ REPAIR');
  assert.equal(repairVm.modeDataset, 'repair');
  assert.equal(repairVm.activeStream, true);

  const resetState = transitionReset();
  const resetVm = getTransmitterViewModel(resetState, 15);
  assert.equal(resetState.phase, 'idle');
  assert.equal(resetState.currentIndex, 0);
  assert.equal(resetVm.modeLabel, 'IDLE');
  assert.equal(resetVm.modeDataset, null);
  assert.equal(resetVm.startPauseLabel, 'START QR STREAM');
  assert.equal(resetVm.startPauseDisabled, true);
  assert.equal(resetVm.activeStream, false);
});
