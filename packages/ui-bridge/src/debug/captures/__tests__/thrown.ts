/**
 * How the console capture's tests check whether a call threw and what it threw.
 * A matcher handed what was thrown runs code on it, and on some values that
 * code fails with an error of its own, which names nothing: `toThrow` and
 * `not.toThrow` check a thrown value with `instanceof`, and `toBe`, handed a
 * value other than the one expected, compares the two with `equals`, and both
 * fail on a revoked proxy. `toThrow` with a string passes on a falsy thrown
 * value without comparing anything. Otherwise it compares a thrown string
 * itself, and any other value's `message`. With a non-empty string it calls the
 * compared value's own `indexOf`, so it fails with an error of its own where
 * that `indexOf` is not a function, and looks for the string among an array's
 * elements. An empty string vitest hands to chai as `/^$/`, whose `test`
 * converts the compared value to a string first, so it fails with an ordinary
 * assertion error unless that string is empty, and with an error of its own
 * where the conversion throws, as for a symbol. So where these tests check
 * whether a call threw, they make it through `attempt`, check its flag or
 * whether what was thrown is the very value expected, and name what was thrown
 * in the check's message. Two kinds of call of the capture's code are made
 * bare, and if one throws, the test fails with whatever vitest makes of the
 * value: an install that only sets a test up, and a call of a console method
 * the capture patched, whose test then checks what the capture emitted or
 * forwarded. An event dispatched on the window runs the capture's listener
 * inside jsdom's dispatch, which reports what a listener throws as an `error`
 * event on the window instead of throwing it; where the report itself throws
 * while jsdom reports no other value, the dispatch throws that. vitest counts
 * the calls of the window's `addEventListener` for `error`, less the calls of
 * its `removeEventListener` for `error` made while that count is above zero,
 * and fails the run on that event, while the test itself passes, only where
 * the count is zero and the value is neither `undefined` nor `null`; otherwise
 * the run does not fail. So these tests dispatch through `dispatchOnWindow`,
 * which returns the `error` of each `error` event its listener on the window
 * receives while it runs, each value jsdom reported a listener threw among
 * them unless the report's dispatch ended before its listener, as where an
 * earlier `error` listener stops it, and check that it returned none. Its doc
 * says where jsdom's report throws, and what follows.
 */

import { inspect, types } from 'node:util';

/** Whether a call threw and, if it did, what it threw. */
export interface Outcome {
  threw: boolean;
  thrown: unknown;
}

/**
 * Calls `run` and returns whether it threw and, if it did, what. A flag
 * records the throw, since what is thrown may be `undefined`.
 */
export function attempt(run: () => void): Outcome {
  try {
    run();
  } catch (error) {
    return { threw: true, thrown: error };
  }
  return { threw: false, thrown: undefined };
}

/**
 * What was thrown, as text for a check's message. It returns the first of
 * these that does not throw:
 * 1. for an instance of `Error` that is not a proxy, its string conversion,
 *    such as `TypeError: the restore was refused`;
 * 2. `inspect`'s rendering of the value, with `breakLength: Infinity`,
 *    `showProxy: true` and `customInspect: false`, so a proxy is shown as a
 *    proxy and no inspect hook of the value's is called;
 * 3. the value's string conversion;
 * 4. a note naming the value's `typeof`.
 * The note cannot throw, so neither can this. The text is what the value makes
 * of itself, so it can misname the value. Step 1 renders an error as `String`
 * does: through its `Symbol.toPrimitive` where it has one, else through its
 * `toString`, by default from its `name` and `message`, and then its `valueOf`
 * where `toString` is not a function or returns an object. So an error whose
 * `name` is empty reads as its message alone, and
 * `Object.assign(new Error('undefined'), { name: '' })` reads as a thrown
 * `undefined` does. The value's own code can also run, and decide the text: an
 * error's `Symbol.toPrimitive`, `toString` and `valueOf`, and the getters on it
 * that `String` or `inspect` reads, such as `message`; in step 2, what
 * `inspect` reads to name the value and each value it holds, such as a
 * `Symbol.toStringTag` getter, a function's `name`, and its constructor's
 * `name` and `Symbol.hasInstance`, so an instance of a class whose static
 * `name` getter answers `Renamed` reads `Renamed {}`; the traps of a proxy on
 * its prototype chain; and, in step 3, its string conversion. Code that never
 * returns hangs this, as no synchronous call can be interrupted.
 */
export function describeThrown(thrown: unknown): string {
  try {
    if (!types.isProxy(thrown) && thrown instanceof Error) return String(thrown);
  } catch {
    // `instanceof` throws where a proxy on the prototype chain is revoked or
    // its `getPrototypeOf` trap throws, and `String` where converting the
    // error throws, as where its `toString`, or a getter it reads, throws.
  }
  try {
    return inspect(thrown, { breakLength: Infinity, showProxy: true, customInspect: false });
  } catch {
    // `inspect` throws where, for one, a proxy on the prototype chain is
    // revoked.
  }
  try {
    return String(thrown);
  } catch {
    return `a thrown ${typeof thrown} that neither inspect nor String could render`;
  }
}

