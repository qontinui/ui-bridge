/**
 * The mutation check's verdict rule (scripts/mutation-verdict.mjs): only a
 * failure of a test the mutant must fail — one in its required file whose name
 * matches one of its patterns (scripts/mutants.mjs) — kills it, and a mutant
 * none of whose tests ran is UNKNOWN, never a survivor. Exit codes: 0 killed,
 * 1 survived, 3 UNKNOWN.
 */
import { describe, expect, it } from 'vitest';
import { MUTANTS } from '../scripts/mutants.mjs';
import { mutationVerdict } from '../scripts/mutation-verdict.mjs';

const PKG = '/work/packages/ui-bridge-scene';
const VISIBILITY = 'src/geometry/visibility.test.tsx';
const SMOKE = 'src/readback.smoke.test.ts';
const OCCLUDER = MUTANTS['occluder-filter'];
const STABILITY = MUTANTS['readback-stability'];

type Result = [file: string, name: string, status: 'passed' | 'failed' | 'skipped'];

/** A report of `results`. */
function report(results: Result[]) {
  const files = new Map<string, Array<{ status: string; fullName: string }>>();
  for (const [file, fullName, status] of results) {
    files.set(file, [...(files.get(file) ?? []), { status, fullName }]);
  }
  return {
    numFailedTests: results.filter(([, , status]) => status === 'failed').length,
    numTotalTests: results.length,
    testResults: [...files].map(([file, assertionResults]) => ({
      name: `${PKG}/${file}`,
      assertionResults,
    })),
  };
}

const OCCLUDED: Result = [
  VISIBILITY,
  'visibility pose A: plot-7 is occluded by occluder-wall at 100%',
  'passed',
];
const FLICKER = (leg: string, status: Result[2]): Result => [
  SMOKE,
  `lane a (WebGL2 on SwiftShader) leg ${leg} S-6 ${leg}: a scene that never renders the same twice reads UNKNOWN, with both hashes`,
  status,
];

describe('mutation verdict', () => {
  it('does not count a failure outside the required file as killing the mutant', () => {
    const v = mutationVerdict(
      report([OCCLUDED, ['src/dev/time-control.test.tsx', 'a flaky test', 'failed']]),
      PKG,
      OCCLUDER
    );
    expect([v.code, v.counted, v.other]).toEqual([
      1,
      [],
      ['src/dev/time-control.test.tsx > a flaky test'],
    ]);
  });

  it('does not count a failure in the required file that the mutant need not fail', () => {
    // A flake in S-2 is not a kill for the stability mutant, which only S-6's
    // flicker case can catch.
    const flake: Result = [
      SMOKE,
      'lane a (WebGL2 on SwiftShader) leg webgl S-2 webgl: pose A, plot-0 drew in its region',
      'failed',
    ];
    const v = mutationVerdict(report([FLICKER('webgl', 'passed'), flake]), PKG, STABILITY);
    expect([v.code, v.counted, v.other]).toEqual([1, [], [`${SMOKE} > ${flake[1]}`]]);
    expect(v.message).toMatch(/^FAIL: the mutant survived — 1 of the tests in /);
  });

  it('passes on a failure of a test the mutant must fail, and names what it counted', () => {
    const killed: Result = [OCCLUDED[0], OCCLUDED[1], 'failed'];
    const v = mutationVerdict(
      report([killed, ['src/journey.l0.test.tsx', 'journey', 'failed']]),
      PKG,
      OCCLUDER
    );
    expect([v.code, v.counted, v.other]).toEqual([
      0,
      [`${VISIBILITY} > ${OCCLUDED[1]}`],
      ['src/journey.l0.test.tsx > journey'],
    ]);
  });

  it('counts only the tests the patterns name, on every leg', () => {
    const v = mutationVerdict(
      report([
        FLICKER('webgl', 'failed'),
        FLICKER('webgpu', 'failed'),
        FLICKER('webgpu-gl', 'passed'),
      ]),
      PKG,
      STABILITY
    );
    expect([v.code, v.counted.length, v.other]).toEqual([0, 2, []]);
  });

  it('answers UNKNOWN, not survived, when none of the tests the mutant must fail ran', () => {
    const missing = mutationVerdict(
      report([['src/dev/time-control.test.tsx', 'a test', 'passed']]),
      PKG,
      OCCLUDER
    );
    expect([missing.code, missing.message]).toEqual([
      3,
      `UNKNOWN: none of the tests in ${VISIBILITY} it must fail (/occlud/) ran (the file is missing from the report, failed to load, or no test name matches)`,
    ]);
    // A file that failed to load is in the report with no assertion results.
    const unloaded = {
      numFailedTests: 0,
      numTotalTests: 0,
      testResults: [{ name: `${PKG}/${VISIBILITY}`, assertionResults: [] }],
    };
    expect(mutationVerdict(unloaded, PKG, OCCLUDER).code).toBe(3);
    // A required file that ran, but no test of which the patterns name: a
    // renamed test, say. A skipped one did not run either.
    const unnamed = report([
      [VISIBILITY, 'visibility gives zero entities an empty list and no element rows', 'failed'],
      [VISIBILITY, 'visibility pose A: plot-7 is occluded by occluder-wall at 100%', 'skipped'],
    ]);
    expect(mutationVerdict(unnamed, PKG, OCCLUDER).code).toBe(3);
  });

  it('answers UNKNOWN for a report with no counter', () => {
    expect(mutationVerdict({ testResults: [] }, PKG, OCCLUDER).code).toBe(3);
  });
});

