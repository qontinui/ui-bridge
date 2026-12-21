/**
 * A destroyed `CompositeIdleDetector` says so (`isDestroyed()`), and a wait
 * pending on it is rejected inside `destroy()` instead of reading the empty
 * signal set as idle, leaving no wait timer behind. Plan
 * `2026-12-14-game-bridge-residue-followups`, Phase 7, step 2; plan
 * `2026-12-18-ui-bridge-post-split-followups`, Phase 1.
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

/** A busy signal whose status read throws once `failing` is set. */
class FailingStatusSignal extends StuckSignal {
  failing = false;
  getStatus(): SignalStatus {
    if (this.failing) throw new Error('status read failed');
    return super.getStatus();
  }
}

/**
 * How many waits `detector` still holds a rejector for. Read through the
 * private field by element access, which TypeScript allows on a private
 * member: a leaked rejector is otherwise invisible, since a second reject of
 * a settled promise does nothing.
 */
function pendingRejectors(detector: CompositeIdleDetector): number {
  return detector['pendingWaitRejectors'].size;
}

/** A signal that is idle, and whose own wait has already resolved. */
class IdleSignalStub implements IdleSignal {
  readonly weight = 0.8;
  constructor(readonly name: string) {}
  isIdle(): boolean {
    return true;
  }
  getStatus(): SignalStatus {
    return { idle: true, timestamp: Date.now() };
  }
  waitForIdle(): Promise<SignalStatus> {
    return Promise.resolve(this.getStatus());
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

type WaitKind = 'waitForIdle' | 'waitFor' | 'waitForSignal';

const WAIT_KINDS: WaitKind[] = ['waitForIdle', 'waitFor', 'waitForSignal'];

/** Begin one wait of `kind` on `detector`, over its signal named `name`. */
function beginWait(
  detector: CompositeIdleDetector,
  kind: WaitKind,
  name: string
): Promise<unknown> {
  switch (kind) {
    case 'waitForIdle':
      return detector.waitForIdle({ timeout: 60000, minStableMs: 0 });
    case 'waitFor':
      return detector.waitFor([name], { timeout: 60000, minStableMs: 0 });
    case 'waitForSignal':
      return detector.waitForSignal(name, { timeout: 60000 });
  }
}

/** Lets every queued microtask run, without advancing the fake clock. */
async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

/** Tracks `wait`'s verdict as it changes; the verdict is read later. */
function track(wait: Promise<unknown>): { verdict: () => string; rejections: () => number } {
  let verdict = 'pending';
  let rejections = 0;
  wait.then(
    () => (verdict = 'resolved'),
    (err: unknown) => {
      rejections++;
      verdict = `rejected: ${err instanceof Error ? err.message : String(err)}`;
    }
  );
  return { verdict: () => verdict, rejections: () => rejections };
}

describe('a destroyed composite idle detector', () => {
  it('reports isDestroyed() once destroy() has run, and not before', () => {
    const detector = new CompositeIdleDetector();
    expect(detector.isDestroyed()).toBe(false);
    detector.destroy();
    expect(detector.isDestroyed()).toBe(true);
  });

  describe.each(WAIT_KINDS)('a pending %s', (kind) => {
    it('is rejected inside destroy(), with no timer advance, rather than settling on no signals', async () => {
      const detector = detectorWithStuckSignal();
      const wait = track(beginWait(detector, kind, 'stuck'));
      await vi.advanceTimersByTimeAsync(200);
      expect(wait.verdict()).toBe('pending');

      detector.destroy();
      await flushMicrotasks();

      expect(wait.verdict()).toMatch(/^rejected: .*destroyed/);
    });

    it('leaves no timer behind once destroy() has rejected it', async () => {
      const detector = detectorWithStuckSignal();
      const wait = track(beginWait(detector, kind, 'stuck'));
      await vi.advanceTimersByTimeAsync(200);
      expect(wait.verdict()).toBe('pending');

      detector.destroy();
      await flushMicrotasks();

      expect(vi.getTimerCount()).toBe(0);
    });

    it('stays resolved when its signal settled before destroy()', async () => {
      const detector = new CompositeIdleDetector();
      detector.addSignal(new IdleSignalStub('idle'));
      const wait = track(beginWait(detector, kind, 'idle'));
      await flushMicrotasks();
      expect(wait.verdict()).toBe('resolved');

      detector.destroy();
      await flushMicrotasks();

      expect(wait.verdict()).toBe('resolved');
      expect(vi.getTimerCount()).toBe(0);
    });

    it('is rejected once when destroy() runs twice, and the second destroy() throws nothing', async () => {
      const detector = detectorWithStuckSignal();
      const wait = track(beginWait(detector, kind, 'stuck'));
      await vi.advanceTimersByTimeAsync(200);

      detector.destroy();
      expect(() => detector.destroy()).not.toThrow();
      await flushMicrotasks();

      expect(wait.verdict()).toMatch(/^rejected: .*destroyed/);
      expect(wait.rejections()).toBe(1);
    });
  });

  it('a waitFor whose indicator selector is invalid rejects, and leaves no rejector or timer behind', async () => {
    const detector = detectorWithStuckSignal();
    const wait = track(detector.waitFor([{ indicator: '[[not a selector' }], { timeout: 60000 }));
    await flushMicrotasks();

    expect(wait.verdict()).toMatch(/^rejected: /);
    expect(wait.verdict()).not.toMatch(/destroyed/);
    expect(pendingRejectors(detector)).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['waitForIdle', 'waitFor'] as const)(
    'a %s whose status read throws on a later tick rejects with that error, rather than staying pending',
    async (kind) => {
      const detector = new CompositeIdleDetector();
      const signal = new FailingStatusSignal('failing');
      detector.addSignal(signal);
      const wait = track(beginWait(detector, kind, 'failing'));
      await vi.advanceTimersByTimeAsync(100);
      expect(wait.verdict()).toBe('pending');

      signal.failing = true;
      await vi.advanceTimersByTimeAsync(100);

      expect(wait.verdict()).toBe('rejected: status read failed');
      expect(pendingRejectors(detector)).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it('refuses a wait begun after it was destroyed', async () => {
    const detector = detectorWithStuckSignal();
    detector.destroy();
    await expect(detector.waitForSignal('stuck')).rejects.toThrow(/destroyed/);
    await expect(detector.waitForIdle({ timeout: 1000 })).rejects.toThrow(/destroyed/);
    await expect(detector.waitFor(['stuck'], { timeout: 1000 })).rejects.toThrow(/destroyed/);
  });
});
