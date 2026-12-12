/**
 * Contract Executor
 *
 * Evaluates verification contracts: preconditions → verification → postconditions.
 * Wraps the existing SpecExecutor for assertion evaluation.
 */

import { SpecExecutor, foldSpecResults, type UnknownAnswer } from '../specs/executor';
import type { SpecExecutionOptions, SpecAssertionResult } from '../specs/types';
import { getGlobalSpecStore } from '../specs/store';
import type { DiscoveredElement } from '../control/types';
import type { AIDiscoveredElement } from '../ai/types';
import type { AssertionConfig } from '../ai/assertions';
import type {
  VerificationContract,
  ContractCondition,
  ConditionResult,
  ContractExecutionResult,
} from './types';
import type { AssertionOutcome, OutcomeCounts } from '../observation/outcome';
import type { UnknownCode } from '../observation/observation';

const NO_COUNTS: OutcomeCounts = { passed: 0, failed: 0, unknown: 0 };

/**
 * `counts` with the verdict that DECIDED the contract added, so a contract's
 * `outcome` is always what its own `outcomeCounts` fold to (a gating condition
 * that failed is one `failed`; one that could not be established, a skip, or a
 * verification that could not run is one `unknown`).
 */
function withDecider(counts: OutcomeCounts, decider: AssertionOutcome): OutcomeCounts {
  return { ...counts, [decider]: counts[decider] + 1 };
}

export class ContractExecutor {
  private specExecutor: SpecExecutor;

  constructor(config?: Partial<AssertionConfig>) {
    this.specExecutor = new SpecExecutor(config);
  }

  /**
   * Update the element registry (pass-through to SpecExecutor).
   */
  updateElements(elements: Array<DiscoveredElement | AIDiscoveredElement>): void {
    this.specExecutor.updateElements(elements);
  }

  /**
   * Execute a full verification contract. The outcome is decided in phase
   * order — see {@link ContractExecutionResult}.
   */
  async execute(
    contract: VerificationContract,
    options?: ContractExecutionOptions
  ): Promise<ContractExecutionResult> {
    const startTime = Date.now();
    const warnings: string[] = [];
    const base = { contractId: contract.id, contractName: contract.name, warnings };
    const finish = (
      fields: Omit<
        ContractExecutionResult,
        'contractId' | 'contractName' | 'warnings' | 'durationMs' | 'timestamp'
      >
    ): ContractExecutionResult => ({
      ...base,
      ...fields,
      durationMs: Date.now() - startTime,
      timestamp: Date.now(),
    });

    // Phase 1: Evaluate preconditions. They are gates, not verdicts: a
    // contract with none proceeds.
    const preconditionResults: ConditionResult[] = [];
    for (const condition of contract.preconditions) {
      const result = await this.evaluateCondition(condition, 'precondition');
      preconditionResults.push(result);
      if (result.outcome === 'passed') continue;

      if (condition.onFailure === 'warn') {
        warnings.push(`Precondition warning: ${condition.description}`);
        continue;
      }
      const notRun = {
        preconditionResults,
        verificationResults: null,
        postconditionResults: null,
        outcomeCounts: { ...NO_COUNTS },
        skippedCount: 0,
      };
      if (condition.onFailure === 'skip') {
        return finish({
          ...notRun,
          outcomeCounts: withDecider(NO_COUNTS, 'unknown'),
          skipped: true,
          outcome: 'unknown',
          unknownCodes: ['not_attempted_by_policy'],
          unknownDetail: `precondition "${condition.id}" did not pass (${result.outcome}), so the contract was skipped and verified nothing`,
        });
      }
      // onFailure === 'fail': a gating condition.
      const gated = gatingOutcome(result, 'precondition');
      return finish({
        ...notRun,
        outcomeCounts: withDecider(NO_COUNTS, gated.outcome),
        skipped: false,
        ...gated,
      });
    }

    // Phase 2: Run verification.
    const verification = await this.runVerification(contract, options?.specOptions);
    if ('unknown' in verification) {
      return finish({
        preconditionResults,
        skipped: false,
        verificationResults: null,
        postconditionResults: null,
        outcome: 'unknown',
        outcomeCounts: withDecider(NO_COUNTS, 'unknown'),
        unknownCodes: [verification.unknown.code],
        unknownDetail: verification.unknown.detail,
        skippedCount: 0,
      });
    }
    const verificationResults = verification.results;
    const folded = foldSpecResults(verificationResults);
    const verified = {
      preconditionResults,
      skipped: false,
      verificationResults,
      outcomeCounts: folded.outcomeCounts,
      skippedCount: folded.skippedCount,
    };

    if (folded.outcome !== 'passed') {
      return finish({
        ...verified,
        postconditionResults: null,
        outcome: folded.outcome,
        unknownCodes: folded.unknownCodes,
      });
    }

    // Phase 3: Evaluate postconditions (the verification folded `passed`).
    // A gating postcondition can only lower the outcome.
    const postconditionResults: ConditionResult[] = [];
    for (const condition of contract.postconditions) {
      const result = await this.evaluateCondition(condition, 'postcondition');
      postconditionResults.push(result);
      if (result.outcome === 'passed') continue;

      if (condition.onFailure === 'fail') {
        const gated = gatingOutcome(result, 'postcondition');
        return finish({
          ...verified,
          outcomeCounts: withDecider(folded.outcomeCounts, gated.outcome),
          postconditionResults,
          ...gated,
        });
      }
      // 'warn' — and 'skip', which has no meaning after verification: a warning.
      warnings.push(`Postcondition warning: ${condition.description}`);
    }

    return finish({
      ...verified,
      postconditionResults,
      outcome: 'passed',
      unknownCodes: folded.unknownCodes,
    });
  }

