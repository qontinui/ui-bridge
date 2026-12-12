/**
 * An element action's flat request fields, read one way on both SDK doors:
 * plan `2026-12-08-ui-bridge-drag-reads-its-flat-request-fields-one-way-on-both-doors`,
 * Phase 1.
 *
 * A request carries an action's fields in `params`, the documented spelling,
 * or at the request root, the "flat format". The HTTP executor
 * (`DefaultActionExecutor.executeAction`) and the React relay
 * (`executeCommand('executeElementAction', …)`) both read the flat format, and
 * they used to read it differently:
 *   - a drag's root fields: the executor copied eight under `params`, so
 *     `params` won; the relay copied ten over it, so the root won;
 *   - `stepDelay` was read at the root by the relay only, `modifiers` by
 *     neither, and the relay alone dropped on a `targetId`;
 *   - the relay alone read a root `text` (`type`), and its `setValue` and
 *     native `select` read a root `value` first, or alone.
 *
 * One rule now holds on both doors (`./element-action-params.ts`): every root
 * key that is not a request field, a routing key or an addressing key is a
 * param, and a key already in `params` keeps its `params` value.
 *
 * Like `core/param-gate.doors.test.ts`, this file observes the doors and does
 * not import the reader, so on a tree without one it fails by its assertions
 * rather than by an import error.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, useState } from 'react';
import { act, render } from '@testing-library/react';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import { executeCommand, type BridgeAccess } from '../react/commandHandlers';
import { CommandRelay } from '../server/command-relay';
import { createRelayHandlers } from '../server/relay-handlers';
import { createActionExecutor, DefaultActionExecutor } from './action-executor';
import {
  resetDefaultParamValidationMode,
  setDefaultParamValidationMode,
} from '../core/param-schema';
import { performDragSequence } from './drag-sequence';
import { innerScrollFixture } from './scroll-test-fixture';

// The drag sequence runs as it always does; the spy records the options each
// door hands it. Both doors import this one module, so both are observed.
vi.mock('./drag-sequence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./drag-sequence')>();
  return { ...actual, performDragSequence: vi.fn(actual.performDragSequence) };
});

// jsdom has no DragEvent; the sequence builds the HTML5 events only where one exists.
if (typeof (globalThis as { DragEvent?: unknown }).DragEvent === 'undefined') {
  (globalThis as { DragEvent?: unknown }).DragEvent = class DragEvent extends MouseEvent {};
}

const HTML5 = ['dragstart', 'dragover', 'drop', 'dragend'];

/** A one-step drag with no waits, so a test spends no time in the sequence's sleeps. */
const QUICK = { steps: 1, holdDelay: 0, releaseDelay: 0 };

const DRAG_NEEDS_A_TARGET = 'Drag requires either target or targetPosition';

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
  // Spread into a fresh object: the executor's ActionResponse is a closed
  // interface, and a fresh object literal is what carries the index signature.
  executor: async (id, request) => ({
    // type-boundary: every request here carries flat root fields the request
    // type does not declare (the JSON shape a wire caller sends), which is the
    // runtime tolerance under test.
    ...(await new DefaultActionExecutor(getGlobalRegistry()).executeAction(id, request as never)),
  }),
  relay: async (id, request) =>
    (await executeCommand('executeElementAction', { id, request }, emptyBridge)) as Outcome,
};

/**
 * A failure's codes, as each door answers them: `failureDetails.errorCode`,
 * and the top-level `code` a door may add beside it.
 */
function codesOf(result: Outcome): { errorCode?: unknown; code?: unknown } {
  return {
    errorCode: (result.failureDetails as { errorCode?: unknown } | undefined)?.errorCode,
    code: result.code,
  };
}

/** Runs `observe` on the executor, then on the relay, and answers both, keyed by door. */
async function onBothDoors<T>(observe: (door: Door) => Promise<T>): Promise<Record<Door, T>> {
  return { executor: await observe('executor'), relay: await observe('relay') };
}

/** jsdom has no layout: stub `offsetParent` so the relay's render gate passes. */
function visible<T extends HTMLElement>(el: T): T {
  Object.defineProperty(el, 'offsetParent', { configurable: true, get: () => document.body });
  document.body.appendChild(el);
  return el;
}

// Every document listener a test adds is bound to this, so none leaks into the next test.
let listeners = new AbortController();

/** Records, in order, each of `types` dispatched anywhere in the document. */
function record(types: readonly string[]): string[] {
  const seen: string[] = [];
  for (const type of types) {
    document.addEventListener(type, () => seen.push(type), { signal: listeners.signal });
  }
  return seen;
}

/** Every relay `relayRunningTheDispatcher()` built, destroyed after each test. */
const relays: CommandRelay[] = [];

/** A relay whose tab answers every command by running the real dispatcher. */
function relayRunningTheDispatcher(): CommandRelay {
  const prefix = `__uiBridgeTest_${Math.random().toString(36).slice(2, 10)}`;
  const relay = new CommandRelay({ globalPrefix: prefix, proactiveSnapshot: false });
  relays.push(relay);
  relay.subscribeToCommands((cmd) => {
    void executeCommand(cmd.action, cmd.payload as Record<string, unknown>, emptyBridge).then(
      (result) => relay.resolveCommand(cmd.commandId, result, 'tab-a')
    );
  }, 'tab-a');
  return relay;
}

beforeEach(() => {
  vi.mocked(performDragSequence).mockClear();
  getGlobalRegistry().registerElement('drag-src', visible(document.createElement('div')), {
    type: 'generic',
  });
});

afterEach(() => {
  for (const relay of relays.splice(0)) relay.destroy();
  listeners.abort();
  listeners = new AbortController();
  resetGlobalRegistry();
  document.body.innerHTML = '';
});

