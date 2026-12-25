// @vitest-environment node
/**
 * The mutation check's verdict rule (scripts/mutation-verdict.mjs): only a
 * failure of a test the mutant must fail — one in its required file whose full
 * name is one of its kills (scripts/mutants.mjs) — kills it, and a mutant none
 * of whose tests ran is UNKNOWN, never a survivor. Exit codes: 0 killed,
 * 1 survived, 3 UNKNOWN.
 *
 * Then each mutant's kills, held to the names its suite really declares, as
 * vitest collects them (scripts/test-names.mjs): were every test in its
 * required file to fail, the verdict would count exactly its kills.
 */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { beforeAll, describe, expect, it } from 'vitest';
import { MUTANTS, type Mutant } from '../scripts/mutants.mjs';
import { mutationVerdict } from '../scripts/mutation-verdict.mjs';

const PKG = '/work/packages/ui-bridge-scene';
const VISIBILITY = 'src/geometry/visibility.test.tsx';
const SMOKE = 'src/readback.smoke.test.ts';
const OCCLUDER = MUTANTS['occluder-filter'];
const STABILITY = MUTANTS['readback-stability'];
/** The scene oracle's own mutants, which scripts/mutation-check.mjs also runs by name. */
const ORACLE_MUTANTS = JSON.parse(
  readFileSync(new URL('../oracle/mutants.json', import.meta.url), 'utf8')
) as Record<string, Mutant>;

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
const LANES = {
  webgl: 'lane a (WebGL2 on SwiftShader)',
  webgpu: 'lane c (WebGPU on SwiftShader-Vulkan)',
  'webgpu-gl': 'lane c (WebGPU on SwiftShader-Vulkan)',
} as const;
const FLICKER = (leg: keyof typeof LANES, status: Result[2]): Result => [
  SMOKE,
  `${LANES[leg]} leg ${leg} S-6 ${leg}: a scene that never renders the same twice reads UNKNOWN, with both hashes`,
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
      `${LANES.webgl} leg webgl S-2 webgl: pose A, plot-0 drew in its region`,
      'failed',
    ];
    const v = mutationVerdict(report([FLICKER('webgl', 'passed'), flake]), PKG, STABILITY);
    expect([v.code, v.counted, v.other]).toEqual([1, [], [`${SMOKE} > ${flake[1]}`]]);
    expect(v.message).toBe(
      `FAIL: the mutant survived — 1 of the 3 tests in ${SMOKE} it must fail ran and none failed (1 other failure(s), not counted; 2 tests ran)`
    );
  });

  it('matches a name exactly: a test whose name only contains a kill is not counted', () => {
    const longer: Result = [VISIBILITY, `${OCCLUDED[1]}, and another thing`, 'failed'];
    const v = mutationVerdict(report([OCCLUDED, longer]), PKG, OCCLUDER);
    expect([v.code, v.counted, v.other]).toEqual([1, [], [`${VISIBILITY} > ${longer[1]}`]]);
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
    expect(v.message).toBe(
      `PASS: the mutant failed 1 of the 6 tests in ${VISIBILITY} it must fail`
    );
  });

  it('counts each named test that failed, on every leg, and lists each that did not', () => {
    const v = mutationVerdict(
      report([
        FLICKER('webgl', 'failed'),
        FLICKER('webgpu', 'failed'),
        FLICKER('webgpu-gl', 'passed'),
      ]),
      PKG,
      STABILITY
    );
    expect([v.code, v.counted, v.missed, v.other]).toEqual([
      0,
      [
        `${SMOKE} > ${FLICKER('webgl', 'failed')[1]}`,
        `${SMOKE} > ${FLICKER('webgpu', 'failed')[1]}`,
      ],
      [FLICKER('webgpu-gl', 'passed')[1]],
      [],
    ]);
  });

  it('answers UNKNOWN, not survived, when none of the tests the mutant must fail ran', () => {
    const missing = mutationVerdict(
      report([['src/dev/time-control.test.tsx', 'a test', 'passed']]),
      PKG,
      OCCLUDER
    );
    expect([missing.code, missing.message, missing.missed]).toEqual([
      3,
      `UNKNOWN: none of the 6 tests in ${VISIBILITY} it must fail ran (the file is missing from the report, failed to load, or none of its tests has a name the mutant names)`,
      OCCLUDER.kills,
    ]);
    // A file that failed to load is in the report with no assertion results.
    const unloaded = {
      numFailedTests: 0,
      numTotalTests: 0,
      testResults: [{ name: `${PKG}/${VISIBILITY}`, assertionResults: [] }],
    };
    expect(mutationVerdict(unloaded, PKG, OCCLUDER).code).toBe(3);
    // A required file that ran, but no test of which the kills name: a
    // renamed test, say. A skipped one did not run either.
    const unnamed = report([
      [VISIBILITY, 'visibility gives zero entities an empty list and no element rows', 'failed'],
      [VISIBILITY, OCCLUDED[1], 'skipped'],
    ]);
    expect(mutationVerdict(unnamed, PKG, OCCLUDER).code).toBe(3);
  });

  it('oracle suite: a named oracle test that failed kills its mutant', () => {
    const mutant = ORACLE_MUTANTS['oracle-pick-offset'];
    const [kill] = mutant.kills;
    const v = mutationVerdict(report([[mutant.requiredFile, kill, 'failed']]), PKG, mutant);
    expect([v.code, v.counted]).toEqual([0, [`${mutant.requiredFile} > ${kill}`]]);
  });

  it('oracle suite: a mutant none of its named tests fails on survives', () => {
    const mutant = ORACLE_MUTANTS['oracle-pick-distance'];
    expect(mutant.survives).toMatch(/SB-C6/);
    const v = mutationVerdict(
      report([
        ...mutant.kills.map((kill): Result => [mutant.requiredFile, kill, 'passed']),
        ['oracle/selftest/time.bridge.oracle.ts', 'another oracle test', 'failed'],
      ]),
      PKG,
      mutant
    );
    expect([v.code, v.counted, v.other.length]).toEqual([1, [], 1]);
  });

  it('answers UNKNOWN for a report with no counter', () => {
    expect(mutationVerdict({ testResults: [] }, PKG, OCCLUDER).code).toBe(3);
  });
});

