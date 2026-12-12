/**
 * Verification Contract Types
 *
 * Schema-first verification contracts that formalize pre/postconditions
 * around spec group execution. Inspired by testergizer-open-core's
 * schema-first contract pattern.
 */

import type { SpecAssertion, SpecAssertionResult } from '../specs/types';
import type { AssertionOutcome, FoldedOutcome } from '../observation/outcome';
import type { UnknownCode } from '../observation/observation';

// =============================================================================
// Conditions
// =============================================================================

/**
 * How to check a contract condition.
 */
export type ContractCheck =
  | {
      /** Reuse existing spec assertion machinery. */
      type: 'assertion';
      assertion: SpecAssertion;
    }
  | {
      /** HTTP request check (e.g. API health endpoint). */
      type: 'api';
      endpoint: string;
      method: 'GET' | 'POST' | 'PUT' | 'DELETE';
      expectedStatus: number;
      headers?: Record<string, string>;
      timeout?: number;
    };

/**
 * A single precondition or postcondition.
 */
export interface ContractCondition {
  /** Unique ID within the contract. */
  id: string;
  /** Human-readable description: "API server is reachable", "User is logged in". */
  description: string;
  /** The check to evaluate. */
  check: ContractCheck;
  /** What to do if this condition fails. */
  onFailure: 'skip' | 'fail' | 'warn';
}

// =============================================================================
// Verification Target
// =============================================================================

/**
 * What to verify — either a reference to an existing spec group or inline assertions.
 */
export type ContractVerification =
  | {
      /** Reference a spec group by spec ID + group ID. */
      type: 'specGroupRef';
      specId: string;
      groupId: string;
    }
  | {
      /** Inline assertions (no separate spec file needed). */
      type: 'inline';
      assertions: SpecAssertion[];
    };

// =============================================================================
// Contract
// =============================================================================

/**
 * A verification contract: preconditions → verification → postconditions.
 */
export interface VerificationContract {
  /** Unique contract ID. */
  id: string;
  /** Human-readable name. */
  name: string;
  /** Description of what this contract verifies. */
  description: string;
  /** Contract schema version. */
  version: string;
  /** Conditions that must hold before verification runs. */
  preconditions: ContractCondition[];
  /** The core verification (spec assertions). */
  verification: ContractVerification;
  /** Conditions that must hold after verification passes. */
  postconditions: ContractCondition[];
  /** Optional metadata. */
  metadata?: ContractMetadata;
}

export interface ContractMetadata {
  author?: string;
  component?: string;
  pageUrl?: string;
  tags?: string[];
  createdAt?: string;
  updatedAt?: string;
}

// =============================================================================
// Config (the .contract.uibridge.json file format)
// =============================================================================

export interface ContractConfig {
  version: '1.0.0';
  contracts: VerificationContract[];
  metadata?: {
    author?: string;
    description?: string;
  };
}

// =============================================================================
// Execution Results
// =============================================================================

/**
 * The verdict of one pre- or postcondition. `unknown` means the condition
 * could not be established — its assertion was skipped
 * (`not_attempted_by_policy`) or could not look (the assertion's own code), or
 * its request threw (`producer_failed`) — and it is never a pass.
 */
export interface ConditionResult {
  conditionId: string;
  description: string;
  /** The verdict. Only `'passed'` establishes the condition. */
  outcome: AssertionOutcome;
  /** Present iff `outcome === 'unknown'`: why the condition could not be checked. */
  code?: UnknownCode;
  /** Present iff `outcome === 'unknown'`: the human-readable why, beside `code`. */
  unknownDetail?: string;
  /** Only populated for 'assertion' checks. */
  assertionResult?: SpecAssertionResult;
  /** Only populated for 'api' checks that received a response. */
  apiResult?: {
    status: number;
    ok: boolean;
    durationMs: number;
  };
  /** Failure handling outcome. */
  onFailure: 'skip' | 'fail' | 'warn';
  /** Was the contract skipped due to this condition? */
  skippedContract: boolean;
  durationMs: number;
}

/**
 * The result of one contract. Its `outcome` is decided in phase order:
 * - a gating precondition (`onFailure: 'fail'`) that `failed` makes the
 *   contract `failed`; one that is `unknown` makes it `unknown` with that
 *   condition's code;
 * - a `skip` precondition that did not pass makes it
 *   `unknown(not_attempted_by_policy)`, with `skipped: true`;
 * - otherwise the verification fold decides (skipped assertions are left out
 *   and counted in `skippedCount`; an empty fold is `unknown(no_results)`),
 *   and a gating postcondition — run only when the verification folded
 *   `passed` — can only lower it;
 * - a `warn` condition changes only `warnings`.
 *
 * `outcomeCounts` are the verification's, plus the one verdict that decided
 * the contract when a condition did (a gating condition that failed counts one
 * `failed`; one not established, a skip, or a verification that could not run
 * counts one `unknown`) — so `outcome` is always what `outcomeCounts` fold to;
 * `unknownCodes` are the codes behind an `unknown` outcome plus every code the
 * verification reported.
 */
export interface ContractExecutionResult extends FoldedOutcome {
  contractId: string;
  contractName: string;
  /** Precondition evaluation results (stops at the first gating or skip condition that did not pass). */
  preconditionResults: ConditionResult[];
  /** Whether the contract was skipped due to a precondition with onFailure='skip'. */
  skipped: boolean;
  /** Core verification results (null if verification did not run). */
  verificationResults: SpecAssertionResult[] | null;
  /** The folded verdict. Only `'passed'` passes a gate. */
  outcome: AssertionOutcome;
  /** Present when `outcome === 'unknown'` was decided outside the verification fold. */
  unknownDetail?: string;
  /** Verification assertions left out of the fold (disabled, filtered, or condition not met). */
  skippedCount: number;
  /** Postcondition evaluation results (null unless the verification folded `passed`). */
  postconditionResults: ConditionResult[] | null;
  /** Warnings from conditions with onFailure='warn'. */
  warnings: string[];
  durationMs: number;
  timestamp: number;
}

// =============================================================================
// Constants
// =============================================================================

export const CONTRACT_CONFIG_VERSION = '1.0.0';

export const CONTRACT_FILE_EXTENSION = '.contract.uibridge.json';
