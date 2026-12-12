/**
 * Style Spec Types
 *
 * Type definitions for the design token and style guide system.
 * Used to validate computed styles against project-wide design standards.
 */

import type { QualityContext } from './quality-types';
import type { UnknownCode } from '../observation/observation';
import type { AssertionOutcome, OutcomeCounts } from '../observation/outcome';

// ============================================================================
// Design Tokens
// ============================================================================

/**
 * Project-wide design tokens defining the visual language.
 */
export interface DesignTokens {
  /** Named color palette: e.g. { "primary": "#3b82f6", "error": "#ef4444" } */
  colors: Record<string, string>;
  /** Typography scale */
  typography: {
    fontFamilies: Record<string, string>;
    fontSizes: Record<string, string>;
    fontWeights: Record<string, string>;
    lineHeights: Record<string, string>;
    letterSpacings: Record<string, string>;
  };
  /** Spacing scale: e.g. { "sm": "8px", "md": "16px", "lg": "24px" } */
  spacing: Record<string, string>;
  /** Border radius tokens */
  borderRadius: Record<string, string>;
  /** Box shadow tokens */
  shadows: Record<string, string>;
  /** Responsive breakpoints (in px): e.g. { "sm": 640, "md": 768, "lg": 1024 } */
  breakpoints: Record<string, number>;
}

// ============================================================================
// Style Constraints
// ============================================================================

/**
 * A constraint on a CSS property value.
 */
export type StyleConstraint =
  | {
      /** Property must exactly equal this value */
      type: 'exact';
      property: string;
      value: string;
    }
  | {
      /** Property must be one of these allowed values */
      type: 'oneOf';
      property: string;
      values: string[];
    }
  | {
      /** Property must match a named design token */
      type: 'tokenRef';
      property: string;
      /** Dot-path into DesignTokens: e.g. "colors.primary", "typography.fontSizes.lg" */
      tokenPath: string;
    }
  | {
      /** Numeric property value must be within a range */
      type: 'range';
      property: string;
      min?: number;
      max?: number;
      /** Unit for display purposes (e.g. "px", "rem") */
      unit?: string;
    }
  | {
      /** Different expected values per breakpoint */
      type: 'responsive';
      property: string;
      /** Breakpoint name → expected value or constraint */
      breakpoints: Record<string, string | StyleConstraint>;
    };

// ============================================================================
// Style Rules
// ============================================================================

/**
 * A rule targeting specific elements with style constraints.
 */
export interface StyleRule {
  /** Rule identifier */
  id: string;
  /** Human-readable description */
  description?: string;
  /** CSS selector to match elements (evaluated against element type/class) */
  selector?: string;
  /** Element type to match (matches RegisteredElement.type) */
  elementType?: string;
  /** Constraints to validate for matched elements */
  constraints: StyleConstraint[];
  /** Severity of violations */
  severity?: 'error' | 'warning' | 'info';
}

// ============================================================================
// Style Guide Config (file format)
// ============================================================================

/**
 * Style guide configuration file format (.styleguide.uibridge.json)
 */
export interface StyleGuideConfig {
  /** File format version */
  version: string;
  /** Style guide name */
  name: string;
  /** Style guide description */
  description?: string;
  /** Design tokens */
  tokens: DesignTokens;
  /** Validation rules */
  rules: StyleRule[];
  /** Custom quality evaluation contexts */
  qualityContexts?: Record<string, QualityContext>;
  /** Page-specific overrides */
  pageOverrides?: Record<string, Partial<StyleGuideConfig>>;
}

// ============================================================================
// Validation Results
// ============================================================================

/**
 * Result of validating a single constraint
 */
export interface StyleConstraintResult {
  /**
   * The verdict, three-valued. `failed` = the value was read and it does not
   * satisfy the constraint. `unknown` = the constraint could not be judged:
   * its `tokenRef` names no token (`no_expectation`), or the element does not
   * carry the property at all (`input_missing`). An `unknown` is never a pass.
   */
  outcome: AssertionOutcome;
  /** Present iff `outcome === 'unknown'`: why the constraint could not be judged. */
  code?: UnknownCode;
  /** Present iff `outcome === 'unknown'`: the human-readable why, beside `code`. */
  unknownDetail?: string;
  /** The constraint that was evaluated */
  constraint: StyleConstraint;
  /** Actual CSS value (`''` when the element does not carry the property — then `outcome` is `unknown`) */
  actualValue: string;
  /** Expected value (resolved) */
  expectedValue: string;
  /** Human-readable failure message */
  message?: string;
}

/**
 * Result of validating all constraints for an element
 */
export interface StyleValidationResult {
  /** Element identifier */
  elementId: string;
  /** Rule that was applied */
  ruleId: string;
  /**
   * The fold of `constraintResults` (`foldOutcomes`): any `failed` → `failed`;
   * else any `unknown` → `unknown`; else `passed`. A rule with NO constraints
   * checked nothing, so it is `unknown(no_expectation)` — never a pass.
   */
  outcome: AssertionOutcome;
  /** Present iff `outcome === 'unknown'`: the first unknown code of the fold. */
  code?: UnknownCode;
  /** Individual constraint results */
  constraintResults: StyleConstraintResult[];
  /** Severity from the rule */
  severity: 'error' | 'warning' | 'info';
}

/**
 * Full style audit report
 */
export interface StyleAuditReport {
  /** Style guide name */
  guideName: string;
  /** Total elements audited */
  totalElements: number;
  /** Total rules evaluated */
  totalRules: number;
  /**
   * The fold of every result's `outcome` (`foldOutcomes`). An audit that
   * produced no result — no elements, or no rule matched — is
   * `unknown(no_results)`, never a pass.
   */
  outcome: AssertionOutcome;
  /** How many results landed in each outcome. */
  outcomeCounts: OutcomeCounts;
  /**
   * The distinct codes of the `unknown` results, in first-seen order;
   * `['no_results']` for an empty audit, `[]` when nothing was unknown.
   */
  unknownCodes: UnknownCode[];
  /** Validation results for each element */
  results: StyleValidationResult[];
  /** The results that did not pass (`failed` and `unknown`), grouped by severity */
  summary: {
    errors: StyleValidationResult[];
    warnings: StyleValidationResult[];
    info: StyleValidationResult[];
  };
  /** Timestamp */
  timestamp: number;
  /** Duration in milliseconds */
  durationMs: number;
}

// ============================================================================
// Constants
// ============================================================================

export const STYLE_GUIDE_FILE_EXTENSION = '.styleguide.uibridge.json';
export const STYLE_GUIDE_VERSION = '1.0.0';
