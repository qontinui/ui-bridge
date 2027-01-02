/**
 * The relay leases its idle detector to every wait — plan
 * `2026-12-14-game-bridge-residue-followups`, Phase 7, step 2.
 *
 * THE DEFECT: the relay rebuilds its detector when the network source changes
 * (the app sets `__UI_BRIDGE__.networkTracker`), and the rebuild destroyed the
 * detector a concurrent wait was polling. A destroyed detector has no signals,
 * so an `'idle'` wait read the empty set as idle and ended early as a success.
 *
 * Now each relay wait (`waitAfter` on the element and component doors, the
 * `waitForIdle` / `waitForSignalIdle` / `waitForTargets` commands, the pre-read
 * DOM settle, and the relay ChangeTracker's settle in `executeWithDiff`) holds a
 * lease for its length; a rebuild parks a leased detector and destroys it on
 * its last release. A call that ends abnormally (a thrown handler, a refused
 * wait, a failed action that never waits) releases its lease too.
 *
 * The relay ChangeTracker settles on the detector the relay serves: it is
 * rebuilt when its own detector was retired by a source change (A -> B -> A)
 * or never loaded — plan `2026-12-18-ui-bridge-post-split-followups`, Phase 2.
 *
 * Fake time throughout (`setTimeout`, `clearTimeout`, `performance`, `Date`);
 * {@link underFakeTime} yields a real macrotask between fake steps so the
 * relay's dynamic import can finish.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __relayTrackerBuildCountForTest,
  __peekRelayChangeTrackerForTest,
  __peekRelayTrackerIdleDetectorForTest,
  __resetRelayForTest,
  executeCommand,
  type BridgeAccess,
} from './commandHandlers';
import { getGlobalBookmarkStore } from '../ai/bookmarks';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import { CompositeIdleDetector } from '../idle/composite-idle';
import type { IdleSignal, SignalStatus, SignalWaitOptions } from '../idle/types';

const SIGNAL = 'scene:city';
/** How long the held signal stays busy once the action holds it. */
const HOLD_MS = 1000;
/** When, after the command starts, the network source changes. */
const SWAP_AT_MS = 300;

const emptyBridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

/** A registered signal held busy for {@link HOLD_MS} from when the action holds it. */
class HeldSignal implements IdleSignal {
  readonly name = SIGNAL;
  readonly weight = 0.8;
  private idleAt = 0;
  hold(): void {
    this.idleAt = Date.now() + HOLD_MS;
  }
  isIdle(): boolean {
    return Date.now() >= this.idleAt;
  }
  getStatus(): SignalStatus {
    return { idle: this.isIdle(), timestamp: Date.now() };
  }
  async waitForIdle(options: SignalWaitOptions = {}): Promise<SignalStatus> {
    const deadline = Date.now() + (options.timeout ?? 10000);
    while (!this.isIdle()) {
      if (Date.now() >= deadline) throw new Error(`${SIGNAL} is still busy`);
      await new Promise((wake) => setTimeout(wake, 10));
    }
    return this.getStatus();
  }
  onTransition(): () => void {
    return () => undefined;
  }
  install(): void {}
  destroy(): void {}
}

/** A network source the app supplies: it reports no traffic. */
function quietTracker(): { onEvent: () => () => void } {
  return { onEvent: () => () => undefined };
}

function setAppTracker(tracker: { onEvent: () => () => void }): void {
  (globalThis as { __UI_BRIDGE__?: unknown }).__UI_BRIDGE__ = { networkTracker: tracker };
}

/** Run `run`, advancing fake time in 50 ms steps until it settles. */
async function underFakeTime<T>(run: () => Promise<T>, limitMs = 60_000): Promise<T> {
  let settled = false;
  const result = run().finally(() => {
    settled = true;
  });
  result.catch(() => undefined);
  for (let elapsed = 0; !settled && elapsed < limitMs; elapsed += 50) {
    await new Promise((wake) => setImmediate(wake));
    await vi.advanceTimersByTimeAsync(50);
  }
  return result;
}

let signal: HeldSignal;
let created: CompositeIdleDetector[];

