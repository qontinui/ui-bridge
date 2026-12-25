/**
 * The element-action event producer (`./element-action-events.ts`): what it
 * emits around one action, and that neither a throwing action nor a throwing
 * listener changes the action's answer.
 */
import { describe, expect, it } from 'vitest';
import {
  eventResponseOf,
  recordedVerb,
  recordedComponentAction,
  recordingActionExecutor,
  withComponentActionEvents,
  withElementActionEvents,
  type ElementActionEventSink,
} from './element-action-events';

function recordingSink() {
  const events: Array<{ type: string; data: unknown }> = [];
  const sink: ElementActionEventSink = {
    dispatchEvent: (type, data) => {
      events.push({ type, data });
    },
  };
  return { sink, events };
}

/** A sink whose registry holds component `form`, declaring `submit`. */
function componentSink() {
  const { sink, events } = recordingSink();
  sink.getComponent = (id) => (id === 'form' ? { actions: [{ id: 'submit' }] } : undefined);
  return { sink, events };
}

describe('withComponentActionEvents', () => {
  it('names the component, and never its result or error text', async () => {
    const { sink, events } = componentSink();
    const answer = { success: true, result: 'secret-xyz', durationMs: 3, timestamp: 4 };
    expect(await withComponentActionEvents(sink, 'form', 'submit', async () => answer)).toBe(
      answer
    );
    await withComponentActionEvents(sink, 'form', 'submit', async () => ({
      success: false,
      error: 'secret-xyz',
    }));
    const named = { componentId: 'form', action: 'submit' };
    expect(events.map((e) => e.type)).toEqual([
      'action:started',
      'action:completed',
      'action:started',
      'action:failed',
    ]);
    expect(events[0].data).toEqual(named);
    expect(events[1].data).toEqual({
      ...named,
      response: { success: true, durationMs: 3, timestamp: 4 },
    });
    expect(JSON.stringify(events)).not.toContain('secret-xyz');
  });

  it.each([
    ['an undeclared action', 'form', 'secret-xyz'],
    ['an unregistered component', 'gone', 'submit'],
  ])('%s is recorded as "unknown"', async (_n, id, action) => {
    const { sink, events } = componentSink();
    await withComponentActionEvents(sink, id, action, async () => ({ success: false }));
    expect(events[1]).toMatchObject({ data: { componentId: id, action: 'unknown' } });
  });

  it('a throwing component lookup records "unknown"', () => {
    const throwing: ElementActionEventSink = {
      getComponent: () => {
        throw new Error('x');
      },
    };
    expect(recordedComponentAction(throwing, 'form', 'submit')).toBe('unknown');
  });
});

describe('the response of a settled event', () => {
  it.each([
    ['{ success: true }', { success: true }, true],
    ['{}', {}, true],
    ['undefined', undefined, true],
    ['{ success: false }', { success: false }, false],
    ['a failed envelope over a passing answer', { success: false, data: { success: true } }, false],
    ['a failed envelope over text', { success: false, data: 'text' }, false],
  ])('of %s has a verdict, a duration and a time', async (_n, answer, success) => {
    const { sink, events } = recordingSink();
    const before = Date.now();
    await withElementActionEvents(sink, 'go', 'click', async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return answer;
    });
    const { response } = events[1].data as {
      response: { success: boolean; durationMs: number; timestamp: number };
    };
    expect(events[1].type).toBe(success ? 'action:completed' : 'action:failed');
    expect(response.success).toBe(success);
    // Timers may fire a little early against the wall clock.
    expect(response.durationMs).toBeGreaterThanOrEqual(10);
    expect(response.timestamp).toBeGreaterThanOrEqual(before);
  });

  it.each([[0], [7]])("keeps the answer's own durationMs %d and timestamp", async (own) => {
    const { sink, events } = recordingSink();
    await withElementActionEvents(sink, 'go', 'click', async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { success: true, durationMs: own, timestamp: own };
    });
    expect(events[1].data).toMatchObject({ response: { durationMs: own, timestamp: own } });
  });

  it('a value that is not a finite number is replaced', async () => {
    const { sink, events } = recordingSink();
    await withElementActionEvents(sink, 'go', 'click', async () => ({
      success: true,
      durationMs: Number.NaN,
      timestamp: '5',
    }));
    expect(events[1].data).toMatchObject({
      response: { durationMs: expect.any(Number), timestamp: expect.any(Number) },
    });
    const { response } = events[1].data as { response: { durationMs: number } };
    expect(Number.isFinite(response.durationMs)).toBe(true);
  });
});

