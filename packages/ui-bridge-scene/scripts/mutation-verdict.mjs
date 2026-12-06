/**
 * The mutation check's verdict, from a vitest JSON report alone. Pure, so the
 * rule is tested (src/mutation-verdict.test.ts) apart from the mutate-and-run
 * script that applies it (scripts/mutation-check.mjs).
 *
 * Each mutant names the tests it must fail: a required file (the file that
 * exercises the mutated code) and the patterns a killing test's full name
 * matches there. The mutant is killed only when at least one of THOSE tests
 * fails. Every other failure, in the required file or elsewhere, is listed but
 * does not count: a flaky test the mutant never touches must not pass for a
 * killed mutant. When none of those tests ran at all (the file is missing from
 * the report, failed to load, or no test name matches a pattern any more), the
 * verdict is UNKNOWN, never "survived".
 */

/**
 * @typedef {object} MutantTests
 * @property {string} requiredFile the test file a kill must come from, relative to the package
 * @property {RegExp[]} kills the patterns a killing test's full name matches (any one)
 */

/**
 * @param {unknown} report the parsed vitest JSON report
 * @param {string} packageDir the package's absolute path, stripped from file names
 * @param {MutantTests} mutant the tests the mutant must fail
 * @returns {{ code: 0 | 1 | 3, counted: string[], other: string[], message: string }}
 *   0 killed, 1 survived, 3 UNKNOWN (the report has no usable counter, or none
 *   of the tests the mutant must fail ran)
 */
export function mutationVerdict(report, packageDir, mutant) {
  const { requiredFile, kills } = mutant;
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
      const mustFail = rel === requiredFile && kills.some((kill) => kill.test(t.fullName));
      if (mustFail && (t.status === 'passed' || t.status === 'failed')) ran++;
      if (t.status !== 'failed') continue;
      (mustFail ? counted : other).push(`${rel} > ${t.fullName}`);
    }
  }
  const named = `the tests in ${requiredFile} it must fail (${kills.map(String).join(', ')})`;
  if (counted.length > 0) {
    return {
      code: 0,
      counted,
      other,
      message: `PASS: the mutant failed ${counted.length} of ${named}`,
    };
  }
  if (ran === 0) {
    return {
      code: 3,
      counted,
      other,
      message: `UNKNOWN: none of ${named} ran (the file is missing from the report, failed to load, or no test name matches)`,
    };
  }
  return {
    code: 1,
    counted,
    other,
    message: `FAIL: the mutant survived — ${ran} of ${named} ran and none failed (${other.length} other failure(s), not counted; ${String(r.numTotalTests ?? '?')} tests ran)`,
  };
}
