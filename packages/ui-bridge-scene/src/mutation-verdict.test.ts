/**
 * The mutation check's verdict rule (scripts/mutation-verdict.mjs): only a
 * failure in the visibility suite kills the occluder-filter mutant.
 */
import { describe, expect, it } from 'vitest';
import { mutationVerdict } from '../scripts/mutation-verdict.mjs';

const PKG = '/work/packages/ui-bridge-scene';

function report(failures: Array<[file: string, name: string]>) {
  const files = new Map<string, Array<{ status: string; fullName: string }>>();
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
        ['src/geometry/visibility.test.tsx', 'visibility plot-7 is occluded'],
        ['src/journey.l0.test.tsx', 'journey'],
      ]),
      PKG
    );
    expect([v.code, v.counted, v.other]).toEqual([
      0,
      ['src/geometry/visibility.test.tsx > visibility plot-7 is occluded'],
      ['src/journey.l0.test.tsx > journey'],
    ]);
  });

  it('answers UNKNOWN for a report with no counter', () => {
    expect(mutationVerdict({ testResults: [] }, PKG).code).toBe(3);
  });
});
