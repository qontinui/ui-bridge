import { isRecord, nonEmptyString, returnedFailureError } from './action-outcome.js';
import type { CliActionError } from './action-outcome.js';

/**
 * The verdict of an action whose answer IS a check of the page.
 *
 * A check that failed, or could not be decided, returns normally: it carries no
 * `success: false`, so `returnedFailureError` does not see it and a run with a
 * failed check used to exit 0.
 */
export type Verdict = 'passed' | 'failed' | 'unknown';

/**
 * The actions that answer with a verdict. Reports (`evaluateQuality`,
 * `runDesignAudit`, `compareDesigns`, `compareErrorBaseline`, `crossAppCompare`)
 * and queries (`verifyNetworkStub`) are not in it: what they find is not a failed step.
 * Nor is `executeWithDiff` with `expectStates`: no field of its answer is a verdict.
 */
export const VERDICT_ACTIONS: ReadonlySet<string> = new Set([
  'aiAssert',
  'aiAssertBatch',
  'assert_element',
  'expectElement',
  'visionAssert',
]);

export const CHECK_FAILED_CODE = 'ASSERTION_FAILED';
export const CHECK_UNKNOWN_CODE = 'ASSERTION_UNKNOWN';

/** `null` for an action that is not a check. A check with no readable verdict is `unknown`, never a pass. */
export function returnedVerdict(action: string, result: unknown): Verdict | null {
  if (!VERDICT_ACTIONS.has(action)) return null;
  if (!isRecord(result)) return 'unknown';
  const { outcome } = result;
  // `assert_element` with an empty or misspelt `spec` has nothing to hold against.
  if (outcome === 'passed' && result['checked'] === 0) return 'unknown';
  if (outcome === 'passed' || outcome === 'failed') return outcome;
  if (outcome !== undefined) return 'unknown';
  // `expectElement` when the page could not be looked at: not a verdict on it.
  if (result['reason'] === 'unmeasured') return 'unknown';
  // `expectElement`, and answers of an older page SDK, carry a boolean instead.
  const passed = result['passed'] ?? result['allPassed'];
  return typeof passed === 'boolean' ? (passed ? 'passed' : 'failed') : 'unknown';
}

/** One row of `failures[]` (`field`, `expected`, `actual`) or `unknown[]` (`field`, `code`). */
function rowText(row: unknown): string | null {
  if (!isRecord(row)) return nonEmptyString(row);
  const field = nonEmptyString(row['field']);
  if (!field) return null;
  const code = nonEmptyString(row['code']);
  if (code) return `${field}: ${code}`;
  const shown = (value: unknown): string => JSON.stringify(value) ?? 'nothing';
  return `${field}: expected ${shown(row['expected'])}, was ${shown(row['actual'])}`;
}

function reasonOf(result: unknown, verdict: Verdict): string | null {
  if (!isRecord(result)) return null;
  if (verdict === 'unknown' && result['outcome'] === 'passed') return 'nothing was compared';
  const own =
    nonEmptyString(result['failureReason']) ??
    nonEmptyString(result['unknownDetail']) ??
    nonEmptyString(result['errorMessage']) ??
    nonEmptyString(result['detail']) ??
    nonEmptyString(result['failureCode']) ??
    nonEmptyString(result['code']);
  if (own) return own;
  // `assert_element` lists what did not hold, and what could not be read.
  const rows = result[verdict === 'failed' ? 'failures' : 'unknown'];
  const row: unknown = Array.isArray(rows) ? rows[0] : undefined;
  if (row !== undefined) return rowText(row);
  const results = Array.isArray(result['results']) ? result['results'].filter(isRecord) : [];
  const first = results.find(
    (r) => r['outcome'] === verdict || (verdict === 'failed' && r['passed'] === false)
  );
  const counts = isRecord(result['outcomeCounts']) ? result['outcomeCounts'] : null;
  const count =
    counts && typeof counts[verdict] === 'number'
      ? `${counts[verdict]} of ${results.length}`
      : null;
  return (
    [count, first ? reasonOf({ ...first, results: undefined }, verdict) : null]
      .filter(Boolean)
      .join(': ') || null
  );
}

/** The error envelope of a check that did not pass, or `null`. */
export function verdictError(action: string, result: unknown): CliActionError | null {
  const verdict = returnedVerdict(action, result);
  if (verdict === null || verdict === 'passed') return null;
  const reason = reasonOf(result, verdict);
  const what = verdict === 'failed' ? 'the check failed' : 'the check could not be decided';
  return {
    code: verdict === 'failed' ? CHECK_FAILED_CODE : CHECK_UNKNOWN_CODE,
    message: `${action}: ${what}${reason ? ` (${reason})` : ''}`,
    source: 'returned',
  };
}

/**
 * The error of an action that came back without throwing, or `null`: it failed
 * (`success: false`), or it is a check of the page that did not pass.
 */
export function actionError(action: string, result: unknown): CliActionError | null {
  return returnedFailureError(action, result) ?? verdictError(action, result);
}
