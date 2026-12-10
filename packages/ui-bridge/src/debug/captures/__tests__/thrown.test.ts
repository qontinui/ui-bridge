/**
 * `dispatchOnWindow`, which the console capture's tests dispatch through: it
 * returns each value a listener threw while the dispatch ran, in order,
 * `undefined` and `null` among them, returns nothing where no listener threw
 * and no other `error` event reached the window, and runs every listener. It
 * cancels each report it returns, `undefined`'s and `null`'s among them. Its
 * `error` listener is gone once the dispatch ends, also where the dispatch
 * throws, and was removed through the window's `removeEventListener`, whose
 * calls vitest counts, as it was added through its `addEventListener`. It
 * refuses an `error` event. These tests throw only values jsdom can report, and
 * dispatch no other `error` event while a dispatch runs; the function's doc
 * says where jsdom's report throws.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { attempt, describeThrown, dispatchOnWindow } from './thrown';

/** Removes the listeners a test added to the window. */
const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.restoreAllMocks();
});

/** Adds `listener` to the window for `probe` events, until the test ends. */
function listen(listener: () => void): void {
  window.addEventListener('probe', listener);
  cleanups.push(() => window.removeEventListener('probe', listener));
}

/** The values `dispatchOnWindow` returned, as text for a check's message. */
function named(thrown: unknown[]): string {
  return thrown.length === 0 ? 'nothing' : thrown.map(describeThrown).join(', then ');
}

/**
 * Whether an `error` listener on the window cancels an `error` event carrying
 * an error, dispatched on it: the one `dispatchOnWindow` adds would, in
 * whichever phase it was added. The probe's own listener, which cancels
 * nothing, holds vitest's count of `error` listeners above zero meanwhile, so
 * vitest does not fail the run on the probe's error.
 */
function errorEventCanceled(): boolean {
  const quiet = (): void => {};
  window.addEventListener('error', quiet);
  try {
    const probe = new ErrorEvent('error', { cancelable: true, error: new Error('probe') });
    window.dispatchEvent(probe);
    return probe.defaultPrevented;
  } finally {
    window.removeEventListener('error', quiet);
  }
}

/**
 * The listeners a spy on the window's `addEventListener` or
 * `removeEventListener` was handed for `error`, in order.
 */
function errorListeners(spy: { mock: { calls: ReadonlyArray<readonly unknown[]> } }): unknown[] {
  return spy.mock.calls.filter(([type]) => type === 'error').map(([, listener]) => listener);
}

describe('dispatchOnWindow', () => {
  it('returns nothing where no listener throws, and runs the listener', () => {
    let calls = 0;
    listen(() => {
      calls++;
    });
    const thrown = dispatchOnWindow(new Event('probe'));
    expect(thrown.length, `returned ${named(thrown)}`).toBe(0);
    expect(calls).toBe(1);
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['a TypeError', new TypeError('the listener refused')],
  ])('returns %s, thrown by a listener', (_label, value) => {
    listen(() => {
      throw value;
    });
    const thrown = dispatchOnWindow(new Event('probe'));
    expect(thrown.length, `returned ${named(thrown)}`).toBe(1);
    expect(Object.is(thrown[0], value), `returned ${named(thrown)}`).toBe(true);
  });

  it('returns what each of two listeners threw, in order, and runs both', () => {
    const first = new Error('first');
    listen(() => {
      throw first;
    });
    listen(() => {
      throw undefined;
    });
    const thrown = dispatchOnWindow(new Event('probe'));
    expect(thrown.length, `returned ${named(thrown)}`).toBe(2);
    expect(Object.is(thrown[0], first), `returned ${named(thrown)}`).toBe(true);
    expect(Object.is(thrown[1], undefined), `returned ${named(thrown)}`).toBe(true);
  });

  it('removes the error listener it added', () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    dispatchOnWindow(new Event('probe'));
    const added = errorListeners(add);
    const removed = errorListeners(remove);
    expect(added.length).toBe(1);
    expect(removed.length).toBe(1);
    expect(removed[0] === added[0], 'it removed a listener other than the one it added').toBe(true);
    expect(errorEventCanceled(), 'an error listener is still on the window').toBe(false);
  });

  it('cancels each report it returns, a thrown undefined’s and null’s among them', () => {
    const first = new TypeError('the first listener refused');
    const values = [first, undefined, null];
    for (const value of values) {
      listen(() => {
        throw value;
      });
    }
    const reports: ErrorEvent[] = [];
    const record = (reported: ErrorEvent): void => {
      reports.push(reported);
    };
    window.addEventListener('error', record);
    cleanups.push(() => window.removeEventListener('error', record));
    const thrown = dispatchOnWindow(new Event('probe'));
    expect(thrown.length, `returned ${named(thrown)}`).toBe(3);
    expect(
      thrown.every((value, i) => Object.is(value, values[i])),
      `returned ${named(thrown)}`
    ).toBe(true);
    expect(
      reports.map((reported, i) => [
        Object.is(reported.error, values[i]),
        reported.defaultPrevented,
      ])
    ).toEqual([
      [true, true],
      [true, true],
      [true, true],
    ]);
  });

  it('removes the error listener it added when the dispatch throws', () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    // An event created and never initialised: dispatching it throws an
    // InvalidStateError before any listener runs.
    const outcome = attempt(() => dispatchOnWindow(document.createEvent('Event')));
    expect(outcome.threw, 'the dispatch did not throw').toBe(true);
    const added = errorListeners(add);
    const removed = errorListeners(remove);
    expect(added.length, describeThrown(outcome.thrown)).toBe(1);
    expect(removed.length, describeThrown(outcome.thrown)).toBe(1);
    expect(removed[0] === added[0], 'it removed a listener other than the one it added').toBe(true);
    expect(errorEventCanceled(), 'an error listener is still on the window').toBe(false);
  });

  it.each([
    ['an Event', () => new Event('error')],
    ['an ErrorEvent', () => new ErrorEvent('error', { error: new TypeError('dispatched') })],
  ])('refuses %s of type error, adding no listener and dispatching nothing', (_label, make) => {
    let heard = 0;
    const hear = (): void => {
      heard++;
    };
    window.addEventListener('error', hear);
    cleanups.push(() => window.removeEventListener('error', hear));
    const add = vi.spyOn(window, 'addEventListener');
    const outcome = attempt(() => dispatchOnWindow(make()));
    expect(outcome.threw, 'dispatchOnWindow did not refuse').toBe(true);
    expect(outcome.thrown instanceof TypeError, describeThrown(outcome.thrown)).toBe(true);
    expect(add.mock.calls.filter(([type]) => type === 'error').length).toBe(0);
    expect(heard).toBe(0);
  });
});