describe('a drag reads its flat fields one way on both doors', () => {
  it('reads a field sent at the root and in params the same way on the executor and the relay', async () => {
    const seen = await onBothDoors(async (door) => {
      const events = record(['mousedown', ...HTML5]);
      const result = await DOORS[door]('drag-src', {
        action: 'drag',
        html5: false,
        params: { html5: true, targetPosition: { x: 40, y: 40 }, ...QUICK },
      });
      return { success: result.success, error: result.error, events: [...events] };
    });

    // `params` wins on both doors, so both add the HTML5 drag events.
    const ran = { success: true, events: ['mousedown', ...HTML5] };
    expect(seen).toEqual({ executor: ran, relay: ran });
  });

  it('a root field fills in a params key sent as undefined, on both doors', async () => {
    const reached = await onBothDoors(async (door) => {
      vi.mocked(performDragSequence).mockClear();
      const result = await DOORS[door]('drag-src', {
        action: 'drag',
        html5: false,
        params: { html5: undefined, targetPosition: { x: 5, y: 5 }, ...QUICK },
      });
      const html5 = vi
        .mocked(performDragSequence)
        .mock.calls.map(([, opts]) => (opts as Record<string, unknown> | undefined)?.html5);
      return { success: result.success, error: result.error, html5 };
    });

    // An undefined `params` key carries nothing, so the root `html5: false` is read.
    const ran = { success: true, html5: [false] };
    expect(reached).toEqual({ executor: ran, relay: ran });
  });

  it.each([
    ['stepDelay', 7],
    ['modifiers', { shift: true }],
  ])(
    'a drag with only a root %s reaches performDragSequence with it on both doors',
    async (field, value) => {
      const reached = await onBothDoors(async (door) => {
        vi.mocked(performDragSequence).mockClear();
        const result = await DOORS[door]('drag-src', {
          action: 'drag',
          [field]: value,
          params: { targetPosition: { x: 5, y: 5 }, ...QUICK },
        });
        const options = vi
          .mocked(performDragSequence)
          .mock.calls.map(([, opts]) => (opts as Record<string, unknown> | undefined)?.[field]);
        return { success: result.success, error: result.error, options };
      });

      const ran = { success: true, options: [value] };
      expect(reached).toEqual({ executor: ran, relay: ran });
    }
  );

  it.each([
    ['at the root', { targetId: 'drop-zone', params: { ...QUICK } }],
    ['in params', { params: { targetId: 'drop-zone', ...QUICK } }],
  ])(
    'a drag that names its target only as targetId %s fails on both doors',
    async (_where, spelling) => {
      // The element exists, so only a reader that still knows `targetId` could drop on it.
      getGlobalRegistry().registerElement('drop-zone', visible(document.createElement('div')), {
        type: 'generic',
      });

      const outcomes = await onBothDoors(async (door) => {
        const result = await DOORS[door]('drag-src', { action: 'drag', ...spelling });
        return { success: result.success, error: result.error };
      });

      const refused = { success: false, error: expect.stringContaining(DRAG_NEEDS_A_TARGET) };
      expect(outcomes).toEqual({ executor: refused, relay: refused });
    }
  );
});

// One door at a time, each reached through an entry point that predates the
// shared reader, with none of the comparison helpers above: a regression on
// either door fails a test that names that door alone.
describe('each door alone, through an entry point that predates the shared reader', () => {
  it('createActionExecutor runs a drag with the stepDelay sent at the request root', async () => {
    // `stepDelay` is not a declared root field of the request type; a JSON
    // caller sends it there anyway, and `as never` does the same here.
    // type-boundary: an undeclared root `stepDelay` is the runtime-tolerance input under test.
    const result = await createActionExecutor(getGlobalRegistry()).executeAction('drag-src', {
      action: 'drag',
      stepDelay: 7,
      params: { targetPosition: { x: 5, y: 5 }, ...QUICK },
    } as never);

    expect(result.success, String(result.error)).toBe(true);
    expect(vi.mocked(performDragSequence)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(performDragSequence).mock.calls[0]?.[1]).toMatchObject({ stepDelay: 7 });
  });

  it('executeCommand runs a drag with the html5 sent in params over a different root html5', async () => {
    const result = (await executeCommand(
      'executeElementAction',
      {
        id: 'drag-src',
        request: {
          action: 'drag',
          html5: true,
          params: { html5: false, targetPosition: { x: 40, y: 40 }, ...QUICK },
        },
      },
      emptyBridge
    )) as { success?: boolean; error?: string };

    expect(result.success, String(result.error)).toBe(true);
    expect(vi.mocked(performDragSequence)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(performDragSequence).mock.calls[0]?.[1]).toMatchObject({ html5: false });
  });
});

describe('the value and text verbs read params first on both doors', () => {
  it('a setValue with a root value and a different params.value sets the params value on both doors', async () => {
    const field = visible(document.createElement('input'));
    getGlobalRegistry().registerElement('field', field, { type: 'input' });

    const set = await onBothDoors(async (door) => {
      field.value = '';
      const result = await DOORS[door]('field', {
        action: 'setValue',
        value: 'a',
        params: { value: 'b' },
      });
      return { success: result.success, error: result.error, value: field.value };
    });

    const wroteB = { success: true, value: 'b' };
    expect(set).toEqual({ executor: wroteB, relay: wroteB });
  });

  it('a native <select> given only params.value is set to it over the relay', async () => {
    const select = visible(document.createElement('select'));
    for (const value of ['one', 'two']) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = value;
      select.appendChild(option);
    }
    getGlobalRegistry().registerElement('pick', select, { type: 'select' });

    const picked = await onBothDoors(async (door) => {
      select.value = 'one';
      const result = await DOORS[door]('pick', { action: 'select', params: { value: 'two' } });
      return { success: result.success, error: result.error, value: select.value };
    });

    // The executor's `performSelect` always read `params.value`; the relay now does too.
    const pickedTwo = { success: true, value: 'two' };
    expect(picked).toEqual({ executor: pickedTwo, relay: pickedTwo });
  });

  it("a type with only a root text types it on both doors, and the server relay's pre-check passes it on", async () => {
    const field = visible(document.createElement('input'));
    getGlobalRegistry().registerElement('field', field, { type: 'input' });

    const typed = await onBothDoors(async (door) => {
      field.value = '';
      const result = await DOORS[door]('field', { action: 'type', text: 'hi' });
      return { success: result.success, error: result.error, value: field.value };
    });
    const wroteHi = { success: true, value: 'hi' };
    expect(typed).toEqual({ executor: wroteHi, relay: wroteHi });

    // The server relay checks `type` for a `text` param before it relays the
    // request. A root `text` is a param, so the check lets it through.
    field.value = '';
    const handlers = createRelayHandlers(relayRunningTheDispatcher());
    const relayed = await handlers.executeElementAction('field', {
      action: 'type',
      text: 'hi',
    } as never); // type-boundary: a root `text` the request type does not declare is the input under test
    expect({
      success: relayed.success,
      code: relayed.code,
      error: relayed.error,
      value: field.value,
    }).toEqual({ success: true, value: 'hi' });
  });
});

