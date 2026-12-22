/**
 * Spec Executor
 *
 * Converts SpecAssertions to AssertionRequests and delegates
 * to the existing AssertionExecutor from ui-bridge/ai.
 */

import type { AssertionRequest, AssertionResult, SearchCriteria } from '../ai/types';
import { AssertionExecutor, type AssertionConfig } from '../ai/assertions';
import type { DiscoveredElement } from '../control/types';
import type { AIDiscoveredElement } from '../ai/types';
import type {
  SpecConfig,
  SpecGroup,
  SpecAssertion,
  SpecTarget,
  SpecAssertionResult,
  SpecGroupResult,
  SpecExecutionResult,
  SpecExecutionOptions,
  AssertionCondition,
} from './types';
import { SPEC_CONFIG_VERSION } from './types';
import { getGlobalCtr } from '../ctr/registry';
import type { ArtifactStore } from '../artifacts/types';
import { createArtifact, captureEnvironment } from '../artifacts/factory';
import { foldOutcomes, type FoldedOutcome, type Verdict } from '../observation/outcome';
import type { UnknownCode } from '../observation/observation';
import { UNKNOWN_CODE_DIAGNOSTICS } from '../diagnostics';

// =============================================================================
// Target Resolution
// =============================================================================

/**
 * Resolve a SpecTarget to an AssertionRequest target.
 *
 * For elementId targets, returns a SearchCriteria with idPattern for exact
 * ID matching rather than a raw string (which would be treated as a text search).
 */
export function resolveTarget(target: SpecTarget): string | SearchCriteria {
  switch (target.type) {
    case 'elementId':
      // Use exact ID pattern match instead of text search.
      // A raw string would become { text: "id-value", fuzzy: true } which fails
      // for elements with no matching text content (e.g. container elements).
      return { idPattern: target.elementId, fuzzy: false };
    case 'search':
      return target.criteria;
    case 'ctr': {
      // Resolve through the Central Target Registry.
      // Returns SearchCriteria derived from the best available selector.
      const ctr = getGlobalCtr();
      const criteria = ctr.resolveToSearchCriteria(target.logicalName);
      if (criteria) return criteria;
      // Fallback: treat logical name as an ID pattern if CTR has no entry, or
      // only css/xpath selectors, which no search reads.
      return { idPattern: target.logicalName, fuzzy: true };
    }
  }
}

// =============================================================================
// Executor
// =============================================================================

export interface SpecExecutorConfig {
  /** Assertion configuration. */
  assertionConfig?: Partial<AssertionConfig>;
  /** Optional artifact store — when set, results are automatically persisted as immutable artifacts. */
  artifactStore?: ArtifactStore;
  /** Spec ID used as source when creating artifacts. */
  specId?: string;
}

export class SpecExecutor {
  private assertionExecutor: AssertionExecutor;
  private artifactStore?: ArtifactStore;
  private specId?: string;
  /** How many elements the last {@link updateElements} registered. */
  private registeredElementCount = 0;

  constructor(config?: Partial<AssertionConfig> | SpecExecutorConfig) {
    // Support both legacy (Partial<AssertionConfig>) and new (SpecExecutorConfig) signatures
    if (config && 'artifactStore' in config) {
      const c = config as SpecExecutorConfig;
      this.assertionExecutor = new AssertionExecutor(c.assertionConfig);
      this.artifactStore = c.artifactStore;
      this.specId = c.specId;
    } else {
      this.assertionExecutor = new AssertionExecutor(
        config as Partial<AssertionConfig> | undefined
      );
    }
  }

  /**
   * Update the element registry (pass-through to AssertionExecutor).
   */
  updateElements(elements: Array<DiscoveredElement | AIDiscoveredElement>): void {
    this.registeredElementCount = elements.length;
    this.assertionExecutor.updateElements(elements);
  }

  /**
   * Convert a SpecAssertion to an AssertionRequest.
   */
  toAssertionRequest(assertion: SpecAssertion): AssertionRequest {
    const request: AssertionRequest = {
      target: resolveTarget(assertion.target),
      type: assertion.assertionType,
      expected: assertion.expected,
      attributeName: assertion.attributeName,
      propertyName: assertion.propertyName,
      timeout: assertion.timeout,
      message: assertion.message,
    };

    if (assertion.relatedTarget) {
      request.relatedTarget = resolveTarget(assertion.relatedTarget);
    }
    if (assertion.minGap !== undefined) {
      request.minGap = assertion.minGap;
    }

    return request;
  }

