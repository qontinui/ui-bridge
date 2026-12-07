/**
 * Registered idle signals — plan `2026-12-06-game-bridge-followups-scene-adapter`,
 * Phase 4 (D9).
 *
 * A producer (a 3D scene) registers one signal on the registry, and every idle
 * detector built over that registry follows it, whether the detector was built
 * before the registration or after: the handlers' detector, which serves
 * `GET /control/idle-status` and the executor's `waitAfter`, and the relay's.
 * Each detector holds its own view of the signal, so destroying one (as the
 * relay's rebuild does) neither blinds the others nor destroys the signal.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { UIBridgeRegistry, getGlobalRegistry, resetGlobalRegistry } from '../../core/registry';
import { createActionExecutor } from '../../control/action-executor';
import { createHandlers } from '../../server/handlers';
import {
  executeCommand,
  __resetRelayForTest,
  type BridgeAccess,
} from '../../react/commandHandlers';
import { CompositeIdleDetector } from '../composite-idle';
import type { IdleSignal, SignalStatus, SignalTransitionCallback } from '../types';

/** A signal the test drives: idle or busy on demand, counting its life. */
class FakeSignal implements IdleSignal {
  readonly weight = 0.8;
  destroyed = false;
  installs = 0;
  private idle: boolean;
  private readonly listeners = new Set<SignalTransitionCallback>();

  constructor(
    readonly name: string,
    idle = true
  ) {
    this.idle = idle;
  }

  isIdle(): boolean {
    return this.idle;
  }

  getStatus(): SignalStatus & { marker: string } {
    return { idle: this.idle, timestamp: Date.now(), marker: this.name };
  }

  setIdle(idle: boolean): void {
    if (idle === this.idle) return;
    this.idle = idle;
    for (const listener of [...this.listeners]) listener(idle, this.getStatus());
  }

  waitForIdle(): Promise<SignalStatus> {
    if (this.idle) return Promise.resolve(this.getStatus());
    return new Promise((resolve) => {
      const off = this.onTransition((idle, status) => {
        if (!idle) return;
        off();
        resolve(status);
      });
    });
  }

  onTransition(callback: SignalTransitionCallback): () => void {
    this.listeners.add(callback);
    return () => {
      this.listeners.delete(callback);
    };
  }

  listenerCount(): number {
    return this.listeners.size;
  }

  install(): void {
    this.installs++;
  }

  destroy(): void {
    this.destroyed = true;
  }
}

const emptyBridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

type Envelope = { success: boolean; data?: unknown; error?: string; code?: string };

function handlersOver(registry: UIBridgeRegistry) {
  return createHandlers(registry, createActionExecutor(registry));
}

/** Signal names the handlers' `GET /control/idle-status` lists. */
async function listedSignals(handlers: ReturnType<typeof createHandlers>): Promise<string[]> {
  const response = (await handlers.getIdleStatus()) as Envelope;
  expect(response.success).toBe(true);
  return Object.keys((response.data as { signals: Record<string, unknown> }).signals);
}