// The settle keys (`settleTimeout`, `skipSettle`) are read by the dispatcher
// before a command runs, never by an action, so the fold leaves them out on
// both doors: a custom action with a strict `paramSchema` would otherwise be
// refused for a key it never declared.
describe('the settle keys are never params', () => {
  it('settleTimeout and skipSettle at the request root reach no action params on either door', async () => {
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

      const ran = await onBothDoors(async (door) => {
        seen.length = 0;
        const result = await DOORS[door]('gated', {
          action: 'go',
          settleTimeout: 50,
          skipSettle: true,
          params: { n: 1 },
        });
        return { success: result.success, error: result.error, params: [...seen] };
      });

      const went = { success: true, params: [{ n: 1 }] };
      expect(ran).toEqual({ executor: went, relay: went });
    } finally {
      resetDefaultParamValidationMode();
    }
  });
});

// Neither door writes to the request it was handed: the fold answers a new
// object, and no arm writes to `params`. Each request is deep-frozen, so a
// write throws, and compared with a copy taken before it ran.
describe('the caller request is left as it was sent', () => {
  function deepFreeze<T>(value: T): T {
    if (value !== null && typeof value === 'object') {
      for (const inner of Object.values(value)) deepFreeze(inner);
      Object.freeze(value);
    }
    return value;
  }

  it.each([
    [
      'drag',
      'drag-src',
      {
        action: 'drag',
        html5: false,
        stepDelay: 0,
        params: { targetPosition: { x: 5, y: 5 }, ...QUICK },
      },
    ],
    ['type', 'field', { action: 'type', text: 'hi', params: { clear: true } }],
    ['sendKeys', 'field', { action: 'sendKeys', params: { keys: ['a', { key: 'Backspace' }] } }],
    ['select', 'pick', { action: 'select', params: { value: ['1', 3], additive: false } }],
  ])(
    'a %s request is neither written to nor replaced on either door',
    async (_verb, id, request) => {
      getGlobalRegistry().registerElement('field', visible(document.createElement('input')), {
        type: 'input',
      });
      const select = visible(document.createElement('select'));
      select.multiple = true;
      for (const n of ['1', '2', '3']) {
        const option = document.createElement('option');
        option.value = n;
        option.textContent = n;
        select.appendChild(option);
      }
      getGlobalRegistry().registerElement('pick', select, { type: 'select' });

      const sent = structuredClone(request);
      const ran = await onBothDoors(async (door) => {
        const frozen = deepFreeze(structuredClone(request));
        const result = await DOORS[door](id, frozen as Record<string, unknown>);
        return { success: result.success, error: result.error, request: frozen };
      });

      const untouched = { success: true, request: sent };
      expect(ran).toEqual({ executor: untouched, relay: untouched });
    }
  );
});

describe('the fold itself', () => {
  /** Registers `pane` with a custom `write` action whose handler records its params. */
  function paneRecordingParams(): unknown[] {
    const received: unknown[] = [];
    getGlobalRegistry().registerElement('pane', visible(document.createElement('div')), {
      type: 'custom',
      customActions: {
        write: {
          id: 'write',
          handler: (params) => {
            received.push(params);
            return { ok: true };
          },
        },
      },
    });
    return received;
  }

  it('leaves request fields, routing keys and addressing keys out of params, and folds every other root key in, on both doors', async () => {
    const received = paneRecordingParams();

    const seen = await onBothDoors(async (door) => {
      received.length = 0;
      const result = await DOORS[door]('pane', {
        action: 'write',
        params: { data: 'x' },
        // A param sent at the root.
        note: 'flat',
        // Request fields: each is read by its own name, never as a param. The
        // wait asks for nothing, so it is met at once, and the snapshot id is
        // one no SDK minted, so the freshness check reads it as indeterminate
        // and the action still runs.
        waitOptions: { visible: false, enabled: false, timeout: 500 },
        fromSnapshotId: 'cited-elsewhere',
        // A routing key and an addressing key.
        targetTabId: 'tab-a',
        elementId: 'pane',
      });
      return { success: result.success, error: result.error, params: received[0] };
    });

    const folded = { success: true, params: { data: 'x', note: 'flat' } };
    expect(seen).toEqual({ executor: folded, relay: folded });
  });

  it('folds a root "__proto__" key as an own param, never as the params\' prototype, on both doors', async () => {
    const received = paneRecordingParams();
    // JSON.parse defines "__proto__" as an OWN key, as a CLI reading NDJSON does.
    const request = (): Record<string, unknown> =>
      JSON.parse('{"action":"write","__proto__":{"data":"injected"}}') as Record<string, unknown>;

    const seen = await onBothDoors(async (door) => {
      received.length = 0;
      const result = await DOORS[door]('pane', request());
      const params = received[0] as Record<string, unknown> | undefined;
      return {
        success: result.success,
        error: result.error,
        isObject: typeof params === 'object' && params !== null,
        prototypeIsObject:
          typeof params === 'object' && params !== null
            ? Object.getPrototypeOf(params) === Object.prototype
            : undefined,
        data: params?.data,
        ownProto:
          typeof params === 'object' && params !== null
            ? Object.getOwnPropertyDescriptor(params, '__proto__')?.value
            : undefined,
      };
    });

    const safe = {
      success: true,
      isObject: true,
      prototypeIsObject: true,
      ownProto: { data: 'injected' },
    };
    expect(seen).toEqual({ executor: safe, relay: safe });
  });

  // The fold's edges, pinned as they stand (and as the runner's control route
  // reads them): a `params` that is not an object is dropped once a root key
  // is folded, the routing and addressing keys never become params, and a key
  // that only names an Object.prototype member is an ordinary param.
  it.each([
    ['a null params beside a root key', { params: null, note: 'flat' }, { note: 'flat' }],
    ['an array params beside a root key', { params: ['a'], note: 'flat' }, { note: 'flat' }],
    ['a string params beside a root key', { params: 'x', note: 'flat' }, { note: 'flat' }],
    ['a root tabId', { params: { data: 'x' }, tabId: 'tab-a' }, { data: 'x' }],
    ['a root __callerUserId', { params: { data: 'x' }, __callerUserId: 'u-1' }, { data: 'x' }],
    ['a root id', { params: { data: 'x' }, id: 'pane' }, { data: 'x' }],
    [
      'a root constructor',
      { params: { data: 'x' }, constructor: 'c' },
      { data: 'x', constructor: 'c' },
    ],
    ['a root toString', { params: { data: 'x' }, toString: 't' }, { data: 'x', toString: 't' }],
  ])('%s reaches a custom action the same way on both doors', async (_shape, fields, params) => {
    const received = paneRecordingParams();

    const seen = await onBothDoors(async (door) => {
      received.length = 0;
      const result = await DOORS[door]('pane', { action: 'write', ...fields });
      return { success: result.success, error: result.error, params: received[0] };
    });

    const ran = { success: true, params };
    expect(seen).toEqual({ executor: ran, relay: ran });
  });
});

