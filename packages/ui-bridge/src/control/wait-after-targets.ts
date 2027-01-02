/**
 * What an executor's idle detector can actually wait on.
 *
 * `isWaitAfterShape` (`./request-field-handling`) settles that a `waitAfter`
 * is a shape some wait reads. This settles the next question, which only an
 * executor holding a detector can ask: does every signal it names exist on
 * that detector, and does its indicator parse as a CSS selector? Without this
 * check `waitForSignal` throws on an unknown name, `waitFor` as `waitAfter`
 * runs it (`dropUnregistered`) skips one, and `querySelector` throws on a bad
 * selector — and the caller treats every wait failure as a non-fatal timeout,
 * so the action answered success with no wait.
 */

import type { ControlActionRequest } from './types';

/** A refusal naming the value the detector cannot wait on, or `undefined`. */
export function waitAfterTargetRefusal(
  waitAfter: NonNullable<ControlActionRequest['waitAfter']>,
  signalNames: () => readonly string[]
): string | undefined {
  if (typeof waitAfter === 'object' && !Array.isArray(waitAfter)) {
    try {
      document.querySelector(waitAfter.indicator);
    } catch {
      return `The request field 'waitAfter' has the indicator "${waitAfter.indicator}", which is not a valid CSS selector. Send a valid selector, or the request without it.`;
    }
    return undefined;
  }
  // `'idle'` alone waits on every signal; anywhere else a string is a signal name.
  if (waitAfter === 'idle') return undefined;
  const names = typeof waitAfter === 'string' ? [waitAfter] : waitAfter;
  const known = signalNames();
  const unknown = names.filter((name) => !known.includes(name));
  if (unknown.length === 0) return undefined;
  const listed = unknown.map((name) => `'${name}'`).join(', ');
  const plural = unknown.length > 1;
  return `The request field 'waitAfter' names the idle signal${plural ? 's' : ''} ${listed}, which this door's idle detector does not have (it has: ${known.join(', ') || 'none'}). Send ${plural ? 'signals' : 'a signal'} it has, or the request without it.`;
}