beforeAll(async () => {
  // Loaded before the clock is faked, so no command waits on a module load.
  await import('../idle');
  await import('../debug/click-highlight');
  await import('../ai');
  // The package's test ceiling: this cold load has passed the 30 s hook limit
  // on a loaded CI runner.
}, 120_000);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
  signal = new HeldSignal();
  const registry = getGlobalRegistry();
  registry.registerIdleSignal(signal);
  registry.registerComponent('scene', {
    name: 'Scene',
    actions: [{ id: 'camera.set', handler: () => (signal.hold(), { framed: true }) }],
  });
  const field = document.createElement('input');
  Object.defineProperty(field, 'offsetParent', { configurable: true, get: () => document.body });
  document.body.appendChild(field);
  field.addEventListener('focus', () => signal.hold());
  registry.registerElement('field', field, { type: 'input' });
  setAppTracker(quietTracker());
  created = [];
  const create = CompositeIdleDetector.create.bind(CompositeIdleDetector);
  vi.spyOn(CompositeIdleDetector, 'create').mockImplementation((config) => {
    const detector = create(config);
    created.push(detector);
    return detector;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  __resetRelayForTest();
  delete (globalThis as { __UI_BRIDGE__?: unknown }).__UI_BRIDGE__;
  resetGlobalRegistry();
  document.body.innerHTML = '';
});

/**
 * At {@link SWAP_AT_MS}, the app's network source changes and another command
 * reads the relay's idle status, which rebuilds the detector over the new one.
 * Records whether the first detector was destroyed at that moment.
 */
function swapSourceMidWait(): { destroyedAtSwap: boolean | undefined } {
  const seen: { destroyedAtSwap: boolean | undefined } = { destroyedAtSwap: undefined };
  setTimeout(() => {
    setAppTracker(quietTracker());
    void executeCommand('getIdleStatus', {}, emptyBridge).then(() => {
      seen.destroyedAtSwap = created[0]?.isDestroyed();
    });
  }, SWAP_AT_MS);
  return seen;
}

type Answer = Record<string, unknown> & {
  success?: boolean;
  error?: string;
  idleWaitMs?: number;
  idleWaitOutcome?: string;
};

const WAIT_AFTER_DOORS: Record<'element' | 'component', () => Promise<unknown>> = {
  element: () =>
    executeCommand(
      'executeElementAction',
      { id: 'field', request: { action: 'focus', waitAfter: 'idle', waitAfterMinStable: 0 } },
      emptyBridge
    ),
  component: () =>
    executeCommand(
      'executeComponentAction',
      {
        id: 'scene',
        request: { action: 'camera.set', waitAfter: 'idle', waitAfterMinStable: 0 },
      },
      emptyBridge
    ),
};