  /**
   * Evaluate a condition to determine if an assertion should be executed.
   * `met` → run the assertion; `not_met` → skip it (no opinion, left out of
   * the fold); an `unknown` answer means the condition could not be judged —
   * nothing is registered to look at (`producer_not_run`) or the condition's
   * `type` is not one the executor knows (`no_expectation`) — and the
   * assertion is recorded `unknown` with that code, never skipped.
   */
  private async evaluateCondition(
    condition: AssertionCondition
  ): Promise<'met' | 'not_met' | UnknownAnswer> {
    const type = (condition as { type: unknown }).type;
    if (type !== 'exists' && type !== 'notExists' && type !== 'hasText') {
      return {
        code: 'no_expectation',
        detail: `the assertion's condition has type ${JSON.stringify(type)}, which the spec executor does not know`,
      };
    }
    // An empty registry rules nothing in or out: `exists` would read every
    // target as absent and `notExists` as present.
    if (this.registeredElementCount === 0) {
      return {
        code: 'producer_not_run',
        detail: "no element is registered, so the assertion's condition could not be evaluated",
      };
    }

    const target = resolveTarget(condition.target);
    // Use non-fuzzy search for conditions to prevent false positives
    // (e.g. "Connected" fuzzy-matching "Disconnected")
    const element = await this.assertionExecutor.findElement(target, false);

    switch (condition.type) {
      case 'exists':
        return element !== null ? 'met' : 'not_met';
      case 'notExists':
        return element === null ? 'met' : 'not_met';
      case 'hasText': {
        if (!element) return 'not_met';
        // Check state.textContent first (actual element text), then accessible properties
        const textContent =
          element.state?.textContent ||
          element.accessibleName ||
          element.label ||
          element.description ||
          '';
        return textContent.toLowerCase().includes(condition.text.toLowerCase()) ? 'met' : 'not_met';
      }
    }
  }

  /**
   * Execute a single SpecAssertion.
   */
  async executeAssertion(assertion: SpecAssertion): Promise<SpecAssertionResult> {
    if (!assertion.enabled) {
      return {
        assertionId: assertion.id,
        severity: assertion.severity,
        category: assertion.category,
        skipped: true,
        skipReason: 'disabled',
        result: null,
      };
    }

    // Check condition if present - skip assertion if condition is not met
    // This implements "A when B" logic: only evaluate A if B is true
    if (assertion.condition) {
      const condition = await this.evaluateCondition(assertion.condition);
      if (typeof condition === 'object') {
        // The condition could not be judged: the assertion's verdict is
        // unknown, and it is folded — not skipped as "no opinion".
        return {
          assertionId: assertion.id,
          severity: assertion.severity,
          category: assertion.category,
          skipped: false,
          result: unknownAssertionResult(assertion, condition),
        };
      }
      if (condition === 'not_met') {
        // Condition not met - skip this assertion (no opinion)
        return {
          assertionId: assertion.id,
          severity: assertion.severity,
          category: assertion.category,
          skipped: true,
          skipReason: 'condition_not_met',
          result: null,
        };
      }
    }

    const request = this.toAssertionRequest(assertion);
    const result = await this.assertionExecutor.assert(request);

    return {
      assertionId: assertion.id,
      severity: assertion.severity,
      category: assertion.category,
      skipped: false,
      result,
    };
  }

  /**
   * Execute all assertions in a SpecGroup. The group's verdict folds its
   * non-skipped assertions (see {@link SpecGroupResult}); under
   * `stopOnFailure` the group stops at the first `failed` assertion (an
   * `unknown` one is not a failure) and records the rest
   * `unknown(not_attempted_by_policy)`.
   */
  async executeGroup(group: SpecGroup, options?: SpecExecutionOptions): Promise<SpecGroupResult> {
    return this.runGroup(group, options, false);
  }

  private async runGroup(
    group: SpecGroup,
    options: SpecExecutionOptions | undefined,
    alreadyStopped: boolean
  ): Promise<SpecGroupResult> {
    const startTime = Date.now();
    const assertionResults = await this.runAssertions(
      group.assertions,
      options,
      alreadyStopped,
      group.id
    );

    const groupResult: SpecGroupResult = {
      groupId: group.id,
      groupName: group.name,
      assertionResults,
      ...foldSpecResults(assertionResults),
      durationMs: Date.now() - startTime,
      timestamp: Date.now(),
    };

    await this.emitArtifact(groupResult);
    return groupResult;
  }

  /**
   * Run assertions in order. Filtered/disabled ones are recorded skipped;
   * once `stopOnFailure` has stopped the run (here, or earlier when
   * `alreadyStopped`), every remaining assertion that would have run is
   * recorded `unknown(not_attempted_by_policy)`.
   */
  private async runAssertions(
    assertions: SpecAssertion[],
    options: SpecExecutionOptions | undefined,
    alreadyStopped: boolean,
    groupId?: string
  ): Promise<SpecAssertionResult[]> {
    const results: SpecAssertionResult[] = [];
    let stopped = alreadyStopped;

    for (const assertion of assertions) {
      const groupField = groupId !== undefined ? { groupId } : {};
      if (shouldSkip(assertion, options)) {
        results.push({
          assertionId: assertion.id,
          ...groupField,
          severity: assertion.severity,
          category: assertion.category,
          skipped: true,
          skipReason: assertion.enabled ? 'filtered' : 'disabled',
          result: null,
        });
        continue;
      }

      if (stopped) {
        results.push({
          assertionId: assertion.id,
          ...groupField,
          severity: assertion.severity,
          category: assertion.category,
          skipped: false,
          result: unknownAssertionResult(assertion, {
            code: 'not_attempted_by_policy',
            detail:
              'the run stopped early (stopOnFailure): an earlier assertion failed, so this one was not run',
          }),
        });
        continue;
      }

      const result = await this.executeAssertion(assertion);
      if (groupId !== undefined) result.groupId = groupId;
      results.push(result);

      if (options?.stopOnFailure && !result.skipped && result.result?.outcome === 'failed') {
        stopped = true;
      }
    }

    return results;
  }

