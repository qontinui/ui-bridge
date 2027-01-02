import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  actionError,
  returnedVerdict,
  VERDICT_ACTIONS,
  WAIT_ACTIONS,
  WAIT_NOT_MET_CODE,
  WAIT_UNKNOWN_CODE,
  verdictError,
} from '../src/returned-verdict.js';

// Shortened to the fields read here.
const wrongText = {
  outcome: 'failed',
  failureReason: 'Text "Senden" does not match expected "Abschicken"',
};
const nothingCompared = {
  outcome: 'unknown',
  code: 'hit_test_unmeasurable',
  detail: 'nothing was compared',
};

describe('returnedVerdict', () => {
  it.each([
    ['aiAssert', { outcome: 'passed' }, 'passed'],
    ['aiAssert', wrongText, 'failed'],
    [
      'aiAssertBatch',
      {
        outcome: 'failed',
        outcomeCounts: { passed: 1, failed: 1, unknown: 0 },
        results: [{ outcome: 'passed' }, wrongText],
      },
      'failed',
    ],
    [
      'aiAssertBatch',
      { outcome: 'unknown', outcomeCounts: { passed: 0, failed: 0, unknown: 0 }, results: [] },
      'unknown',
    ],
    [
      'visionAssert',
      {
        outcome: 'unknown',
        outcomeCounts: { passed: 0, failed: 0, unknown: 1 },
        results: [nothingCompared],
      },
      'unknown',
    ],
    ['expectElement', { passed: true, observedState: {}, durationMs: 3 }, 'passed'],
    ['expectElement', { passed: false, observedState: null, durationMs: 305 }, 'failed'],
    ['expectElement', { passed: false, reason: 'unmeasured', observedState: null }, 'unknown'],
    ['assert_element', { passed: true, outcome: 'passed', failures: [], unknown: [] }, 'passed'],
    ['assert_element', { passed: false, outcome: 'failed', failures: [], unknown: [] }, 'failed'],
    ['assert_element', { passed: false, outcome: 'unknown', failures: [] }, 'unknown'],
    ['assert_element', { passed: true, outcome: 'passed', checked: 2 }, 'passed'],
    ['assert_element', { passed: true, outcome: 'passed', checked: 0 }, 'unknown'],
  ])('%s answering %j is %s', (action, result, verdict) => {
    expect(returnedVerdict(action, result)).toBe(verdict);
  });
  it('reads the boolean of an older page SDK', () => {
    expect(returnedVerdict('aiAssert', { passed: false })).toBe('failed');
    expect(returnedVerdict('visionAssert', { allPassed: true, results: [] })).toBe('passed');
  });
  it('never takes a check without a readable verdict for a pass', () => {
    for (const result of [
      undefined,
      null,
      'ok',
      [],
      {},
      { outcome: 'skipped' },
      { outcome: null, passed: true },
    ]) {
      expect(returnedVerdict('aiAssert', result)).toBe('unknown');
    }
  });
  it('says nothing about an action that is not a check', () => {
    expect(returnedVerdict('verifyNetworkStub', { matched: false })).toBeNull();
    expect(returnedVerdict('evaluateQuality', { outcome: 'failed' })).toBeNull();
    expect(verdictError('readValue', { value: null })).toBeNull();
  });
});

describe('verdictError', () => {
  it('is null for a check that passed', () => {
    expect(verdictError('aiAssert', { outcome: 'passed' })).toBeNull();
  });
  it('gives failed and undecided checks their own codes', () => {
    expect(verdictError('aiAssert', wrongText)).toEqual({
      code: 'ASSERTION_FAILED',
      message: 'aiAssert: the check failed (Text "Senden" does not match expected "Abschicken")',
      source: 'returned',
    });
    expect(verdictError('expectElement', {})).toMatchObject({
      code: 'ASSERTION_UNKNOWN',
      source: 'returned',
    });
  });
  it('names the first failing check of a batch and how many failed', () => {
    const batch = {
      outcome: 'failed',
      outcomeCounts: { passed: 1, failed: 1, unknown: 0 },
      results: [{ outcome: 'passed' }, wrongText],
    };
    expect(verdictError('aiAssertBatch', batch)?.message).toContain(
      '1 of 2: Text "Senden" does not match'
    );
  });
  it('says that an assert_element without a readable spec compared nothing', () => {
    expect(
      verdictError('assert_element', { passed: true, outcome: 'passed', checked: 0 })?.message
    ).toBe('assert_element: the check could not be decided (nothing was compared)');
  });
  it('says what assert_element found, or why it could not look', () => {
    const base = { passed: false, failures: [], unknown: [] };
    const message = (result: object) => verdictError('assert_element', result)?.message;
    expect(
      message({
        ...base,
        outcome: 'failed',
        failures: [{ field: 'text', expected: 'Send', actual: 'Sent', kind: 'exact' }],
      })
    ).toBe('assert_element: the check failed (text: expected "Send", was "Sent")');
    expect(
      message({
        ...base,
        outcome: 'unknown',
        unknown: [{ field: 'visible', code: 'hit_test_unmeasurable' }],
      })
    ).toBe('assert_element: the check could not be decided (visible: hit_test_unmeasurable)');
    expect(
      message({ ...base, outcome: 'unknown', errorMessage: "Element 'x' not found in registry" })
    ).toBe("assert_element: the check could not be decided (Element 'x' not found in registry)");
  });
});