describe("the relay's idle detector is leased to every wait", () => {
  it.each(['element', 'component'] as const)(
    'a network-source change during a composite %s waitAfter keeps the wait running to settled',
    async (door) => {
      const swap = swapSourceMidWait();

      const answer = (await underFakeTime(WAIT_AFTER_DOORS[door])) as Answer;

      expect(answer.success, String(answer.error)).toBe(true);
      expect(created).toHaveLength(2);
      expect(swap.destroyedAtSwap).toBe(false);
      expect(answer.idleWaitOutcome).toBe('settled');
      expect(answer.idleWaitMs).toBeGreaterThanOrEqual(HOLD_MS - 50);
      // Its last lease released, the parked detector is destroyed; its
      // replacement serves on.
      expect(created[0].isDestroyed()).toBe(true);
      expect(created[1].isDestroyed()).toBe(false);
    }
  );

  it('a network-source change during a relayed waitForIdle keeps the wait running until idle', async () => {
    // A detector exists, and the signal is busy, before the wait begins.
    await underFakeTime(() => executeCommand('getIdleStatus', {}, emptyBridge));
    signal.hold();
    const swap = swapSourceMidWait();

    const startedAt = Date.now();
    const status = (await underFakeTime(() =>
      executeCommand('waitForIdle', { timeout: 10000, minStableMs: 0 }, emptyBridge)
    )) as { idle?: boolean; signals?: Record<string, unknown> };

    expect(swap.destroyedAtSwap).toBe(false);
    expect(status.idle).toBe(true);
    expect(Object.keys(status.signals ?? {})).toContain(SIGNAL);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(HOLD_MS - 50);
    expect(created[0].isDestroyed()).toBe(true);
  });

  it.each([
    ['waitForSignalIdle', { signal: SIGNAL, timeout: 10000 }],
    ['waitForTargets', { targets: [SIGNAL], timeout: 10000 }],
  ] as const)(
    'a network-source change during a relayed %s keeps the wait running until idle',
    async (command, payload) => {
      await underFakeTime(() => executeCommand('getIdleStatus', {}, emptyBridge));
      signal.hold();
      const swap = swapSourceMidWait();

      const startedAt = Date.now();
      await underFakeTime(() => executeCommand(command, { ...payload }, emptyBridge));

      expect(swap.destroyedAtSwap).toBe(false);
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(HOLD_MS - 50);
      expect(created[0].isDestroyed()).toBe(true);
    }
  );

  it('a relayed waitForTargets refuses an unregistered name, whatever else it sends', async () => {
    await expect(
      underFakeTime(() =>
        executeCommand(
          'waitForTargets',
          { targets: ['scene:ctiy'], timeout: 1000, dropUnregistered: true },
          emptyBridge
        )
      )
    ).rejects.toThrow(/Signal not found: scene:ctiy/);
  });

  it('a detector with no open lease is destroyed at once when the source changes', async () => {
    await underFakeTime(() => executeCommand('getIdleStatus', {}, emptyBridge));
    setAppTracker(quietTracker());

    await underFakeTime(() => executeCommand('getIdleStatus', {}, emptyBridge));

    expect(created).toHaveLength(2);
    expect(created[0].isDestroyed()).toBe(true);
  });

  it('the relay test reset destroys a parked detector', async () => {
    await underFakeTime(() => executeCommand('getIdleStatus', {}, emptyBridge));
    signal.hold();
    const waiting = executeCommand('waitForIdle', { timeout: 10000, minStableMs: 0 }, emptyBridge);
    waiting.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(100);
    setAppTracker(quietTracker());
    await underFakeTime(() => executeCommand('getIdleStatus', {}, emptyBridge));
    expect(created[0].isDestroyed()).toBe(false);

    __resetRelayForTest();

    expect(created[0].isDestroyed()).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    await expect(waiting).rejects.toThrow(/destroyed/);
  });
});

describe('the settles that are not waitAfter lease the detector too', () => {
  it('a network-source change during the pre-read DOM settle keeps the settle running', async () => {
    await underFakeTime(() => executeCommand('getIdleStatus', {}, emptyBridge));
    // The DOM keeps changing for 1 s, so the dom signal is busy until 300 ms after that.
    const churn = (left: number): void => {
      document.body.appendChild(document.createElement('div'));
      if (left > 0) setTimeout(() => churn(left - 1), 100);
    };
    churn(10);
    await Promise.resolve();
    const swap = swapSourceMidWait();

    const startedAt = Date.now();
    await underFakeTime(() =>
      executeCommand('aiFind', { query: 'nothing here', settleTimeout: 5000 }, emptyBridge)
    );

    expect(swap.destroyedAtSwap).toBe(false);
    // Settled once the churn stopped, not run to its 5 s timeout on a dead signal.
    expect(Date.now() - startedAt).toBeLessThan(5000);
    expect(created[0].isDestroyed()).toBe(true);
  });

  it("a network-source change during executeWithDiff's settle keeps the settle running", async () => {
    const swap = swapSourceMidWait();

    const startedAt = Date.now();
    const result = (await underFakeTime(() =>
      executeCommand(
        'executeWithDiff',
        {
          elementAction: { elementId: 'field', action: 'focus' },
          settleTimeout: 10000,
          settleMinStable: 0,
          timeline: false,
        },
        emptyBridge
      )
    )) as { settleTimedOut?: boolean; actionSuccess?: boolean };

    expect(result.actionSuccess).toBe(true);
    expect(swap.destroyedAtSwap).toBe(false);
    expect(result.settleTimedOut).toBe(false);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(HOLD_MS - 50);
    expect(created[0].isDestroyed()).toBe(true);
  });
});