  // ---------------------------------------------------------------------------
  // Condition Evaluation
  // ---------------------------------------------------------------------------

  private async evaluateCondition(
    condition: ContractCondition,
    phase: 'precondition' | 'postcondition'
  ): Promise<ConditionResult> {
    const startTime = Date.now();
    const verdict = (
      outcome: AssertionOutcome,
      unknown?: { code?: UnknownCode; detail?: string }
    ): Pick<ConditionResult, 'outcome' | 'code' | 'unknownDetail' | 'skippedContract'> => ({
      outcome,
      ...(outcome === 'unknown' ? { code: unknown?.code ?? 'not_reported' } : {}),
      ...(outcome === 'unknown' && unknown?.detail ? { unknownDetail: unknown.detail } : {}),
      // Only a precondition can skip a contract; after verification a `skip`
      // condition is a warning.
      skippedContract:
        phase === 'precondition' && outcome !== 'passed' && condition.onFailure === 'skip',
    });
    const common = {
      conditionId: condition.id,
      description: condition.description,
      onFailure: condition.onFailure,
    };

    switch (condition.check.type) {
      case 'assertion': {
        const result = await this.specExecutor.executeAssertion(condition.check.assertion);
        // A skipped assertion established nothing: the condition is unknown.
        const v = result.skipped
          ? verdict('unknown', {
              code: 'not_attempted_by_policy',
              detail: `the condition's assertion was skipped (${result.skipReason ?? 'disabled'}), so the condition was not established`,
            })
          : result.result
            ? verdict(result.result.outcome, {
                code: result.result.code,
                detail: result.result.unknownDetail,
              })
            : verdict('unknown', {
                code: 'not_reported',
                detail: "the condition's assertion reported no result",
              });
        return {
          ...common,
          ...v,
          assertionResult: result,
          durationMs: Date.now() - startTime,
        };
      }

      case 'api': {
        const { endpoint, method, expectedStatus, headers, timeout } = condition.check;
        const protocol = urlProtocol(endpoint);
        if (protocol !== 'http:' && protocol !== 'https:') {
          // Nothing safe to request: there is no expectation this check can test.
          return {
            ...common,
            ...verdict('unknown', {
              code: 'no_expectation',
              detail: `the endpoint ${JSON.stringify(endpoint)} is not an http(s) URL`,
            }),
            durationMs: Date.now() - startTime,
          };
        }
        const controller = new AbortController();
        const timeoutId = timeout ? setTimeout(() => controller.abort(), timeout) : undefined;
        try {
          const response = await fetch(endpoint, {
            method,
            headers,
            signal: controller.signal,
          });
          // A received status other than the expected one is a real failure.
          return {
            ...common,
            ...verdict(response.status === expectedStatus ? 'passed' : 'failed'),
            apiResult: {
              status: response.status,
              ok: response.ok,
              durationMs: Date.now() - startTime,
            },
            durationMs: Date.now() - startTime,
          };
        } catch (err) {
          // The request itself threw (network, abort/timeout): the check could
          // not look, so it is unknown — never the same value as a wrong status.
          return {
            ...common,
            ...verdict('unknown', {
              code: 'producer_failed',
              detail: `the request to ${endpoint} threw: ${err instanceof Error ? err.message : String(err)}`,
            }),
            durationMs: Date.now() - startTime,
          };
        } finally {
          if (timeoutId) clearTimeout(timeoutId);
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Verification
  // ---------------------------------------------------------------------------

  private async runVerification(
    contract: VerificationContract,
    options?: SpecExecutionOptions
  ): Promise<{ results: SpecAssertionResult[] } | { unknown: UnknownAnswer }> {
    const verification = contract.verification;

    switch (verification.type) {
      case 'inline': {
        const results: SpecAssertionResult[] = [];
        for (const assertion of verification.assertions) {
          results.push(await this.specExecutor.executeAssertion(assertion));
        }
        return { results };
      }

      case 'specGroupRef': {
        // Resolve the spec group from the global SpecStore
        const specStore = getGlobalSpecStore();
        const specConfig = specStore.get(verification.specId);
        if (!specConfig) {
          return {
            unknown: {
              code: 'producer_not_run',
              detail:
                `the contract's verification references spec "${verification.specId}", ` +
                `which is not loaded in the SpecStore (load it with ` +
                `specStore.load("${verification.specId}", config) first)`,
            },
          };
        }

        const group = specConfig.groups.find((g) => g.id === verification.groupId);
        if (!group) {
          return {
            unknown: {
              code: 'no_expectation',
              detail:
                `the contract's verification references group "${verification.groupId}" ` +
                `in spec "${verification.specId}", which has no such group ` +
                `(available groups: ${specConfig.groups.map((g) => g.id).join(', ')})`,
            },
          };
        }

        const groupResult = await this.specExecutor.executeGroup(group, options);
        return { results: groupResult.assertionResults };
      }
    }
  }
}

/** The URL's protocol (`'https:'`), or `null` when the string does not parse as a URL. */
function urlProtocol(url: string): string | null {
  try {
    return new URL(url).protocol;
  } catch {
    return null;
  }
}

/**
 * The contract outcome a gating condition that did not pass decides: `failed`
 * when it failed, `unknown` with its code when it could not be checked.
 */
function gatingOutcome(
  result: ConditionResult,
  phase: 'precondition' | 'postcondition'
): Pick<ContractExecutionResult, 'unknownCodes' | 'unknownDetail'> & {
  outcome: 'failed' | 'unknown';
} {
  if (result.outcome === 'failed') return { outcome: 'failed', unknownCodes: [] };
  return {
    outcome: 'unknown',
    unknownCodes: [result.code ?? 'not_reported'],
    unknownDetail: `${phase} "${result.conditionId}" could not be established${
      result.unknownDetail ? `: ${result.unknownDetail}` : ''
    }`,
  };
}

// =============================================================================
// Options
// =============================================================================

export interface ContractExecutionOptions {
  /** Options passed through to SpecExecutor for the verification phase. */
  specOptions?: SpecExecutionOptions;
}