/**
 * Dispatches `event` on the window and returns, in order, the `error` of each
 * `error` event that its listener on the window receives while the dispatch
 * runs, `undefined` and `null` among them. jsdom reports a listener's throw as
 * such an event, so this returns each value a listener threw that jsdom
 * reported and whose report reached its listener: an earlier `error` listener
 * on the window can stop a report first, as one added in the capture phase
 * that calls `stopPropagation` does, and then this returns nothing for it and
 * jsdom, the report not canceled, prints the value. It returns as well the
 * `error` of any other `error` event that reaches the window meanwhile, as one
 * a listener dispatches there, which it cannot tell from a report. It cancels
 * each event it receives that can be canceled, so jsdom does not print a
 * reported value. The cancel is not what keeps vitest from failing the run on
 * one: vitest's own `error` listener does not read it, and fails the run only
 * while its count of `error` listeners is zero. This function's listener adds
 * one to that count while it is added, so the count is zero then only where
 * vitest has counted more removals of `error` listeners than other additions,
 * as it can where code removes an `error` listener that is not on the window:
 * vitest counts calls, not listeners (see the module doc).
 *
 * jsdom's report runs steps that the value's own code can make throw
 * (`lib/jsdom/living/helpers/runtime-script-errors.js`, jsdom 23.2.0). It reads
 * the `stack` of a truthy value and, where that is truthy, calls its `split`,
 * then the `match` of each entry of what that returns, from the second, until
 * one matches, and reads three of that match's entries, two through
 * `parseInt`. It reads the `message` of a truthy value. Then it sets the
 * window's error-reporting mode and, outside the `try` that resets it, renders
 * the value with `util.inspect` unless what it took as the message is a string
 * (a truthy value's `message`, or a falsy value itself), and builds the event.
 * Where a step throws while jsdom reports no other value, as for a revoked
 * proxy, a truthy `stack` with no `split` method, such as a number other than 0
 * and NaN, or a `message` getter that throws, jsdom throws that error out of
 * the dispatch, and this throws it (the last paragraph says what happens while
 * jsdom reports another value). The listeners after the one that threw do not
 * run, and jsdom leaves the event mid-dispatch, so it cannot be dispatched
 * again, with `window.event` naming it.
 *
 * Where a step after jsdom sets the mode throws, as `util.inspect` does for a
 * value whose `util.inspect.custom` method throws, the mode stays set, and
 * jsdom dispatches no `error` event on that window again, in this test or in
 * the test file's later tests. For each later throw there, it takes the steps
 * before setting the mode and then prints the value instead, so this returns
 * nothing for it and vitest does not fail the run. To print a value, jsdom
 * writes `[name: message]` for one with a truthy `name` and `stack` and a
 * `message` that is not `undefined`, and renders anything else with
 * `util.inspect`. Its virtual console hands the console it prints to the stack
 * of the error that text went into, and the value itself
 * (`console.error(e.stack, e.detail)`, `lib/jsdom/virtual-console.js`). The
 * console formats them as `util.format` does, with that stack as the format
 * string: the first format specifier in it that takes an argument (any but
 * `%%`), which the value's name or message can carry, takes the value, and
 * `%c` drops it while `%j` renders it with `JSON.stringify`. With none, the
 * console writes the value after the stack, a string as itself and anything
 * else rendered with `util.inspect`. So a value whose inspection throws makes
 * the print throw, unless jsdom wrote it as `[name: message]` and a specifier
 * there that does not inspect it takes it first. Where a step or the print
 * throws while jsdom reports no other value, jsdom throws that error out of the
 * dispatch, and this throws it.
 *
 * It cannot see what an `error` listener throws while jsdom reports another
 * value: jsdom does not report that as an event, and takes the steps before
 * setting the mode and then prints the value instead. Where one of those steps
 * or the print throws, jsdom discards that error, not throwing it, and the
 * report it was dispatching reaches no listener after that one. Where that
 * listener came before this function's, this returns nothing for the report,
 * and jsdom, the report not canceled, prints its value, as for a report an
 * earlier listener stops. It refuses an `error` event passed to it, which it
 * could not tell from a report, before adding its listener.
 */
export function dispatchOnWindow(event: Event): unknown[] {
  if (event.type === 'error') {
    throw new TypeError(
      "dispatchOnWindow refuses an 'error' event: it could not tell the event from jsdom's report of a throw"
    );
  }
  const thrown: unknown[] = [];
  const onError = (reported: ErrorEvent): void => {
    thrown.push(reported.error);
    reported.preventDefault();
  };
  window.addEventListener('error', onError);
  try {
    window.dispatchEvent(event);
  } finally {
    window.removeEventListener('error', onError);
  }
  return thrown;
}