/** Resolves on the next macrotask: lets a pending wait settle if it can. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  delete (globalThis as { __UI_BRIDGE__?: unknown }).__UI_BRIDGE__;
  __resetRelayForTest();
  resetGlobalRegistry();
  document.body.innerHTML = '';
});

describe('registered idle signals on the handlers detector (GET /control/idle-status)', () => {
  it('a signal registered after the detector was built is listed on both idle routes', async () => {
    const registry = new UIBridgeRegistry();
    const handlers = handlersOver(registry);
    expect(await listedSignals(handlers)).not.toContain('scene:city');

    const signal = new FakeSignal('scene:city', false);
    registry.registerIdleSignal(signal);

    expect(await listedSignals(handlers)).toContain('scene:city');
    const one = (await handlers.getIdleSignalStatus('scene:city')) as Envelope;
    expect(one.success).toBe(true);
    expect(one.data).toMatchObject({ idle: false, marker: 'scene:city' });
    // A busy signal of weight 0.8 is critical: the composite is not idle.
    const all = (await handlers.getIdleStatus()) as Envelope;
    expect((all.data as { idle: boolean }).idle).toBe(false);
  });

  it('a signal registered before the detector was built is listed on both idle routes', async () => {
    const registry = new UIBridgeRegistry();
    const signal = new FakeSignal('scene:city');
    registry.registerIdleSignal(signal);

    const handlers = handlersOver(registry);

    expect(await listedSignals(handlers)).toContain('scene:city');
    const one = (await handlers.getIdleSignalStatus('scene:city')) as Envelope;
    expect(one.data).toMatchObject({ idle: true, marker: 'scene:city' });
    // The registrant installed it; the detector's view installs nothing.
    expect(signal.installs).toBe(0);
  });

  it('unregistering removes the signal from both idle routes, and leaves it undisposed', async () => {
    const registry = new UIBridgeRegistry();
    const handlers = handlersOver(registry);
    const signal = new FakeSignal('scene:city');
    const unregister = registry.registerIdleSignal(signal);
    expect(await listedSignals(handlers)).toContain('scene:city');

    unregister();

    expect(await listedSignals(handlers)).not.toContain('scene:city');
    const one = (await handlers.getIdleSignalStatus('scene:city')) as Envelope;
    expect(one.success).toBe(false);
    expect(one.error).toMatch(/^Signal not found: scene:city\./);
    expect(signal.destroyed).toBe(false);
    expect(signal.listenerCount()).toBe(0);
  });

  it("the executor's waitAfter on a registered signal answers only after the signal goes idle", async () => {
    const registry = new UIBridgeRegistry();
    const handlers = handlersOver(registry);
    const signal = new FakeSignal('scene:city', false);
    registry.registerIdleSignal(signal);
    const button = document.createElement('button');
    button.textContent = 'Go';
    document.body.appendChild(button);
    registry.registerElement('go', button, { type: 'button', label: 'Go' });

    let answered = false;
    const pending = (
      handlers.executeElementAction('go', {
        action: 'click',
        waitAfter: 'scene:city',
        waitAfterMinStable: 0,
        waitAfterTimeout: 5000,
      }) as Promise<Envelope>
    ).then((response) => {
      answered = true;
      return response;
    });

    for (let i = 0; i < 5; i++) await tick();
    expect(answered).toBe(false);

    signal.setIdle(true);
    const response = await pending;
    expect(response.success).toBe(true);
    expect((response.data as { success: boolean }).success).toBe(true);
  });
});

describe('registered idle signals on the relay detector', () => {
  it("the relay's idle-status lists a registered signal, and its wait waits on it", async () => {
    const signal = new FakeSignal('scene:city', false);
    getGlobalRegistry().registerIdleSignal(signal);

    const status = (await executeCommand('getIdleStatus', {}, emptyBridge)) as {
      signals: Record<string, { idle: boolean }>;
    };
    expect(status.signals['scene:city']).toMatchObject({ idle: false });
    expect(
      await executeCommand('getIdleSignalStatus', { signal: 'scene:city' }, emptyBridge)
    ).toMatchObject({ idle: false, marker: 'scene:city' });

    let settled = false;
    const wait = (
      executeCommand(
        'waitForSignalIdle',
        { signal: 'scene:city', timeout: 5000 },
        emptyBridge
      ) as Promise<unknown>
    ).then((answer) => {
      settled = true;
      return answer;
    });
    for (let i = 0; i < 5; i++) await tick();
    expect(settled).toBe(false);

    signal.setIdle(true);
    expect(await wait).toMatchObject({ idle: true, marker: 'scene:city' });
  });

  it('the relay follows a signal registered after its detector was built, and drops it on unregister', async () => {
    // Build the relay's detector first.
    await executeCommand('getIdleStatus', {}, emptyBridge);
    const signal = new FakeSignal('scene:city');
    const unregister = getGlobalRegistry().registerIdleSignal(signal);

    const listed = (await executeCommand('getIdleStatus', {}, emptyBridge)) as {
      signals: Record<string, unknown>;
    };
    expect(Object.keys(listed.signals)).toContain('scene:city');

    unregister();
    const after = (await executeCommand('getIdleStatus', {}, emptyBridge)) as {
      signals: Record<string, unknown>;
    };
    expect(Object.keys(after.signals)).not.toContain('scene:city');
  });
});

describe('the relay detector across a rebuild and a registry replacement', () => {
  /** The relay's `getIdleStatus` signal names. */
  async function relaySignals(): Promise<string[]> {
    const status = (await executeCommand('getIdleStatus', {}, emptyBridge)) as {
      signals: Record<string, unknown>;
    };
    return Object.keys(status.signals);
  }

  it("the relay's rebuilt detector (its network source changed) still follows the signal", async () => {
    const signal = new FakeSignal('scene:city', false);
    getGlobalRegistry().registerIdleSignal(signal);
    expect(await relaySignals()).toContain('scene:city');

    // The app installs its own network tracker: the relay rebuilds its detector.
    (globalThis as { __UI_BRIDGE__?: unknown }).__UI_BRIDGE__ = {
      networkTracker: { onEvent: () => () => undefined },
    };
    expect(await relaySignals()).toContain('scene:city');

    let settled = false;
    const wait = (
      executeCommand(
        'waitForSignalIdle',
        { signal: 'scene:city', timeout: 5000 },
        emptyBridge
      ) as Promise<unknown>
    ).then((answer) => {
      settled = true;
      return answer;
    });
    for (let i = 0; i < 5; i++) await tick();
    expect(settled).toBe(false);
    signal.setIdle(true);
    expect(await wait).toMatchObject({ idle: true, marker: 'scene:city' });
    // The destroyed detector's view let go; only the live one listens.
    expect(signal.listenerCount()).toBe(1);
  });

  it("the relay's composite waitForIdle waits on a registered signal", async () => {
    const signal = new FakeSignal('scene:city', false);
    getGlobalRegistry().registerIdleSignal(signal);
    let settled = false;
    const wait = (
      executeCommand('waitForIdle', { timeout: 5000, minStableMs: 0 }, emptyBridge) as Promise<{
        idle: boolean;
        signals: Record<string, unknown>;
      }>
    ).then((answer) => {
      settled = true;
      return answer;
    });
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 60));
    expect(settled).toBe(false);
    signal.setIdle(true);
    const answer = await wait;
    expect(answer.idle).toBe(true);
    expect(Object.keys(answer.signals)).toContain('scene:city');
  });

  it('the relay follows the new global registry when the old one is replaced', async () => {
    getGlobalRegistry().registerIdleSignal(new FakeSignal('scene:old'));
    expect(await relaySignals()).toContain('scene:old');

    resetGlobalRegistry();
    getGlobalRegistry().registerIdleSignal(new FakeSignal('scene:new'));

    const names = await relaySignals();
    expect(names).toContain('scene:new');
    expect(names).not.toContain('scene:old');
  });
});

