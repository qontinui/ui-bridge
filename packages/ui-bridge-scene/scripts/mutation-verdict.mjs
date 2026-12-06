/**
 * The mutation check's verdict, from a vitest JSON report alone. Pure, so the
 * rule is tested (src/mutation-verdict.test.ts) apart from the mutate-and-run
 * script that applies it (scripts/mutation-check.mjs).
 *
 * The mutant is killed only when at least one test in the required file — the
 * file that exercises the mutated code, {@link REQUIRED_FILE} unless the
 * caller names another — fails. Failures elsewhere are listed but do not
 * count: an unrelated flaky test must not pass for a killed mutant. When no
 * test in the required file ran at all (the file is missing from the report,
 * or it failed to load), the verdict is UNKNOWN, never "survived".
 */

/** The occluder-filter mutant's test file, relative to the package: the default. */
export const REQUIRED_FILE = 'src/geometry/visibility.test.tsx';

/**
 * @param {unknown} report the parsed vitest JSON report
 * @param {string} packageDir the package's absolute path, stripped from file names
 * @param {string} [requiredFile] the test file a failure must come from, relative to the package
 * @returns {{ code: 0 | 1 | 3, counted: string[], other: string[], message: string }}
 *   0 killed, 1 survived, 3 UNKNOWN (the report has no usable counter, or no
 *   test in the required file ran)
 */
export function mutationVerdict(report, packageDir, requiredFile = REQUIRED_FILE) {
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
  let ran = 0;
  for (const file of r.testResults) {
    const rel = file.name.startsWith(prefix) ? file.name.slice(prefix.length) : file.name;
    for (const t of file.assertionResults ?? []) {
      if (rel === requiredFile && (t.status === 'passed' || t.status === 'failed')) ran++;
      if (t.status !== 'failed') continue;
      (rel === requiredFile ? counted : other).push(`${rel} > ${t.fullName}`);
    }
  }
  if (counted.length > 0) {
    return {
      code: 0,
      counted,
      other,
      message: `PASS: the mutant failed ${counted.length} test(s) in ${requiredFile}`,
    };
  }
  if (ran === 0) {
    return {
      code: 3,
      counted,
      other,
      message: `UNKNOWN: no test in ${requiredFile} ran (it is missing from the report, or it failed to load)`,
    };
  }
  return {
    code: 1,
    counted,
    other,
    message: `FAIL: the mutant survived — 0 failing tests in ${requiredFile} (${other.length} elsewhere, not counted; ${String(r.numTotalTests ?? '?')} tests ran)`,
  };
}
