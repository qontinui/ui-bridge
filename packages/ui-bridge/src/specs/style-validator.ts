/**
 * Style Validator Module
 *
 * Validates element design data against a style guide configuration.
 * Resolves design tokens, evaluates constraints, and produces audit reports.
 */

import type { ElementDesignData, ExtendedComputedStyles } from '../core/types';
import { answersToNamedType } from '../core/element-kind';
import type {
  DesignTokens,
  StyleGuideConfig,
  StyleRule,
  StyleConstraint,
  StyleConstraintResult,
  StyleValidationResult,
  StyleAuditReport,
} from './style-types';
import { styleValuesEquivalent } from './style-inference';
import { foldOutcomes } from '../observation/outcome';
import type { UnknownCode } from '../observation/observation';

/** Options for a validation pass. */
export interface StyleValidationOptions {
  /**
   * The page's root font size, which `rem` values resolve against (default
   * 16). The web audit measures it from `document.documentElement`; drift and
   * inference resolve `rem` against the same figure, so the two agree.
   */
  rootFontSizePx?: number;
}

// ============================================================================
// Token Resolution
// ============================================================================

/**
 * Resolve a dot-path token reference to its value from design tokens.
 *
 * @param tokenPath - Dot-separated path like "colors.primary" or "typography.fontSizes.lg"
 * @param tokens - The design tokens object
 * @returns The resolved value, or null if not found
 */
export function resolveTokenValue(tokenPath: string, tokens: DesignTokens): string | null {
  const parts = tokenPath.split('.');
  let current: unknown = tokens;

  for (const part of parts) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return null;
    }
    current = (current as Record<string, unknown>)[part];
  }

  if (typeof current === 'string') {
    return current;
  }
  if (typeof current === 'number') {
    return String(current);
  }
  return null;
}

// ============================================================================
// Constraint Evaluation
// ============================================================================

/**
 * Read the value a constraint judges: a custom property from
 * `customProperties`, anything else from the computed styles. `null` when the
 * element does not carry the property (absent, or the empty string an engine
 * gives a property it computes no value for) — an unread value, which is never
 * compared as if it were `''`.
 */
function readStyleValue(
  property: string,
  styles: ExtendedComputedStyles,
  customProperties?: Record<string, string>
): string | null {
  const raw: unknown = property.startsWith('--')
    ? customProperties?.[property]
    : (styles as unknown as Record<string, unknown>)[property];
  if (raw === undefined || raw === null) return null;
  // A host may hand over a non-string (React Native's numeric font weight).
  const value = typeof raw === 'string' ? raw : String(raw);
  return value === '' ? null : value;
}

/** A constraint that could not be judged: `unknown` with its code, never a pass. */
function unknownConstraint(
  constraint: StyleConstraint,
  code: UnknownCode,
  detail: string,
  actualValue: string,
  expectedValue: string
): StyleConstraintResult {
  return {
    outcome: 'unknown',
    code,
    unknownDetail: detail,
    constraint,
    actualValue,
    expectedValue,
    message: detail,
  };
}

/**
 * Evaluate a single style constraint against an element's computed styles.
 *
 * Three-valued: `passed` / `failed` when the value was read and compared;
 * `unknown(no_expectation)` when there is nothing to compare it with (a
 * `tokenRef` naming no token, a `responsive` constraint with no breakpoint);
 * `unknown(input_missing)` when the element does not carry the property.
 */
