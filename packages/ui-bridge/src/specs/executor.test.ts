/**
 * Spec Executor — the three-state fold of groups and runs.
 *
 * A skipped assertion carries no verdict (left out of the fold, counted in
 * `skippedCount`); a fold that decided nothing is `unknown(no_results)`; an
 * `unknown` assertion is never counted as a failure, and `stopOnFailure` stops
 * on `failed` only, recording what it did not run as
 * `unknown(not_attempted_by_policy)`.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SpecExecutor } from './executor';
import type { SpecAssertion, SpecConfig, SpecGroup } from './types';
import type { AssertionRequest, AssertionResult, SearchCriteria } from '../ai/types';
import type { AssertionOutcome } from '../observation/outcome';
import type { UnknownCode } from '../observation/observation';
import type { DiscoveredElement } from '../control/types';
import { AssertionExecutor } from '../ai/assertions';

/** Per-assertion verdicts the stubbed AssertionExecutor answers, keyed by element id. */
type Scripted = { outcome: AssertionOutcome; code?: UnknownCode };

function assertionResult(target: string, v: Scripted): AssertionResult {
  return {
    outcome: v.outcome,
    ...(v.code ? { code: v.code } : {}),
    target,
    targetDescription: target,
    expected: true,
    actual: v.outcome === 'unknown' ? undefined : v.outcome === 'passed',
    durationMs: 0,
    timestamp: 0,
  };
}

function makeAssertion(id: string, overrides: Partial<SpecAssertion> = {}): SpecAssertion {
  return {
    id,
    description: `assertion ${id}`,
    category: 'element-presence',
    severity: 'info',
    target: { type: 'elementId', elementId: id },
    assertionType: 'visible',
    source: 'manual',
    reviewed: true,
    enabled: true,
    ...overrides,
  };
}

function makeGroup(id: string, assertions: SpecAssertion[]): SpecGroup {
  return {
    id,
    name: `group ${id}`,
    description: '',
    category: 'element-presence',
    assertions,
    source: 'manual',
  };
}

/** A registry row; the stubbed `findElement` never resolves it, so it only makes the registry non-empty. */
const ELEMENT: DiscoveredElement = {
  id: 'present',
  type: 'button',
  tagName: 'button',
  actions: [],
  registered: false,
  state: {
    visible: true,
    enabled: true,
    disabled: false,
    ariaDisabled: false,
    ariaBusy: false,
    focused: false,
    rect: { x: 0, y: 0, width: 10, height: 10, top: 0, right: 10, bottom: 10, left: 0 },
  },
};