describe('a call that ends abnormally still releases its lease', () => {
  /** A handler that throws after 600 ms, past the source change at {@link SWAP_AT_MS}. */
  const throwLate = () =>
    new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('boom')), 600));

  const THROWING_DOORS: Record<'element' | 'component', () => Promise<unknown>> = {
    element: () => {
      const pane = document.createElement('div');
      Object.defineProperty(pane, 'offsetParent', { configurable: true, get: () => document.body });
      document.body.appendChild(pane);
      getGlobalRegistry().registerElement('pane', pane, {
        type: 'custom',
        customActions: { boom: { id: 'boom', handler: throwLate } },
      });
      return executeCommand(
        'executeElementAction',
        { id: 'pane', request: { action: 'boom', waitAfter: 'idle' } },
        emptyBridge
      );
    },
    component: () => {
      getGlobalRegistry().registerComponent('thrower', {
        name: 'Thrower',
        actions: [{ id: 'boom', handler: throwLate }],
      });
      return executeCommand(
        'executeComponentAction',
        { id: 'thrower', request: { action: 'boom', waitAfter: 'idle' } },
        emptyBridge
      );
    },
  };

  it.each(['element', 'component'] as const)(
    'a %s action whose handler throws releases the lease: the parked detector is destroyed',
    async (door) => {
      const swap = swapSourceMidWait();

      const answer = (await underFakeTime(THROWING_DOORS[door])) as Answer;

      expect(answer.success).toBe(false);
      expect(answer.idleWaitOutcome).toBeUndefined();
      expect(created).toHaveLength(2);
      // Parked while the action held the lease, destroyed once the call answered.
      expect(swap.destroyedAtSwap).toBe(false);
      expect(created[0].isDestroyed()).toBe(true);
      expect(created[1].isDestroyed()).toBe(false);
    }
  );

  const REFUSED_DOORS: Record<'element' | 'component', () => Promise<unknown>> = {
    element: () =>
      executeCommand(
        'executeElementAction',
        { id: 'field', request: { action: 'focus', waitAfter: 'no-such-signal' } },
        emptyBridge
      ),
    component: () =>
      executeCommand(
        'executeComponentAction',
        { id: 'scene', request: { action: 'camera.set', waitAfter: 'no-such-signal' } },
        emptyBridge
      ),
  };

  it.each(['element', 'component'] as const)(
    'a %s action whose waitAfter is refused keeps no lease: the next source change destroys the detector',
    async (door) => {
      const answer = (await underFakeTime(REFUSED_DOORS[door])) as Answer;
      expect(answer.success).toBe(false);
      expect(String(answer.error)).toContain('waitAfter');
      expect(created).toHaveLength(1);

      setAppTracker(quietTracker());
      await underFakeTime(() => executeCommand('getIdleStatus', {}, emptyBridge));

      // A lease left open by the refusal would have parked it for ever.
      expect(created).toHaveLength(2);
      expect(created[0].isDestroyed()).toBe(true);
    }
  );

  it('an element action that fails before it acts, and never waits, releases the lease', async () => {
    const locked = document.createElement('input');
    locked.disabled = true;
    Object.defineProperty(locked, 'offsetParent', { configurable: true, get: () => document.body });
    document.body.appendChild(locked);
    getGlobalRegistry().registerElement('locked', locked, { type: 'input' });
    const swap = swapSourceMidWait();

    const answer = (await underFakeTime(() =>
      executeCommand(
        'executeElementAction',
        {
          id: 'locked',
          request: {
            action: 'focus',
            waitAfter: 'idle',
            waitOptions: { enabled: true, timeout: 1000 },
          },
        },
        emptyBridge
      )
    )) as Answer;

    expect(answer.success).toBe(false);
    expect(answer.idleWaitMs).toBeUndefined();
    expect(answer.idleWaitOutcome).toBeUndefined();
    expect(created).toHaveLength(2);
    expect(swap.destroyedAtSwap).toBe(false);
    expect(created[0].isDestroyed()).toBe(true);
  });
});

