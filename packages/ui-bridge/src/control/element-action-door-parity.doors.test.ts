/**
 * One element-action request, one outcome, on both SDK doors: plan
 * `2026-12-08-ui-bridge-element-action-door-parity-follow-ups`, Phase 1.
 *
 * The HTTP executor (`DefaultActionExecutor.executeAction`) and the React relay
 * (`executeCommand('executeElementAction', …)`) read one request the same way
 * since `./element-action-params.ts`, and eight places were left where they
 * still read or answered it differently. Each `describe` below is one of them,
 * named by its item and follow-up edge, and each case fails on the tree that
 * plan builds on (ui-bridge 7eba2bec):
 *   1. `type` reads `delay` (b374701a);
 *   2. the relay's `drag` answers the sequence's warning (65d6be44);
 *   3. the relay's NL `select` runs the `select` arm (be3c13a0);
 *   4. `scroll` finds one container and settles without animation frames (46e532a4);
 *   5. the relay reads or refuses every request field (251b65f8);
 *   6. the server relay's `type` pre-check carries the shared message (42afbe50);
 *   7. `executeWithDiff` lifts `fromSnapshotId` out of `params` (cd551043);
 *   8. a non-object `params` beside a folded root key is refused (434fe986).
 *
 * Like `./element-action-params.doors.test.ts`, it observes the doors and
 * imports no reader, except the request-field list item 5 iterates and the
 * `type` arm whose pacing one case reads under fake timers.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import { executeCommand, __resetRelayForTest, type BridgeAccess } from '../react/commandHandlers';
import { CommandRelay } from '../server/command-relay';
import { createRelayHandlers } from '../server/relay-handlers';
import { createHandlers } from '../server/handlers';
import { createNLActionExecutor } from '../ai/nl-action-executor';
import { DefaultActionExecutor } from './action-executor';
import { CompositeIdleDetector } from '../idle/composite-idle';
import type { IdleSignal } from '../idle/signal';
import { typeArm } from './element-arms';
import { CONTROL_ACTION_REQUEST_FIELDS } from './request-fields';
import {
  resetDefaultParamValidationMode,
  setDefaultParamValidationMode,
} from '../core/param-schema';
import { movingScrollBy } from './scroll-test-fixture';

// jsdom has no DragEvent; the drag sequence builds the HTML5 events only where one exists.
if (typeof (globalThis as { DragEvent?: unknown }).DragEvent === 'undefined') {
  (globalThis as { DragEvent?: unknown }).DragEvent = class DragEvent extends MouseEvent {};
}

const emptyBridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

type Outcome = Record<string, unknown> & { success?: boolean; error?: string; code?: string };

type Door = 'executor' | 'relay';

/** Each SDK door, reached the way a caller reaches it, with the same request. */
const DOORS: Record<Door, (id: string, request: Record<string, unknown>) => Promise<Outcome>> = {
  executor: async (id, request) => ({
    // type-boundary: the requests here carry wire shapes the request type does
    // not declare (flat root fields, a non-object `params`), which is the
    // runtime tolerance under test.
    ...(await new DefaultActionExecutor(getGlobalRegistry()).executeAction(id, request as never)),
  }),
  relay: async (id, request) =>
    (await executeCommand('executeElementAction', { id, request }, emptyBridge)) as Outcome,
};

/** Runs `observe` on the executor, then on the relay, and answers both, keyed by door. */
async function onBothDoors<T>(observe: (door: Door) => Promise<T>): Promise<Record<Door, T>> {
  return { executor: await observe('executor'), relay: await observe('relay') };
}

/** A failure's codes: the top-level `code`, and `failureDetails.errorCode`. */
function codesOf(result: Outcome): { code?: unknown; errorCode?: unknown } {
  return {
    code: result.code,
    errorCode: (result.failureDetails as { errorCode?: unknown } | undefined)?.errorCode,
  };
}

/** jsdom has no layout: stub `offsetParent` so the relay's render gate passes. */
function visible<T extends HTMLElement>(el: T): T {
  Object.defineProperty(el, 'offsetParent', { configurable: true, get: () => document.body });
  document.body.appendChild(el);
  return el;
}

/** A visible text `<input>` registered as `id`. */
function textField(id = 'field'): HTMLInputElement {
  const field = visible(document.createElement('input'));
  getGlobalRegistry().registerElement(id, field, { type: 'input' });
  return field;
}

/** Every relay `freshRelay()` built, destroyed after each test. */
const relays: CommandRelay[] = [];

function freshRelay(): CommandRelay {
  const prefix = `__uiBridgeTest_${Math.random().toString(36).slice(2, 10)}`;
  const relay = new CommandRelay({ globalPrefix: prefix, proactiveSnapshot: false });
  relays.push(relay);
  return relay;
}

beforeEach(() => {
  if (!document.elementFromPoint) {
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => null });
  }
});