const PACKAGE_DIR = fileURLToPath(new URL('..', import.meta.url));
/** Each suite's config: the one that collects a mutant's required file. */
const CONFIGS = {
  unit: 'vitest.config.ts',
  smoke: 'vitest.smoke.config.ts',
  oracle: 'vitest.oracle.config.ts',
} as const;
const ALL_MUTANTS: Record<string, Mutant> = { ...MUTANTS, ...ORACLE_MUTANTS };

/**
 * The full name of every test `file` declares, as vitest collects it under
 * `suite`'s config (scripts/test-names.mjs), in a process of its own. Its env
 * drops this worker's VITEST_* variables, since that vitest is not a worker of
 * this one, and UI_BRIDGE_REQUIRE_CHROMIUM: a missing Chromium skips a smoke,
 * never renames one.
 */
async function declaredNames(suite: keyof typeof CONFIGS, file: string): Promise<string[]> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('VITEST')) delete env[key];
  delete env.UI_BRIDGE_REQUIRE_CHROMIUM;
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['scripts/test-names.mjs', CONFIGS[suite], file],
    { cwd: PACKAGE_DIR, env, maxBuffer: 16 * 1024 * 1024, timeout: 120_000 }
  );
  return JSON.parse(stdout) as string[];
}

describe("each mutant's kills, against the names its suite declares", () => {
  const declared = new Map<string, string[]>();
  beforeAll(async () => {
    const files = new Map(Object.values(ALL_MUTANTS).map((m) => [m.requiredFile, m.suite]));
    await Promise.all(
      [...files].map(async ([file, suite]) => {
        declared.set(file, await declaredNames(suite, file));
      })
    );
  }, 300_000);

  it.each(Object.keys(ALL_MUTANTS))(
    '%s: were every declared test to fail, the verdict would count exactly its kills',
    (name) => {
      const mutant = ALL_MUTANTS[name];
      const names = declared.get(mutant.requiredFile) ?? [];
      expect(names.length).toBeGreaterThan(0);
      const allFailed = mutationVerdict(
        report(names.map((fullName): Result => [mutant.requiredFile, fullName, 'failed'])),
        PKG,
        mutant
      );
      const counted = allFailed.counted.map((entry) =>
        entry.slice(`${mutant.requiredFile} > `.length)
      );
      // Every declared test it would count is one it was measured to fail...
      expect(counted.filter((fullName) => !mutant.kills.includes(fullName))).toEqual([]);
      // ...and every test it was measured to fail is declared, exactly once.
      expect(allFailed.missed).toEqual([]);
      expect([counted.length, new Set(mutant.kills).size]).toEqual([
        mutant.kills.length,
        mutant.kills.length,
      ]);
    }
  );
});