describe('actionError', () => {
  it('reports a check that could not run as the failure it is, with its own code', () => {
    const refused = { success: false, error: "expectElement: 'state' is required" };
    const error = actionError('expectElement', refused);
    expect(error?.message).toContain("'state' is required");
    expect(error?.code).not.toMatch(/^ASSERTION_/);
  });
  it('reports a check that did not pass, and nothing for one that did', () => {
    expect(actionError('aiAssert', wrongText)?.code).toBe('ASSERTION_FAILED');
    expect(actionError('aiAssert', { outcome: 'passed' })).toBeNull();
    expect(actionError('getControlSnapshot', { elements: [] })).toBeNull();
  });
});

describe('a wait that returns instead of throwing', () => {
  const element = { id: 'save' };
  it.each([
    ['waitForChange', { changed: true, timestamp: 1 }],
    ['waitForElementByCondition', { matched: true, element, waited_ms: 5 }],
    ['waitForElementRegistered', { element, elapsedMs: 5 }],
    ['waitForNetworkRequest', { request: { url: '/a' }, timestamp: 1 }],
    ['waitForRouteChange', { from: '/', to: '/a', elapsedMs: 5 }],
  ])('%s: nothing to report when it happened', (action, result) => {
    expect(actionError(action, result)).toBeNull();
  });
  it.each([
    ['waitForChange', { changed: false, timedOut: true }, 'timeout'],
    ['waitForElementByCondition', { matched: false, waited_ms: 100 }, null],
    ['waitForElementRegistered', { reason: 'timeout', elapsedMs: 100 }, 'timeout'],
    ['waitForNetworkRequest', { timedOut: true, timestamp: 1 }, 'timeout'],
    ['waitForRouteChange', { reason: 'timeout', elapsedMs: 100 }, 'timeout'],
    ['waitForChange', undefined, null],
  ])('%s: reports %j', (action, result, reason) => {
    const suffix = reason ? ` (${reason})` : '';
    expect(actionError(action, result)).toEqual({
      code: WAIT_NOT_MET_CODE,
      message: `${action}: the wait ended without what it waited for${suffix}`,
      source: 'returned',
    });
  });
  it('says a wait whose visibility was not measured could not be decided', () => {
    const result = { reason: 'unmeasured', code: 'hit_test_unmeasurable', elapsedMs: 10 };
    for (const action of ['waitForElementByCondition', 'waitForElementRegistered']) {
      expect(actionError(action, result)).toEqual({
        code: WAIT_UNKNOWN_CODE,
        message: `${action}: the wait could not be decided (hit_test_unmeasurable)`,
        source: 'returned',
      });
    }
  });
  it('keeps the error of a wait that was refused', () => {
    const refused = { success: false, error: 'predicate is required' };
    expect(actionError('waitForElementRegistered', refused)?.message).toBe('predicate is required');
  });
});

describe('the list of checks', () => {
  /** Named like a check, and not one: what they answer is not a verdict on the page. */
  const NOT_A_CHECK = new Set(['verifyNetworkStub']);

  it('decides about every page command named like a check', () => {
    const source = readFileSync(
      new URL('../../ui-bridge/src/react/commandHandlers.ts', import.meta.url),
      'utf8'
    );
    const named = [...source.matchAll(/^ {4}case '(\w+)'/gm)]
      .map((match) => match[1]!)
      .filter((action) => /assert|expect|verify/i.test(action));
    // Reads the dispatcher at all: every known check is found in it.
    expect(named).toEqual(expect.arrayContaining([...VERDICT_ACTIONS]));
    expect(
      named.filter((action) => !VERDICT_ACTIONS.has(action) && !NOT_A_CHECK.has(action)),
      'a new command named like a check belongs in VERDICT_ACTIONS or in NOT_A_CHECK'
    ).toEqual([]);
  });
  it('decides about every page command that waits', () => {
    /** These throw when what they wait for does not happen. */
    const THROWING_WAITS = ['waitForIdle', 'waitForSignalIdle', 'waitForTargets'];
    const source = readFileSync(
      new URL('../../ui-bridge/src/react/commandHandlers.ts', import.meta.url),
      'utf8'
    );
    const waits = [...source.matchAll(/^ {4}case '(waitFor\w*)'/gm)].map((match) => match[1]!);
    expect(waits.sort()).toEqual([...WAIT_ACTIONS, ...THROWING_WAITS].sort());
  });
  it('leaves out commands that take expectations and answer no verdict', () => {
    expect(returnedVerdict('executeWithDiff', { expectStates: [{ outcome: {} }] })).toBeNull();
  });
});
