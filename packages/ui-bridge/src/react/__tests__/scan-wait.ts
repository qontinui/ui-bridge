/**
 * How the `useAutoRegister` tests wait for a debounced scan: one rule and one
 * timeout for the whole family (plan
 * `2026-12-06-ui-bridge-wall-clock-tests-fail-under-machine-load`, D1).
 *
 * - A POSITIVE check (it asserts something a scan produces: a row registered,
 *   released or renamed, or it gates the next step on one) polls for that
 *   condition with `vi.waitFor`, or with RTL `waitFor` where the test drives
 *   the hook inside `act`, under {@link SCAN_WAIT_TIMEOUT_MS}. A fixed sleep
 *   cannot bound the scan on a loaded machine: a 150 ms settle failed there
 *   with the scan not yet run.
 * - A STAYS-PUT check (it only lets an expected absence or an unchanged row
 *   persist) keeps its fixed flush, with a comment saying so: a wait on it would
 *   pass before the debounce ran.
 * - `outsideAct().until()` is never used for either: it is for preconditions only.
 * - A remove-and-remount that must land inside one debounce window runs on fake
 *   `setTimeout`/`clearTimeout` and asserts synchronously after
 *   `vi.advanceTimersByTime`, with no wait: one tick short of the window, then
 *   the tick that runs the pass.
 *
 * The hook's 500 ms deferred rescan (`useAutoRegister.ts`, the added-subtree
 * branch) re-queues INTERACTIVE registration, so a positive wait on an added
 * subtree's interactive rows that runs past 500 ms proves eventual
 * registration, not the first pass's.
 */

import { vi } from 'vitest';

/** How long a positive check waits for what a debounced scan produces. */
export const SCAN_WAIT_TIMEOUT_MS = 3000;

/**
 * Poll `assertion` until it passes or {@link SCAN_WAIT_TIMEOUT_MS} runs out: the
 * positive wait for a test that drives the hook outside `act`. A test inside
 * `act` uses RTL `waitFor` with the same timeout instead.
 */
export const waitForScan = <T>(assertion: () => T | Promise<T>): Promise<T> =>
  vi.waitFor(assertion, { timeout: SCAN_WAIT_TIMEOUT_MS });