describe('withElementActionEvents', () => {
  it('a successful answer: started, then completed with the answer as response', async () => {
    const { sink, events } = recordingSink();
    const answer = { success: true, durationMs: 1, timestamp: 2 };
    expect(await withElementActionEvents(sink, 'go', 'click', async () => answer)).toBe(answer);
    expect(events).toEqual([
      { type: 'action:started', data: { elementId: 'go', action: 'click' } },
      { type: 'action:completed', data: { elementId: 'go', action: 'click', response: answer } },
    ]);
  });

  it('an envelope: the response is its data, and its failure is the event verdict', async () => {
    const { sink, events } = recordingSink();
    const inner = { success: false, error: 'not visible' };
    await withElementActionEvents(sink, 'go', 'click', async () => ({
      success: false,
      error: 'not visible',
      code: 'UB-ELEM-NOT-VISIBLE',
      data: inner,
    }));
    expect(events[1]).toEqual({
      type: 'action:failed',
      data: {
        elementId: 'go',
        action: 'click',
        response: {
          success: false,
          error: 'action failed (UB-ELEM-NOT-VISIBLE)',
          failureDetails: { errorCode: 'UB-ELEM-NOT-VISIBLE' },
          durationMs: expect.any(Number),
          timestamp: expect.any(Number),
        },
        error: 'action failed (UB-ELEM-NOT-VISIBLE)',
      },
    });
  });

  it('a success envelope over a failed action answer is a failure', async () => {
    const { sink, events } = recordingSink();
    await withElementActionEvents(sink, 'go', 'click', async () => ({
      success: true,
      data: { success: false, error: 'refused', failureDetails: { errorCode: 'UB-REFUSED' } },
    }));
    expect(events[1]).toMatchObject({
      type: 'action:failed',
      data: { error: 'action failed (UB-REFUSED)' },
    });
    expect(JSON.stringify(events)).not.toContain('refused"');
  });

  it('a failure with no code is recorded under UB-ACTION-FAILED', async () => {
    const { sink, events } = recordingSink();
    await withElementActionEvents(sink, 'go', 'click', async () => ({ success: false }));
    expect(events[1]).toMatchObject({
      type: 'action:failed',
      data: {
        error: 'action failed (UB-ACTION-FAILED)',
        response: { failureDetails: { errorCode: 'UB-ACTION-FAILED' } },
      },
    });
  });

  it('a code that is not a code token is not kept', async () => {
    const { sink, events } = recordingSink();
    await withElementActionEvents(sink, 'go', 'click', async () => ({
      success: false,
      code: 'secret-xyz is not a code',
    }));
    expect(events[1]).toMatchObject({ data: { error: 'action failed (UB-ACTION-FAILED)' } });
    expect(JSON.stringify(events)).not.toContain('secret-xyz');
  });

  it('a throw is recorded as action:failed by its code, never its message, and rethrown', async () => {
    const { sink, events } = recordingSink();
    await expect(
      withElementActionEvents(sink, 'go', 'click', async () => {
        throw Object.assign(new Error('secret-xyz'), { code: 'TERMINAL_EXITED' });
      })
    ).rejects.toThrow('secret-xyz');
    expect(events[1]).toEqual({
      type: 'action:failed',
      data: {
        elementId: 'go',
        action: 'click',
        response: {
          success: false,
          error: 'action failed (TERMINAL_EXITED)',
          failureDetails: { errorCode: 'TERMINAL_EXITED' },
          durationMs: expect.any(Number),
          timestamp: expect.any(Number),
        },
        error: 'action failed (TERMINAL_EXITED)',
      },
    });
    expect(JSON.stringify(events)).not.toContain('secret-xyz');
  });

  it('a throwing listener, or a sink with no dispatchEvent, leaves the answer unchanged', async () => {
    const throwing: ElementActionEventSink = {
      dispatchEvent: () => {
        throw new Error('listener');
      },
    };
    expect(await withElementActionEvents(throwing, 'go', 'click', async () => 7)).toBe(7);
    expect(await withElementActionEvents({}, 'go', 'click', async () => 8)).toBe(8);
  });
});

