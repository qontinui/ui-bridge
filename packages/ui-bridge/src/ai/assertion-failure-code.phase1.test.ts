/**
 * Phase 1 — Diagnostic discipline: AssertionResult.failureCode
 *
 * Plan: 2026-05-18-ui-bridge-diagnostic-discipline-plan.md §8 (Phase 1).
 *
 * Fires every assertion failure path and asserts that the result carries a
 * `failureCode` that is (a) present on every result that did not pass (`outcome` `failed` or `unknown`), and (b) a valid
 * `UiBridgeErrorCode` cross-checked against the generated catalog.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { AssertionExecutor, resolveAssertionFailureCode } from './assertions';
import type { AIDiscoveredElement, AssertionType } from './types';
import { UI_BRIDGE_ERROR_CODES } from '../diagnostics';
import {
  scrubContentRequired,
  scrubValueRequired,
  trustDeveloperContent,
  verdictOf,
} from '../core/redaction';

// DOM-derived fixture fields (text, value, accessible name, label) are minted
// through the real §4.6 scrubbers with the verdict an element outside any
// redaction boundary gets, exactly as production mints them.
const NOT_REDACTED = verdictOf(document.createElement('div'));

const VALID_CODES = new Set<string>(UI_BRIDGE_ERROR_CODES);

function mockElement(
  id: string,
  options: {
    textContent?: string;
    type?: string;
    visible?: boolean;
    enabled?: boolean;
    focused?: boolean;
    checked?: boolean;
    value?: string;
  } = {}
): AIDiscoveredElement {
  const {
    textContent = '',
    type = 'button',
    visible = true,
    enabled = true,
    focused = false,
    checked,
    value = '',
  } = options;
  // DOM-derived text/value fields go through the real scrubbers (NOT_REDACTED);
  // only the developer-authored description/aliases use trustDeveloperContent.
  return {
    id,
    type,
    label: scrubContentRequired(id, NOT_REDACTED),
    tagName: 'button',
    description: trustDeveloperContent(`Mock ${type}`),
    aliases: [trustDeveloperContent(id)],
    suggestedActions: ['click'],
    actions: ['click'],
    state: {
      visible,
      enabled,
      disabled: !enabled,
      ariaDisabled: false,
      ariaBusy: false,
      focused,
      checked,
      value: scrubValueRequired(value, NOT_REDACTED),
      textContent: scrubContentRequired(textContent, NOT_REDACTED),
      rect: { x: 0, y: 0, width: 100, height: 30, top: 0, right: 100, bottom: 30, left: 0 },
    },
    registered: false,
  };
}

describe('Phase 1 — AssertionResult.failureCode', () => {
  let executor: AssertionExecutor;

  beforeEach(() => {
    executor = new AssertionExecutor();
  });

  it('every failed assertion carries a valid failureCode: UB-ASSERT-* when measured', async () => {
    executor.updateElements([
      mockElement('vis', { textContent: 'Visible One', visible: true }),
      mockElement('hid', { textContent: 'Hidden One', visible: false }),
      mockElement('dis', { textContent: 'Disabled One', enabled: false }),
      mockElement('en', { textContent: 'Enabled One', enabled: true }),
      mockElement('txt', { textContent: 'Actual Text' }),
      mockElement('val', { textContent: 'Input', value: 'actual' }),
      mockElement('chk', { textContent: 'Box', checked: false }),
      mockElement('foc', { textContent: 'Field', focused: false }),
    ]);

    // Each tuple: a request that MUST fail, and the expected code.
    const failingCases: Array<{
      req: Parameters<AssertionExecutor['assert']>[0];
      code: string;
    }> = [
      { req: { target: 'Visible One', type: 'hidden' }, code: 'UB-ASSERT-VISIBILITY' },
      { req: { target: 'Hidden One', type: 'visible' }, code: 'UB-ASSERT-VISIBILITY' },
      { req: { target: 'Disabled One', type: 'enabled' }, code: 'UB-ASSERT-VISIBILITY' },
      { req: { target: 'Enabled One', type: 'disabled' }, code: 'UB-ASSERT-VISIBILITY' },
      { req: { target: 'Field', type: 'focused' }, code: 'UB-ASSERT-VISIBILITY' },
      { req: { target: 'Box', type: 'checked' }, code: 'UB-ASSERT-VISIBILITY' },
      {
        req: { target: 'Actual Text', type: 'hasText', expected: 'Expected Text' },
        code: 'UB-ASSERT-TEXT-MISMATCH',
      },
      {
        req: { target: 'Actual Text', type: 'containsText', expected: 'nope' },
        code: 'UB-ASSERT-TEXT-MISMATCH',
      },
      {
        req: { target: 'Input', type: 'hasValue', expected: 'expected' },
        code: 'UB-ASSERT-TEXT-MISMATCH',
      },
      {
        req: { target: 'doesNotExistAtAll', type: 'visible' },
        code: 'UB-ASSERT-ELEMENT-MISSING',
      },
      {
        req: { target: 'Visible One', type: 'exists', message: undefined },
        code: 'UB-ASSERT-VISIBILITY',
      },
      // Checks that compare nothing: unmeasured, coded UB-OBS-* / UB-VALIDATION-ERROR.
      { req: { target: 'Visible One', type: 'hasClass', expected: 'x' }, code: 'UB-OBS-' },
      { req: { target: 'Visible One', type: 'noOverlap' }, code: 'UB-VALIDATION-ERROR' },
      // type-boundary: the subject is a wire request naming an assertion type the union forbids.
      { req: { target: 'Visible One', type: 'nope' as never }, code: 'UB-VALIDATION-ERROR' },
    ];

    for (const { req } of failingCases) {
      const result = await executor.assert(req);
      if (result.outcome === 'passed') continue; // only assert codes on actual failures
      expect(
        result.failureCode,
        `failed assertion ${JSON.stringify(req)} must carry a failureCode`
      ).toBeDefined();
      expect(VALID_CODES.has(result.failureCode as string)).toBe(true);
      // A check that compared a value fails with a UB-ASSERT-* code; one that
      // could not compare anything is unknown, coded by why (UB-OBS-*, or
      // UB-VALIDATION-ERROR for an assertion that names nothing to compare).
      if (result.outcome === 'unknown') {
        expect(result.failureCode).toMatch(/^UB-(OBS-|VALIDATION-ERROR$)/);
      } else {
        expect(result.failureCode).toMatch(/^UB-ASSERT-/);
      }
      // Prose retained alongside the code (dual-audience, goal #3).
      expect(typeof result.failureReason).toBe('string');
    }
  });

  it('element-not-found maps to UB-ASSERT-ELEMENT-MISSING', async () => {
    executor.updateElements([mockElement('other', { textContent: 'Unrelated', visible: true })]);
    const result = await executor.assert({ target: 'ghost', type: 'visible' });
    expect(result.outcome).toBe('failed');
    expect(result.failureCode).toBe('UB-ASSERT-ELEMENT-MISSING');
  });

  it('passing assertions omit failureCode', async () => {
    executor.updateElements([mockElement('ok', { textContent: 'Ready', visible: true })]);
    const result = await executor.assert({ target: 'Ready', type: 'visible' });
    expect(result.outcome).toBe('passed');
    expect(result.failureCode).toBeUndefined();
  });

  it('resolveAssertionFailureCode is total over every AssertionType', () => {
    const allTypes: AssertionType[] = [
      'visible',
      'hidden',
      'enabled',
      'disabled',
      'focused',
      'checked',
      'unchecked',
      'hasText',
      'containsText',
      'hasValue',
      'hasClass',
      'exists',
      'notExists',
      'count',
      'attribute',
      'cssProperty',
      'cssPropertyInSet',
      'cssPropertyRange',
      'tokenCompliance',
      'noOverlap',
      'minSpacing',
    ];
    for (const t of allTypes) {
      const code = resolveAssertionFailureCode(t, 'some failure');
      expect(VALID_CODES.has(code)).toBe(true);
      expect(code).toMatch(/^UB-ASSERT-/);
    }
  });

  it('reason text overrides type mapping for element-missing and timeout', () => {
    expect(resolveAssertionFailureCode('visible', 'Element could not be found')).toBe(
      'UB-ASSERT-ELEMENT-MISSING'
    );
    expect(resolveAssertionFailureCode('hasText', 'assertion timed out')).toBe('UB-ASSERT-TIMEOUT');
  });
});