// Follow-up 09fc659c-819d-4fef-9c8e-6c55138bd5f8: the relay answered success
// while writing nothing where the executor refused or wrote. Its native
// `select` given only `params.value` is the third shape, covered above.
describe("the relay's type and sendKeys write what the executor writes", () => {
  const TYPE_NEEDS_TEXT = "Type action requires a 'text' string parameter";

  it.each([
    ['no text', {}],
    ['a text that is not a string', { text: 42 }],
    ['a value instead of a text', { value: 'x' }],
  ])(
    'a type with %s is refused on both doors, with one message, and writes nothing',
    async (_shape, params) => {
      const field = visible(document.createElement('input'));
      getGlobalRegistry().registerElement('field', field, { type: 'input' });

      const typed = await onBothDoors(async (door) => {
        field.value = 'kept';
        const result = await DOORS[door]('field', { action: 'type', params });
        return {
          success: result.success,
          error: result.error,
          ...codesOf(result),
          value: field.value,
        };
      });

      const refused = {
        success: false,
        errorCode: 'UB-ACTION-FAILED',
        error: expect.stringContaining(TYPE_NEEDS_TEXT),
        value: 'kept',
      };
      expect(typed).toEqual({ executor: refused, relay: refused });
      expect(typed.relay.error).toBe(typed.executor.error);
    }
  );

  it('a type sent a value instead of a text names the mix-up on both doors', async () => {
    const field = visible(document.createElement('input'));
    getGlobalRegistry().registerElement('field', field, { type: 'input' });

    const typed = await onBothDoors(async (door) => {
      const result = await DOORS[door]('field', { action: 'type', params: { value: 'x' } });
      return result.error;
    });

    const hint = expect.stringContaining('Got `value`');
    expect(typed).toEqual({ executor: hint, relay: hint });
  });

  it.each([
    ['as key names', ['x', 'Delete', 'Backspace']],
    ['as descriptors', [{ key: 'x' }, { key: 'Delete' }, { key: 'Backspace' }]],
  ])(
    'a sendKeys on a text field edits its value, and reports each edit, the same way on both doors (keys %s)',
    async (_spelling, keys) => {
      const field = visible(document.createElement('input'));
      getGlobalRegistry().registerElement('field', field, { type: 'input' });

      const sent = await onBothDoors(async (door) => {
        field.value = 'abc';
        field.setSelectionRange(1, 1);
        // Bound to this door's run only: the next door edits the same field.
        const run = new AbortController();
        const edits: string[] = [];
        field.addEventListener('input', (e) => edits.push((e as InputEvent).inputType), {
          signal: run.signal,
        });
        const result = await DOORS[door]('field', { action: 'sendKeys', params: { keys } });
        run.abort();
        return { success: result.success, error: result.error, value: field.value, edits };
      });

      // 'abc', caret after 'a': 'x' is inserted there ('axbc'), Delete removes
      // the 'b' after the caret ('axc'), Backspace the 'x' before it ('ac').
      const edited = {
        success: true,
        value: 'ac',
        edits: ['insertText', 'deleteContentForward', 'deleteContentBackward'],
      };
      expect(sent).toEqual({ executor: edited, relay: edited });
    }
  );
});

// A key's edit reaches a React-controlled input's `onChange`, on both doors.
// React tracks an input's last value on the node (`_valueTracker`) and skips
// `onChange` when the tracked value equals the new one; an edit written
// through the instance `value` setter updates the tracker too, so the `input`
// event changed nothing React could see, and React put its own value back.
describe("a sendKeys edit reaches a React-controlled input's onChange on both doors", () => {
  it('a sendKeys on a React-controlled input calls onChange for each key and keeps the value on both doors', async () => {
    const changes: string[] = [];
    function Controlled() {
      const [value, setValue] = useState('');
      return createElement('input', {
        'data-testid': 'controlled',
        value,
        onChange: (e: { target: { value: string } }) => {
          changes.push(e.target.value);
          setValue(e.target.value);
        },
      });
    }
    const { getByTestId, unmount } = render(createElement(Controlled));
    try {
      const input = getByTestId('controlled') as HTMLInputElement;
      // Rendered in place (`visible` would move it out of React's container).
      Object.defineProperty(input, 'offsetParent', {
        configurable: true,
        get: () => document.body,
      });
      getGlobalRegistry().registerElement('controlled', input, { type: 'input' });

      const sent = await onBothDoors(async (door) => {
        changes.length = 0;
        let result: Outcome = {};
        await act(async () => {
          result = await DOORS[door]('controlled', {
            action: 'sendKeys',
            params: { keys: ['a', 'b'] },
          });
        });
        const out = {
          success: result.success,
          error: result.error,
          changes: [...changes],
          value: input.value,
        };
        // Back to empty for the next door, through React.
        await act(async () => {
          await DOORS[door]('controlled', {
            action: 'sendKeys',
            params: { keys: ['Backspace', 'Backspace'] },
          });
        });
        return out;
      });

      const edited = { success: true, changes: ['a', 'ab'], value: 'ab' };
      expect(sent).toEqual({ executor: edited, relay: edited });
    } finally {
      // Unmounted before the shared afterEach empties the body.
      unmount();
    }
  });
});