afterEach(() => {
  for (const relay of relays.splice(0)) relay.destroy();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetGlobalRegistry();
  document.body.innerHTML = '';
});

describe('item 1 (b374701a): type reads delay on both doors', () => {
  it('a type with a delay writes a text field one character at a time, each with its own input event, on both doors', async () => {
    const field = textField();
    const seen: string[] = [];
    field.addEventListener('input', () => seen.push(field.value));

    const typed = await onBothDoors(async (door) => {
      field.value = '';
      seen.length = 0;
      const result = await DOORS[door]('field', {
        action: 'type',
        params: { text: 'abc', delay: 5 },
      });
      return { success: result.success, error: result.error, inputs: [...seen] };
    });

    const perCharacter = { success: true, inputs: ['a', 'ab', 'abc'] };
    expect(typed).toEqual({ executor: perCharacter, relay: perCharacter });
  });

  it('a type with clear and a delay empties the field, then writes one character at a time, on both doors', async () => {
    const field = textField();
    const seen: string[] = [];
    field.addEventListener('input', () => seen.push(field.value));

    const typed = await onBothDoors(async (door) => {
      field.value = 'old';
      seen.length = 0;
      const result = await DOORS[door]('field', {
        action: 'type',
        params: { text: 'ab', clear: true, delay: 5 },
      });
      return { success: result.success, error: result.error, inputs: [...seen] };
    });

    // The clear is a write of its own, with its own input event, as it is
    // without a delay (`clear-then-append`).
    const cleared = { success: true, inputs: ['', 'a', 'ab'] };
    expect(typed).toEqual({ executor: cleared, relay: cleared });
  });

  it('a type with a delay never splits a surrogate pair, on both doors', async () => {
    const field = textField();
    const seen: string[] = [];
    field.addEventListener('input', () => seen.push(field.value));

    const typed = await onBothDoors(async (door) => {
      field.value = '';
      seen.length = 0;
      const result = await DOORS[door]('field', {
        action: 'type',
        params: { text: '\u{1F600}x', delay: 5 },
      });
      return { success: result.success, error: result.error, inputs: [...seen] };
    });

    const twoCharacters = { success: true, inputs: ['\u{1F600}', '\u{1F600}x'] };
    expect(typed).toEqual({ executor: twoCharacters, relay: twoCharacters });
  });

  it('a type waits at least the delay between characters, on both doors', async () => {
    const field = textField();
    const at: number[] = [];
    field.addEventListener('input', () => at.push(performance.now()));

    const gaps = await onBothDoors(async (door) => {
      field.value = '';
      at.length = 0;
      const result = await DOORS[door]('field', {
        action: 'type',
        params: { text: 'abc', delay: 20 },
      });
      return {
        success: result.success,
        // Timers fire no earlier than asked; 1ms of slack for clock rounding.
        waited: at.slice(1).map((t, i) => t - (at[i] ?? t) >= 19),
      };
    });

    const paced = { success: true, waited: [true, true] };
    expect(gaps).toEqual({ executor: paced, relay: paced });
  });

  it('typeArm writes the next character only once the delay has passed (fake timers)', async () => {
    const field = textField();
    const arm = typeArm(field);
    if (!arm.ok) throw new Error(arm.message);
    vi.useFakeTimers();
    try {
      field.value = '';
      const done = arm.apply('abc', { clearFirst: false, delayMs: 50 });
      expect(field.value).toBe('a');
      await vi.advanceTimersByTimeAsync(49);
      expect(field.value).toBe('a');
      await vi.advanceTimersByTimeAsync(1);
      expect(field.value).toBe('ab');
      await vi.advanceTimersByTimeAsync(50);
      await done;
      expect(field.value).toBe('abc');
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['a negative delay', -1, 'found -1'],
    ['a NaN delay', Number.NaN, 'found NaN'],
    ['an infinite delay', Number.POSITIVE_INFINITY, 'found Infinity'],
    ['a string delay', '5', 'found string'],
  ])('%s is refused before anything is written, on both doors', async (_case, delay, found) => {
    const field = textField();

    const outcomes = await onBothDoors(async (door) => {
      field.value = 'kept';
      const result = await DOORS[door]('field', { action: 'type', params: { text: 'ab', delay } });
      return {
        success: result.success,
        error: result.error,
        ...codesOf(result),
        value: field.value,
      };
    });

    const refused = {
      success: false,
      error: expect.stringContaining(found),
      errorCode: 'UB-ACTION-FAILED',
      value: 'kept',
    };
    expect(outcomes).toEqual({ executor: refused, relay: refused });
    expect(outcomes.executor.error).toBe(outcomes.relay.error);
  });

  it('a delay whose waits add up past an action budget is refused before anything is written, on both doors', async () => {
    const field = textField();

    const outcomes = await onBothDoors(async (door) => {
      field.value = 'kept';
      // 31 characters, 30 waits of 1000ms: 30000ms, over the 29000ms budget.
      const result = await DOORS[door]('field', {
        action: 'type',
        params: { text: 'x'.repeat(31), delay: 1000 },
      });
      return {
        success: result.success,
        error: result.error,
        ...codesOf(result),
        value: field.value,
      };
    });

    const refused = {
      success: false,
      error: expect.stringContaining('waits 30000ms, over the 29000ms'),
      errorCode: 'UB-ACTION-FAILED',
      value: 'kept',
    };
    expect(outcomes).toEqual({ executor: refused, relay: refused });
  });

  it.each([
    ['an invalid delay', -1],
    ['a delay over the budget', 100_000],
  ])(
    'a date input, which ignores delay, is typed whole with %s on both doors',
    async (_case, delay) => {
      const field = visible(document.createElement('input'));
      field.type = 'date';
      getGlobalRegistry().registerElement('when', field, { type: 'input' });

      const typed = await onBothDoors(async (door) => {
        field.value = '';
        const result = await DOORS[door]('when', {
          action: 'type',
          params: { text: '2024-01-02', delay },
        });
        return { success: result.success, error: result.error, value: field.value };
      });

      const whole = { success: true, value: '2024-01-02' };
      expect(typed).toEqual({ executor: whole, relay: whole });
    }
  );

  it('a type with a delay writes a date input whole, on both doors', async () => {
    const field = visible(document.createElement('input'));
    field.type = 'date';
    getGlobalRegistry().registerElement('when', field, { type: 'input' });
    const seen: string[] = [];
    field.addEventListener('input', () => seen.push(field.value));

    const typed = await onBothDoors(async (door) => {
      field.value = '';
      seen.length = 0;
      const result = await DOORS[door]('when', {
        action: 'type',
        params: { text: '2024-01-02', delay: 5 },
      });
      return { success: result.success, error: result.error, inputs: [...seen] };
    });

    const whole = { success: true, inputs: ['2024-01-02'] };
    expect(typed).toEqual({ executor: whole, relay: whole });
  });
});

describe('item 2 (65d6be44): the relay answers a drag warning as the executor does', () => {
  it('a drag from a source that does not look draggable answers result.warning on both doors', async () => {
    getGlobalRegistry().registerElement('src', visible(document.createElement('div')), {
      type: 'generic',
    });

    const answered = await onBothDoors(async (door) => {
      const result = await DOORS[door]('src', {
        action: 'drag',
        params: { targetPosition: { x: 5, y: 5 }, steps: 1, holdDelay: 0, releaseDelay: 0 },
      });
      return {
        success: result.success,
        error: result.error,
        warning: (result.result as { warning?: unknown } | undefined)?.warning,
      };
    });

    const warned = {
      success: true,
      warning: expect.stringContaining('does not appear to be draggable'),
    };
    expect(answered).toEqual({ executor: warned, relay: warned });
  });

  it('a drag from a draggable source answers no warning on either door', async () => {
    const source = visible(document.createElement('div'));
    source.setAttribute('draggable', 'true');
    getGlobalRegistry().registerElement('src', source, { type: 'generic' });

    const answered = await onBothDoors(async (door) => {
      const result = await DOORS[door]('src', {
        action: 'drag',
        params: { targetPosition: { x: 5, y: 5 }, steps: 1, holdDelay: 0, releaseDelay: 0 },
      });
      return {
        success: result.success,
        error: result.error,
        warning: (result.result as { warning?: unknown } | undefined)?.warning,
      };
    });

    const quiet = { success: true };
    expect(answered).toEqual({ executor: quiet, relay: quiet });
  });
});

describe('item 3 (be3c13a0): an NL select runs the select arm on the relay', () => {
  /** The two NL doors: `NLActionExecutor` over the executor, and the relay's `aiExecute`. */
  async function nlOnBothDoors(instruction: string): Promise<Record<Door, unknown>> {
    return onBothDoors(async (door) => {
      if (door === 'executor') {
        const nl = createNLActionExecutor();
        nl.setActionExecutor(new DefaultActionExecutor(getGlobalRegistry()));
        nl.updateElements(getGlobalRegistry().getAllElements());
        const response = await nl.execute({ instruction });
        return { success: response.success };
      }
      const result = (await executeCommand('aiExecute', { instruction }, emptyBridge)) as Outcome;
      return { success: result.success };
    });
  }

  it('an NL select on an element that is not a select is refused on both NL doors', async () => {
    const button = visible(document.createElement('button'));
    button.textContent = 'Colour';
    getGlobalRegistry().registerElement('colour', button, {
      type: 'button',
      label: 'Colour',
    });

    const outcomes = await nlOnBothDoors("select 'red' from Colour");

    // The relay used to answer success having written nothing.
    expect(outcomes).toEqual({ executor: { success: false }, relay: { success: false } });
  });

  it('an NL select on a native select selects the option on the relay', async () => {
    const select = visible(document.createElement('select'));
    for (const v of ['blue', 'red']) {
      const option = document.createElement('option');
      option.value = v;
      option.textContent = v;
      select.appendChild(option);
    }
    getGlobalRegistry().registerElement('colour', select, { type: 'select', label: 'Colour' });

    const result = (await executeCommand(
      'aiExecute',
      { instruction: "select 'red' from Colour" },
      emptyBridge
    )) as Outcome;

    expect(result.success, String(result.error)).toBe(true);
    expect(select.value).toBe('red');
  });
});

describe('item 4 (46e532a4): scroll finds one container and settles without animation frames', () => {
  const nativeScrollBy = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollBy');
  const root = (): Element => document.scrollingElement ?? document.documentElement;

  beforeEach(() => {
    // jsdom scrolls nothing: a scrollBy that moves the offsets lets a scroll succeed.
    HTMLElement.prototype.scrollBy = movingScrollBy as HTMLElement['scrollBy'];
  });

  afterEach(() => {
    if (nativeScrollBy) Object.defineProperty(HTMLElement.prototype, 'scrollBy', nativeScrollBy);
    else delete (HTMLElement.prototype as Partial<HTMLElement>).scrollBy;
    // movingScrollBy defines the offsets on the element it scrolled.
    for (const el of [document.documentElement, document.body]) {
      delete (el as Partial<Record<'scrollTop' | 'scrollLeft', number>>).scrollTop;
      delete (el as Partial<Record<'scrollTop' | 'scrollLeft', number>>).scrollLeft;
    }
  });

  it('a scroll on an element with no scrollable ancestor, on a page that does not overflow, scrolls the page on both doors', async () => {
    getGlobalRegistry().registerElement('plain', visible(document.createElement('div')), {
      type: 'generic',
    });
    const scrolled = vi.spyOn(HTMLElement.prototype, 'scrollBy');

    const targets = await onBothDoors(async (door) => {
      scrolled.mockClear();
      const result = await DOORS[door]('plain', {
        action: 'scroll',
        params: { direction: 'down', amount: 40 },
      });
      return {
        success: result.success,
        error: result.error,
        scrolledThePage: scrolled.mock.contexts.map((el) => el === root()),
      };
    });

    const page = { success: true, scrolledThePage: [true] };
    expect(targets).toEqual({ executor: page, relay: page });
  });

  it('a scroll answers in a tab whose animation frames never fire, on both doors', async () => {
    getGlobalRegistry().registerElement('plain', visible(document.createElement('div')), {
      type: 'generic',
    });
    // A backgrounded tab: requestAnimationFrame never calls back.
    vi.stubGlobal('requestAnimationFrame', () => 0);

    const answered = await onBothDoors(async (door) => {
      const result = await Promise.race([
        DOORS[door]('plain', { action: 'scroll', params: { direction: 'down', amount: 40 } }),
        new Promise<'no answer'>((resolve) => setTimeout(() => resolve('no answer'), 2000)),
      ]);
      return result === 'no answer' ? result : { success: result.success, error: result.error };
    });

    const ran = { success: true };
    expect(answered).toEqual({ executor: ran, relay: ran });
  });
});

describe('item 5 (251b65f8): both doors read or refuse every request field', () => {
  type Handling = 'read' | 'refused';
  /**
   * Per request field: a value that asks for something, and what each door
   * does with it. Written out here, not read from the doors' table, so the
   * test states the contract. The executor is a bare one, with no idle
   * detector, so it cannot honour `waitAfter`; the relay loads its own.
   */
  const EXPECTED: Record<string, { sample: unknown; executor: Handling; relay: Handling }> = {
    action: { sample: 'focus', executor: 'read', relay: 'read' },
    params: { sample: {}, executor: 'read', relay: 'read' },
    waitOptions: {
      sample: { visible: false, enabled: false, timeout: 100 },
      executor: 'read',
      relay: 'read',
    },
    // One no SDK minted: the freshness check reads it as indeterminate and runs.
    fromSnapshotId: { sample: 'cited-elsewhere', executor: 'read', relay: 'read' },
    requestId: { sample: 'req-1', executor: 'read', relay: 'read' },
    windowLabel: { sample: 'term-2', executor: 'refused', relay: 'refused' },
    captureAfter: { sample: true, executor: 'refused', relay: 'refused' },
    retryOptions: {
      sample: { maxRetries: 3, retryDelay: 10 },
      executor: 'refused',
      relay: 'refused',
    },
    // The relay waits with its own idle detector; the bare executor has none.
    waitAfter: { sample: 'idle', executor: 'refused', relay: 'read' },
    // Modifiers of `waitAfter`: with no `waitAfter` they change nothing on either door.
    waitAfterTimeout: { sample: 500, executor: 'read', relay: 'read' },
    waitAfterMinStable: { sample: 50, executor: 'read', relay: 'read' },
    verifyEffect: { sample: true, executor: 'read', relay: 'refused' },
    includeResolutionAlternates: { sample: true, executor: 'read', relay: 'refused' },
  };

  /** What a door answered, reduced to the contract: ran, or refused naming exactly `field`. */
  function handlingOf(result: Outcome, field: string): Handling | Outcome {
    if (result.success === true) return 'read';
    const fields = (result.failureDetails as { context?: { fields?: unknown } } | undefined)
      ?.context?.fields;
    const named =
      typeof result.error === 'string' &&
      result.error.includes(`'${field}'`) &&
      codesOf(result).errorCode === 'UB-VALIDATION-ERROR' &&
      JSON.stringify(fields) === JSON.stringify([field]);
    return named ? 'refused' : result;
  }

  it.each(Object.keys(CONTROL_ACTION_REQUEST_FIELDS))(
    'request field %s is honoured or refused by name on both doors, never dropped',
    async (field) => {
      textField();
      const expected = EXPECTED[field];
      // A field added to the request type with no expectation here fails, so
      // its handling on both doors has to be decided.
      expect(expected, `no expectation for request field '${field}'`).toBeDefined();
      if (!expected) return;

      const handled = await onBothDoors(async (door) =>
        handlingOf(await DOORS[door]('field', { action: 'focus', [field]: expected.sample }), field)
      );

      expect(handled).toEqual({ executor: expected.executor, relay: expected.relay });
    }
  );

  it('a requestId is echoed on success and on failure, on both doors', async () => {
    textField();

    const echoed = await onBothDoors(async (door) => {
      const ran = await DOORS[door]('field', { action: 'focus', requestId: 'req-ok' });
      const refused = await DOORS[door]('field', {
        action: 'type',
        params: {},
        requestId: 'req-refused',
      });
      return [ran.requestId, refused.success, refused.requestId];
    });

    const both = ['req-ok', false, 'req-refused'];
    expect(echoed).toEqual({ executor: both, relay: both });
  });

  it('a value field asks with 0, an empty string or an empty object, and is refused on both doors', async () => {
    textField();

    const handled = await onBothDoors(async (door) => [
      handlingOf(await DOORS[door]('field', { action: 'focus', retryOptions: {} }), 'retryOptions'),
      handlingOf(await DOORS[door]('field', { action: 'focus', retryOptions: 0 }), 'retryOptions'),
      handlingOf(await DOORS[door]('field', { action: 'focus', retryOptions: '' }), 'retryOptions'),
    ]);

    const refused = ['refused', 'refused', 'refused'];
    expect(handled).toEqual({ executor: refused, relay: refused });
  });

  it.each([
    ['an empty', ''],
    ["the default 'main'", 'main'],
  ])(
    'a windowLabel of %s window asks for no particular window, so the action runs on both doors',
    async (_case, windowLabel) => {
      textField();

      const ran = await onBothDoors(async (door) => {
        const result = await DOORS[door]('field', { action: 'focus', windowLabel });
        return { success: result.success, error: result.error };
      });

      expect(ran).toEqual({ executor: { success: true }, relay: { success: true } });
    }
  );

  it.each([
    ['an empty object', {}],
    ['0', 0],
    ['true', true],
    ['an empty array', []],
    ['an indicator that is not a string', { indicator: 3 }],
  ])(
    'a waitAfter of %s, a shape no wait reads, is refused by name before the action runs, by an executor with an idle detector and by the relay',
    async (_case, waitAfter) => {
      const field = textField();
      const focused: string[] = [];
      field.addEventListener('focus', () => focused.push('focus'));
      const waitForIdle = vi.fn(async () => undefined);
      const waitFor = vi.fn(async () => undefined);
      const waitForSignal = vi.fn(async () => undefined);
      const executor = new DefaultActionExecutor(getGlobalRegistry());
      // type-boundary: a stand-in detector with the three waits a `waitAfter` may call.
      executor.setIdleDetector({ waitForIdle, waitFor, waitForSignal } as never);

      const request: Record<string, unknown> = { action: 'focus', waitAfter };
      const executed: Outcome = {
        // type-boundary: a `waitAfter` of a shape the request type excludes is the input under test.
        ...(await executor.executeAction('field', request as never)),
      };
      const outcomes = {
        executor: executed,
        relay: (await executeCommand(
          'executeElementAction',
          { id: 'field', request },
          emptyBridge
        )) as Outcome,
      };

      const seen = {
        executor: handlingOf(outcomes.executor, 'waitAfter'),
        relay: handlingOf(outcomes.relay, 'waitAfter'),
      };
      expect(seen).toEqual({ executor: 'refused', relay: 'refused' });
      expect(outcomes.executor.error).toBe(outcomes.relay.error);
      expect(outcomes.executor.error).toContain("must be 'idle'");
      expect(focused).toEqual([]);
      expect([waitForIdle, waitFor, waitForSignal].map((w) => w.mock.calls.length)).toEqual([
        0, 0, 0,
      ]);
    }
  );

  it('a null value field, and a flag that is not true, ask for nothing on either door', async () => {
    textField();

    const ran = await onBothDoors(
      async (door) =>
        (
          await DOORS[door]('field', {
            action: 'focus',
            windowLabel: null,
            retryOptions: null,
            waitAfter: null,
            captureAfter: false,
            verifyEffect: 'yes',
            includeResolutionAlternates: false,
          })
        ).success
    );

    expect(ran).toEqual({ executor: true, relay: true });
  });

  it('an executor with an idle detector honours waitAfter and its modifiers', async () => {
    textField();
    const waitForIdle = vi.fn(async () => undefined);
    const executor = new DefaultActionExecutor(getGlobalRegistry());
    // type-boundary: a stand-in detector with the one wait a `waitAfter: 'idle'`
    // calls, and the teardown check every wait's outcome reads.
    executor.setIdleDetector({ waitForIdle, isDestroyed: () => false } as never);

    const result = await executor.executeAction('field', {
      action: 'focus',
      waitAfter: 'idle',
      waitAfterTimeout: 1234,
      waitAfterMinStable: 56,
    });

    expect(result.success, String(result.error)).toBe(true);
    expect(waitForIdle).toHaveBeenCalledWith({ timeout: 1234, minStableMs: 56 });
    expect(result.idleWaitOutcome).toBe('settled');
  });

  /** A real composite detector holding one signal, `network`, busy or idle. */
  function detectorWithNetwork(idle: boolean): {
    detector: CompositeIdleDetector;
    waited: ReturnType<typeof vi.fn>;
  } {
    const waited = vi.fn(async () =>
      idle
        ? { idle: true, timestamp: Date.now() }
        : Promise.reject(new Error('network still busy after the timeout'))
    );
    const network: IdleSignal = {
      name: 'network',
      weight: 1,
      isIdle: () => idle,
      getStatus: () => ({ idle, timestamp: Date.now() }),
      waitForIdle: waited,
      onTransition: () => () => undefined,
      install: () => undefined,
      destroy: () => undefined,
    };
    const detector = new CompositeIdleDetector();
    detector.addSignal(network);
    return { detector, waited };
  }

  it.each([
    ['an unknown signal name', 'netwrok', "'netwrok'"],
    ['an array with an unknown signal name', ['network', 'netwrok'], "'netwrok'"],
    ['an indicator that is not a valid CSS selector', { indicator: 'div[' }, '"div["'],
  ])(
    'a waitAfter of %s, which the idle detector cannot wait on, is refused by name before the action runs',
    async (_case, waitAfter, named) => {
      const field = textField();
      const focused: string[] = [];
      field.addEventListener('focus', () => focused.push('focus'));
      const { detector, waited } = detectorWithNetwork(true);
      const executor = new DefaultActionExecutor(getGlobalRegistry());
      executor.setIdleDetector(detector);

      const result: Outcome = {
        ...(await executor.executeAction('field', { action: 'focus', waitAfter })),
      };

      expect(result.success).toBe(false);
      expect(codesOf(result).errorCode).toBe('UB-VALIDATION-ERROR');
      expect(String(result.error)).toContain(named);
      expect(focused).toEqual([]);
      expect(waited).not.toHaveBeenCalled();
    }
  );

  it('a waitAfter the detector can wait on stays non-fatal when the wait itself times out', async () => {
    textField();
    const { detector, waited } = detectorWithNetwork(false);
    const executor = new DefaultActionExecutor(getGlobalRegistry());
    executor.setIdleDetector(detector);

    const result = await executor.executeAction('field', {
      action: 'focus',
      waitAfter: 'network',
      waitAfterTimeout: 5,
    });

    expect(result.success, String(result.error)).toBe(true);
    expect(waited).toHaveBeenCalledTimes(1);
  });

  it('the HTTP route honours captureAfter itself and does not hand it to the executor', async () => {
    textField();
    const registry = getGlobalRegistry();
    const executor = new DefaultActionExecutor(registry);
    const handed = vi.spyOn(executor, 'executeAction');

    const result = await createHandlers(registry, executor).executeElementAction('field', {
      action: 'focus',
      captureAfter: true,
    });

    expect(result.success, String(result.error)).toBe(true);
    expect((result.data as { changes?: unknown } | undefined)?.changes).toBeDefined();
    expect(handed.mock.calls[0]?.[1]).not.toHaveProperty('captureAfter');
  });
});

describe('one check order on both doors: params, then request fields, then waitOptions, then the verb, then the stale-snapshot gate', () => {
  it.each([
    ['a bad params and an unknown verb', { action: 'bogus', text: 'x', params: [1] }, 'params'],
    [
      'a bad params and a bad waitOptions',
      { action: 'click', text: 'x', params: [1], waitOptions: { timeout: -1 } },
      'params',
    ],
    [
      'an unhonoured request field and a bad waitOptions',
      { action: 'focus', retryOptions: { maxRetries: 1 }, waitOptions: { timeout: -1 } },
      'field',
    ],
    [
      'an unhonoured request field and an unknown verb',
      { action: 'bogus', retryOptions: { maxRetries: 1 } },
      'field',
    ],
  ])('%s: both doors answer the first defect alike', async (_case, request, first) => {
    textField();

    const outcomes = await onBothDoors(async (door) => {
      const result = await DOORS[door]('field', request);
      return { success: result.success, error: result.error, ...codesOf(result) };
    });

    expect(outcomes.executor).toEqual(outcomes.relay);
    expect(outcomes.executor.success).toBe(false);
    if (first === 'params') {
      expect(outcomes.executor.code).toBe('INVALID_PARAMS');
    } else {
      expect(outcomes.executor.error).toContain("'retryOptions'");
    }
  });

  it('an unknown verb and a superseded snapshot: both doors refuse the verb, before the stale-snapshot gate', async () => {
    const registry = getGlobalRegistry();
    const first = visible(document.createElement('input'));
    registry.registerElement('field', first, { type: 'input' });
    const snapshot = registry.createSnapshot();
    // A same-id remount supersedes the snapshot.
    registry.unregisterElement('field');
    first.remove();
    registry.registerElement('field', visible(document.createElement('input')), { type: 'input' });
    registry.getElement('field')!.registeredAt += 10_000;

    const outcomes = await onBothDoors(async (door) => {
      const result = await DOORS[door]('field', {
        action: 'bogus',
        fromSnapshotId: snapshot.snapshotId,
      });
      return {
        success: result.success,
        error: result.error,
        staleReason: (result.failureDetails as { staleReason?: unknown } | undefined)?.staleReason,
      };
    });

    const verbRefused = {
      success: false,
      error: expect.stringContaining('bogus'),
      staleReason: undefined,
    };
    expect(outcomes).toEqual({ executor: verbRefused, relay: verbRefused });
    expect(outcomes.executor.error).toBe(outcomes.relay.error);
  });
});

// Plan `2026-12-08-ui-bridge-action-waits-left-four-gaps-after-the-relay-wait-fix`, Phase 5.
describe('a custom action requested while its element remounts', () => {
  it.each(['pick', 'click', 'unhover'])(
    '%s: both doors answer it stale and run nothing',
    async (verb) => {
      const ran: string[] = [];
      getGlobalRegistry().registerElement('mid', document.createElement('button'), {
        type: 'button',
        customActions: { [verb]: { id: verb, label: verb, handler: () => ran.push('old') } },
      });
      const el = visible(document.createElement('button'));
      el.setAttribute('data-testid', 'mid');
      el.addEventListener('click', () => ran.push('dom click'));

      const outcomes = await onBothDoors(async (door) => {
        const result = await DOORS[door]('mid', { action: verb });
        return { success: result.success, errorCode: codesOf(result).errorCode };
      });

      // `staleReason` differs on purpose: the relay resolves by registration only,
      // so it reads `unmounted`; the executor sees the new node (`rerendered`).
      const stale = { success: false, errorCode: 'UB-STALE-ELEMENT' };
      expect(outcomes).toEqual({ executor: stale, relay: stale });
      expect(ran).toEqual([]);
    }
  );
});

describe('item 6 (42afbe50): the server relay refuses a type without text with the shared message', () => {
  it.each([
    ['a string value in its place', { value: 'hi' }, 'WRONG_TYPE_PARAM'],
    ['nothing in its place', {}, 'MISSING_PARAM'],
  ])(
    "a type with %s: the server relay answers the SDK doors' message, under its own code",
    async (_case, params, code) => {
      textField();
      const request = { action: 'type', params };

      const doors = await onBothDoors(async (door) => (await DOORS[door]('field', request)).error);
      const relay = freshRelay();
      const queued = vi.spyOn(relay, 'queueCommand');
      const server = await createRelayHandlers(relay).executeElementAction('field', request);

      expect(doors.executor).toBe(doors.relay);
      expect({ success: server.success, code: server.code, error: server.error }).toEqual({
        success: false,
        code,
        error: doors.executor,
      });
      expect(server.httpStatus).toBe(400);
      expect(queued).not.toHaveBeenCalled();
    }
  );
});

describe('the server relay echoes a string requestId on its own refusals', () => {
  it.each([
    ['INVALID_PARAMS', { action: 'click', text: 'hi', params: ['a'] }],
    ['WRONG_TYPE_PARAM', { action: 'type', params: { value: 'hi' } }],
    ['MISSING_PARAM', { action: 'type', params: {} }],
  ])('%s carries the requestId under data', async (code, request) => {
    const server = await createRelayHandlers(freshRelay()).executeElementAction('field', {
      ...request,
      requestId: 'req-9',
    } as never); // type-boundary: the wire shapes under test are not all the request type's

    expect({
      code: server.code,
      requestId: (server.data as { requestId?: unknown }).requestId,
    }).toEqual({ code, requestId: 'req-9' });
  });
});

describe('item 7 (cd551043): executeWithDiff lifts fromSnapshotId out of params', () => {
  afterEach(() => __resetRelayForTest());

  it('a custom action with a strict paramSchema under enforce runs an executeWithDiff that cites a snapshot, on both transports', async () => {
    setDefaultParamValidationMode('enforce');
    try {
      const seen: unknown[] = [];
      getGlobalRegistry().registerElement('gated', visible(document.createElement('div')), {
        type: 'generic',
        customActions: {
          go: {
            id: 'go',
            paramSchema: {
              type: 'object',
              properties: { n: { type: 'number' } },
              additionalProperties: false,
            },
            handler: (params: unknown) => {
              seen.push(params);
              return 'went';
            },
          },
        },
      });
      const request = {
        elementAction: {
          elementId: 'gated',
          action: 'go',
          // One no SDK minted: indeterminate, so the action is not refused as stale.
          params: { n: 1, fromSnapshotId: 'cited-elsewhere' },
        },
        settleTimeout: 50,
        settleMinStable: 5,
      };

      const registry = getGlobalRegistry();
      const direct = createHandlers(registry, new DefaultActionExecutor(registry));
      seen.length = 0;
      const http = await direct.executeWithDiff!(request);
      const httpSeen = [...seen];
      seen.length = 0;
      const relayed = (await executeCommand('executeWithDiff', request, emptyBridge)) as {
        actionSuccess?: unknown;
      };

      expect({
        http: {
          actionSuccess: (http.data as { actionSuccess?: unknown } | undefined)?.actionSuccess,
          params: httpSeen,
        },
        relay: { actionSuccess: relayed.actionSuccess, params: [...seen] },
      }).toEqual({
        http: { actionSuccess: true, params: [{ n: 1 }] },
        relay: { actionSuccess: true, params: [{ n: 1 }] },
      });
    } finally {
      resetDefaultParamValidationMode();
    }
  });
});

describe('item 8 (434fe986): a non-object params beside a folded root key is refused', () => {
  const REFUSAL = (kind: string) =>
    `params must be an object when root fields are folded into it (found ${kind})`;

  it.each([
    ['array', ['a']],
    ['string', 'hi'],
    ['number', 3],
    ['boolean', true],
  ])('a %s params beside a root text is refused on both doors', async (kind, params) => {
    const field = textField();

    const outcomes = await onBothDoors(async (door) => {
      field.value = '';
      const result = await DOORS[door]('field', { action: 'type', text: 'hi', params });
      return {
        success: result.success,
        error: result.error,
        ...codesOf(result),
        value: field.value,
      };
    });

    const refused = {
      success: false,
      error: REFUSAL(kind),
      code: 'INVALID_PARAMS',
      errorCode: 'UB-VALIDATION-ERROR',
      value: '',
    };
    expect(outcomes).toEqual({ executor: refused, relay: refused });
  });

  it('an array params beside a root text is refused on both doors before anything is typed', async () => {
    const field = textField();

    const outcomes = await onBothDoors(async (door) => {
      field.value = '';
      const result = await DOORS[door]('field', { action: 'type', text: 'hi', params: ['a'] });
      return {
        success: result.success,
        error: result.error,
        ...codesOf(result),
        value: field.value,
      };
    });

    const refused = {
      success: false,
      error: REFUSAL('array'),
      code: 'INVALID_PARAMS',
      errorCode: 'UB-VALIDATION-ERROR',
      value: '',
    };
    expect(outcomes).toEqual({ executor: refused, relay: refused });
  });

  it('the server relay refuses it with HTTP 400 INVALID_PARAMS before relaying', async () => {
    const relay = freshRelay();
    const queued = vi.spyOn(relay, 'queueCommand');

    const server = await createRelayHandlers(relay).executeElementAction('field', {
      action: 'click',
      text: 'hi',
      params: ['a'],
    } as never); // type-boundary: a non-object `params` and a root `text` are the input under test

    expect({ success: server.success, code: server.code, error: server.error }).toEqual({
      success: false,
      code: 'INVALID_PARAMS',
      error: REFUSAL('array'),
    });
    expect(server.httpStatus).toBe(400);
    expect(queued).not.toHaveBeenCalled();
  });

  it('a null params is no params: a root text is typed on both doors', async () => {
    const field = textField();

    const typed = await onBothDoors(async (door) => {
      field.value = '';
      const result = await DOORS[door]('field', { action: 'type', text: 'hi', params: null });
      return { success: result.success, error: result.error, value: field.value };
    });

    const wrote = { success: true, value: 'hi' };
    expect(typed).toEqual({ executor: wrote, relay: wrote });
  });
});
