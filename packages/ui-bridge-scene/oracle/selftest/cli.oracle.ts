/** The pure parts of the command line: the verdict's UNKNOWN rules and the burn-in counts. */
import { describe, expect, it } from 'vitest';
import { burnIn, certification, verdict } from '../../scripts/scene-oracle.mjs';
import { heldoutFamily } from '../harness/heldout';

const decided = { lane: 'L0', verdict: 'PASS', unknownRate: 0 };
const families = Object.fromEntries(
  ['basic', 'district', 'adversarial-geometry', 'entities-actions'].map((f) => [f, decided])
);
const report = (bank: { case: string; outcome: string; fingerprint?: string }[] = []) => ({
  mode: 'main',
  outcome: 'COMPLETE',
  header: { sha: 'a', bridgeHash: 'b', truthHash: 't', bankHash: 'k' },
  bank: { total: bank.length, cases: bank },
  families,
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
      {
        report: {
          ...report([pass]),
          families: { ...families, basic: { lane: 'L0', verdict: 'UNKNOWN' } },
        },
      },
      { sha: 'a' },
    ],
    ['a main run with no families', { report: { ...report([pass]), families: {} } }, { sha: 'a' }],
    [
      'a main run missing one family',
      { report: { ...report([pass]), families: { basic: decided } } },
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

describe('heldout family', () => {
  const bank = [{ family: 'basic', id: 'x', cluster: 'f' }];

  it('is named, not inferred', () => {
    expect(() => heldoutFamily('f', {}, bank, [])).toThrow(/--family/);
    expect(heldoutFamily('f', { family: 'basic' }, bank, [])).toBe('basic');
  });

  it('must agree with the cluster the bank or the known list records', () => {
    expect(() => heldoutFamily('f', { family: 'district' }, bank, [])).toThrow(/basic/);
    const known = [{ case: 'district/y', fingerprint: 'g' }];
    expect(() => heldoutFamily('g', { family: 'basic' }, [], known)).toThrow(/district/);
    expect(() => heldoutFamily('h', { family: 'basic', case: 'district/y' }, [], [])).toThrow(
      /district/
    );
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

describe('certification', () => {
  const KILLED = Array.from({ length: 8 }, (_, i) => `m${i}`);
  const mutants = {
    ...Object.fromEntries(KILLED.map((name) => [name, { requiredFile: 'sweep' }])),
    kept: { requiredFile: 'sweep', survives: 'why' },
  };
  const kills = [
    ...KILLED.map((name) => ({
      name,
      exit: 0,
      killed: true,
      declaredSurvivor: false,
      ok: true,
    })),
    { name: 'kept', exit: 1, killed: false, declaredSurvivor: true, ok: true },
  ];
  const context = { families: ['basic'], mutants, files: ['selftest/a.oracle.ts'] };
  const suiteOf = (oracle: { control: string; family: string }[], success = true, exit = 0) => ({
    exit,
    success,
    testResults: [
      {
        name: 'D:/x/oracle/selftest/a.oracle.ts',
        assertionResults: oracle.map((r) => ({
          status: 'passed',
          meta: { oracle: [{ ...r, counts: '1/1' }] },
        })),
      },
    ],
  });
  /** Written out here, so a control dropped from the script fails this file. */
  const OWED_PER_FAMILY = [
    'ceiling',
    'twin agreement',
    'degenerate empty',
    'degenerate all-visible',
    'degenerate all-hidden',
    'degenerate full-canvas',
    'degenerate at-origin',
    'degenerate one-frame-stale',
    'degenerate ids-shuffled',
    'degenerate bounds-shifted-1px',
    'degenerate occludedPct-50',
    'degenerate actions-do-nothing',
    'metamorphic rename-ids',
    'metamorphic permute-order',
    'metamorphic rigid-move',
    'metamorphic far-occluder',
    'metamorphic hide-entity',
    'peeking canary',
    'determinism',
  ];
  const OWED_ONCE = [
    'hand anchor pose-B plot-5',
    'hand anchor pose-B plot-6',
    'hand anchor half panel',
    'self-mutant rounding-mode',
    'self-mutant y-flip-dropped',
    'self-mutant near-clip-skipped',
    'self-mutant nearest-hit-inverted',
    'metamorphic rename-ids can fail',
    'metamorphic permute-order can fail',
    'metamorphic rigid-move can fail',
    'metamorphic far-occluder can fail',
    'metamorphic hide-entity can fail',
    'independence',
    'twin hand-derived tests',
    'detection inputs are current',
    'honesty canary (ceiling)',
    'honesty canary (real)',
    'in-run sentinels',
  ];
  /** Every control the empty run says is missing, recorded. */
  const everything = certification(suiteOf([]), kills, { ...context, files: [] }).lines.flatMap(
    (line) => {
      const m = /^NOT PASSED (\S+) \| (.+)$/.exec(line);
      return m ? [{ family: m[1], control: m[2] }] : [];
    }
  );

  it('holds when every control is recorded and every mutant did as declared', () => {
    const own = everything.filter((r) => r.family === 'basic').map((r) => r.control);
    const whole = everything.filter((r) => r.family === '*').map((r) => r.control);
    expect(own).toEqual(OWED_PER_FAMILY);
    expect(whole).toEqual([...OWED_ONCE, ...KILLED.map((name) => `detection ${name}`)]);
    expect(certification(suiteOf(everything), kills, context).ok).toBe(true);
  });

  it.each(everything)('refuses without $control for $family', (missing) => {
    const rest = everything.filter((r) => r !== missing);
    expect(certification(suiteOf(rest), kills, context).ok).toBe(false);
  });

  it('refuses a failing test, a mutant that did not run, or too few kills', () => {
    const suite = suiteOf(everything);
    expect(certification(suiteOf(everything, false), kills, context).ok).toBe(false);
    expect(certification(suite, kills.slice(1), context).ok).toBe(false);
    const undecided = [{ ...kills[0], killed: false, ok: false }, ...kills.slice(1)];
    expect(certification(suite, undecided, context).ok).toBe(false);
    const seven = Object.fromEntries(Object.entries(mutants).slice(1));
    const few = { ...context, mutants: seven };
    expect(certification(suite, kills.slice(1), few).ok).toBe(false);
    expect(certification(suite, kills, { ...context, families: [] }).ok).toBe(false);
  });

  it('never reports a survivor whose run was not decided as one that survived', () => {
    const undecided = kills.map((k) => (k.name === 'kept' ? { ...k, exit: 3, ok: false } : k));
    const { lines, ok } = certification(suiteOf(everything), undecided, context);
    expect(ok).toBe(false);
    expect(lines).toContain('NOT PASSED * | bridge mutant kept | not decided as declared (exit 3)');
  });

  it('counts no record of a test that did not pass', () => {
    const suite = suiteOf(everything);
    suite.testResults[0].assertionResults[0].status = 'skipped';
    expect(certification(suite, kills, context).ok).toBe(false);
  });

  it('refuses when a self-test file on disk did not run', () => {
    const files = [...context.files, 'selftest/b.oracle.ts'];
    const { lines, ok } = certification(suiteOf(everything), kills, { ...context, files });
    expect(ok).toBe(false);
    expect(lines).toContain('NOT PASSED * | self-test file selftest/b.oracle.ts | did not run');
  });

  it('refuses a skipped test that carries no control, and a suite that exits nonzero', () => {
    const suite = suiteOf(everything);
    const bare = { status: 'skipped', meta: { oracle: [] } };
    suite.testResults[0].assertionResults.push(bare);
    expect(certification(suite, kills, context).ok).toBe(false);
    expect(certification(suiteOf(everything, true, 1), kills, context).ok).toBe(false);
  });
});