// The relay refuses what the executor refuses: a request it cannot carry out
// is answered with the executor's own message, never a success that wrote
// nothing, and `type` clears only on `clear === true`, as the executor does.
describe('the relay refuses what the executor refuses', () => {
  /** Runs `request` against `id` on both doors, `reset()` before each and `read()` after. */
  async function outcomeOnBothDoors(
    id: string,
    request: Record<string, unknown>,
    reset: () => void,
    read: () => string
  ) {
    return onBothDoors(async (door) => {
      reset();
      const result = await DOORS[door](id, request);
      return { success: result.success, error: result.error, ...codesOf(result), value: read() };
    });
  }

  it.each([
    ['no value', {}],
    ['a null value', { value: null }],
  ])(
    'a native <select> sent %s is refused on both doors, with one message, and keeps its selection',
    async (_shape, params) => {
      const select = visible(document.createElement('select'));
      for (const value of ['one', 'two']) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = value;
        select.appendChild(option);
      }
      getGlobalRegistry().registerElement('pick', select, { type: 'select' });

      const picked = await outcomeOnBothDoors(
        'pick',
        { action: 'select', params },
        () => {
          select.value = 'two';
        },
        () => select.value
      );

      const refused = {
        success: false,
        errorCode: 'UB-ACTION-FAILED',
        error: expect.stringContaining("select action requires a 'value' parameter"),
        value: 'two',
      };
      expect(picked).toEqual({ executor: refused, relay: refused });
      expect(picked.relay.error).toBe(picked.executor.error);
    }
  );

  it('a combobox sent no value is refused on both doors with the same message', async () => {
    const trigger = visible(document.createElement('button'));
    trigger.setAttribute('role', 'combobox');
    getGlobalRegistry().registerElement('combo', trigger, { type: 'select' });

    const picked = await onBothDoors(async (door) => {
      const result = await DOORS[door]('combo', { action: 'select', params: {} });
      return { success: result.success, error: result.error, ...codesOf(result) };
    });

    const refused = {
      success: false,
      errorCode: 'UB-ACTION-FAILED',
      error: expect.stringContaining("select action requires a 'value' parameter"),
    };
    expect(picked).toEqual({ executor: refused, relay: refused });
  });

  it.each([
    ['no value', {}],
    ['a text instead of a value', { text: 'x' }],
    ['a null value', { value: null }],
  ])(
    'a setValue sent %s is refused on both doors, with one message, and writes nothing',
    async (_shape, params) => {
      const field = visible(document.createElement('input'));
      getGlobalRegistry().registerElement('field', field, { type: 'input' });

      const set = await outcomeOnBothDoors(
        'field',
        { action: 'setValue', params },
        () => {
          field.value = 'kept';
        },
        () => field.value
      );

      const refused = {
        success: false,
        errorCode: 'UB-ACTION-FAILED',
        error: expect.stringContaining('setValue requires a "value" parameter'),
        value: 'kept',
      };
      expect(set).toEqual({ executor: refused, relay: refused });
      expect(set.relay.error).toBe(set.executor.error);
    }
  );

  it('a setValue of 0 writes "0" on both doors, as a value it carries', async () => {
    const field = visible(document.createElement('input'));
    getGlobalRegistry().registerElement('field', field, { type: 'input' });

    const set = await outcomeOnBothDoors(
      'field',
      { action: 'setValue', params: { value: 0 } },
      () => {
        field.value = 'kept';
      },
      () => field.value
    );

    const written = { success: true, value: '0' };
    expect(set).toEqual({ executor: written, relay: written });
  });

  // A `keys` array is the one spelling of sendKeys on both doors. A string
  // `keys` used to be typed character by character over the relay, while the
  // same name in an array is one key ("Enter" typed E-n-t-e-r there, and
  // pressed Enter here), and a `text` belongs to `type`.
  const SEND_KEYS_NEEDS_AN_ARRAY =
    /^sendKeys action requires a non-empty 'keys' array\b[\s\S]*\{ keys: \['h', 'i'\] \}[\s\S]*the 'type' action/;

  it.each([
    ['no keys and no text', {}],
    ['an empty keys array', { keys: [] }],
    ['a string keys', { keys: 'hi' }],
    ['an empty string keys and an empty text', { keys: '', text: '' }],
    ['a keys that is neither an array nor a string', { keys: 42 }],
    ['a text and no keys', { text: 'hi' }],
    ['a keys that is neither an array nor a string, with a text', { keys: 42, text: 'hi' }],
    ['a text beside a keys array', { keys: ['a'], text: 'hi' }],
  ])(
    'a sendKeys with %s is refused on both doors, before any key is sent, with one message',
    async (_shape, params) => {
      const field = visible(document.createElement('input'));
      getGlobalRegistry().registerElement('field', field, { type: 'input' });
      const sent = record(['keydown']);

      const keyed = await outcomeOnBothDoors(
        'field',
        { action: 'sendKeys', params },
        () => {
          field.value = 'kept';
        },
        () => field.value
      );

      const refused = {
        success: false,
        errorCode: 'UB-ACTION-FAILED',
        error: expect.stringMatching(SEND_KEYS_NEEDS_AN_ARRAY),
        value: 'kept',
      };
      expect(keyed).toEqual({ executor: refused, relay: refused });
      expect(keyed.relay.error).toBe(keyed.executor.error);
      expect(sent).toEqual([]);
    }
  );

  it.each([
    ['the string "true"', 'true'],
    ['1', 1],
  ])(
    'a type whose clear is %s, which is not true, appends on both doors',
    async (_shape, clear) => {
      const field = visible(document.createElement('input'));
      getGlobalRegistry().registerElement('field', field, { type: 'input' });

      const typed = await outcomeOnBothDoors(
        'field',
        { action: 'type', params: { text: 'c', clear } },
        () => {
          field.value = 'ab';
        },
        () => field.value
      );

      const appended = { success: true, value: 'abc' };
      expect(typed).toEqual({ executor: appended, relay: appended });
    }
  );
});

