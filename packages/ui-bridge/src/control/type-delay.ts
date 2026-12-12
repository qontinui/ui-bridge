/**
 * The `delay` a `type` waits between characters, read and bounded one way on
 * both element-action doors (the HTTP executor's `type` and the React relay's).
 *
 * A `delay` the shared arm could not wait with is refused before anything is
 * written, rather than read as 0: a `type` asked to pace its characters and
 * typed at once would answer success for a pacing it never did. And a `type`
 * whose waits add up past what an action may take is refused too, so a long
 * text with a long delay cannot hold the door past the command budget the
 * wire doors give a wait (`MAX_ACTION_WAIT_TIMEOUT_MS`).
 */

import { MAX_ACTION_WAIT_TIMEOUT_MS } from './action-wait';

/** A `type`'s delay, read: the milliseconds to wait, or why it is refused. */
export type TypeDelayReading =
  | { readonly ok: true; readonly delayMs: number }
  | { readonly ok: false; readonly message: string };

/** The characters a `type` writes one at a time: by code point, as `typeArm` writes them. */
function characterCount(text: string): number {
  return Array.from(text).length;
}

/**
 * The delay a `type` of `text` runs with. Unset (`undefined` or `null`) is 0.
 * Anything but a finite number, 0 or more, is refused, and so is a delay whose
 * waits between the characters of `text` add up past
 * {@link MAX_ACTION_WAIT_TIMEOUT_MS}.
 */
export function readTypeDelay(delay: unknown, text: string): TypeDelayReading {
  if (delay === undefined || delay === null) return { ok: true, delayMs: 0 };
  if (typeof delay !== 'number' || !Number.isFinite(delay) || delay < 0) {
    const found = typeof delay === 'number' ? String(delay) : typeof delay;
    return {
      ok: false,
      message: `Type action's 'delay' must be a finite number of milliseconds, 0 or more (found ${found}).`,
    };
  }
  const waits = Math.max(0, characterCount(text) - 1);
  const totalMs = delay * waits;
  if (totalMs > MAX_ACTION_WAIT_TIMEOUT_MS) {
    return {
      ok: false,
      message: `Type action's 'delay' of ${delay}ms between ${waits + 1} characters waits ${totalMs}ms, over the ${MAX_ACTION_WAIT_TIMEOUT_MS}ms an action may take. Lower 'delay', or type fewer characters per action.`,
    };
  }
  return { ok: true, delayMs: delay };
}
