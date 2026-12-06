/**
 * The mutation check's verdict rule (scripts/mutation-verdict.mjs): only a
 * failure in the mutant's required file kills it (the visibility suite unless
 * another file is named), and a required file in which no test ran is
 * UNKNOWN, never a survivor.
 */
import { describe, expect, it } from 'vitest';
import { mutationVerdict } from '../scripts/mutation-verdict.mjs';

const PKG = '/work/packages/ui-bridge-scene';
const VISIBILITY = 'src/geometry/visibility.test.tsx';

/** A report in which each of `failures` failed and every file named also passed one test. */
function report(failures: Array<[file: string, name: string]>, alsoRan: string[] = [VISIBILITY]) {
  const files = new Map<string, Array<{ status: string; fullName: string }>>();
  for (const file of alsoRan) files.set(file, []);
  for (const [file, name] of failures) {
    files.set(file, [...(files.get(file) ?? []), { status: 'failed', fullName: name }]);
  }
  return {
    numFailedTests: failures.length,
    numTotalTests: 60,
    testResults: [...files].map(([file, assertionResults]) => ({
      name: `${PKG}/${file}`,
      assertionResults: [...assertionResults, { status: 'passed', fullName: 'a passing test' }],
    })),
  };
}

describe('mutation verdict', () => {
  it('does not count a failure outside the visibility suite as killing the mutant', () => {
    const v = mutationVerdict(report([['src/dev/time-control.test.tsx', 'a flaky test']]), PKG);
    expect([v.code, v.counted, v.other]).toEqual([
      1,
      [],
      ['src/dev/time-control.test.tsx > a flaky test'],
    ]);
  });

  it('passes on a visibility-suite failure and names the tests it counted', () => {
    const v = mutationVerdict(
      report([
        [VISIBILITY, 'visibility plot-7 is occluded'],
        ['src/journey.l0.test.tsx', 'journey'],
      ]),
      PKG
    );
    expect([v.code, v.counted, v.other]).toEqual([
      0,
      [`${VISIBILITY} > visibility plot-7 is occluded`],
      ['src/journey.l0.test.tsx > journey'],
    ]);
  });

  it('counts failures in the file the caller names, and only there', () => {
    const smoke = 'src/readback.smoke.test.ts';
    const failures: Array<[string, string]> = [
      [smoke, 'S-2 webgl: pose A, plot-0 drew in its region'],
      [VISIBILITY, 'visibility plot-7 is occluded'],
    ];
    const v = mutationVerdict(report(failures, [smoke]), PKG, smoke);
    expect([v.code, v.counted, v.other]).toEqual([
      0,
      [`${smoke} > S-2 webgl: pose A, plot-0 drew in its region`],
      [`${VISIBILITY} > visibility plot-7 is occluded`],
    ]);
    expect(mutationVerdict(report([], [smoke]), PKG, smoke).code).toBe(1);
  });

  it('answers UNKNOWN, not survived, when no test in the required file ran', () => {
    const missing = mutationVerdict(report([], ['src/dev/time-control.test.tsx']), PKG);
    expect([missing.code, missing.message]).toEqual([
      3,
      `UNKNOWN: no test in ${VISIBILITY} ran (it is missing from the report, or it failed to load)`,
    ]);
    // A file that failed to load is in the report with no assertion results.
    const unloaded = {
      numFailedTests: 0,
      numTotalTests: 0,
      testResults: [{ name: `${PKG}/${VISIBILITY}`, assertionResults: [] }],
    };
    expect(mutationVerdict(unloaded, PKG).code).toBe(3);
  });

  it('answers UNKNOWN for a report with no counter', () => {
    expect(mutationVerdict({ testResults: [] }, PKG).code).toBe(3);
  });
});