// A native <select> runs ONE arm on both doors: `value` (an array of them on a
// <select multiple>) matched against each option's value, or its text with
// `byLabel`; `additive` keeps what is already selected; the events are the
// executor's; and a value no option matches is refused before anything changes.
describe('a native <select> reads value, byLabel and additive one way on both doors', () => {
  const OPTIONS = [
    ['one', 'First'],
    ['two', 'Second'],
    ['three', 'Third'],
  ] as const;

  /** A visible native select of OPTIONS, registered as 'pick'. */
  function nativeSelect(multiple: boolean): HTMLSelectElement {
    const select = visible(document.createElement('select'));
    select.multiple = multiple;
    for (const [value, label] of OPTIONS) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      select.appendChild(option);
    }
    getGlobalRegistry().registerElement('pick', select, { type: 'select' });
    return select;
  }

  /** Runs a select with `params` on both doors, each from the selection `start`. */
  async function pickOnBothDoors(
    select: HTMLSelectElement,
    params: Record<string, unknown>,
    start: readonly string[]
  ) {
    const events: string[] = [];
    for (const type of ['input', 'change']) {
      select.addEventListener(type, () => events.push(type), { signal: listeners.signal });
    }
    return onBothDoors(async (door) => {
      for (const option of Array.from(select.options)) {
        option.selected = start.includes(option.value);
      }
      events.length = 0;
      const result = await DOORS[door]('pick', { action: 'select', params });
      return {
        success: result.success,
        error: result.error,
        ...codesOf(result),
        selected: Array.from(select.selectedOptions, (option) => option.value),
        events: [...events],
      };
    });
  }

  it.each([
    [
      'byLabel matches the option text',
      false,
      { value: 'Second', byLabel: true },
      ['one'],
      ['two'],
    ],
    [
      'an array value selects every option it names on a <select multiple>',
      true,
      { value: ['one', 'three'] },
      ['two'],
      ['one', 'three'],
    ],
    [
      'additive keeps the options already selected',
      true,
      { value: 'three', additive: true },
      ['one'],
      ['one', 'three'],
    ],
    [
      'a value selects its option, firing input and then change',
      false,
      { value: 'two' },
      ['one'],
      ['two'],
    ],
  ])('%s on both doors', async (_rule, multiple, params, start, selected) => {
    const select = nativeSelect(multiple);

    const picked = await pickOnBothDoors(select, params, start);

    const chosen = { success: true, selected, events: ['input', 'change'] };
    expect(picked).toEqual({ executor: chosen, relay: chosen });
  });

  it("a select calls the element's React onChange in place of the native events on both doors", async () => {
    const select = nativeSelect(false);
    const onChange = vi.fn();
    Object.assign(select, { __reactProps$doors: { onChange } });
    const events = record(['input', 'change']);

    const picked = await onBothDoors(async (door) => {
      select.value = 'one';
      onChange.mockClear();
      events.length = 0;
      const result = await DOORS[door]('pick', { action: 'select', params: { value: 'two' } });
      return {
        success: result.success,
        selected: select.value,
        onChange: onChange.mock.calls.map(([event]) => ({
          type: (event as Event).type,
          target: (event as Event).target === select,
        })),
        events: [...events],
      };
    });

    const called = {
      success: true,
      selected: 'two',
      onChange: [{ type: 'change', target: true }],
      events: [],
    };
    expect(picked).toEqual({ executor: called, relay: called });
  });

  it.each([
    ['a value no option has', false, { value: 'four' }, 'value is "four"'],
    [
      'an array, one of whose values no option has',
      true,
      { value: ['one', 'four'] },
      'value is "four"',
    ],
    [
      'a label, byLabel, that no option has',
      false,
      { value: 'Fourth', byLabel: true },
      'label is "Fourth"',
    ],
  ])(
    'a select sent %s is refused on both doors and changes nothing',
    async (_shape, multiple, params, named) => {
      const select = nativeSelect(multiple);

      const picked = await pickOnBothDoors(select, params, ['two']);

      const refused = {
        success: false,
        errorCode: 'UB-ACTION-FAILED',
        error: expect.stringContaining(`select action found no option whose ${named}`),
        selected: ['two'],
        events: [],
      };
      expect(picked).toEqual({ executor: refused, relay: refused });
      expect(picked.relay.error).toBe(picked.executor.error);
    }
  );

  it.each([
    ['NaN', Number.NaN, 'NaN'],
    ['Infinity', Number.POSITIVE_INFINITY, 'Infinity'],
    ['-Infinity', Number.NEGATIVE_INFINITY, '-Infinity'],
  ])(
    'a select sent the number %s names it as sent in the refusal, on both doors',
    async (_shape, value, named) => {
      const select = nativeSelect(false);

      const picked = await pickOnBothDoors(select, { value }, ['two']);

      const refused = {
        success: false,
        errorCode: 'UB-ACTION-FAILED',
        error: `select action found no option whose value is ${named}, so the selection was left as it was. To match an option's visible text instead, send byLabel: true.`,
        selected: ['two'],
        events: [],
      };
      expect(picked).toEqual({ executor: refused, relay: refused });
    }
  );

  it('a select refusal echoes at most the first 64 characters of a value it was sent', async () => {
    const select = nativeSelect(false);
    const long = 'x'.repeat(64) + 'SECRET-TAIL';

    const picked = await pickOnBothDoors(select, { value: long }, ['two']);

    const refused = {
      success: false,
      errorCode: 'UB-ACTION-FAILED',
      error: `select action found no option whose value is "${'x'.repeat(64)}…", so the selection was left as it was. To match an option's visible text instead, send byLabel: true.`,
      selected: ['two'],
      events: [],
    };
    expect(picked).toEqual({ executor: refused, relay: refused });
    expect(JSON.stringify(picked)).not.toContain('SECRET-TAIL');
  });

  it.each([
    ['two values that both match an option', { value: ['one', 'three'] }],
    ['two values that match no option', { value: ['four', 'five'] }],
    ['two values with additive', { value: ['one', 'three'], additive: true }],
  ])(
    'a select sent %s is refused on a single select on both doors and changes nothing',
    async (_shape, params) => {
      const select = nativeSelect(false);

      const picked = await pickOnBothDoors(select, params, ['two']);

      const refused = {
        success: false,
        errorCode: 'UB-ACTION-FAILED',
        error:
          'select action was sent 2 values for a <select> that selects one, so the selection was left as it was. Send one value, or select on a <select multiple>.',
        selected: ['two'],
        events: [],
      };
      expect(picked).toEqual({ executor: refused, relay: refused });
    }
  );

  /** A visible native select whose option values are '1', '2', '3' and labels '10', '20', '30'. */
  function numberedSelect(multiple: boolean): HTMLSelectElement {
    const select = visible(document.createElement('select'));
    select.multiple = multiple;
    for (const n of [1, 2, 3]) {
      const option = document.createElement('option');
      option.value = String(n);
      option.textContent = String(n * 10);
      select.appendChild(option);
    }
    getGlobalRegistry().registerElement('pick', select, { type: 'select' });
    return select;
  }

  it.each([
    ['a number value', false, { value: 2 }, ['2']],
    ['an array of numbers', true, { value: [1, 3] }, ['1', '3']],
    ['a number label, with byLabel', false, { value: 20, byLabel: true }, ['2']],
  ])(
    'a select sent %s matches the option of that string on both doors',
    async (_shape, multiple, params, selected) => {
      const select = numberedSelect(multiple);

      const picked = await pickOnBothDoors(select, params, []);

      const done = { success: true, selected, events: ['input', 'change'] };
      expect(picked).toEqual({ executor: done, relay: done });
    }
  );

  it.each([
    ['a boolean value', false, { value: true }],
    ['an object value', false, { value: { n: 1 } }],
    ['an array holding a boolean', true, { value: ['1', false] }],
  ])(
    'a select sent %s is refused on both doors, as neither a string nor a number',
    async (_shape, multiple, params) => {
      const select = numberedSelect(multiple);

      const picked = await pickOnBothDoors(select, params, ['2']);

      const refused = {
        success: false,
        errorCode: 'UB-ACTION-FAILED',
        error: expect.stringContaining('must be a string or a number'),
        selected: ['2'],
        events: [],
      };
      expect(picked).toEqual({ executor: refused, relay: refused });
      expect(picked.relay.error).toBe(picked.executor.error);
    }
  );

  it.each([
    ['a single', false],
    ['a multiple', true],
  ])(
    'a select sent an empty array of values is refused on %s select on both doors and changes nothing',
    async (_kind, multiple) => {
      const select = numberedSelect(multiple);

      const picked = await pickOnBothDoors(select, { value: [] }, ['2']);

      const refused = {
        success: false,
        errorCode: 'UB-ACTION-FAILED',
        error: expect.stringContaining('select action was sent an empty array of values'),
        selected: ['2'],
        events: [],
      };
      expect(picked).toEqual({ executor: refused, relay: refused });
      expect(picked.relay.error).toBe(picked.executor.error);
    }
  );

  it("the executor's final value assignment keeps every option a <select multiple> selected", async () => {
    // Assigning `value` deselects every other option (HTML spec), which undid
    // an array or `additive` selection, leaving only the last option matched.
    const select = nativeSelect(true);

    const result = await DOORS.executor('pick', {
      action: 'select',
      params: { value: ['one', 'three'] },
    });

    expect({
      success: result.success,
      selected: Array.from(select.selectedOptions, (option) => option.value),
    }).toEqual({ success: true, selected: ['one', 'three'] });
  });
});

