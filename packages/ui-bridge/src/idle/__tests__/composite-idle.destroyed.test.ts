/**
 * A destroyed `CompositeIdleDetector` says so (`isDestroyed()`), and a wait
 * pending on it ends at its next poll instead of reading the empty signal set
 * as idle. Plan `2026-12-14-game-bridge-residue-followups`, Phase 7, step 2.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CompositeIdleDetector } from '../composite-idle';
import type { IdleSignal, SignalStatus } from '../types';

/** A signal that stays busy, and whose own wait never ends on its own. */
class StuckSignal implements IdleSignal {
  readonly weight = 0.8;
  constructor(readonly name: string) {}
  isIdle(): boolean {
    return false;
  }
  getStatus(): SignalStatus {
    return { idle: false, timestamp: Date.now() };
  }
  waitForIdle(): Promise<SignalStatus> {
    return new Promise(() => undefined);
  }
  onTransition(): () => void {
    return () => undefined;
  }
  install(): void {}
  destroy(): void {}
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});

afterEach(() => {
  vi.useRealTimers();
});

function detectorWithStuckSignal(): CompositeIdleDetector {
  const detector = new CompositeIdleDetector();
  detector.addSignal(new StuckSignal('stuck'));
  return detector;
}

/** `wait`'s verdict 100 ms after the detector is destroyed, it being still pending 200 ms in. */
async function verdictAfterDestroy(
  detector: CompositeIdleDetector,
  wait: Promise<unknown>
): Promise<'resolved' | 'rejected' | 'pending'> {
  let verdict: 'resolved' | 'rejected' | 'pending' = 'pending';
  wait.then(
    () => (verdict = 'resolved'),
    () => (verdict = 'rejected')
  );
  await vi.advanceTimersByTimeAsync(200);
  expect(verdict).toBe('pending');
  detector.destroy();
  await vi.advanceTimersByTimeAsync(100);
  return verdict;
}

describe('a destroyed composite idle detector', () => {
  it('reports isDestroyed() once destroy() has run, and not before', () => {
    const detector = new CompositeIdleDetector();
    expect(detector.isDestroyed()).toBe(false);
    detector.destroy();
    expect(detector.isDestroyed()).toBe(true);
  });

  it('ends a pending waitForIdle at its next poll, rather than settling on no signals', async () => {
    const detector = detectorWithStuckSignal();
    const verdict = await verdictAfterDestroy(
      detector,
      detector.waitForIdle({ timeout: 60000, minStableMs: 0 })
    );
    expect(verdict).toBe('rejected');
  });

  it('ends a pending waitFor at its next poll, rather than skipping the names it lost', async () => {
    const detector = detectorWithStuckSignal();
    const verdict = await verdictAfterDestroy(
      detector,
      detector.waitFor(['stuck'], { timeout: 60000, minStableMs: 0 })
    );
    expect(verdict).toBe('rejected');
  });

  it('ends a pending waitForSignal, whose signal knows nothing of the detector', async () => {
    const detector = detectorWithStuckSignal();
    const verdict = await verdictAfterDestroy(
      detector,
      detector.waitForSignal('stuck', { timeout: 60000 })
    );
    expect(verdict).toBe('rejected');
  });

  it('refuses a wait begun after it was destroyed', async () => {
    const detector = detectorWithStuckSignal();
    detector.destroy();
    await expect(detector.waitForSignal('stuck')).rejects.toThrow(/destroyed/);
    await expect(detector.waitForIdle({ timeout: 1000 })).rejects.toThrow(/destroyed/);
  });
});