describe('concurrent executeWithDiff calls on one tracker build each hold a lease', () => {
  /** One relay executeWithDiff whose settle stays stable for `minStableMs` after the hold. */
  const diffCall = (minStableMs: number) =>
    executeCommand(
      'executeWithDiff',
      {
        elementAction: { elementId: 'field', action: 'focus' },
        settleTimeout: 10000,
        settleMinStable: minStableMs,
        timeline: false,
        skipSettle: true,
      },
      emptyBridge
    );

  it('the detector is destroyed exactly once, and only after the last of three calls ends', async () => {
    const destroy = vi.spyOn(CompositeIdleDetector.prototype, 'destroy');
    const warn = vi.spyOn(console, 'warn');
    const destroysOfFirst = (): number =>
      destroy.mock.contexts.filter((context) => context === created[0]).length;
    const buildsBefore = __relayTrackerBuildCountForTest();
    // Busy for HOLD_MS from now, whichever call focuses first, so all three
    // settles are still pending when the source changes at SWAP_AT_MS.
    signal.hold();
    const startedAt = Date.now();
    const swap = swapSourceMidWait();
    // Started in one turn, so all three join the same, fresh tracker build.
    // They end at different times: the settle's stable window differs.
    const destroysAtEnd: number[] = [];
    const endedAfter: number[] = [];
    const calls = [0, 200, 400].map((minStableMs) =>
      diffCall(minStableMs).then((result) => {
        endedAfter.push(Date.now() - startedAt);
        destroysAtEnd.push(destroysOfFirst());
        return result as { actionSuccess?: boolean; settleTimedOut?: boolean };
      })
    );

    // No tracker exists yet, so none of the three can take the cached path:
    // all three join the one build and take their lease from its handoff.
    expect(__peekRelayChangeTrackerForTest()).toBeNull();
    const results = await underFakeTime(() => Promise.all(calls));

    expect(__relayTrackerBuildCountForTest() - buildsBefore).toBe(1);
    for (const result of results) {
      expect(result.actionSuccess).toBe(true);
      expect(result.settleTimedOut).toBe(false);
    }
    expect(swap.destroyedAtSwap).toBe(false);
    for (const ended of endedAfter) expect(ended).toBeGreaterThan(SWAP_AT_MS);
    // Parked through the first two ends, destroyed once by the last.
    expect(destroysAtEnd).toEqual([0, 0, 1]);
    expect(destroysOfFirst()).toBe(1);
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('without a lease'));
  });

  it('a build that throws rejects every waiter and leaves its detector unleased', async () => {
    vi.spyOn(getGlobalBookmarkStore(), 'setMaxBookmarks').mockImplementation(() => {
      throw new Error('tracker build failed');
    });

    const buildsBefore = __relayTrackerBuildCountForTest();
    const answers = await underFakeTime(() =>
      Promise.allSettled([diffCall(0), diffCall(0), diffCall(0)])
    );

    expect(__relayTrackerBuildCountForTest() - buildsBefore).toBe(1);
    for (const answer of answers) {
      const failed =
        answer.status === 'rejected' ? String(answer.reason) : JSON.stringify(answer.value);
      expect(failed).toContain('tracker build failed');
    }
    expect(created).toHaveLength(1);
    expect(created[0].isDestroyed()).toBe(false);

    setAppTracker(quietTracker());
    await underFakeTime(() => executeCommand('getIdleStatus', {}, emptyBridge));

    // No lease left open by the failed build: retired at once, not parked.
    expect(created).toHaveLength(2);
    expect(created[0].isDestroyed()).toBe(true);
  });
});