// `scroll` reads its params in the executor's order (`performScroll`):
// `toElement` first, then `position`, then `deltaX` / `deltaY`, then
// `direction` and `amount` (100 when unset or 0). The relay read only the last
// two pairs, and scrolled 300 for an unset `amount`.
describe('scroll reads toElement, position and amount one way on both doors', () => {
  /** An inner scroll container registered as 'box', holding a child 'row' 600px down. */
  function scrollBox(native: 'scrolls' | 'noop') {
    const fx = innerScrollFixture({ childOffset: 600, native });
    fx.child.id = 'row';
    const box = fx.container;
    box.scrollBy = ((o: ScrollToOptions) => {
      box.scrollTop += o.top ?? 0;
    }) as typeof box.scrollBy;
    box.scrollTo = ((o: ScrollToOptions) => {
      if (o.top !== undefined) box.scrollTop = o.top;
    }) as typeof box.scrollTo;
    getGlobalRegistry().registerElement('box', box, { type: 'generic' });
    return fx;
  }

  it.each([
    ['an unset amount scrolls 100px', { direction: 'down' }, 100],
    ['a position scrolls to that offset', { position: { x: 0, y: 250 } }, 250],
    [
      'a position wins over direction and amount',
      { position: { x: 0, y: 250 }, direction: 'down', amount: 50 },
      250,
    ],
    ['a toElement scrolls the element it names into view', { toElement: '#row' }, 520],
  ])('scroll: %s on both doors', async (_rule, params, scrollTop) => {
    const { container: box } = scrollBox('scrolls');

    const scrolled = await onBothDoors(async (door) => {
      box.scrollTop = 0;
      const result = await DOORS[door]('box', { action: 'scroll', params });
      return { success: result.success, error: result.error, scrollTop: box.scrollTop };
    });

    const moved = { success: true, scrollTop };
    expect(scrolled).toEqual({ executor: moved, relay: moved });
  });

  it('scroll: a smooth toElement reports the scroll position after the scroll settles, on both doors', async () => {
    const fx = scrollBox('noop');
    const box = fx.container;
    // A smooth scroll that lands in two steps, the second after a pause.
    Object.defineProperty(fx.child, 'scrollIntoView', {
      configurable: true,
      value: () => {
        setTimeout(() => (box.scrollTop = 260), 60);
        setTimeout(() => (box.scrollTop = 520), 140);
      },
    });

    const scrolled = await onBothDoors(async (door) => {
      box.scrollTop = 0;
      const result = await DOORS[door]('box', {
        action: 'scroll',
        params: { toElement: '#row', smooth: true },
      });
      const info = (result.scrollInfo ??
        (result.result as { scrollInfo?: unknown } | undefined)?.scrollInfo) as
        | { after?: { scrollTop: number } }
        | undefined;
      // Let any step still pending land before the next door runs.
      await new Promise((r) => setTimeout(r, 200));
      return { success: result.success, error: result.error, after: info?.after?.scrollTop };
    });

    const settled = { success: true, after: 520 };
    expect(scrolled).toEqual({ executor: settled, relay: settled });
  });

  it('scroll: a toElement that matches nothing is refused on both doors with one message', async () => {
    const { container: box } = scrollBox('scrolls');

    const scrolled = await onBothDoors(async (door) => {
      box.scrollTop = 0;
      const result = await DOORS[door]('box', {
        action: 'scroll',
        params: { toElement: '#nowhere', direction: 'down' },
      });
      return {
        success: result.success,
        error: result.error,
        ...codesOf(result),
        scrollTop: box.scrollTop,
      };
    });

    const refused = {
      success: false,
      errorCode: 'UB-ACTION-FAILED',
      error: 'scroll toElement: no element matches "#nowhere"',
      scrollTop: 0,
    };
    expect(scrolled).toEqual({ executor: refused, relay: refused });
  });

  it.each(['#', 'div[', '::nope'])(
    'scroll: a toElement %j that is not a valid CSS selector is refused on both doors with one message',
    async (selector) => {
      const { container: box } = scrollBox('scrolls');

      const scrolled = await onBothDoors(async (door) => {
        box.scrollTop = 0;
        const result = await DOORS[door]('box', {
          action: 'scroll',
          params: { toElement: selector, direction: 'down' },
        });
        return {
          success: result.success,
          error: result.error,
          ...codesOf(result),
          scrollTop: box.scrollTop,
        };
      });

      const refused = {
        success: false,
        errorCode: 'UB-ACTION-FAILED',
        error: `scroll toElement: "${selector}" is not a valid CSS selector`,
        scrollTop: 0,
      };
      expect(scrolled).toEqual({ executor: refused, relay: refused });
    }
  );
});