export function evaluateConstraint(
  constraint: StyleConstraint,
  styles: ExtendedComputedStyles,
  tokens: DesignTokens,
  customProperties?: Record<string, string>,
  options: StyleValidationOptions = {}
): StyleConstraintResult {
  const root = options.rootFontSizePx;

  // The expectation first: a constraint with nothing to compare against is
  // unknown whatever the element carries.
  let tokenValue: string | null = null;
  if (constraint.type === 'tokenRef') {
    tokenValue = resolveTokenValue(constraint.tokenPath, tokens);
    if (tokenValue === null) {
      return unknownConstraint(
        constraint,
        'no_expectation',
        `Token "${constraint.tokenPath}" not found in design tokens`,
        readStyleValue(constraint.property, styles, customProperties) ?? '',
        `token(${constraint.tokenPath})`
      );
    }
  }
  if (constraint.type === 'responsive') {
    // For responsive constraints, just check the first breakpoint as a basic validation.
    // Full responsive checking is done via captureResponsiveSnapshots.
    const firstBreakpoint = Object.keys(constraint.breakpoints)[0];
    if (firstBreakpoint === undefined) {
      return unknownConstraint(
        constraint,
        'no_expectation',
        `Responsive constraint on ${constraint.property} names no breakpoint`,
        readStyleValue(constraint.property, styles, customProperties) ?? '',
        'no breakpoint'
      );
    }
    const expectedVal = constraint.breakpoints[firstBreakpoint];
    if (typeof expectedVal !== 'string') {
      // Nested constraint: it reads its own property.
      return evaluateConstraint(expectedVal, styles, tokens, customProperties, options);
    }
  }

  const expectedValue = expectedValueOf(constraint, tokenValue);
  const read = readStyleValue(constraint.property, styles, customProperties);
  if (read === null) {
    return unknownConstraint(
      constraint,
      'input_missing',
      `The element does not carry ${constraint.property}, so it could not be checked`,
      '',
      expectedValue
    );
  }
  const actualValue = read;

  switch (constraint.type) {
    case 'exact': {
      const passed = sameStyleValue(
        actualValue,
        constraint.value,
        constraint.property,
        styles,
        root
      );
      return {
        outcome: passed ? 'passed' : 'failed',
        constraint,
        actualValue,
        expectedValue,
        message: passed
          ? undefined
          : `Expected ${constraint.property} to be "${constraint.value}", got "${actualValue}"`,
      };
    }

    case 'oneOf': {
      const passed = constraint.values.some((v) =>
        sameStyleValue(actualValue, v, constraint.property, styles, root)
      );
      return {
        outcome: passed ? 'passed' : 'failed',
        constraint,
        actualValue,
        expectedValue,
        message: passed
          ? undefined
          : `Expected ${constraint.property} to be one of [${constraint.values.join(', ')}], got "${actualValue}"`,
      };
    }

    case 'tokenRef': {
      // Resolved above: a null token already answered unknown(no_expectation).
      const token = tokenValue as string;
      const passed = sameStyleValue(actualValue, token, constraint.property, styles, root);
      return {
        outcome: passed ? 'passed' : 'failed',
        constraint,
        actualValue,
        expectedValue,
        message: passed
          ? undefined
          : `Expected ${constraint.property} to match token "${constraint.tokenPath}" (${token}), got "${actualValue}"`,
      };
    }

    case 'range': {
      const numericValue = parseFloat(actualValue);
      if (isNaN(numericValue)) {
        return {
          outcome: 'failed',
          constraint,
          actualValue,
          expectedValue,
          message: `Cannot parse "${actualValue}" as a number for range check on ${constraint.property}`,
        };
      }
      const aboveMin = constraint.min === undefined || numericValue >= constraint.min;
      const belowMax = constraint.max === undefined || numericValue <= constraint.max;
      const passed = aboveMin && belowMax;
      return {
        outcome: passed ? 'passed' : 'failed',
        constraint,
        actualValue,
        expectedValue,
        message: passed
          ? undefined
          : `Expected ${constraint.property} to be in range [${constraint.min ?? '∞'}, ${constraint.max ?? '∞'}], got ${numericValue}`,
      };
    }

    case 'responsive': {
      // A string at the first breakpoint (a nested constraint recursed above).
      const firstBreakpoint = Object.keys(constraint.breakpoints)[0];
      const expectedVal = constraint.breakpoints[firstBreakpoint] as string;
      const passed = normalizeStyleValue(actualValue) === normalizeStyleValue(expectedVal);
      return {
        outcome: passed ? 'passed' : 'failed',
        constraint,
        actualValue,
        expectedValue,
        message: passed
          ? undefined
          : `Expected ${constraint.property} to be "${expectedVal}" at ${firstBreakpoint}, got "${actualValue}"`,
      };
    }
  }
}

/** The human-readable expected value a result reports for a constraint. */
function expectedValueOf(constraint: StyleConstraint, tokenValue: string | null): string {
  switch (constraint.type) {
    case 'exact':
      return constraint.value;
    case 'oneOf':
      return `one of [${constraint.values.join(', ')}]`;
    case 'tokenRef':
      return `${tokenValue} (token: ${constraint.tokenPath})`;
    case 'range':
      return `${constraint.min ?? '∞'} - ${constraint.max ?? '∞'}${constraint.unit || ''}`;
    case 'responsive': {
      const firstBreakpoint = Object.keys(constraint.breakpoints)[0];
      return `${String(constraint.breakpoints[firstBreakpoint])} (at ${firstBreakpoint})`;
    }
  }
}

// ============================================================================
// Element Validation
// ============================================================================

/**
 * Check if a rule matches an element.
 */