/** A smoke case's full name, as vitest reports it, on the WebGL2 leg. */
const smoke = (name: string) => `lane a (WebGL2 on SwiftShader) leg webgl ${name}`;

/**
 * Each mutant's patterns against full test names its kills were measured on
 * (the names of the tests that failed under it), and names they must not
 * reach: a pattern that stopped matching would make the mutant UNKNOWN, and
 * one that reached too far would let an unrelated failure kill it.
 */
const PATTERNS: Array<[keyof typeof MUTANTS, string[], string[]]> = [
  [
    'occluder-filter',
    [
      'visibility pose A: plot-7 is occluded by occluder-wall at 100%',
      'visibility pose A: plot-0 to plot-6 visible, with no occluder (the ground behind them is none)',
      'visibility reads a half-covered entity visible, with occludedPct strictly between 0 and 100',
      'visibility names an unregistered occluder by its three.js name',
      "visibility names an unregistered occluder whose name is '' by its type",
      'visibility still lets a transparent material at full opacity occlude',
    ],
    ['visibility gives zero entities an empty list and no element rows'],
  ],
  [
    'readback-ablation',
    [
      smoke('S-2 webgl: pose A, plot-0 drew in its region'),
      smoke('S-3 webgl: pose B, occluder-wall drew in its region'),
      smoke('S-6 webgl: a scene that never renders the same twice reads UNKNOWN, with both hashes'),
      smoke(
        'S-7 webgl: a DOM panel over plot-3 occludes it by name, and the readback still sees it drawn'
      ),
    ],
    [smoke('readback_unavailable webgl: the GPU lost before the request is refused, with no hash')],
  ],
  [
    'readback-loss',
    [
      smoke('readback_unavailable webgl: the GPU lost before the request is refused, with no hash'),
      smoke(
        "readback_unavailable webgl: the GPU lost inside the readback's own render is refused, with no hash"
      ),
    ],
    [smoke('S-2 webgl: pose A, plot-0 drew in its region')],
  ],
  [
    'readback-stability',
    [smoke('S-6 webgl: a scene that never renders the same twice reads UNKNOWN, with both hashes')],
    [smoke('S-2 webgl: pose A, plot-0 drew in its region')],
  ],
  [
    'readback-read-order',
    [
      smoke('S-2 webgl: pose A, plot-3 drew in its region'),
      'lane c (WebGPU on SwiftShader-Vulkan) leg webgpu-gl S-3 webgpu-gl: pose B, plot-9 drew in its region',
    ],
    [smoke('S-6 webgl: a scene that never renders the same twice reads UNKNOWN, with both hashes')],
  ],
];

describe("each mutant's patterns", () => {
  it.each(PATTERNS)(
    '%s names the tests it was measured to fail, and no others',
    (name, hits, misses) => {
      const { kills } = MUTANTS[name];
      const matched = (fullName: string) => kills.some((kill) => kill.test(fullName));
      expect(hits.filter((fullName) => !matched(fullName))).toEqual([]);
      expect(misses.filter(matched)).toEqual([]);
    }
  );
});