describe('two detectors over one registry', () => {
  it('destroying one leaves the other following the signal, and the signal undisposed', () => {
    const registry = new UIBridgeRegistry();
    const signal = new FakeSignal('scene:city');
    registry.registerIdleSignal(signal);

    const relayLike = new CompositeIdleDetector();
    relayLike.attachRegistrySignals(registry);
    const executorLike = new CompositeIdleDetector();
    executorLike.attachRegistrySignals(registry);
    const seen: boolean[] = [];
    executorLike.onTransition((status) => seen.push(status.idle));

    // The relay rebuilds its detector: the old one is destroyed.
    relayLike.destroy();

    expect(signal.destroyed).toBe(false);
    signal.setIdle(false);
    signal.setIdle(true);
    expect(seen).toEqual([false, true]);
    expect(executorLike.getSignalNames()).toEqual(['scene:city']);
    // Only the surviving detector's own subscription remains on the signal.
    expect(signal.listenerCount()).toBe(1);
  });

  it('a second registration under a registered name is refused, the same signal included', () => {
    const registry = new UIBridgeRegistry();
    const signal = new FakeSignal('scene:city');
    const unregister = registry.registerIdleSignal(signal);
    expect(() => registry.registerIdleSignal(new FakeSignal('scene:city'))).toThrow(
      /already registered/
    );
    // The same signal twice is refused too: one registration, one unregistration.
    expect(() => registry.registerIdleSignal(signal)).toThrow(/already registered/);
    expect(registry.getIdleSignals()).toEqual([signal]);
    unregister();
    expect(registry.getIdleSignals()).toEqual([]);
  });
});