describe('the relay ChangeTracker settles on the idle detector the relay serves', () => {
  /** One relay executeWithDiff with no pre-read settle, so its tracker's settle is the only wait. */
  const diffCall = () =>
    executeCommand(
      'executeWithDiff',
      {
        elementAction: { elementId: 'field', action: 'focus' },
        settleTimeout: 10000,
        settleMinStable: 0,
        timeline: false,
        skipSettle: true,
      },
      emptyBridge
    ) as Promise<{ actionSuccess?: boolean; settleTimedOut?: boolean }>;

  const idleStatus = () => underFakeTime(() => executeCommand('getIdleStatus', {}, emptyBridge));

  it('after the source moves A -> B -> A, the next executeWithDiff rebuilds and settles on the live detector', async () => {
    const sourceA = quietTracker();
    setAppTracker(sourceA);
    await underFakeTime(diffCall);
    expect(__peekRelayTrackerIdleDetectorForTest()).toBe(created[0]);

    setAppTracker(quietTracker());
    await idleStatus();
    setAppTracker(sourceA);
    await idleStatus();
    expect(created).toHaveLength(3);
    expect(created[0].isDestroyed()).toBe(true);

    const buildsBefore = __relayTrackerBuildCountForTest();
    // The live detector is busy for HOLD_MS from now; a destroyed one would
    // end the settle at once, reported as timed out.
    signal.hold();
    const startedAt = Date.now();
    const result = await underFakeTime(diffCall);

    expect(result.actionSuccess).toBe(true);
    expect(__peekRelayTrackerIdleDetectorForTest()).toBe(created[2]);
    expect(created[2].isDestroyed()).toBe(false);
    expect(__relayTrackerBuildCountForTest() - buildsBefore).toBe(1);
    expect(result.settleTimedOut).toBe(false);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(HOLD_MS - 50);
  });

  // Arming test: it enters only through the relay command, the door the runner
  // and MCP clients call, and observes the settle, not the relay's internals.
  // Its precondition (the B resolution destroyed the A detector) is pinned by
  // the A -> B -> A test above, which asserts it on the relay's internals.
  it('through the relay door alone, an executeWithDiff after A -> B -> A waits on the busy live detector', async () => {
    const sourceA = quietTracker();
    setAppTracker(sourceA);
    await underFakeTime(diffCall);
    setAppTracker(quietTracker());
    await idleStatus();
    setAppTracker(sourceA);
    await idleStatus();

    signal.hold();
    const startedAt = Date.now();
    const result = await underFakeTime(diffCall);

    expect(result.actionSuccess).toBe(true);
    // A tracker still holding the detector the B resolution destroyed ends
    // its settle at once and reports it timed out.
    expect(result.settleTimedOut).toBe(false);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(HOLD_MS - 50);
  });

  it('an unchanged source reuses one tracker: the second executeWithDiff builds nothing', async () => {
    const buildsBefore = __relayTrackerBuildCountForTest();
    await underFakeTime(diffCall);
    const tracker = __peekRelayChangeTrackerForTest();
    expect(__relayTrackerBuildCountForTest() - buildsBefore).toBe(1);

    await underFakeTime(diffCall);

    expect(__relayTrackerBuildCountForTest() - buildsBefore).toBe(1);
    expect(__peekRelayChangeTrackerForTest()).toBe(tracker);
    expect(__peekRelayTrackerIdleDetectorForTest()).toBe(created[0]);
  });

  it('a tracker built while the detector failed to load is rebuilt once a detector loads', async () => {
    vi.mocked(CompositeIdleDetector.create).mockImplementationOnce(() => {
      throw new Error('no idle detection yet');
    });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const first = await underFakeTime(diffCall);
    expect(first.actionSuccess).toBe(true);
    const detectorless = __peekRelayChangeTrackerForTest();
    expect(detectorless).not.toBeNull();
    expect(__peekRelayTrackerIdleDetectorForTest()).toBeNull();

    const buildsBefore = __relayTrackerBuildCountForTest();
    const second = await underFakeTime(diffCall);

    expect(second.actionSuccess).toBe(true);
    expect(__relayTrackerBuildCountForTest() - buildsBefore).toBe(1);
    expect(created).toHaveLength(1);
    expect(__peekRelayChangeTrackerForTest()).not.toBe(detectorless);
    expect(__peekRelayTrackerIdleDetectorForTest()).toBe(created[0]);
  });

  it('while every load fails, each executeWithDiff retries the load and keeps the one tracker', async () => {
    vi.mocked(CompositeIdleDetector.create).mockImplementation(() => {
      throw new Error('no idle detection on this page');
    });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const buildsBefore = __relayTrackerBuildCountForTest();

    const first = await underFakeTime(diffCall);
    const tracker = __peekRelayChangeTrackerForTest();
    const second = await underFakeTime(diffCall);

    expect(first.actionSuccess).toBe(true);
    expect(second.actionSuccess).toBe(true);
    // Each call retries the load through a build; the build hands the same
    // detectorless tracker back, so its state is kept.
    expect(__relayTrackerBuildCountForTest() - buildsBefore).toBe(2);
    expect(__peekRelayChangeTrackerForTest()).toBe(tracker);
    expect(__peekRelayTrackerIdleDetectorForTest()).toBeNull();
  });
});
