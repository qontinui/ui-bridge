/**
 * The mutation check's verdict, from a vitest JSON report alone. Pure, so the
 * rule is tested (src/mutation-verdict.test.ts) apart from the mutate-and-run
 * script that applies it (scripts/mutation-check.mjs).
 *
 * The mutant is killed only when at least one test in
 * {@link REQUIRED_FILE} — the file that exercises the occluder filter — fails.
 * Failures elsewhere are listed but do not count: an unrelated flaky test must
 * not pass for a killed mutant.
 */

/** The test file a failure must come from, relative to the package. */
export const REQUIRED_FILE = 'src/geometry/visibility.test.tsx';

/**
 * @param {unknown} report the parsed vitest JSON report
 * @param {string} packageDir the package's absolute path, stripped from file names
 * @returns {{ code: 0 | 1 | 3, counted: string[], other: string[], message: string }}
 *   0 killed, 1 survived, 3 UNKNOWN (the report has no usable counter)
 */
export function mutationVerdict(report, packageDir) {
  const r =
    /** @type {{ numFailedTests?: unknown, numTotalTests?: unknown, testResults?: Array<{ name: string, assertionResults?: Array<{ status: string, fullName: string }> }> }} */ (
      report ?? {}
    );
  if (typeof r.numFailedTests !== 'number' || !Array.isArray(r.testResults)) {
    return {
      code: 3,
      counted: [],
      other: [],
      message: 'UNKNOWN: the report has no numFailedTests counter or no testResults',
    };
  }
  const prefix = packageDir.endsWith('/') ? packageDir : `${packageDir}/`;
  /** @type {string[]} */
  const counted = [];
  /** @type {string[]} */
  const other = [];
  for (const file of r.testResults) {
    const rel = file.name.startsWith(prefix) ? file.name.slice(prefix.length) : file.name;
    for (const t of file.assertionResults ?? []) {
      if (t.status !== 'failed') continue;
      (rel === REQUIRED_FILE ? counted : other).push(`${rel} > ${t.fullName}`);
    }
  }
  if (counted.length > 0) {
    return {
      code: 0,
      counted,
      other,
      message: `PASS: the mutant failed ${counted.length} test(s) in ${REQUIRED_FILE}`,
    };
  }
  return {
    code: 1,
    counted,
    other,
    message: `FAIL: the mutant survived — 0 failing tests in ${REQUIRED_FILE} (${other.length} elsewhere, not counted; ${String(r.numTotalTests ?? '?')} tests ran)`,
  };
}