function ruleMatchesElement(rule: StyleRule, elementData: ElementDesignData): boolean {
  // A rule names a type; it applies to the name's whole family (`input` also
  // an ARIA `textbox`, `select` also a `combobox`) — `core/element-kind`.
  if (rule.elementType && !answersToNamedType(elementData.type, rule.elementType)) {
    return false;
  }
  if (rule.selector) {
    // Simple selector matching: check if element ID or type contains the selector pattern
    // Full CSS selector matching would require DOM access
    const id = elementData.elementId.toLowerCase();
    const sel = rule.selector.toLowerCase();
    if (sel.startsWith('.')) {
      const targetClass = sel.slice(1);
      if (elementData.classes) {
        return elementData.classes.some((c) => c.toLowerCase() === targetClass);
      }
      return id.includes(targetClass);
    }
    if (sel.startsWith('#') && id !== sel.slice(1)) {
      return false;
    }
    if (
      !sel.startsWith('.') &&
      !sel.startsWith('#') &&
      !answersToNamedType(elementData.type, sel)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Validate an element's design data against a set of rules.
 */
export function validateElement(
  data: ElementDesignData,
  rules: StyleRule[],
  tokens: DesignTokens,
  options: StyleValidationOptions = {}
): StyleValidationResult[] {
  const results: StyleValidationResult[] = [];

  for (const rule of rules) {
    if (!ruleMatchesElement(rule, data)) continue;

    const constraintResults: StyleConstraintResult[] = rule.constraints.map((constraint) =>
      evaluateConstraint(constraint, data.styles, tokens, data.customProperties, options)
    );

    // A rule with no constraints checked nothing: it has no expectation, so
    // it is unknown — never a pass (and not the fold's `no_results`, since
    // the rule itself, not the run, is what is empty).
    const verdict =
      constraintResults.length === 0
        ? { outcome: 'unknown' as const, code: 'no_expectation' as const }
        : (() => {
            const folded = foldOutcomes(constraintResults);
            return folded.outcome === 'unknown'
              ? { outcome: folded.outcome, code: folded.unknownCodes[0] }
              : { outcome: folded.outcome };
          })();

    results.push({
      elementId: data.elementId,
      ruleId: rule.id,
      ...verdict,
      constraintResults,
      severity: rule.severity || 'warning',
    });
  }

  return results;
}

// ============================================================================
// Full Audit
// ============================================================================

/**
 * Run a complete style audit against a style guide.
 */
export function runStyleAudit(
  elements: ElementDesignData[],
  guide: StyleGuideConfig,
  options: StyleValidationOptions = {}
): StyleAuditReport {
  const startTime = Date.now();
  const allResults: StyleValidationResult[] = [];

  for (const element of elements) {
    const results = validateElement(element, guide.rules, guide.tokens, options);
    allResults.push(...results);
  }

  // An audit with no result (no elements, or no rule matched) is
  // unknown(no_results): nothing was checked, so nothing was shown to hold.
  const { outcome, outcomeCounts, unknownCodes: ruleCodes } = foldOutcomes(allResults);
  // A rule carries one code (its first), so the rule-level fold alone would
  // hide a second cause inside the same rule — an unresolved token beside a
  // value the element does not carry. Name every code of every unknown rule.
  const unknownCodes = [...ruleCodes];
  for (const result of allResults) {
    if (result.outcome !== 'unknown') continue;
    for (const constraint of result.constraintResults) {
      if (
        constraint.outcome === 'unknown' &&
        constraint.code &&
        !unknownCodes.includes(constraint.code)
      ) {
        unknownCodes.push(constraint.code);
      }
    }
  }
  const notPassed = allResults.filter((r) => r.outcome !== 'passed');

  return {
    guideName: guide.name,
    totalElements: elements.length,
    totalRules: guide.rules.length,
    outcome,
    outcomeCounts,
    unknownCodes,
    results: allResults,
    summary: {
      errors: notPassed.filter((r) => r.severity === 'error'),
      warnings: notPassed.filter((r) => r.severity === 'warning'),
      info: notPassed.filter((r) => r.severity === 'info'),
    },
    timestamp: Date.now(),
    durationMs: Date.now() - startTime,
  };
}

// ============================================================================
// Helpers
// ============================================================================

/**
 * Whether a computed value satisfies an expected one: equal after trimming and
 * lowercasing, or equivalent once both are canonicalised (colours as hex,
 * lengths as px, font-relative line heights and letter spacings as ratios —
 * `styleValuesEquivalent`). Chrome computes colours as `rgb()`, so before the
 * fallback a `tokenRef` to a hex token could never pass.
 */
function sameStyleValue(
  actual: string,
  expected: string,
  property: string,
  styles: ExtendedComputedStyles,
  rootFontSizePx?: number
): boolean {
  if (normalizeStyleValue(actual) === normalizeStyleValue(expected)) return true;
  // Custom properties are compared literally: their values carry no type.
  if (property.startsWith('--')) return false;
  return styleValuesEquivalent(
    actual,
    expected,
    property,
    styles as unknown as Record<string, string>,
    rootFontSizePx
  );
}

/**
 * Normalize a CSS value for comparison (trim whitespace, lowercase).
 */
function normalizeStyleValue(value: string): string {
  return value.trim().toLowerCase();
}