// `scrollIntoView` reads `smooth` as the executor reads it: truthy is smooth,
// anything else (unset included) is instant. The relay read `smooth !== false`,
// so an unset `smooth` scrolled smoothly there and instantly over the executor.
describe('scrollIntoView reads smooth one way on both doors', () => {
  it.each([
    ['unset', {}, 'auto'],
    ['0', { smooth: 0 }, 'auto'],
    ['true', { smooth: true }, 'smooth'],
    ['a truthy non-boolean', { smooth: 1 }, 'smooth'],
  ])(
    'scrollIntoView with smooth %s scrolls with the same behavior on both doors',
    async (_shape, params, behavior) => {
      const fx = innerScrollFixture({ childOffset: 600, native: 'scrolls' });
      getGlobalRegistry().registerElement('row', fx.child, { type: 'generic' });
      const native = vi.mocked(fx.child.scrollIntoView);

      const scrolled = await onBothDoors(async (door) => {
        fx.container.scrollTop = 0;
        native.mockClear();
        const result = await DOORS[door]('row', { action: 'scrollIntoView', params });
        const options = native.mock.calls[0]?.[0] as ScrollIntoViewOptions | undefined;
        return { success: result.success, error: result.error, behavior: options?.behavior };
      });

      const done = { success: true, behavior };
      expect(scrolled).toEqual({ executor: done, relay: done });
    }
  );
});

// `sendKeys` waits `delay` ms after each key, as the executor's
// `performSendKeys` does. The relay did not read `delay`, so it sent every key
// at once.
describe('sendKeys reads delay one way on both doors', () => {
  it('a sendKeys with a delay spaces its keys by that delay on both doors', async () => {
    const pad = visible(document.createElement('div'));
    getGlobalRegistry().registerElement('pad', pad, { type: 'generic' });

    const sent = await onBothDoors(async (door) => {
      // Bound to this door's run only: the next door sends to the same element.
      const run = new AbortController();
      const downs: number[] = [];
      pad.addEventListener('keydown', () => downs.push(performance.now()), {
        signal: run.signal,
      });
      const result = await DOORS[door]('pad', {
        action: 'sendKeys',
        params: { keys: ['a', 'b', 'c'], delay: 40 },
      });
      run.abort();
      const gaps = downs.slice(1).map((at, i) => at - downs[i]);
      // A timer may fire a millisecond or two early; nothing sent at once is
      // anywhere near 30ms apart.
      return {
        success: result.success,
        error: result.error,
        keys: downs.length,
        spaced: gaps.every((gap) => gap >= 30),
      };
    });

    const spaced = { success: true, keys: 3, spaced: true };
    expect(sent).toEqual({ executor: spaced, relay: spaced });
  });
});

// A request a door refuses as invalid answers the executor's code for an
// ActionValidationError, `UB-ACTION-FAILED`, on both doors. The relay used to
// answer `INVALID_PARAMS` for these.
describe('a validation refusal answers UB-ACTION-FAILED on both doors', () => {
  it.each([
    ['an autocomplete with no searchText', { action: 'autocomplete', params: {} }],
    [
      'a sendKeys whose keys hold a value that is not a key',
      { action: 'sendKeys', params: { keys: [42] } },
    ],
  ])('%s is refused with UB-ACTION-FAILED on both doors', async (_shape, request) => {
    getGlobalRegistry().registerElement('field', visible(document.createElement('input')), {
      type: 'input',
    });

    const refused = await onBothDoors(async (door) => {
      const result = await DOORS[door]('field', request);
      return { success: result.success, ...codesOf(result) };
    });

    const failed = { success: false, errorCode: 'UB-ACTION-FAILED' };
    expect(refused).toEqual({ executor: failed, relay: failed });
  });
});
