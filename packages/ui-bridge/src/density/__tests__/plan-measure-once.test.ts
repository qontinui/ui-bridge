// @vitest-environment node
/**
 * `planDensity` measures each capture once and each edited capture once (edge
 * 71913a47): the printed cells and the predicted bounds are derived from the
 * uncapped measurement, never a second pass. Its own file, because counting
 * the calls mocks `../measure` for every test in the file.
 *
 * Plan: 2026-12-03-ui-bridge-density-release-1-followups-to-zero (Phase 2).
 */
import { describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({ n: 0 }));

vi.mock('../measure', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../measure')>();
  return {
    ...actual,
    measureDensity: (...args: Parameters<typeof actual.measureDensity>) => {
      calls.n++;
      return actual.measureDensity(...args);
    },
  };
});

import { planDensity } from '../plan';
import { DENSITY_TEST_PRODUCER } from './fixtures/snapshot-builder';
import { PLAN_FLOORS, listPageElements, planCapture } from './fixtures/plan-page';

describe('plan follow-ups: one measurement per capture', () => {
  it('planDensity measures each capture and each edited capture once', () => {
    const capture = planCapture(listPageElements({ rows: 5, pitch: 48, helpY: 600 }));
    calls.n = 0;
    const report = planDensity([capture], {
      producer: DENSITY_TEST_PRODUCER,
      targets: null,
      floors: PLAN_FLOORS,
      evaluatedAt: '2026-11-24T10:00:00.000Z',
    });
    const predictedOnce = report.proposals.list.filter(
      (p) => p.predicted[0].observation.status === 'measured'
    ).length;
    expect(predictedOnce).toBe(1);
    // One measurement of the capture, one of the one edited capture.
    expect(calls.n).toBe(2);
  });
});
