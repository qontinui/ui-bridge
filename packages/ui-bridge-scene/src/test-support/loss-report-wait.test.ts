/**
 * The health smoke H-2's wait for a GPU-loss report (`loss-report-wait.ts`),
 * on fake timers. The case it exists for: on 2026-12-11 a starved host reported
 * a WebGPU loss 5125 ms after it, and H-2's fixed 1000 ms bound failed the test
 * (finding 69c8d879). With 10 s of the test already spent, a report that late
 * still reads reported, and one that never comes reads false while the test
 * still has its margin left.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { vi } from 'vitest';
import {
  SMOKE_TEST_TIMEOUT_MS,
  SNAPSHOT_MARGIN_MS,
  lossReportBudgetMs,
  pollUntilReported,
  raceUntilReported,
} from './loss-report-wait';

/** When the starved host reported the loss, after the call that caused it. */
const LATE_REPORT_MS = 5125;
/** What H-2 had spent before the loss: opening its page, a snapshot, `loseGpu()`. */
const SPENT_MS = 10_000;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

/** Settle `wait`, advancing fake time by `ms`; answers its value and when it settled. */
async function settleWithin<T>(wait: Promise<T>, ms: number): Promise<{ value: T; at: number }> {
  const start = Date.now();
  let settled: { value: T; at: number } | undefined;
  void wait.then((value) => {
    settled = { value, at: Date.now() - start };
  });
  await vi.advanceTimersByTimeAsync(ms);
  if (!settled) throw new Error(`the wait did not settle within ${ms} ms`);
  return settled;
}

describe('lossReportBudgetMs', () => {
  it('is the time left in the test, less the snapshot margin', () => {
    expect(lossReportBudgetMs(1_000, 1_000 + SPENT_MS)).toBe(
      SMOKE_TEST_TIMEOUT_MS - SPENT_MS - SNAPSHOT_MARGIN_MS
    );
  });

  it('keeps a margin of at least 15 s for the snapshot and close', () => {
    expect(SNAPSHOT_MARGIN_MS).toBeGreaterThanOrEqual(15_000);
  });

  it('fails, naming the figures, when nothing is left to wait', () => {
    const start = 0;
    const late = SMOKE_TEST_TIMEOUT_MS - SNAPSHOT_MARGIN_MS;
    expect(() => lossReportBudgetMs(start, late)).toThrow(
      /no time left.*spent 105000 ms of its 120000 ms timeout.*15000 ms/
    );
  });
});

describe.each([
  [
    'WebGL (polling webglcontextlost)',
    (reportAt: number | null, timeoutMs: number) => {
      let seen = false;
      if (reportAt !== null) setTimeout(() => (seen = true), reportAt);
      return pollUntilReported(() => seen, timeoutMs);
    },
  ],
  [
    'WebGPU (racing device.lost)',
    (reportAt: number | null, timeoutMs: number) => {
      const lost = new Promise<void>((done) => {
        if (reportAt !== null) setTimeout(done, reportAt);
      });
      return raceUntilReported(lost, timeoutMs);
    },
  ],
])('H-2 loss-report wait, %s', (_arm, waitFor) => {
  const budget = (): number => lossReportBudgetMs(0, SPENT_MS);

  it(`a report ${LATE_REPORT_MS} ms after the loss, with ${SPENT_MS} ms spent, reads reported`, async () => {
    const { value, at } = await settleWithin(waitFor(LATE_REPORT_MS, budget()), budget());
    expect(value).toBe(true);
    // It answered when the report came, not at the end of the budget.
    expect(at).toBeLessThan(LATE_REPORT_MS + 50);
  });

  it('a report that never comes reads false before the test budget ends', async () => {
    const { value, at } = await settleWithin(waitFor(null, budget()), budget() + 50);
    expect(value).toBe(false);
    // It gave up with the snapshot margin still left in the test's timeout.
    expect(SPENT_MS + at).toBeLessThanOrEqual(SMOKE_TEST_TIMEOUT_MS - SNAPSHOT_MARGIN_MS + 5);
  });
});
