/**
 * A component action takes `waitAfter` on every door that runs one: plan
 * `2026-12-13-game-bridge-followups-residue`, Phase 2 (D2).
 *
 * `ComponentActionRequest` carried no `waitAfter`, so after a scene's
 * `camera.set` or `time.resume` a caller had to send a second request
 * (`POST /control/wait-for-idle/scene:<sceneId>`) to wait for the frame to
 * settle. The request now carries the element request's three wait fields, and
 * the answer `idleWaitMs`. One module reads them (`./wait-after.ts`) on every
 * door: the executor, the server's HTTP routes and WebSocket handler, the React
 * relay, and a `componentAction` step of the HTTP batch and the relayed batch.
 *
 * Like `./element-action-door-parity.doors.test.ts`, it observes the doors. The
 * component under test has one action, which holds a registered idle signal
 * busy, as a scene's frame stays busy after its camera moves. The signal goes
 * idle 200 ms after a wait on it begins, so no assertion depends on how long a
 * door takes to answer.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import { __resetRelayForTest, executeCommand, type BridgeAccess } from '../react/commandHandlers';
import { overTheWire, relayIntoListener } from '../react/__tests__/relay-into-listener';
import { createHandlers } from '../server/handlers';
import { UIBridgeWSHandler } from '../server/websocket-handler';
import { CompositeIdleDetector } from '../idle/composite-idle';
import type { IdleSignal, SignalStatus, SignalWaitOptions } from '../idle/types';
import { DefaultActionExecutor } from './action-executor';
import { MAX_ACTION_WAIT_TIMEOUT_MS } from './action-wait';
import {
  readControlBatchRequest,
  type ControlBatchComponentActionStep,
  type ControlBatchRequest,
} from './control-batch';
import type { ComponentActionRequest } from './types';

/** The registered signal the action keeps busy, named as a scene names its own. */
const SIGNAL = 'scene:city';
/** How long the held signal stays busy once a wait on it has begun. */
const HOLD_MS = 200;

/** The wait fields a case sends beside the action. */
type WaitFields = Pick<
  ComponentActionRequest,
  'waitAfter' | 'waitAfterTimeout' | 'waitAfterMinStable'
>;

/**
 * `'5000'`, a timeout a JSON caller quoted. The request type says number: the
 * string is the input under test, the one value here the type excludes.
 */
// type-boundary: a wire value the request type excludes ('5000') is the input under test.
const QUOTED_TIMEOUT = '5000' as never;

/**
 * A registered idle signal the action holds busy, as a scene's frame does. A
 * held signal goes idle {@link HOLD_MS} after the first wait on it begins. So a
 * door that waits answers no sooner than that after its wait began, and a door
 * that never waits answers while the signal is still held, however slow the
 * door is.
 */
class BusySignal implements IdleSignal {
  readonly name = SIGNAL;
  readonly weight = 0.8;
  private held = false;
  /** When a held signal goes idle; set by the first wait on it. */
  private idleAt: number | undefined;

  hold(): void {
    this.held = true;
    this.idleAt = undefined;
  }

  isIdle(): boolean {
    return !this.held || (this.idleAt !== undefined && Date.now() >= this.idleAt);
  }

  getStatus(): SignalStatus {
    return { idle: this.isIdle(), timestamp: Date.now() };
  }

