/**
 * The mutation check's verdict, from a vitest JSON report alone. Pure, so the
 * rule is tested (src/mutation-verdict.test.ts) apart from the mutate-and-run
 * script that applies it (scripts/mutation-check.mjs).
 *
 * Each mutant names the tests it must fail: a required file (the file that
 * exercises the mutated code) and `kills`, the full names of the tests there
 * it was measured to fail, each matched exactly. The mutant is killed only
 * when at least one of THOSE tests fails. Every other failure, in the
 * required file or elsewhere, is listed but does not count: a flaky test the
 * mutant never touches must not pass for a killed mutant. The named tests that
 * did not fail are listed too, so a run shows whether the mutant still kills
 * exactly what it was measured to. When none of the named tests ran at all
 * (the file is missing from the report, failed to load, or none of its tests
 * has a name `kills` holds any more), the verdict is UNKNOWN, never
 * "survived".
 */

/**
 * @typedef {object} MutantTests
 * @property {string} requiredFile the test file a kill must come from, relative to the package (non-empty)
 * @property {[string, ...string[]]} kills the full names (vitest's `fullName`) of the tests there the mutant must fail: one or more, each non-empty
 */

/**
 * @param {unknown} report the parsed vitest JSON report
 * @param {string} packageDir the package's absolute path, stripped from file names
 * @param {MutantTests} mutant the tests the mutant must fail
 * @returns {{ code: 0 | 1 | 3, counted: string[], missed: string[], other: string[], message: string }}
 *   0 killed, 1 survived, 3 UNKNOWN (the report has no usable counter, or none
 *   of the tests the mutant must fail ran). `counted` holds the named tests
 *   that failed, `missed` the named tests that did not (passed, skipped, or
 *   absent from the report), and `other` every other failure.
 */
export function mutationVerdict(report, packageDir, mutant) {
  const { requiredFile, kills } = mutant;
  const named = new Set(kills);
  const r =
    /** @type {{ numFailedTests?: unknown, numTotalTests?: unknown, testResults?: Array<{ name: string, assertionResults?: Array<{ status: string, fullName: string }> }> }} */ (
      report ?? {}
    );
  if (typeof r.numFailedTests !== 'number' || !Array.isArray(r.testResults)) {
    return {
      code: 3,
      counted: [],
      missed: [...kills],
      other: [],
      message: 'UNKNOWN: the report has no numFailedTests counter or no testResults',
    };
  }
  const prefix = packageDir.endsWith('/') ? packageDir : `${packageDir}/`;
  /** @type {string[]} */
  const counted = [];
  /** @type {string[]} */
  const other = [];
  /** @type {Set<string>} */
  const failed = new Set();
  let ran = 0;
  for (const file of r.testResults) {
    const rel = file.name.startsWith(prefix) ? file.name.slice(prefix.length) : file.name;
    for (const t of file.assertionResults ?? []) {
      const mustFail = rel === requiredFile && named.has(t.fullName);
      if (mustFail && (t.status === 'passed' || t.status === 'failed')) ran++;
      if (t.status !== 'failed') continue;
      if (mustFail) failed.add(t.fullName);
      (mustFail ? counted : other).push(`${rel} > ${t.fullName}`);
    }
  }
  const missed = kills.filter((fullName) => !failed.has(fullName));
  const tests = `the ${kills.length} tests in ${requiredFile} it must fail`;
  if (counted.length > 0) {
    return {
      code: 0,
      counted,
      missed,
      other,
      message: `PASS: the mutant failed ${counted.length} of ${tests}`,
    };
  }
  if (ran === 0) {
    return {
      code: 3,
      counted,
      missed,
      other,
      message: `UNKNOWN: none of ${tests} ran (the file is missing from the report, failed to load, or none of its tests has a name the mutant names)`,
    };
  }
  return {
    code: 1,
    counted,
    missed,
    other,
    message: `FAIL: the mutant survived — ${ran} of ${tests} ran and none failed (${other.length} other failure(s), not counted; ${String(r.numTotalTests ?? '?')} tests ran)`,
  };
}
