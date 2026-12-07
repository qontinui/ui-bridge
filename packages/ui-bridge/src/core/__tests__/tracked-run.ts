/**
 * Test-only: where a run stands at a fake-clock instant, for the tests that
 * drive a wait on a fake clock instead of bounding real elapsed time (plan
 * `2026-12-06-ui-bridge-remaining-wall-clock-test-bounds`, D4). One copy of
 * this helper, so a fix to it is made once. (The relay tests' own
 * `{ settled, value, error }` helpers predate it and are shaped differently.)
 *
 * A rejection is recorded as one, with its error, rather than reading as still
 * pending; the handler attached here also keeps it from surfacing as an
 * unhandled rejection. Assert with `why` as the message,
 * `expect(run.state, run.why)`, so a run that threw fails with what it threw.
 */
export interface Tracked<T> {
  state: 'pending' | 'fulfilled' | 'rejected';
  /** What it rejected with, if it did. */
  error?: unknown;
  /** The rejection rendered for an assertion message (its stack, if any). */
  why?: string;
  result: Promise<T>;
}

/** Start tracking `result`; read `state` after each fake-clock step. */
export function track<T>(result: Promise<T>): Tracked<T> {
  const run: Tracked<T> = { state: 'pending', result };
  result.then(
    () => {
      run.state = 'fulfilled';
    },
    (error: unknown) => {
      run.state = 'rejected';
      run.error = error;
      run.why = `rejected: ${error instanceof Error ? (error.stack ?? String(error)) : String(error)}`;
    }
  );
  return run;
}
