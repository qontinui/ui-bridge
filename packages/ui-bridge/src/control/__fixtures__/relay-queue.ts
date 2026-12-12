/**
 * Test-only typed stand-in for `CommandRelay.queueCommand` (plan
 * `2026-12-07-ui-bridge-test-escape-census-to-zero`, Phase 5).
 *
 * `queueCommand<T>` is generic in its answer: the CALLER names `T`, so no
 * concrete stub can be assigned to it, and a test that spied on it used to
 * write `vi.spyOn(relay, 'queueCommand').mockImplementation((async …) as never)`.
 * The overload below is that one claim, made once: its parameters are checked
 * against the relay's own (`action`, `payload`, `options`), and only the answer
 * is widened to the caller's `T` — exactly what a browser's JSON reply is.
 */

import type { CommandRelay, QueueCommandOptions } from '../../server/command-relay';

/** What a stub answers for one queued command: the page's reply, or a throw. */
export type QueueAnswer = (
  action: string,
  payload: unknown,
  options?: QueueCommandOptions
) => Promise<unknown>;

/** A `queueCommand` whose every command is answered by `answer`. */
export function queueAnswering(answer: QueueAnswer): CommandRelay['queueCommand'] {
  // type-boundary: `queueCommand<T>` lets the caller name the answer type, which no concrete stub can produce; this overload widens only the answer, exactly as a browser's JSON reply is
  function queueCommand<T>(
    action: string,
    payload: unknown,
    options?: QueueCommandOptions
  ): Promise<T>;
  function queueCommand(
    action: string,
    payload: unknown,
    options?: QueueCommandOptions
  ): Promise<unknown> {
    return answer(action, payload, options);
  }
  return queueCommand;
}
