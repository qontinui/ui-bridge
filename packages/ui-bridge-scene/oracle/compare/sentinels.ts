/**
 * Three planted cases in every run: one must pass, one must fail, one must
 * read UNKNOWN. A wrong one means the comparator is broken, and the run is
 * `SELFTEST_FAIL` whatever else it found (D10).
 */
import { halfPanel } from '../generator/anchors';
import { canary } from '../generator/index';
import { ceilingBridge } from './ceiling';
import { runCase, type Outcome } from './compare';
import { degenerate } from './degenerate';

export interface Sentinels {
  ok: boolean;
  outcomes: Record<'pass' | 'fail' | 'unknown', Outcome>;
}

export async function sentinels(): Promise<Sentinels> {
  const outcomes = {
    pass: (await runCase(halfPanel(), ceilingBridge)).outcome,
    fail: (await runCase(halfPanel(), degenerate('bounds-shifted-1px', ceilingBridge))).outcome,
    unknown: (await runCase(canary('edge-tie', 'sentinel'), ceilingBridge)).outcome,
  };
  return {
    ok: outcomes.pass === 'PASS' && outcomes.fail === 'FAIL' && outcomes.unknown === 'UNKNOWN',
    outcomes,
  };
}
