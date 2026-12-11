/**
 * How long the health smoke's H-2 waits for the browser to report a GPU loss,
 * and the two waits themselves (plan
 * 2026-12-11-ui-bridge-scene-smoke-h2-waits-a-fixed-second-for-the-gpu-loss-report).
 *
 * How fast the browser reports a loss is a property of the host, not of the
 * bridge: a starved host took 5125 ms where an idle one takes a few. So H-2
 * does not wait a fixed bound. It waits up to the time LEFT in its own test
 * budget, less a margin for what it still does after the wait. Both waits
 * return as soon as the report arrives, so a long bound costs a fast host
 * nothing.
 *
 * Pure, with no browser or smoke dependency (the path carries no `smoke`, so
 * the unit run collects its test): the fixture page (`smoke/app.tsx`) runs the
 * two waits, and `health.smoke.test.ts` and `vitest.smoke.config.ts` share the
 * budget.
 */

/** The smoke run's per-test timeout: `vitest.smoke.config.ts` `testTimeout`. */
export const SMOKE_TEST_TIMEOUT_MS = 120_000;

/** What H-2 keeps back after the wait: its snapshot read (`city()`) and the page's `close()`. */
export const SNAPSHOT_MARGIN_MS = 15_000;

/**
 * The time H-2 may spend waiting for the loss report: the test's timeout,
 * less what the test has already spent, less {@link SNAPSHOT_MARGIN_MS}.
 * Throws, naming the figures, when nothing is left, so a slow setup fails as
 * itself rather than as a missing report or a test timeout.
 */
export function lossReportBudgetMs(
  testStartMs: number,
  nowMs: number,
  timeoutMs: number = SMOKE_TEST_TIMEOUT_MS,
  marginMs: number = SNAPSHOT_MARGIN_MS
): number {
  const spent = nowMs - testStartMs;
  const left = timeoutMs - spent - marginMs;
  if (left <= 0) {
    throw new Error(
      `no time left to wait for the GPU-loss report: the test has spent ${spent} ms of its ` +
        `${timeoutMs} ms timeout and keeps ${marginMs} ms for its snapshot and close`
    );
  }
  return left;
}

/**
 * The WebGL arm: poll `seen` every `pollMs` until it reads true or `timeoutMs`
 * has passed. Answers whether it was seen. (The canvas fires
 * `webglcontextlost` from a task queued by `loseContext()`.)
 */
export async function pollUntilReported(
  seen: () => boolean,
  timeoutMs: number,
  pollMs = 5
): Promise<boolean> {
  if (seen()) return true;
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
  }, timeoutMs);
  try {
    while (!seen() && !expired) {
      await new Promise((done) => setTimeout(done, pollMs));
    }
    return seen();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The WebGPU arm: race the device's `lost` promise against `timeoutMs`.
 * Answers whether it settled first. (A destroyed device's `lost` settles on
 * the content timeline after `destroy()` returns.)
 */
export function raceUntilReported(lost: Promise<unknown>, timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((done) => {
    timer = setTimeout(() => done(false), timeoutMs);
  });
  return Promise.race([lost.then(() => true), timeout]).finally(() => clearTimeout(timer));
}