describe('SpecExecutor fold', () => {
  let executor: SpecExecutor;
  let scripted: Record<string, Scripted>;
  let asserted: string[];

  beforeEach(() => {
    executor = new SpecExecutor();
    scripted = {};
    asserted = [];
    vi.spyOn(AssertionExecutor.prototype, 'assert').mockImplementation(
      async (request: AssertionRequest) => {
        const id = (request.target as SearchCriteria).idPattern as string;
        asserted.push(id);
        return assertionResult(id, scripted[id] ?? { outcome: 'passed' });
      }
    );
    vi.spyOn(AssertionExecutor.prototype, 'findElement').mockResolvedValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('groups', () => {
    it('an empty group is unknown(no_results)', async () => {
      const result = await executor.executeGroup(makeGroup('g', []));
      expect(result.outcome).toBe('unknown');
      expect(result.unknownCodes).toEqual(['no_results']);
      expect(result.outcomeCounts).toEqual({ passed: 0, failed: 0, unknown: 0 });
      expect(result.skippedCount).toBe(0);
    });

    it('an all-skipped group is unknown(no_results), its skips counted apart', async () => {
      const group = makeGroup('g', [
        makeAssertion('a', { enabled: false }),
        makeAssertion('b', { reviewed: false }),
      ]);
      const result = await executor.executeGroup(group, { skipUnreviewed: true });
      expect(result.outcome).toBe('unknown');
      expect(result.unknownCodes).toEqual(['no_results']);
      expect(result.skippedCount).toBe(2);
      expect(result.assertionResults.map((r) => r.skipReason)).toEqual(['disabled', 'filtered']);
    });

    it('one passed and one unknown(producer_not_run) is unknown, not failed', async () => {
      scripted.b = { outcome: 'unknown', code: 'producer_not_run' };
      const result = await executor.executeGroup(
        makeGroup('g', [makeAssertion('a'), makeAssertion('b')])
      );
      expect(result.outcome).toBe('unknown');
      expect(result.outcomeCounts).toEqual({ passed: 1, failed: 0, unknown: 1 });
      expect(result.unknownCodes).toEqual(['producer_not_run']);
    });

    it('stopOnFailure records the assertions after a failure as unknown(not_attempted_by_policy)', async () => {
      scripted.b = { outcome: 'failed' };
      const result = await executor.executeGroup(
        makeGroup('g', [makeAssertion('a'), makeAssertion('b'), makeAssertion('c')]),
        { stopOnFailure: true }
      );
      expect(asserted).toEqual(['a', 'b']);
      expect(result.assertionResults).toHaveLength(3);
      const c = result.assertionResults[2];
      expect(c.assertionId).toBe('c');
      expect(c.groupId).toBe('g');
      expect(c.skipped).toBe(false);
      expect(c.result?.outcome).toBe('unknown');
      expect(c.result?.code).toBe('not_attempted_by_policy');
      expect(result.outcome).toBe('failed');
      expect(result.outcomeCounts).toEqual({ passed: 1, failed: 1, unknown: 1 });
      expect(result.unknownCodes).toEqual(['not_attempted_by_policy']);
    });

    it('stopOnFailure continues past an unknown assertion', async () => {
      scripted.a = { outcome: 'unknown', code: 'input_missing' };
      const result = await executor.executeGroup(
        makeGroup('g', [makeAssertion('a'), makeAssertion('b')]),
        { stopOnFailure: true }
      );
      expect(asserted).toEqual(['a', 'b']);
      expect(result.assertionResults[1].result?.outcome).toBe('passed');
      expect(result.outcome).toBe('unknown');
      expect(result.unknownCodes).toEqual(['input_missing']);
    });
  });

  describe('conditions', () => {
    it('an exists-conditioned assertion over an empty registry is unknown(producer_not_run), folded', async () => {
      const assertion = makeAssertion('a', {
        condition: { type: 'exists', target: { type: 'elementId', elementId: 'gate' } },
      });
      const result = await executor.executeGroup(makeGroup('g', [assertion]));
      const r = result.assertionResults[0];
      expect(r.skipped).toBe(false);
      expect(r.result?.outcome).toBe('unknown');
      expect(r.result?.code).toBe('producer_not_run');
      expect(result.outcome).toBe('unknown');
      expect(result.unknownCodes).toEqual(['producer_not_run']);
      expect(result.skippedCount).toBe(0);
      expect(asserted).toEqual([]);
    });

    it('a condition not met over a populated registry is a skip (no opinion)', async () => {
      executor.updateElements([ELEMENT]);
      const assertion = makeAssertion('a', {
        condition: { type: 'exists', target: { type: 'elementId', elementId: 'gate' } },
      });
      const result = await executor.executeGroup(makeGroup('g', [assertion]));
      expect(result.assertionResults[0].skipped).toBe(true);
      expect(result.assertionResults[0].skipReason).toBe('condition_not_met');
      expect(result.outcome).toBe('unknown');
      expect(result.unknownCodes).toEqual(['no_results']);
      expect(result.skippedCount).toBe(1);
    });

    it('a condition of an unknown type is unknown(no_expectation), not evaluated as met', async () => {
      executor.updateElements([ELEMENT]);
      // A condition from a spec file written for a newer SDK: parsed JSON, so
      // no type in this build describes it.
      const condition: SpecAssertion['condition'] = JSON.parse(
        '{"type":"isFocused","target":{"type":"elementId","elementId":"gate"}}'
      );
      const assertion = makeAssertion('a', { condition });
      const result = await executor.executeGroup(makeGroup('g', [assertion]));
      expect(result.assertionResults[0].result?.code).toBe('no_expectation');
      expect(result.outcome).toBe('unknown');
      expect(asserted).toEqual([]);
    });
  });

  describe('runs', () => {
    it('an empty run is unknown(no_results)', async () => {
      const config: SpecConfig = { version: '1.0.0', groups: [] };
      const result = await executor.execute(config);
      expect(result.outcome).toBe('unknown');
      expect(result.unknownCodes).toEqual(['no_results']);
      expect(result.totalAssertions).toBe(0);
    });

    it('an all-skipped run is unknown(no_results)', async () => {
      const config: SpecConfig = {
        version: '1.0.0',
        groups: [makeGroup('g', [makeAssertion('a', { enabled: false })])],
        assertions: [makeAssertion('u', { enabled: false })],
      };
      const result = await executor.execute(config);
      expect(result.outcome).toBe('unknown');
      expect(result.unknownCodes).toEqual(['no_results']);
      expect(result.skippedCount).toBe(2);
      expect(result.totalAssertions).toBe(2);
    });

    it('folds every group and ungrouped assertion', async () => {
      scripted.u = { outcome: 'failed' };
      const config: SpecConfig = {
        version: '1.0.0',
        groups: [makeGroup('g', [makeAssertion('a')])],
        assertions: [makeAssertion('u')],
      };
      const result = await executor.execute(config);
      expect(result.outcome).toBe('failed');
      expect(result.outcomeCounts).toEqual({ passed: 1, failed: 1, unknown: 0 });
    });

    it('a run of passes is passed', async () => {
      const config: SpecConfig = {
        version: '1.0.0',
        groups: [makeGroup('g', [makeAssertion('a')])],
        assertions: [makeAssertion('u')],
      };
      const result = await executor.execute(config);
      expect(result.outcome).toBe('passed');
      expect(result.unknownCodes).toEqual([]);
    });

    it('stopOnFailure in a group records later groups and ungrouped assertions as not attempted', async () => {
      scripted.a = { outcome: 'failed' };
      const config: SpecConfig = {
        version: '1.0.0',
        groups: [makeGroup('g1', [makeAssertion('a')]), makeGroup('g2', [makeAssertion('b')])],
        assertions: [makeAssertion('u')],
      };
      const result = await executor.execute(config, { stopOnFailure: true });
      expect(asserted).toEqual(['a']);
      expect(result.groupResults[1].assertionResults[0].result?.code).toBe(
        'not_attempted_by_policy'
      );
      expect(result.ungroupedResults[0].result?.code).toBe('not_attempted_by_policy');
      expect(result.outcome).toBe('failed');
      expect(result.outcomeCounts).toEqual({ passed: 0, failed: 1, unknown: 2 });
    });

    it('stopOnFailure over ungrouped assertions continues past an unknown one', async () => {
      scripted.u1 = { outcome: 'unknown', code: 'producer_not_run' };
      const config: SpecConfig = {
        version: '1.0.0',
        groups: [],
        assertions: [makeAssertion('u1'), makeAssertion('u2')],
      };
      const result = await executor.execute(config, { stopOnFailure: true });
      expect(asserted).toEqual(['u1', 'u2']);
      expect(result.outcome).toBe('unknown');
    });
  });
});