describe('eventResponseOf — only what a scrub reached', () => {
  it('keeps the allowlisted fields and the failure code, drops the rest (all caller/app text)', () => {
    expect(
      eventResponseOf({
        success: false,
        error: 'boom',
        durationMs: 3,
        timestamp: 4,
        requestId: 'r1',
        elementState: { visible: true },
        result: { token: 'app-data' },
        snapshot: { elements: [] },
        changes: { added: [] },
        handlerCode: 'TERMINAL_EXITED',
        failureDetails: { errorCode: 'UB-ACTION-FAILED', message: 'boom', context: { pid: 9 } },
      })
    ).toEqual({
      success: false,
      error: 'action failed (UB-ACTION-FAILED)',
      durationMs: 3,
      timestamp: 4,
      elementState: { visible: true },
      failureDetails: { errorCode: 'UB-ACTION-FAILED' },
    });
  });

  it("keeps only the element's non-content state", () => {
    expect(
      eventResponseOf({
        success: true,
        elementState: {
          visible: true,
          enabled: true,
          focused: true,
          checked: false,
          role: 'textbox',
          value: 'typed text',
          textContent: 'shown text',
          selectedOptions: ['opt'],
          availableOptions: [{ value: 'a', label: 'A', selected: true }],
          innerHTML: '<b>x</b>',
          accessibleName: 'Name',
          dataset: { token: 't' },
          href: '/x?token=t',
          rect: { x: 1 },
        },
      })
    ).toEqual({
      success: true,
      elementState: {
        visible: true,
        enabled: true,
        focused: true,
        checked: false,
        role: 'textbox',
      },
    });
  });

  it('a non-object answer has no response', () => {
    expect(eventResponseOf('x')).toBeUndefined();
    expect(eventResponseOf(null)).toBeUndefined();
  });
});

