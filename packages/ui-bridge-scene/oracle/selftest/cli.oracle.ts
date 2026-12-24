/** The pure parts of the command line: the verdict's UNKNOWN rules and the burn-in counts. */
import { describe, expect, it } from 'vitest';
import { burnIn, verdict } from '../../scripts/scene-oracle.mjs';

const report = (bank: { case: string; outcome: string; fingerprint?: string }[] = []) => ({
  outcome: 'COMPLETE',
  header: { sha: 'a', bridgeHash: 'b', truthHash: 't', bankHash: 'k' },
  bank: { total: bank.length, cases: bank },
  families: { basic: { lane: 'L0', verdict: 'PASS', unknownRate: 0 } },
});
const pass = { case: 'basic/x', outcome: 'PASS' };
const fail = { case: 'basic/y', outcome: 'FAIL', fingerprint: 'f' };

describe('verdict', () => {
  it('passes a clean bank', () => {
    expect(verdict({ report: report([pass]) }, { sha: 'a', known: [] })).toMatchObject({
      conformance: 'success',
      regression: 'success',
    });
  });

  it('keeps a known failure out of the ratchet, not out of conformance', () => {
    const known = [{ case: 'basic/y', fingerprint: 'f' }];
    expect(verdict({ report: report([pass, fail]) }, { sha: 'a', known })).toMatchObject({
      conformance: 'failure',
      regression: 'success',
    });
    expect(verdict({ report: report([pass, fail]) }, { sha: 'a', known: [] })).toMatchObject({
      regression: 'failure',
    });
  });

  it.each([
    ['a missing artifact', { unknown: 'artifact missing' }, { sha: 'a' }],
    ['another sha', { report: report([pass]) }, { sha: 'z' }],
    ['a newer main run', { report: report([pass]) }, { sha: 'a', newestSha: 'z' }],
    ['a short count', { report: report([pass]) }, { sha: 'a', floor: 2 }],
    ['no case at all', { report: report([]) }, { sha: 'a' }],
    [
      'an UNKNOWN family',
      { report: { ...report([pass]), families: { basic: { lane: 'L0', verdict: 'UNKNOWN' } } } },
      { sha: 'a' },
    ],
    [
      'a broken comparator',
      { report: { ...report([pass]), outcome: 'SELFTEST_FAIL' } },
      { sha: 'a' },
    ],
  ])('reads UNKNOWN on %s', (_name, input, context) => {
    expect(verdict(input, { ...context, known: [] })).toMatchObject({
      conformance: 'unknown',
      regression: 'unknown',
    });
  });
});

describe('burn-in', () => {
  it('counts a flip only at constant inputs', () => {
    const runs = [
      { createdAt: '2026-01-01T00:00:00Z', report: report([pass]) },
      { createdAt: '2026-01-02T00:00:00Z', report: report([{ ...pass, outcome: 'FAIL' }]) },
      { createdAt: '2026-01-03T00:00:00Z', report: null },
    ];
    expect(burnIn(runs)).toMatchObject({
      runs: 3,
      judged: 2,
      days: 2,
      spanDays: 1,
      flipsAtConstantInputs: 1,
    });
  });
});