  /**
   * Execute a full SpecConfig. The run's verdict folds every non-skipped
   * assertion (see {@link SpecExecutionResult}). Under `stopOnFailure`, the
   * first `failed` assertion stops the run: the assertions of every later
   * group, and every ungrouped assertion, are recorded
   * `unknown(not_attempted_by_policy)`.
   */
  async execute(config: SpecConfig, options?: SpecExecutionOptions): Promise<SpecExecutionResult> {
    const startTime = Date.now();
    let stopped = false;

    // Execute groups
    const groupResults: SpecGroupResult[] = [];
    for (const group of config.groups) {
      if (options?.groupIds && !options.groupIds.includes(group.id)) continue;

      const groupResult = await this.runGroup(group, options, stopped);
      groupResults.push(groupResult);

      if (options?.stopOnFailure && groupResult.outcomeCounts.failed > 0) stopped = true;
    }

    // Execute ungrouped assertions
    const ungroupedResults = config.assertions
      ? await this.runAssertions(config.assertions, options, stopped)
      : [];

    const allResults = [...groupResults.flatMap((gr) => gr.assertionResults), ...ungroupedResults];
    const folded = foldSpecResults(allResults);

    const executionResult: SpecExecutionResult = {
      specVersion: config.version ?? SPEC_CONFIG_VERSION,
      groupResults,
      ungroupedResults,
      totalAssertions: allResults.length,
      ...folded,
      durationMs: Date.now() - startTime,
      timestamp: Date.now(),
    };

    await this.emitArtifact(executionResult);
    return executionResult;
  }

  // ---------------------------------------------------------------------------
  // Artifact Emission
  // ---------------------------------------------------------------------------

  /**
   * Emit a result to the artifact store if configured.
   * Failures are silently caught to avoid breaking the execution pipeline.
   */
  private async emitArtifact(result: SpecExecutionResult | SpecGroupResult): Promise<void> {
    if (!this.artifactStore) return;
    try {
      const artifact = await createArtifact(
        result,
        { specId: this.specId, triggeredBy: 'manual' },
        captureEnvironment()
      );
      await this.artifactStore.save(artifact);
    } catch {
      // Artifact emission is best-effort — don't break spec execution
    }
  }
}

// =============================================================================
// Helpers
// =============================================================================

/** Why a check could not look: an {@link UnknownCode} and its human-readable detail. */
export interface UnknownAnswer {
  code: UnknownCode;
  detail: string;
}

/**
 * The fold of spec assertion results: skipped ones carry no verdict and are
 * counted apart; the rest fold through {@link foldOutcomes}, so an empty fold
 * is `unknown(no_results)`. A non-skipped result with no assertion result is
 * `unknown(not_reported)`.
 */
export function foldSpecResults(
  results: readonly SpecAssertionResult[]
): FoldedOutcome & { skippedCount: number } {
  const verdicts: Verdict[] = [];
  let skippedCount = 0;
  for (const r of results) {
    if (r.skipped) {
      skippedCount++;
      continue;
    }
    verdicts.push(r.result ?? { outcome: 'unknown', code: 'not_reported' });
  }
  return { ...foldOutcomes(verdicts), skippedCount };
}

/**
 * The result of a spec assertion that could not be checked: `outcome:
 * 'unknown'` with its code, no `actual`, and the code's `UB-OBS-*` diagnostic.
 */
function unknownAssertionResult(assertion: SpecAssertion, unknown: UnknownAnswer): AssertionResult {
  const target = resolveTarget(assertion.target);
  const targetStr = typeof target === 'string' ? target : JSON.stringify(target);
  return {
    outcome: 'unknown',
    code: unknown.code,
    unknownDetail: unknown.detail,
    target: targetStr,
    targetDescription: assertion.target.label ?? targetStr,
    expected: assertion.expected,
    actual: undefined,
    failureReason: `Cannot check ${assertion.assertionType} assertion: ${unknown.detail}`,
    failureCode: UNKNOWN_CODE_DIAGNOSTICS[unknown.code],
    durationMs: 0,
    timestamp: Date.now(),
  };
}

function shouldSkip(assertion: SpecAssertion, options?: SpecExecutionOptions): boolean {
  if (!assertion.enabled) return true;
  if (options?.assertionIds && !options.assertionIds.includes(assertion.id)) return true;
  if (options?.categories && !options.categories.includes(assertion.category)) return true;
  if (options?.severities && !options.severities.includes(assertion.severity)) return true;
  if (options?.skipUnreviewed && !assertion.reviewed) return true;
  return false;
}