describe('recordingActionExecutor', () => {
  class Executor {
    #calls = 0;
    async executeAction(_id: string, _request: unknown) {
      this.#calls++;
      return { success: true, result: 'r' };
    }
    get calls() {
      return this.#calls;
    }
    /** A METHOD (not a getter) reading a #private field. */
    callCount(): number {
      return this.#calls;
    }
  }

  it('wraps executeAction once; other members read through to the executor (private state intact)', async () => {
    const { sink, events } = recordingSink();
    const raw = new Executor();
    const wrapped = recordingActionExecutor(raw, sink);
    await wrapped.executeAction('go', { action: 'click' });
    expect(wrapped.calls).toBe(1);
    expect(events.map((e) => e.type)).toEqual(['action:started', 'action:completed']);
    expect(events[1].data).toEqual({
      elementId: 'go',
      action: 'click',
      response: {
        success: true,
        durationMs: expect.any(Number),
        timestamp: expect.any(Number),
      },
    });
  });

  it('records executeComponentAction too, once, and hands its options on', async () => {
    const { sink, events } = componentSink();
    const seen: unknown[][] = [];
    const raw = {
      executeAction: async () => ({ success: true }),
      executeComponentAction: async (...args: unknown[]) => {
        seen.push(args);
        return { success: true, result: 'secret-xyz' };
      },
    };
    const wrapped = recordingActionExecutor(recordingActionExecutor(raw, sink), sink);
    const request = { action: 'submit', params: { text: 'secret-xyz' } };
    const options = { waitAfterDeadline: 5 };
    const answer = await wrapped.executeComponentAction('form', request, options);
    expect(answer).toEqual({ success: true, result: 'secret-xyz' });
    expect(seen).toEqual([['form', request, options]]);
    expect(events.map((e) => e.type)).toEqual(['action:started', 'action:completed']);
    expect(JSON.stringify(events)).not.toContain('secret-xyz');
  });

  it('a component request naming no action runs without events', async () => {
    const { sink, events } = componentSink();
    const raw = { executeComponentAction: async (_id: string, _r: unknown) => 'ran' };
    const wrapped = recordingActionExecutor(raw, sink);
    expect(await wrapped.executeComponentAction('form', {})).toBe('ran');
    expect(events).toEqual([]);
  });

  it('an executor without executeComponentAction still has none', () => {
    const wrapped = recordingActionExecutor(new Executor(), recordingSink().sink);
    expect('executeComponentAction' in wrapped).toBe(false);
    expect((wrapped as { executeComponentAction?: unknown }).executeComponentAction).toBe(
      undefined
    );
  });

  it.each([[{ action: '' }], [{}], [undefined], [{ action: 3 }]])(
    'a request naming no action (%j) runs without events',
    async (request) => {
      const { sink, events } = recordingSink();
      const wrapped = recordingActionExecutor(new Executor(), sink);
      await wrapped.executeAction('go', request);
      expect(events).toEqual([]);
    }
  );

  it('records once on one sink however often it is wrapped, and on each sink it is wrapped for', async () => {
    const first = recordingSink();
    const second = recordingSink();
    const wrapped = recordingActionExecutor(new Executor(), first.sink);
    expect(recordingActionExecutor(wrapped, first.sink)).toBe(wrapped);
    await recordingActionExecutor(wrapped, second.sink).executeAction('go', { action: 'click' });
    const once = ['action:started', 'action:completed'];
    expect(first.events.map((e) => e.type)).toEqual(once);
    expect(second.events.map((e) => e.type)).toEqual(once);
  });

  it('a method reading a #private field works through the wrapper', async () => {
    const { sink } = recordingSink();
    const wrapped = recordingActionExecutor(new Executor(), sink);
    await wrapped.executeAction('go', { action: 'click' });
    await wrapped.executeAction('go', { action: 'click' });
    expect(wrapped.callCount()).toBe(2);
  });

  it.each([
    ['rejects', () => Promise.reject(new Error('rejected secret-xyz'))],
    [
      'throws synchronously',
      () => {
        throw new Error('thrown secret-xyz');
      },
    ],
  ])(
    'an executeAction that %s: started then failed, and the error is rethrown',
    async (_n, impl) => {
      const { sink, events } = recordingSink();
      const raw = { executeAction: impl as (id: string, r: unknown) => Promise<unknown> };
      const wrapped = recordingActionExecutor(raw, sink);
      await expect(wrapped.executeAction('go', { action: 'click' })).rejects.toThrow('secret-xyz');
      expect(events.map((e) => e.type)).toEqual(['action:started', 'action:failed']);
      expect(JSON.stringify(events)).not.toContain('secret-xyz');
    }
  );
});

describe('recordedVerb', () => {
  const sink = {
    getElement: (id: string) =>
      id === 'pane' ? { customActions: { write: { id: 'write' } } } : undefined,
  };

  it.each([
    ['a built-in verb', 'go', 'click', 'click'],
    ['a custom action the element registered', 'pane', 'write', 'write'],
    ['a custom name on an element that did not register it', 'go', 'write', 'unknown'],
    ['free text', 'go', 'my s3cret token', 'unknown'],
    ['an inherited property name', 'pane', 'toString', 'unknown'],
  ])('%s', (_n, id, verb, expected) => {
    expect(recordedVerb(sink, id, verb)).toBe(expected);
  });

  it('a throwing registration lookup records "unknown"', () => {
    const throwing = {
      getElement: () => {
        throw new Error('x');
      },
    };
    expect(recordedVerb(throwing, 'go', 'write')).toBe('unknown');
  });
});