  async waitForIdle(options: SignalWaitOptions = {}): Promise<SignalStatus> {
    if (this.held && this.idleAt === undefined) this.idleAt = Date.now() + holdMs;
    const deadline = Date.now() + (options.timeout ?? 10000);
    while (!this.isIdle()) {
      if (Date.now() >= deadline) throw new Error(`${SIGNAL} is still busy`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return this.getStatus();
  }

  onTransition(): () => void {
    return () => undefined;
  }

  install(): void {}

  destroy(): void {}
}

let signal: BusySignal;
/** How long a held signal stays busy once a wait begins: {@link HOLD_MS}, or `Infinity` for one that never settles. */
let holdMs: number;
/** Unregisters {@link signal} from the global registry. */
let unregisterSignal: () => void;
/** How long each successive run of the action's handler takes (ms); a run past the list takes none. */
let handlerDelays: number[];
/** When set, the action unregisters the signal it holds, so its target is gone before the wait begins. */
let dropSignal: boolean;
/** How many times the action's handler ran. */
let calls: number;
/** How many times the text field was focused, for the element-path cases. */
let focuses: number;

beforeEach(() => {
  calls = 0;
  focuses = 0;
  holdMs = HOLD_MS;
  handlerDelays = [];
  dropSignal = false;
  signal = new BusySignal();
  const registry = getGlobalRegistry();
  unregisterSignal = registry.registerIdleSignal(signal);
  const act = () => {
    calls += 1;
    signal.hold();
    if (dropSignal) unregisterSignal();
    return { framed: true };
  };
  registry.registerComponent('scene', {
    name: 'Scene',
    actions: [
      {
        id: 'camera.set',
        handler: () => {
          const delay = handlerDelays.shift() ?? 0;
          if (delay === 0) return act();
          return new Promise((resolve) => setTimeout(() => resolve(act()), delay));
        },
      },
    ],
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  delete (globalThis as { __UI_BRIDGE__?: unknown }).__UI_BRIDGE__;
  __resetRelayForTest();
  resetGlobalRegistry();
  document.body.innerHTML = '';
});

/** A component action's answer, on whichever door gave it. */
type Answer = Record<string, unknown> & {
  success?: boolean;
  error?: string;
  result?: unknown;
  idleWaitMs?: number;
  idleWaitOutcome?: string;
  failureDetails?: { errorCode?: string; context?: { fields?: unknown } };
};

/** An executor holding a detector that follows the registry's signals. */
function executorWithDetector(): DefaultActionExecutor {
  const registry = getGlobalRegistry();
  const executor = new DefaultActionExecutor(registry);
  const detector = new CompositeIdleDetector();
  detector.attachRegistrySignals(registry);
  executor.setIdleDetector(detector);
  return executor;
}

/** The tab a relayed command lands in. The component is in the global registry. */
const emptyBridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

/** The server's handlers over the global registry, with their own idle detector. */
function serverHandlers(): ReturnType<typeof createHandlers> {
  const registry = getGlobalRegistry();
  return createHandlers(registry, new DefaultActionExecutor(registry));
}

/** One `executeComponentAction` message through the server's WebSocket handler. */
async function viaWebSocket(payload: Record<string, unknown>): Promise<Answer> {
  const ws = new UIBridgeWSHandler(serverHandlers());
  let answered: (message: string) => void = () => undefined;
  const response = new Promise<string>((resolve) => {
    answered = resolve;
  });
  const socket = {
    send: (data: string) => {
      const message = JSON.parse(data) as { type?: string; requestId?: string };
      if (message.type === 'response' && message.requestId === 'req-ws') answered(data);
    },
    close: () => {},
    readyState: 1,
    onmessage: undefined as ((event: { data: string }) => void) | undefined,
    onclose: undefined,
    onerror: undefined,
  };
  ws.handleConnection(socket);
  socket.onmessage?.({
    data: JSON.stringify({ id: 'req-ws', type: 'executeComponentAction', timestamp: 0, payload }),
  });
  const message = JSON.parse(await response) as { payload: { data?: Answer } };
  return message.payload.data ?? {};
}

/** The answer of a batch's first step. */
function firstStep(envelope: unknown): Answer {
  const batch = overTheWire(envelope).data as { results?: Array<{ data?: Answer }> } | undefined;
  return batch?.results?.[0]?.data ?? {};
}

/** A `componentAction` batch step for `camera.set` on the scene, with `fields` beside it. */
function batchOf(fields: WaitFields): ControlBatchRequest {
  return {
    actions: [{ type: 'componentAction', componentId: 'scene', actionId: 'camera.set', ...fields }],
  };
}

const WIRE_DOORS = [
  'HTTP executeComponentAction',
  'HTTP invokeComponentAction',
  'WebSocket',
  'relay',
  'HTTP batch',
  'relay batch',
] as const;

type Door = 'executor' | (typeof WIRE_DOORS)[number];

const DOOR_NAMES: Door[] = ['executor', ...WIRE_DOORS];

/**
 * `camera.set` on the scene, sent to each door the way a caller reaches it, with
 * `fields`. A door that takes a typed request gets one; a door that takes a JSON
 * body gets `fields` as JSON carries them. The wire cases send only values JSON
 * keeps (`-1`, `'5000'`, `29001`), so the two agree.
 */
const DOORS: Record<Door, (fields: WaitFields) => Promise<Answer>> = {
  executor: async (fields) => ({
    ...(await executorWithDetector().executeComponentAction('scene', {
      action: 'camera.set',
      ...fields,
    })),
  }),
  'HTTP executeComponentAction': async (fields) =>
    overTheWire(
      await serverHandlers().executeComponentAction('scene', { action: 'camera.set', ...fields })
    ).data as Answer,
  'HTTP invokeComponentAction': async (fields) =>
    overTheWire(
      await serverHandlers().invokeComponentAction('scene', 'camera.set', overTheWire(fields))
    ).data as Answer,
  WebSocket: async (fields) =>
    viaWebSocket(overTheWire({ componentId: 'scene', action: 'camera.set', ...fields })),
  relay: async (fields) =>
    overTheWire(
      await relayIntoListener().invokeComponentAction('scene', 'camera.set', overTheWire(fields))
    ).data as Answer,
  'HTTP batch': async (fields) => firstStep(await serverHandlers().controlBatch(batchOf(fields))),
  'relay batch': async (fields) =>
    firstStep(await relayIntoListener().controlBatch(batchOf(fields))),
};

/** `'refused'` when `answer` refuses `field` by name with `UB-VALIDATION-ERROR`, else the answer. */
function handlingOf(answer: Answer, field: string): 'refused' | Answer {
  const named =
    answer.success === false &&
    String(answer.error).includes(`'${field}'`) &&
    answer.failureDetails?.errorCode === 'UB-VALIDATION-ERROR' &&
    JSON.stringify(answer.failureDetails?.context?.fields) === JSON.stringify([field]);
  return named ? 'refused' : answer;
}

describe('a component action waits after itself on every door', () => {
  it.each(DOOR_NAMES)(
    '%s: with waitAfter, it answers once the signal has settled, with idleWaitMs',
    async (door) => {
      const answer = await DOORS[door]({ waitAfter: SIGNAL });

      expect(answer.success, String(answer.error)).toBe(true);
      expect(answer.result).toEqual({ framed: true });
      expect(signal.isIdle()).toBe(true);
      expect(answer.idleWaitMs).toBeGreaterThanOrEqual(150);
      expect(calls).toBe(1);
    }
  );

  it.each(DOOR_NAMES)(
    '%s: the wait gets the waitAfterTimeout and waitAfterMinStable the request sent',
    async (door) => {
      const waitForIdle = vi.spyOn(signal, 'waitForIdle');

      const answer = await DOORS[door]({
        waitAfter: SIGNAL,
        waitAfterTimeout: 1234,
        waitAfterMinStable: 56,
      });

      expect(answer.success, String(answer.error)).toBe(true);
      expect(waitForIdle.mock.calls).toEqual([[{ timeout: 1234, minStableMs: 56 }]]);
    }
  );

  it.each(DOOR_NAMES)(
    '%s: without waitAfter, it answers before the signal settles',
    async (door) => {
      const answer = await DOORS[door]({});

      expect(answer.success, String(answer.error)).toBe(true);
      expect(answer.result).toEqual({ framed: true });
      expect(signal.isIdle()).toBe(false);
      expect(answer.idleWaitMs).toBeUndefined();
      expect(calls).toBe(1);
    }
  );

  // The runner's own spelling of `POST /control/component/:id/action/:actionId`:
  // its SDK route hands the route's body to the tab's `executeCommand` inside
  // `{ componentId, actionId, body }`, which the table's relay row (the relay
  // handlers' `{ id, request }`) never sends. Named plainly, so a runner (and
  // this change's arming record) can select it by name.
  it('the runner relay answers once the scene it moved has settled, with idleWaitMs', async () => {
    const answer = overTheWire(
      await executeCommand(
        'executeComponentAction',
        overTheWire({ componentId: 'scene', actionId: 'camera.set', body: { waitAfter: SIGNAL } }),
        emptyBridge
      )
    ) as Answer;

    expect(answer.success, String(answer.error)).toBe(true);
    expect(signal.isIdle()).toBe(true);
    expect(answer.idleWaitMs).toBeGreaterThanOrEqual(150);
    expect(calls).toBe(1);
  });

  // An in-process caller's signal abandons the invocation, and the wait after
  // the action is part of it. The signal aborts once the wait has begun, so no
  // timing is assumed: a wait that ignored the abort would answer success once
  // the signal settled.
  it("an in-process caller's abort during the wait answers the cancellation, with the action's result", async () => {
    const controller = new AbortController();
    const waitForIdle = signal.waitForIdle.bind(signal);
    vi.spyOn(signal, 'waitForIdle').mockImplementation((options) => {
      const waiting = waitForIdle(options);
      controller.abort();
      return waiting;
    });

    const answer = await executorWithDetector().executeComponentAction(
      'scene',
      { action: 'camera.set', waitAfter: SIGNAL },
      { signal: controller.signal }
    );

    expect(calls).toBe(1);
    expect(answer.success).toBe(false);
    expect(answer.result).toEqual({ framed: true });
    expect(answer.idleWaitMs).toBeUndefined();
    expect(answer.failureDetails?.errorCode).toBe('UB-ACTION-FAILED');
    expect(answer.failureDetails?.cancelReason).toBe('signal');
  });
});

describe('a wait the door cannot run is refused by name before the action runs', () => {
  const ON_EVERY_DOOR: Array<[string, WaitFields, string]> = [
    ['an unknown signal', { waitAfter: 'scene:nowhere' }, 'waitAfter'],
    ['an indicator that is not a CSS selector', { waitAfter: { indicator: 'div[' } }, 'waitAfter'],
    ['a waitAfterTimeout of -1', { waitAfter: SIGNAL, waitAfterTimeout: -1 }, 'waitAfterTimeout'],
    [
      "a waitAfterTimeout of '5000'",
      { waitAfter: SIGNAL, waitAfterTimeout: QUOTED_TIMEOUT },
      'waitAfterTimeout',
    ],
  ];

  it.each(
    DOOR_NAMES.flatMap((door) =>
      ON_EVERY_DOOR.map(([what, fields, field]) => [door, what, fields, field] as const)
    )
  )('%s refuses %s', async (door, _what, fields, field) => {
    const answer = await DOORS[door](fields);

    expect(handlingOf(answer, field)).toBe('refused');
    expect(calls).toBe(0);
  });

  it.each([
    ['a waitAfterTimeout of NaN', { waitAfterTimeout: NaN }, 'waitAfterTimeout'],
    ['a waitAfterTimeout of Infinity', { waitAfterTimeout: Infinity }, 'waitAfterTimeout'],
    ['a waitAfterMinStable of -5', { waitAfterMinStable: -5 }, 'waitAfterMinStable'],
  ])('the executor refuses %s', async (_what, fields, field) => {
    const answer = await DOORS.executor({ waitAfter: SIGNAL, ...fields });

    expect(handlingOf(answer, field)).toBe('refused');
    expect(calls).toBe(0);
  });

  it('a modifier without a waitAfter asks for nothing, so a bad one is not read', async () => {
    const answer = await DOORS.executor({ waitAfterTimeout: -1, waitAfterMinStable: NaN });

    expect(answer.success, String(answer.error)).toBe(true);
    expect(answer.idleWaitMs).toBeUndefined();
  });
});

describe("a wire door bounds waitAfterTimeout by the runner's command budget", () => {
  it.each(WIRE_DOORS)(
    `%s refuses a waitAfterTimeout of ${MAX_ACTION_WAIT_TIMEOUT_MS + 1}`,
    async (door) => {
      const answer = await DOORS[door]({
        waitAfter: SIGNAL,
        waitAfterTimeout: MAX_ACTION_WAIT_TIMEOUT_MS + 1,
      });

      expect(handlingOf(answer, 'waitAfterTimeout')).toBe('refused');
      expect(String(answer.error)).toContain(`at most ${MAX_ACTION_WAIT_TIMEOUT_MS} ms`);
      expect(calls).toBe(0);
    }
  );

  it.each(WIRE_DOORS)(
    `%s runs a waitAfterTimeout of ${MAX_ACTION_WAIT_TIMEOUT_MS}`,
    async (door) => {
      const answer = await DOORS[door]({
        waitAfter: SIGNAL,
        waitAfterTimeout: MAX_ACTION_WAIT_TIMEOUT_MS,
      });

      expect(answer.success, String(answer.error)).toBe(true);
      expect(answer.idleWaitMs).toBeGreaterThanOrEqual(150);
    }
  );

  it('an in-process executor with a detector is not bound: it runs a waitAfterTimeout of 30000', async () => {
    const answer = await DOORS.executor({ waitAfter: SIGNAL, waitAfterTimeout: 30000 });

    expect(answer.success, String(answer.error)).toBe(true);
    expect(answer.idleWaitMs).toBeGreaterThanOrEqual(150);
  });
});

describe('a door with no idle detector refuses waitAfter by name', () => {
  /** A visible text `<input>` registered as `field`, counting its focus events. */
  function textField(): void {
    const field = document.createElement('input');
    Object.defineProperty(field, 'offsetParent', { configurable: true, get: () => document.body });
    document.body.appendChild(field);
    field.addEventListener('focus', () => {
      focuses += 1;
    });
    getGlobalRegistry().registerElement('field', field, { type: 'input' });
  }

  it('an executor with no detector, on the component path', async () => {
    const executor = new DefaultActionExecutor(getGlobalRegistry());

    const answer: Answer = {
      ...(await executor.executeComponentAction('scene', {
        action: 'camera.set',
        waitAfter: 'idle',
      })),
    };

    expect(handlingOf(answer, 'waitAfter')).toBe('refused');
    expect(String(answer.error)).toContain('no idle detector');
    expect(calls).toBe(0);
  });

  it('a waitAfter of no shape a wait reads is refused for its shape, with a detector or without', async () => {
    // An empty signal name: a string the request type allows, and no wait reads.
    const request: ComponentActionRequest = { action: 'camera.set', waitAfter: '' };

    const without: Answer = {
      ...(await new DefaultActionExecutor(getGlobalRegistry()).executeComponentAction(
        'scene',
        request
      )),
    };
    const withDetector: Answer = {
      ...(await executorWithDetector().executeComponentAction('scene', request)),
    };

    expect(handlingOf(without, 'waitAfter')).toBe('refused');
    expect(String(without.error)).toContain("'waitAfter' must be 'idle'");
    expect(without.error).toBe(withDetector.error);
    expect(calls).toBe(0);
  });

  it('the relay builds no idle detector for an action that asks for no wait', async () => {
    const create = vi.spyOn(CompositeIdleDetector, 'create');

    const answer = await DOORS.relay({});

    expect(answer.success, String(answer.error)).toBe(true);
    expect(create).not.toHaveBeenCalled();
  });

  it('an executor whose detector was cleared with null, on both paths', async () => {
    textField();
    const executor = executorWithDetector();
    executor.setIdleDetector(null);

    const component: Answer = {
      ...(await executor.executeComponentAction('scene', {
        action: 'camera.set',
        waitAfter: 'idle',
      })),
    };
    const element: Answer = {
      ...(await executor.executeAction('field', { action: 'focus', waitAfter: 'idle' })),
    };

    expect({
      component: handlingOf(component, 'waitAfter'),
      element: handlingOf(element, 'waitAfter'),
    }).toEqual({ component: 'refused', element: 'refused' });
    expect(calls).toBe(0);
    expect(focuses).toBe(0);
  });

  it('the relay, when its idle detector fails to load', async () => {
    vi.spyOn(CompositeIdleDetector, 'create').mockImplementation(() => {
      throw new Error('no idle detection on this page');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const answer = await DOORS.relay({ waitAfter: 'idle' });

    expect(handlingOf(answer, 'waitAfter')).toBe('refused');
    expect(String(answer.error)).toContain(
      'idle detector failed to load (no idle detection on this page)'
    );
    expect(calls).toBe(0);
    // The refusal names no cause, so the relay logs why it has no detector.
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('could not load its idle detector'),
      expect.objectContaining({ message: 'no idle detection on this page' })
    );
  });

  it('the relay, when its idle detector fails to load after an earlier call loaded one', async () => {
    const loaded = await DOORS.relay({ waitAfter: SIGNAL });
    expect(loaded.success, String(loaded.error)).toBe(true);
    expect(calls).toBe(1);

    // A new network tracker makes the relay rebuild its detector, and the
    // rebuild fails.
    vi.spyOn(CompositeIdleDetector, 'create').mockImplementation(() => {
      throw new Error('no idle detection on this page');
    });
    (globalThis as { __UI_BRIDGE__?: unknown }).__UI_BRIDGE__ = {
      networkTracker: { onEvent: () => () => undefined },
    };

    const answer = await DOORS.relay({ waitAfter: 'idle' });

    expect(handlingOf(answer, 'waitAfter')).toBe('refused');
    expect(String(answer.error)).toContain(
      'idle detector failed to load (no idle detection on this page)'
    );
    expect(calls).toBe(1);

    // Back on the earlier network source, the relay must not find the
    // detector the failed rebuild tore down: it still has none to wait with.
    delete (globalThis as { __UI_BRIDGE__?: unknown }).__UI_BRIDGE__;

    const again = await DOORS.relay({ waitAfter: 'idle', waitAfterTimeout: 50 });

    expect(handlingOf(again, 'waitAfter')).toBe('refused');
    expect(calls).toBe(1);
  });

  describe('the element path reads the same fields the same way', () => {
    it.each([
      ['NaN', NaN],
      ['Infinity', Infinity],
      ['-1', -1],
    ])(
      'an executor with a detector refuses a waitAfterTimeout of %s before the action runs',
      async (_what, waitAfterTimeout) => {
        textField();

        const answer: Answer = {
          ...(await executorWithDetector().executeAction('field', {
            action: 'focus',
            waitAfter: SIGNAL,
            waitAfterTimeout,
          })),
        };

        expect(handlingOf(answer, 'waitAfterTimeout')).toBe('refused');
        expect(focuses).toBe(0);
      }
    );

    it.each([
      ['-1', -1],
      ["'5000'", QUOTED_TIMEOUT],
      [`${MAX_ACTION_WAIT_TIMEOUT_MS + 1}, past the wire bound`, MAX_ACTION_WAIT_TIMEOUT_MS + 1],
    ])(
      'the server element route refuses a waitAfterTimeout of %s before the action runs',
      async (_what, waitAfterTimeout) => {
        textField();

        const envelope = overTheWire(
          await serverHandlers().executeElementAction('field', {
            action: 'focus',
            waitAfter: SIGNAL,
            waitAfterTimeout,
          })
        );

        expect(envelope.success).toBe(false);
        expect(envelope.code).toBe('UB-VALIDATION-ERROR');
        expect(handlingOf(envelope.data as Answer, 'waitAfterTimeout')).toBe('refused');
        expect(focuses).toBe(0);
      }
    );

    it(`the server element route runs a waitAfterTimeout of ${MAX_ACTION_WAIT_TIMEOUT_MS}`, async () => {
      textField();

      const envelope = await serverHandlers().executeElementAction('field', {
        action: 'focus',
        waitAfter: SIGNAL,
        waitAfterTimeout: MAX_ACTION_WAIT_TIMEOUT_MS,
      });

      expect(envelope.success, String(envelope.error)).toBe(true);
      expect(focuses).toBe(1);
    });

    it('the server element route answers a bad waitAfter before a bad waitOptions, as the executor does', async () => {
      textField();
      const request = {
        action: 'focus',
        waitAfter: SIGNAL,
        waitAfterTimeout: -1,
        waitOptions: { timeout: -1 },
      };

      const executor: Answer = {
        ...(await executorWithDetector().executeAction('field', request)),
      };
      const server = overTheWire(await serverHandlers().executeElementAction('field', request));

      expect({
        executor: handlingOf(executor, 'waitAfterTimeout'),
        server: handlingOf(server.data as Answer, 'waitAfterTimeout'),
      }).toEqual({ executor: 'refused', server: 'refused' });
      expect(focuses).toBe(0);
    });

    // The element route as a batch reaches it: an `action` step of the server's
    // `controlBatch` runs through the same route, so its wait is bounded the same
    // way. The batch plans nothing for a value the doors refuse; the route then
    // refuses the step by name.
    it('a batch action step past the wire bound is refused by name before the field is focused', async () => {
      textField();

      const answer = firstStep(
        await serverHandlers().controlBatch({
          actions: [
            {
              type: 'action',
              id: 'field',
              action: 'focus',
              waitAfter: SIGNAL,
              waitAfterTimeout: MAX_ACTION_WAIT_TIMEOUT_MS + 1,
            },
          ],
        })
      );

      expect(handlingOf(answer, 'waitAfterTimeout')).toBe('refused');
      expect(focuses).toBe(0);
    });

    // The React relay's element door: Phase 3 of the plan. It waits after the
    // action with its own idle detector, as its component door does, bounded
    // by the runner's command budget, and refuses what it cannot wait on
    // before the field is focused.
    describe('the relay element door waits after the action', () => {
      /** `request` on `id` through the relay's element route, as the runner sends it. */
      async function viaRelay(request: Record<string, unknown>, id = 'field'): Promise<Answer> {
        const envelope = overTheWire(
          // type-boundary: wire values the request type excludes ('5000', a bad indicator) are inputs under test.
          await relayIntoListener().executeElementAction(id, overTheWire(request) as never)
        );
        return (envelope.data ?? envelope) as Answer;
      }

      it('answers once the busy signal has settled, with idleWaitMs', async () => {
        textField();
        signal.hold();

        const answer = await viaRelay({ action: 'focus', waitAfter: SIGNAL });

        expect(answer.success, String(answer.error)).toBe(true);
        expect(focuses).toBe(1);
        expect(signal.isIdle()).toBe(true);
        expect(answer.idleWaitMs).toBeGreaterThanOrEqual(150);
      });

      it('the tab entry the relay dispatches to waits after the action, with idleWaitMs', async () => {
        textField();
        signal.hold();

        const answer = (await executeCommand(
          'executeElementAction',
          { id: 'field', request: { action: 'focus', waitAfter: SIGNAL } },
          emptyBridge
        )) as Answer;

        expect(answer.success, String(answer.error)).toBe(true);
        expect(focuses).toBe(1);
        expect(answer.idleWaitMs).toBeGreaterThanOrEqual(150);
      });

      it('a wait that times out is still a success, and durationMs counts the wait', async () => {
        textField();
        signal.hold();

        const answer = (await viaRelay({
          action: 'focus',
          waitAfter: SIGNAL,
          waitAfterTimeout: 50,
        })) as Answer & { durationMs?: number };

        expect(answer.success, String(answer.error)).toBe(true);
        expect(focuses).toBe(1);
        expect(answer.idleWaitMs).toBeGreaterThanOrEqual(40);
        expect(answer.durationMs).toBeGreaterThanOrEqual(answer.idleWaitMs as number);
      });

      it('without waitAfter, it does not wait', async () => {
        textField();
        signal.hold();

        const answer = await viaRelay({ action: 'focus' });

        expect(answer.success, String(answer.error)).toBe(true);
        expect(answer.idleWaitMs).toBeUndefined();
        expect(signal.isIdle()).toBe(false);
      });

      // The relay's change tracker may still load a detector for its own use;
      // what matters here is that a request asking for no wait is never refused
      // for a detector it did not ask for.
      it('without waitAfter, a detector that fails to load refuses nothing', async () => {
        textField();
        vi.spyOn(CompositeIdleDetector, 'create').mockImplementation(() => {
          throw new Error('no idle detection on this page');
        });
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        const answer = await viaRelay({ action: 'focus' });

        expect(answer.success, String(answer.error)).toBe(true);
        expect(focuses).toBe(1);
      });

      it.each([
        ['-1', -1],
        ["'5000'", '5000'],
        [`${MAX_ACTION_WAIT_TIMEOUT_MS + 1}, past the wire bound`, MAX_ACTION_WAIT_TIMEOUT_MS + 1],
      ])('refuses a waitAfterTimeout of %s before the field is focused', async (_what, timeout) => {
        textField();

        const answer = await viaRelay({
          action: 'focus',
          waitAfter: SIGNAL,
          waitAfterTimeout: timeout,
        });

        expect(handlingOf(answer, 'waitAfterTimeout')).toBe('refused');
        expect(focuses).toBe(0);
      });

      it(`runs a waitAfterTimeout of ${MAX_ACTION_WAIT_TIMEOUT_MS}`, async () => {
        textField();

        const answer = await viaRelay({
          action: 'focus',
          waitAfter: SIGNAL,
          waitAfterTimeout: MAX_ACTION_WAIT_TIMEOUT_MS,
        });

        expect(answer.success, String(answer.error)).toBe(true);
        expect(focuses).toBe(1);
      });

      it.each([
        ['a signal no detector has', 'scene:nowhere'],
        ['an indicator that is not a CSS selector', { indicator: '<<<' }],
      ])('refuses a waitAfter naming %s before the field is focused', async (_what, waitAfter) => {
        textField();

        const answer = await viaRelay({ action: 'focus', waitAfter });

        expect(handlingOf(answer, 'waitAfter')).toBe('refused');
        expect(focuses).toBe(0);
      });

      it('answers a bad waitAfterTimeout before a bad waitOptions, as the executor does', async () => {
        textField();

        const answer = await viaRelay({
          action: 'focus',
          waitAfter: SIGNAL,
          waitAfterTimeout: -1,
          waitOptions: { timeout: -1 },
        });

        expect(handlingOf(answer, 'waitAfterTimeout')).toBe('refused');
        expect(focuses).toBe(0);
      });

      it('refuses waitAfter, naming why, when its idle detector fails to load', async () => {
        textField();
        vi.spyOn(CompositeIdleDetector, 'create').mockImplementation(() => {
          throw new Error('no idle detection on this page');
        });
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        const answer = await viaRelay({ action: 'focus', waitAfter: 'idle' });

        expect(handlingOf(answer, 'waitAfter')).toBe('refused');
        expect(String(answer.error)).toContain(
          'idle detector failed to load (no idle detection on this page)'
        );
        expect(focuses).toBe(0);
      });

      it('refuses waitAfter when its idle detector fails to load after an earlier call loaded one', async () => {
        textField();
        const loaded = await viaRelay({ action: 'focus', waitAfter: SIGNAL });
        expect(loaded.success, String(loaded.error)).toBe(true);
        expect(focuses).toBe(1);

        // A new network tracker makes the relay rebuild its detector, and the rebuild fails.
        vi.spyOn(CompositeIdleDetector, 'create').mockImplementation(() => {
          throw new Error('no idle detection on this page');
        });
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        (globalThis as { __UI_BRIDGE__?: unknown }).__UI_BRIDGE__ = {
          networkTracker: { onEvent: () => () => undefined },
        };

        const answer = await viaRelay({ action: 'focus', waitAfter: 'idle' });

        expect(handlingOf(answer, 'waitAfter')).toBe('refused');
        expect(String(answer.error)).toContain('idle detector failed to load');
        expect(focuses).toBe(1);
      });

      // The wait runs on the detector the pre-check read. A relay that fetched
      // its detector again after the action would find none here: the action
      // moves the relay to a new network source whose detector fails to build.
      it('waits on the detector it checked, even when the relay cannot build one after the action', async () => {
        textField();
        signal.hold();
        const field = getGlobalRegistry().getElement('field')?.element as HTMLElement;
        field.addEventListener('focus', () => {
          vi.spyOn(CompositeIdleDetector, 'create').mockImplementation(() => {
            throw new Error('no idle detection on this page');
          });
          vi.spyOn(console, 'warn').mockImplementation(() => undefined);
          (globalThis as { __UI_BRIDGE__?: unknown }).__UI_BRIDGE__ = {
            networkTracker: { onEvent: () => () => undefined },
          };
        });

        const answer = await viaRelay({ action: 'focus', waitAfter: SIGNAL });

        expect(answer.success, String(answer.error)).toBe(true);
        expect(focuses).toBe(1);
        expect(answer.idleWaitMs).toBeGreaterThanOrEqual(150);
      });

      it('a failed action does not wait', async () => {
        signal.hold();

        const answer = await viaRelay({ action: 'focus', waitAfter: SIGNAL }, 'no-such-field');

        expect(answer.success).toBe(false);
        expect(answer.idleWaitMs).toBeUndefined();
        expect(signal.isIdle()).toBe(false);
      });

      it('a relayed batch action step with waitAfter waits, and carries idleWaitMs', async () => {
        textField();
        signal.hold();

        const answer = firstStep(
          await relayIntoListener().controlBatch({
            actions: [{ type: 'action', id: 'field', action: 'focus', waitAfter: SIGNAL }],
          })
        );

        expect(answer.success, String(answer.error)).toBe(true);
        expect(focuses).toBe(1);
        expect(answer.idleWaitMs).toBeGreaterThanOrEqual(150);
      });
    });
  });
});

describe("a batch counts each step's waitAfter in its planned wait", () => {
  const step: ControlBatchComponentActionStep = {
    type: 'componentAction',
    componentId: 'scene',
    actionId: 'camera.set',
    waitAfter: SIGNAL,
  };

  it('a relayed batch of three component steps, each waiting the default 10 s, is refused before any step runs', async () => {
    const envelope = overTheWire(
      await relayIntoListener().controlBatch({ actions: [step, step, step] })
    );
    const batch = envelope.data as { completed?: number; error?: string };

    expect(envelope.success).toBe(false);
    expect(batch.completed).toBe(0);
    expect(String(batch.error)).toContain('total 30000 ms');
    expect(calls).toBe(0);
  });

  it('a relayed batch of two such steps runs both', async () => {
    const envelope = overTheWire(await relayIntoListener().controlBatch({ actions: [step, step] }));
    const batch = envelope.data as { completed?: number; error?: string };

    expect(envelope.success, String(batch.error)).toBe(true);
    expect(batch.completed).toBe(2);
    expect(calls).toBe(2);
  });

  it("an action step's waitAfter counts too, and a value the doors refuse counts nothing", () => {
    const actionStep = (fields: Record<string, unknown>) => ({
      type: 'action',
      id: 'field',
      request: { action: 'focus', waitAfter: SIGNAL, ...fields },
    });
    const limits = { maxTotalWaitMs: MAX_ACTION_WAIT_TIMEOUT_MS };

    const plain = readControlBatchRequest({ actions: [1, 2, 3].map(() => actionStep({})) }, limits);
    const pastTheBound = readControlBatchRequest(
      { actions: [1, 2, 3].map(() => actionStep({ waitAfterTimeout: 29001 })) },
      limits
    );
    const negative = readControlBatchRequest(
      { actions: [1, 2, 3].map(() => actionStep({ waitAfterTimeout: -1 })) },
      limits
    );

    expect(plain.ok).toBe(false);
    expect(pastTheBound.ok).toBe(true);
    expect(negative.ok).toBe(true);
  });
});

// A server built with `idleDetection: false` has no detector of its own, but
// the executor it was handed may hold one (`setIdleDetector`). The server's
// wire check then reads only the request and its bound, and the executor
// answers for the detector.
describe('a server built without idle detection defers to its executor', () => {
  function handlersOver(executor: DefaultActionExecutor): ReturnType<typeof createHandlers> {
    return createHandlers(getGlobalRegistry(), executor, { idleDetection: false });
  }

  it("waits with the executor's own detector", async () => {
    const answer = overTheWire(
      await handlersOver(executorWithDetector()).executeComponentAction('scene', {
        action: 'camera.set',
        waitAfter: SIGNAL,
      })
    ).data as Answer;

    expect(answer.success, String(answer.error)).toBe(true);
    expect(signal.isIdle()).toBe(true);
    expect(answer.idleWaitMs).toBeGreaterThanOrEqual(150);
    expect(calls).toBe(1);
  });

  it(`still refuses a waitAfterTimeout of ${MAX_ACTION_WAIT_TIMEOUT_MS + 1}`, async () => {
    const answer = overTheWire(
      await handlersOver(executorWithDetector()).executeComponentAction('scene', {
        action: 'camera.set',
        waitAfter: SIGNAL,
        waitAfterTimeout: MAX_ACTION_WAIT_TIMEOUT_MS + 1,
      })
    ).data as Answer;

    expect(handlingOf(answer, 'waitAfterTimeout')).toBe('refused');
    expect(calls).toBe(0);
  });

  it('refuses waitAfter by name when the executor has no detector either', async () => {
    const answer = overTheWire(
      await handlersOver(new DefaultActionExecutor(getGlobalRegistry())).executeComponentAction(
        'scene',
        { action: 'camera.set', waitAfter: SIGNAL }
      )
    ).data as Answer;

    expect(handlingOf(answer, 'waitAfter')).toBe('refused');
    expect(String(answer.error)).toContain('no idle detector');
    expect(calls).toBe(0);
  });
});

/**
 * Plan `2026-12-14-game-bridge-residue-followups`, Phase 7: a wait says how it
 * ended (`idleWaitOutcome`), and a wire door's wait fits the runner's command
 * budget, counted from when the request arrived (`waitAfterDeadline`).
 *
 * Under fake timers, so a 29 s wait takes no real time. The door's promise is
 * driven by {@link underFakeTime}, which yields a real macrotask between fake
 * steps so a door's own non-timer awaits (a dynamic import) can finish.
 */
describe('a wait says how it ended, and a wire door fits it in the command budget', () => {
  /** Run `run`, advancing fake time in 100 ms steps until it settles. */
  async function underFakeTime<T>(run: () => Promise<T>, limitMs = 240_000): Promise<T> {
    let settled = false;
    const result = run().finally(() => {
      settled = true;
    });
    result.catch(() => undefined);
    for (let elapsed = 0; !settled && elapsed < limitMs; elapsed += 100) {
      await new Promise((resolve) => setImmediate(resolve));
      await vi.advanceTimersByTimeAsync(100);
    }
    return result;
  }

  beforeAll(async () => {
    // Loaded before the clock is faked, so no door waits on a module load.
    await import('../idle');
    await import('../debug/click-highlight');
    // The package's test ceiling: a cold load like this one has passed the
    // 30 s hook limit on a loaded CI runner.
  }, 120_000);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('idleWaitOutcome on every door', () => {
    it.each(DOOR_NAMES)(
      '%s: a wait on a signal that never settles answers timed_out',
      async (door) => {
        holdMs = Infinity;

        const answer = await underFakeTime(() =>
          DOORS[door]({ waitAfter: SIGNAL, waitAfterTimeout: 1000 })
        );

        expect(answer.success, String(answer.error)).toBe(true);
        expect(answer.idleWaitOutcome).toBe('timed_out');
        expect(answer.idleWaitMs).toBeGreaterThanOrEqual(999);
      }
    );

    it.each(DOOR_NAMES)('%s: a wait that settles answers settled', async (door) => {
      const answer = await underFakeTime(() => DOORS[door]({ waitAfter: SIGNAL }));

      expect(answer.success, String(answer.error)).toBe(true);
      expect(answer.idleWaitOutcome).toBe('settled');
      expect(answer.idleWaitMs).toBeGreaterThanOrEqual(HOLD_MS);
    });

    it.each(DOOR_NAMES)(
      '%s: a signal unregistered before the wait began answers target_gone',
      async (door) => {
        holdMs = Infinity;
        dropSignal = true;

        const answer = await underFakeTime(() =>
          DOORS[door]({ waitAfter: SIGNAL, waitAfterTimeout: 5000 })
        );

        expect(answer.success, String(answer.error)).toBe(true);
        expect(answer.idleWaitOutcome).toBe('target_gone');
        expect(answer.idleWaitMs).toBeLessThan(5000);
      }
    );

    it.each(DOOR_NAMES)(
      '%s: an array wait drops a signal unregistered before the wait began',
      async (door) => {
        holdMs = Infinity;
        dropSignal = true;

        const answer = await underFakeTime(() =>
          DOORS[door]({ waitAfter: [SIGNAL], waitAfterTimeout: 5000 })
        );

        expect(answer.success, String(answer.error)).toBe(true);
        expect(answer.idleWaitOutcome).toBe('settled');
      }
    );

    it.each(DOOR_NAMES)('%s: without waitAfter, the answer has no outcome', async (door) => {
      const answer = await underFakeTime(() => DOORS[door]({}));

      expect(answer.success, String(answer.error)).toBe(true);
      expect(answer.idleWaitMs).toBeUndefined();
      expect(answer.idleWaitOutcome).toBeUndefined();
    });

    it('a refused wait answers no outcome', async () => {
      const answer = await underFakeTime(() =>
        DOORS['HTTP executeComponentAction']({ waitAfter: SIGNAL, waitAfterTimeout: -1 })
      );

      expect(handlingOf(answer, 'waitAfterTimeout')).toBe('refused');
      expect(answer.idleWaitOutcome).toBeUndefined();
    });

    it('in-process, destroying the detector during the wait answers detector_disposed', async () => {
      holdMs = Infinity;
      const registry = getGlobalRegistry();
      const executor = new DefaultActionExecutor(registry);
      const detector = new CompositeIdleDetector();
      detector.attachRegistrySignals(registry);
      executor.setIdleDetector(detector);
      // Off the 50 ms poll grid, so a wait that noticed the teardown only at
      // its next poll (550 ms) cannot meet the bound below.
      setTimeout(() => detector.destroy(), 510);

      const answer: Answer = await underFakeTime(async () => ({
        ...(await executor.executeComponentAction('scene', {
          action: 'camera.set',
          waitAfter: SIGNAL,
          waitAfterTimeout: 10000,
        })),
      }));

      expect(answer.success, String(answer.error)).toBe(true);
      expect(answer.idleWaitOutcome).toBe('detector_disposed');
      // Destroyed at 510 ms: `destroy()` ends the wait as it runs, not at a later poll.
      expect(answer.idleWaitMs).toBeLessThan(520);
    });

    it("in-process, an 'idle' wait whose detector is destroyed answers detector_disposed, not settled", async () => {
      holdMs = Infinity;
      const registry = getGlobalRegistry();
      const executor = new DefaultActionExecutor(registry);
      const detector = new CompositeIdleDetector();
      detector.attachRegistrySignals(registry);
      executor.setIdleDetector(detector);
      setTimeout(() => detector.destroy(), 500);

      const answer: Answer = await underFakeTime(async () => ({
        ...(await executor.executeComponentAction('scene', {
          action: 'camera.set',
          waitAfter: 'idle',
          waitAfterTimeout: 10000,
        })),
      }));

      expect(answer.success, String(answer.error)).toBe(true);
      expect(answer.idleWaitOutcome).toBe('detector_disposed');
    });
  });

  // The HTTP batch's steps share that door's batch bound (`MAX_BATCH_TOTAL_WAIT_MS`,
  // 60 s), not the per-request 29 s, so its budget is shown by the batch cases below.
  const BUDGETED_DOORS = WIRE_DOORS.filter((door) => door !== 'HTTP batch');

  describe("a wire door's wait fits the command budget, counted from arrival", () => {
    it.each(BUDGETED_DOORS)(
      `%s: a 2 s handler leaves the wait at most ${MAX_ACTION_WAIT_TIMEOUT_MS - 2000} ms, budget_exhausted`,
      async (door) => {
        holdMs = Infinity;
        handlerDelays = [2000];

        const answer = await underFakeTime(() =>
          DOORS[door]({ waitAfter: SIGNAL, waitAfterTimeout: MAX_ACTION_WAIT_TIMEOUT_MS })
        );

        expect(answer.success, String(answer.error)).toBe(true);
        expect(answer.idleWaitOutcome).toBe('budget_exhausted');
        expect(answer.idleWaitMs).toBeLessThanOrEqual(MAX_ACTION_WAIT_TIMEOUT_MS - 2000);
        expect(answer.idleWaitMs).toBeGreaterThan(MAX_ACTION_WAIT_TIMEOUT_MS - 2000 - 500);
      }
    );

    it.each(BUDGETED_DOORS)(
      '%s: a handler that takes the whole budget leaves no wait: idleWaitMs 0, budget_exhausted',
      async (door) => {
        holdMs = Infinity;
        handlerDelays = [MAX_ACTION_WAIT_TIMEOUT_MS];

        const answer = await underFakeTime(() =>
          DOORS[door]({ waitAfter: SIGNAL, waitAfterTimeout: MAX_ACTION_WAIT_TIMEOUT_MS })
        );

        expect(answer.success, String(answer.error)).toBe(true);
        expect(answer.idleWaitMs).toBe(0);
        expect(answer.idleWaitOutcome).toBe('budget_exhausted');
      }
    );

    it('the executor, given no deadline, waits the full waitAfterTimeout after a 2 s handler: timed_out', async () => {
      holdMs = Infinity;
      handlerDelays = [2000];

      const answer = await underFakeTime(() =>
        DOORS.executor({ waitAfter: SIGNAL, waitAfterTimeout: MAX_ACTION_WAIT_TIMEOUT_MS })
      );

      expect(answer.success, String(answer.error)).toBe(true);
      expect(answer.idleWaitOutcome).toBe('timed_out');
      expect(answer.idleWaitMs).toBeGreaterThanOrEqual(MAX_ACTION_WAIT_TIMEOUT_MS - 1);
    });

    it("the HTTP batch, whose bound is the batch's 60 s, runs a 2 s handler's 29 s wait in full", async () => {
      holdMs = Infinity;
      handlerDelays = [2000];

      const answer = await underFakeTime(() =>
        DOORS['HTTP batch']({ waitAfter: SIGNAL, waitAfterTimeout: MAX_ACTION_WAIT_TIMEOUT_MS })
      );

      expect(answer.success, String(answer.error)).toBe(true);
      expect(answer.idleWaitOutcome).toBe('timed_out');
    });
  });

  describe("a batch's steps share the batch's deadline", () => {
    /** Each step's answer of a batch envelope. */
    function stepsOf(envelope: unknown): Answer[] {
      const batch = overTheWire(envelope).data as { results?: Array<{ data?: Answer }> };
      return (batch.results ?? []).map((result) => result.data ?? {});
    }

    const cameraStep = (fields: WaitFields): ControlBatchComponentActionStep => ({
      type: 'componentAction',
      componentId: 'scene',
      actionId: 'camera.set',
      ...fields,
    });

    it("HTTP: a first step of 20 s and a 29 s wait leaves the second step's wait the batch's remaining 11 s", async () => {
      holdMs = Infinity;
      handlerDelays = [20000, 0];

      const steps = stepsOf(
        await underFakeTime(() =>
          serverHandlers().controlBatch({
            actions: [
              cameraStep({ waitAfter: SIGNAL, waitAfterTimeout: MAX_ACTION_WAIT_TIMEOUT_MS }),
              cameraStep({ waitAfter: SIGNAL, waitAfterTimeout: MAX_ACTION_WAIT_TIMEOUT_MS }),
            ],
          })
        )
      );

      expect(steps).toHaveLength(2);
      expect(steps[0].idleWaitOutcome).toBe('timed_out');
      expect(steps[1].success, String(steps[1].error)).toBe(true);
      expect(steps[1].idleWaitOutcome).toBe('budget_exhausted');
      // 60 s, less the first step's 20 s handler and 29 s wait.
      expect(steps[1].idleWaitMs).toBeLessThanOrEqual(11000);
      expect(steps[1].idleWaitMs).toBeGreaterThan(10000);
    });

    it("relay: a first step of 20 s leaves the second step's wait the batch's remaining 9 s", async () => {
      holdMs = Infinity;
      handlerDelays = [20000, 0];

      const steps = stepsOf(
        await underFakeTime(() =>
          relayIntoListener().controlBatch({
            actions: [cameraStep({}), cameraStep({ waitAfter: SIGNAL, waitAfterTimeout: 14000 })],
          })
        )
      );

      expect(steps).toHaveLength(2);
      expect(steps[1].success, String(steps[1].error)).toBe(true);
      expect(steps[1].idleWaitOutcome).toBe('budget_exhausted');
      // 29 s, less the first step's 20 s handler.
      expect(steps[1].idleWaitMs).toBeLessThanOrEqual(MAX_ACTION_WAIT_TIMEOUT_MS - 20000);
      expect(steps[1].idleWaitMs).toBeGreaterThan(MAX_ACTION_WAIT_TIMEOUT_MS - 20000 - 1000);
    });
    it("relay: an element step's wait gets the batch's remaining budget too", async () => {
      holdMs = Infinity;
      handlerDelays = [20000];
      const field = document.createElement('input');
      Object.defineProperty(field, 'offsetParent', {
        configurable: true,
        get: () => document.body,
      });
      document.body.appendChild(field);
      field.addEventListener('focus', () => signal.hold());
      getGlobalRegistry().registerElement('field', field, { type: 'input' });

      const steps = stepsOf(
        await underFakeTime(() =>
          relayIntoListener().controlBatch({
            actions: [
              cameraStep({}),
              {
                type: 'action',
                id: 'field',
                action: 'focus',
                waitAfter: SIGNAL,
                waitAfterTimeout: 14000,
              },
            ],
          })
        )
      );

      expect(steps).toHaveLength(2);
      expect(steps[1].success, String(steps[1].error)).toBe(true);
      expect(steps[1].idleWaitOutcome).toBe('budget_exhausted');
      // 29 s, less the first step's 20 s handler: cut, not skipped.
      expect(steps[1].idleWaitMs).toBeLessThanOrEqual(MAX_ACTION_WAIT_TIMEOUT_MS - 20000);
      expect(steps[1].idleWaitMs).toBeGreaterThan(MAX_ACTION_WAIT_TIMEOUT_MS - 20000 - 1000);
    });
  });

  describe('the element doors', () => {
    /** A visible text `<input>` registered as `field`, whose focus holds the signal busy. */
    function heldField(): void {
      const field = document.createElement('input');
      Object.defineProperty(field, 'offsetParent', {
        configurable: true,
        get: () => document.body,
      });
      document.body.appendChild(field);
      field.addEventListener('focus', () => signal.hold());
      getGlobalRegistry().registerElement('field', field, { type: 'input' });
    }

    /** Every `action:completed` event's `response` on the global registry. */
    function completedResponses(): Array<Record<string, unknown> | undefined> {
      const seen: Array<Record<string, unknown> | undefined> = [];
      getGlobalRegistry().on<{ response?: Record<string, unknown> }>(
        'action:completed',
        (event) => {
          seen.push(event.data?.response);
        }
      );
      return seen;
    }

    it('the server element route answers timed_out, and its event carries it', async () => {
      heldField();
      holdMs = Infinity;
      const events = completedResponses();

      const envelope = overTheWire(
        await underFakeTime(() =>
          serverHandlers().executeElementAction('field', {
            action: 'focus',
            waitAfter: SIGNAL,
            waitAfterTimeout: 1000,
          })
        )
      );
      const answer = envelope.data as Answer;

      expect(answer.success, String(answer.error)).toBe(true);
      expect(answer.idleWaitOutcome).toBe('timed_out');
      expect(events.at(-1)?.idleWaitOutcome).toBe('timed_out');
      expect(events.at(-1)?.idleWaitMs).toBe(answer.idleWaitMs);
    });

    it('the relay element door answers timed_out through withRunFields, and its event carries it', async () => {
      heldField();
      holdMs = Infinity;
      const events = completedResponses();

      const envelope = overTheWire(
        await underFakeTime(async () =>
          relayIntoListener().executeElementAction(
            'field',
            // The relay round-trips it as JSON on its own (`relayIntoListener`).
            { action: 'focus', waitAfter: SIGNAL, waitAfterTimeout: 1000 }
          )
        )
      );
      const answer = (envelope.data ?? envelope) as Answer;

      expect(answer.success, String(answer.error)).toBe(true);
      expect(answer.idleWaitOutcome).toBe('timed_out');
      expect(events.at(-1)?.idleWaitOutcome).toBe('timed_out');
    });

    it.each(['server', 'relay'] as const)(
      'the %s element door caps the wait at the deadline from arrival: budget_exhausted',
      async (door) => {
        holdMs = Infinity;
        // A custom element action whose handler takes 2 s, then holds the signal.
        getGlobalRegistry().registerElement(
          'pane',
          (() => {
            const pane = document.createElement('div');
            Object.defineProperty(pane, 'offsetParent', {
              configurable: true,
              get: () => document.body,
            });
            document.body.appendChild(pane);
            return pane;
          })(),
          {
            type: 'custom',
            customActions: {
              slowly: {
                id: 'slowly',
                handler: () =>
                  new Promise((resolve) =>
                    setTimeout(() => {
                      signal.hold();
                      resolve({ ok: true });
                    }, 2000)
                  ),
              },
            },
          }
        );
        const request = {
          action: 'slowly',
          waitAfter: SIGNAL,
          waitAfterTimeout: MAX_ACTION_WAIT_TIMEOUT_MS,
        };

        const run =
          door === 'server'
            ? () => serverHandlers().executeElementAction('pane', request)
            : () =>
                relayIntoListener().executeElementAction(
                  'pane',
                  // The relay round-trips it as JSON on its own (`relayIntoListener`).
                  request
                );
        const envelope = overTheWire(await underFakeTime(run));
        const answer = (envelope.data ?? envelope) as Answer;

        expect(answer.success, String(answer.error)).toBe(true);
        expect(answer.idleWaitOutcome).toBe('budget_exhausted');
        // What the 2 s handler left of the budget, run out: cut, not skipped.
        expect(answer.idleWaitMs).toBeLessThanOrEqual(MAX_ACTION_WAIT_TIMEOUT_MS - 2000);
        expect(answer.idleWaitMs).toBeGreaterThan(MAX_ACTION_WAIT_TIMEOUT_MS - 2000 - 500);
      }
    );
  });
});
