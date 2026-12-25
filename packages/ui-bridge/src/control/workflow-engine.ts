/**
 * Workflow Engine
 *
 * Executes multi-step workflows with error handling and state tracking.
 */

import type { UIBridgeRegistry } from '../core/registry';
import type { WorkflowStep, Workflow } from '../core/types';
import { BUILT_IN_ACTION_VERBS } from '../core/action-verbs';
import type {
  WorkflowRunRequest,
  WorkflowRunResponse,
  WorkflowStepResult,
  WorkflowRunStatus,
  WorkflowEngine,
  ActionExecutor,
  ControlActionResponse,
  ComponentActionResponse,
} from './types';
import type { UiBridgeErrorCode } from '../diagnostics';
import { buildActionFailureDetails } from '../diagnostics';
import { SemanticSnapshotManager, createSnapshotManager } from '../ai/semantic-snapshot';
import { computeDiff } from '../ai/semantic-diff';
import type { SemanticSnapshot, ElementChange } from '../ai/types';
import {
  computeVerification,
  predictsOutsideScope,
  unmeasuredLeavesUnread,
} from './effect-containment';
import { composeSignatures } from './effect-composition';
import type { CompositionStep } from './effect-composition';
import type { SignatureLookup } from './effect-signatures';
import { createDefaultSignatureRegistry } from './effect-signatures';
import type { EffectVerification, ObservedDelta } from './effect-types';
import { foldOutcomes } from '../observation/outcome';
import type { Verdict } from '../observation/outcome';
import type { UnknownCode } from '../observation/observation';
import { isUnknownCode } from '../observation/observation';

/**
 * Options controlling the workflow engine's D3 effect-composition behaviour.
 */
export interface WorkflowEngineOptions {
  /**
   * Enable workflow-level effect composition (Phase 3b). Default OFF — when
   * off the engine is byte-identical to its pre-D3 behaviour: no snapshots are
   * captured and no `compositionVerification` is produced. Mirrors the
   * executor's `enableEffectVerification` opt-in.
   */
  enableEffectComposition?: boolean;
  /** Signature registry for composition. Defaults to the Phase 1 registry. */
  signatureRegistry?: SignatureLookup;
}

/** An appeared element is "error-like" by the same heuristic the diff uses. */
function isErrorChange(change: ElementChange): boolean {
  return change.semanticType?.includes('error') === true || change.type === 'alert';
}

/**
 * Derive the navigated-to route from the pre/post page context (mirrors the
 * verifier's `deriveNavigatedTo`). Returns the post route only when it differs.
 */
function deriveNavigatedTo(pre: SemanticSnapshot, post: SemanticSnapshot): string | undefined {
  const preRoute = pre.page.pathname ?? pre.page.url;
  const postRoute = post.page.pathname ?? post.page.url;
  if (postRoute !== undefined && postRoute !== preRoute) return postRoute;
  return undefined;
}

/**
 * Build an {@link ObservedDelta} from a pre/post snapshot pair using the same
 * construction the per-action verifier uses (`effect-verifier.ts`):
 * appeared/disappeared/modified/navigatedTo/errorsAppeared from `computeDiff`.
 */
function observedFromSnapshots(pre: SemanticSnapshot, post: SemanticSnapshot): ObservedDelta {
  // Uncapped, as the verifier's: the 20-change default is a display limit.
  const diff = computeDiff(pre, post, { maxModifications: Infinity });
  return {
    appeared: diff.changes.appeared,
    disappeared: diff.changes.disappeared,
    modified: diff.changes.modified,
    navigatedTo: deriveNavigatedTo(pre, post),
    errorsAppeared: diff.changes.appeared.filter(isErrorChange).length,
  };
}

/**
 * Classify a thrown workflow-step error into a canonical diagnostic code.
 * Deterministic from the error message; defaults to `UB-ACTION-FAILED`.
 */
function classifyStepError(message: string): UiBridgeErrorCode {
  const m = message.toLowerCase();
  if (m.includes('timeout') || m.includes('timed out')) return 'UB-ACTION-TIMEOUT';
  if (m.includes('not found')) return 'UB-ELEM-NOT-FOUND';
  if (m.includes('condition not met')) return 'UB-STATE-NOT-REACHED';
  if (m.includes('requires') || m.includes('unknown step type')) return 'UB-VALIDATION-ERROR';
  return 'UB-ACTION-FAILED';
}

/**
 * Read a per-step `effectVerification` off a step's action result, if present.
 * `executeStepInternal` returns the raw `ControlActionResponse` for
 * element/component actions; when the executor has effect verification enabled
 * and a signature resolved, that response carries `effectVerification`. Purely
 * read-only — returns undefined for any non-action result shape.
 */
function extractStepEffectVerification(result: unknown): EffectVerification | undefined {
  if (result && typeof result === 'object' && 'effectVerification' in result) {
    const v = (result as Partial<ControlActionResponse>).effectVerification;
    return v ?? undefined;
  }
  return undefined;
}

/**
 * The response of an `element-action` or `component-action` step whose action
 * resolved `{ success: false }`, else `null`. Both executor calls report a
 * refusal or a failed dispatch as a value, not a throw, so without this the
 * step read as a success with the failure buried in its `result`.
 */
function failedActionResponse(
  step: WorkflowStep,
  result: unknown
): ControlActionResponse | ComponentActionResponse | null {
  if (step.type !== 'element-action' && step.type !== 'component-action') return null;
  if (typeof result !== 'object' || result === null) {
    const error = `${step.type} step resolved ${result === null ? 'null' : typeof result}, not an action response`;
    return {
      success: false,
      error,
      failureDetails: buildActionFailureDetails('UB-ACTION-FAILED', error, {
        context: { stepId: step.id, stepType: step.type },
      }),
    } as ControlActionResponse;
  }
  const response = result as ControlActionResponse | ComponentActionResponse;
  if (response.success) return null;
  const error =
    response.error ||
    response.failureDetails?.message ||
    `${step.type} step failed with no error message`;
  return {
    ...response,
    error,
    // Executor-supplied details keep their own code and gain the step's id
    // and type (which win over a same-named key the executor set). Without
    // them, the message is classified like the throw arm, so the same message
    // gets the same code whether the executor threw it or returned it.
    failureDetails: response.failureDetails
      ? {
          ...response.failureDetails,
          context: { ...response.failureDetails.context, stepId: step.id, stepType: step.type },
        }
      : buildActionFailureDetails(classifyStepError(error), error, {
          context: { stepId: step.id, stepType: step.type },
        }),
  };
}

/**
 * The verdict a `custom` step's handler RESOLVED, when it resolved one. A
 * handler that returns `{ success: false }` failed (as the native server reads
 * it); one that returns a three-state `outcome` is taken at its word —
 * `failed`, or `unknown` with its `code` (`not_reported` when that is not an
 * `UnknownCode`); any other `outcome` value is `unknown(not_reported)`, a
 * verdict the engine cannot read. `null` when the result carries none of
 * these (or `outcome: 'passed'`), which is a pass: the handler ran and did
 * not object.
 */
function customStepVerdict(
  result: unknown
):
  | { outcome: 'failed'; error: string }
  | { outcome: 'unknown'; code: UnknownCode; detail: string }
  | null {
  if (typeof result !== 'object' || result === null) return null;
  const r = result as { success?: unknown; outcome?: unknown; code?: unknown; error?: unknown };
  const error = typeof r.error === 'string' && r.error ? r.error : undefined;
  if (r.success === false || r.outcome === 'failed') {
    return {
      outcome: 'failed',
      error:
        error ??
        (r.success === false
          ? 'Custom handler returned failure'
          : 'Custom handler returned outcome failed'),
    };
  }
  if (r.outcome === 'unknown') {
    return {
      outcome: 'unknown',
      code: isUnknownCode(r.code) ? r.code : 'not_reported',
      detail: error ?? 'Custom handler returned outcome unknown',
    };
  }
  // A verdict the engine cannot read is not a handler that "did not object".
  if (r.outcome !== undefined && r.outcome !== 'passed') {
    return {
      outcome: 'unknown',
      code: 'not_reported',
      detail: `Custom handler returned an unrecognised outcome: ${JSON.stringify(r.outcome) ?? String(r.outcome)}`,
    };
  }
  return null;
}

/**
 * Thrown by a step that could not decide — it neither passed nor failed. The
 * step is recorded `unknown` with this `code`, never `failed`: an assert with
 * no expectation, or one over an empty element registry, could not look.
 */
class StepUnknownError extends Error {
  constructor(
    readonly code: UnknownCode,
    message: string
  ) {
    super(message);
    this.name = 'StepUnknownError';
  }
}

/**
 * The response for a workflow that was never run (no such workflow, no bridge
 * to run it on): `status: 'failed'` with `error` set, and the verdict
 * `unknown(producer_not_run)` — nothing ran, so nothing was shown to hold or
 * to fail. Every {@link WorkflowRunResponse} carries `outcome`, this one too.
 */
export function workflowNotRunResponse(
  workflowId: string,
  error: string,
  runId = ''
): WorkflowRunResponse {
  const now = Date.now();
  return {
    workflowId,
    runId,
    status: 'failed',
    outcome: 'unknown',
    outcomeCounts: { passed: 0, failed: 0, unknown: 0 },
    unknownCodes: ['producer_not_run'],
    steps: [],
    totalSteps: 0,
    error,
    startedAt: now,
    completedAt: now,
    durationMs: 0,
  };
}

/**
 * Whether `cancel()` has cancelled the run. A function rather than an inline
 * comparison so the compiler does not narrow `status` across the awaits in
 * the step loop, during which `cancel()` may change it.
 */
function isCancelled(state: WorkflowRunState): boolean {
  return state.status === 'cancelled';
}

/**
 * Generate a unique run ID
 */
function generateRunId(): string {
  return `run-${Date.now()}-${Math.random().toString(36).substr(2, 8)}`;
}

/**
 * Default workflow engine implementation
 */
export class DefaultWorkflowEngine implements WorkflowEngine {
  private activeRuns = new Map<string, WorkflowRunState>();

  /** D3 Phase 3b: workflow-level effect composition. Default OFF. */
  private effectCompositionEnabled: boolean;
  private signatureRegistry: SignatureLookup;
  /** Lazily-constructed snapshot manager (only built when composition runs). */
  private snapshotManager?: SemanticSnapshotManager;

  constructor(
    private registry: UIBridgeRegistry,
    private executor: ActionExecutor,
    options: WorkflowEngineOptions = {}
  ) {
    this.effectCompositionEnabled = options.enableEffectComposition ?? false;
    this.signatureRegistry =
      options.signatureRegistry ??
      createDefaultSignatureRegistry({
        // The same source the executor's default registry reads.
        declaredComponentSignature: (componentId, actionId) =>
          this.registry.getComponent(componentId)?.actions.find((a) => a.id === actionId)
            ?.signature,
      });
  }

  /**
   * Toggle workflow-level effect composition at runtime. When disabled the
   * engine behaves exactly as it did pre-D3 (no snapshots, no
   * `compositionVerification`).
   */
  setEffectCompositionEnabled(enabled: boolean): void {
    this.effectCompositionEnabled = enabled;
  }

  /** Lazy snapshot manager — built on first use so the off-path stays cheap. */
  private getSnapshotManager(): SemanticSnapshotManager {
    if (!this.snapshotManager) {
      // Uncapped: composition verification diffs this snapshot, and a 500-
      // element display cap would hide every change past it from O ⊆ P.
      this.snapshotManager = createSnapshotManager({ maxElements: Infinity });
    }
    return this.snapshotManager;
  }

  /** Capture a workflow-level semantic snapshot of the current control state. */
  private async captureSnapshot(): Promise<SemanticSnapshot> {
    const controlSnapshot = await this.executor.getSnapshot();
    return this.getSnapshotManager().createSnapshot(controlSnapshot);
  }

  /**
   * Run a workflow
   */
  async run(workflowId: string, request?: WorkflowRunRequest): Promise<WorkflowRunResponse> {
    const workflow = this.registry.getWorkflow(workflowId);
    if (!workflow) {
      return workflowNotRunResponse(
        workflowId,
        `Workflow not found: ${workflowId}`,
        generateRunId()
      );
    }

    const runId = generateRunId();
    const state: WorkflowRunState = {
      workflowId,
      runId,
      workflow,
      request,
      status: 'running',
      steps: [],
      currentStep: 0,
      startedAt: Date.now(),
    };

    this.activeRuns.set(runId, state);

    try {
      await this.executeWorkflow(state);
    } catch (error) {
      // The engine itself threw outside any step (a snapshot capture, the
      // composition check): the run's verdict cannot be trusted as decided,
      // so it is at best `unknown(producer_failed)`. Every step of the range
      // the throw left unrun is recorded `unknown(not_attempted_by_policy)`,
      // so `steps` and `outcomeCounts` agree. A cancelled run stays
      // `cancelled`, with its cancellation message; a run a step already
      // failed keeps that step's error first, the engine's appended.
      const message = error instanceof Error ? error.message : String(error);
      if (!isCancelled(state)) {
        state.error =
          state.status === 'failed' && state.error
            ? `${state.error}; the workflow engine then failed: ${message}`
            : message;
        state.status = 'failed';
      }
      state.engineFailed = true;
      this.recordUnrunSteps(
        state,
        (state.rangeSteps ?? workflow.steps).slice(state.steps.length),
        `the workflow engine failed: ${message}`
      );
    }

    state.completedAt = Date.now();
    state.durationMs = state.completedAt - state.startedAt;
    // Only now is the run's verdict in: until here a poll may see a status
    // (`cancelled` included, which `cancel()` sets at once) beside steps that
    // are still running or not yet recorded.
    state.finished = true;

    // Clean up after a delay
    setTimeout(() => {
      this.activeRuns.delete(runId);
    }, 60000);

    return this.buildResponse(state);
  }

  /**
   * Get workflow run status
   */
  async getRunStatus(runId: string): Promise<WorkflowRunResponse | null> {
    const state = this.activeRuns.get(runId);
    if (!state) return null;
    return this.buildResponse(state);
  }

  /**
   * Cancel a running workflow
   */
  async cancel(runId: string): Promise<boolean> {
    const state = this.activeRuns.get(runId);
    if (!state || state.status !== 'running') return false;

    state.status = 'cancelled';
    state.completedAt = Date.now();
    state.durationMs = state.completedAt - state.startedAt;
    state.error = 'Workflow cancelled by user';

    return true;
  }

  /**
   * List active runs
   */
  async listActiveRuns(): Promise<WorkflowRunResponse[]> {
    return (
      Array.from(this.activeRuns.values())
        // A run is active until it has finished — including one `cancel()` has
        // marked `cancelled` while a step is still in flight.
        .filter((state) => !state.finished)
        .map((state) => this.buildResponse(state))
    );
  }

  /**
   * Execute a workflow
   */
  private async executeWorkflow(state: WorkflowRunState): Promise<void> {
    const { workflow, request } = state;
    const params = { ...workflow.defaultParams, ...request?.params };

    // Find start step index
    let startIndex = 0;
    if (request?.startStep) {
      const idx = workflow.steps.findIndex((s) => s.id === request.startStep);
      if (idx >= 0) startIndex = idx;
    }

    // Find stop step index
    let stopIndex = workflow.steps.length;
    if (request?.stopStep) {
      const idx = workflow.steps.findIndex((s) => s.id === request.stopStep);
      if (idx >= 0) stopIndex = idx + 1;
    }

    state.rangeSteps = workflow.steps.slice(startIndex, stopIndex);

    // D3 Phase 3b: capture ONE workflow-level pre-snapshot before the first
    // step (only when composition is enabled). §6.4 — a single pre/post pair
    // for the whole run is the hot-loop mitigation vs N per-step captures.
    const compositionEnabled = this.effectCompositionEnabled;
    let preSnapshot: SemanticSnapshot | undefined;
    let compositionStartedAt = 0;
    const compositionSteps: CompositionStep[] = [];
    if (compositionEnabled) {
      preSnapshot = await this.captureSnapshot();
      compositionStartedAt = Date.now();
    }

    // Execute steps. A step that FAILED stops the run; one that could not
    // decide (`unknown`) does not — an unknown is not a failure. A step a
    // cancellation or a failure leaves unrun is still recorded, as
    // `unknown(not_attempted_by_policy)`, so the run answers one result per
    // step in its range and its fold cannot read the unrun ones as passes.
    for (let i = startIndex; i < stopIndex; i++) {
      // Check for cancellation
      if (isCancelled(state)) {
        this.recordUnrunSteps(state, workflow.steps.slice(i, stopIndex), 'the run was cancelled');
        break;
      }

      state.currentStep = i;
      const step = workflow.steps[i];

      // Read before the step runs: its handler may unmount its own element.
      if (compositionEnabled) {
        const compositionStep = this.toCompositionStep(step, params);
        if (compositionStep) compositionSteps.push(compositionStep);
      }

      const stepResult = await this.executeStep(step, params, request?.stepTimeout);
      state.steps.push(stepResult);

      // Stop on failure
      if (stepResult.outcome === 'failed') {
        // A run cancelled while this step ran stays `cancelled`; the step's
        // error is appended to the cancellation's, not lost.
        if (!isCancelled(state)) {
          state.status = 'failed';
          state.error = stepResult.error;
        } else if (stepResult.error) {
          state.error = state.error
            ? `${state.error}; step ${step.id} then failed: ${stepResult.error}`
            : stepResult.error;
        }
        this.recordUnrunSteps(
          state,
          workflow.steps.slice(i + 1, stopIndex),
          `step ${step.id} failed`
        );
        // Still attempt composition verification on the partial run so a drift
        // that caused the failure is surfaced.
        if (compositionEnabled && preSnapshot) {
          await this.verifyComposition(state, compositionSteps, preSnapshot, compositionStartedAt);
        }
        return;
      }
    }

    // D3 Phase 3b: capture the post-snapshot AFTER the last step and verify the
    // composed prediction against the end-to-end observed delta.
    if (compositionEnabled && preSnapshot) {
      await this.verifyComposition(state, compositionSteps, preSnapshot, compositionStartedAt);
    }

    // A cancelled run keeps `status: 'cancelled'`; only a run that went
    // through its whole range completes — and only once its composition check
    // is done, so a poll never sees a terminal `completed` before the run's
    // verdict can be in (the caller sets `finished` right after).
    if (!isCancelled(state)) state.status = 'completed';
  }

  /**
   * Record steps the run never attempted as `unknown(not_attempted_by_policy)`.
   */
  private recordUnrunSteps(state: WorkflowRunState, steps: WorkflowStep[], why: string): void {
    for (const step of steps) {
      state.steps.push({
        stepId: step.id,
        stepType: step.type,
        outcome: 'unknown',
        code: 'not_attempted_by_policy',
        unknownDetail: `Step ${step.id} was not attempted: ${why}`,
        durationMs: 0,
        timestamp: Date.now(),
      });
    }
  }

  /**
   * D3 Phase 3b: compose the executed steps' signatures into one workflow-level
   * prediction and verify it against the end-to-end observed delta. Stores the
   * result on `state.compositionVerification`. Skips entirely when no step
   * contributed a signature (composition is a no-op). Never throws.
   */
  private async verifyComposition(
    state: WorkflowRunState,
    compositionSteps: CompositionStep[],
    preSnapshot: SemanticSnapshot,
    startedAt: number
  ): Promise<void> {
    const composed = composeSignatures(compositionSteps, preSnapshot, this.signatureRegistry);

    // 0 signatures → composition is a no-op; leave compositionVerification unset.
    if (composed.stepsWithSignatures === 0) return;

    const post = await this.captureSnapshot();
    const observed = observedFromSnapshots(preSnapshot, post);
    const durationMs = Date.now() - startedAt;

    // Plan D5b: composition keeps WHOLE-PAGE O ⊆ P. The composed scope is the
    // union of the signature-bearing steps' scopes, and a signature-less or
    // `custom` step contributes none of it while it can change anything, so
    // narrowing to it would hide exactly the drift this check exists to catch.
    state.compositionScopeMiss = predictsOutsideScope(composed.predicted, composed.scope);
    state.compositionUnmeasured = unmeasuredLeavesUnread(
      composed.predicted,
      observed,
      preSnapshot,
      post
    );
    state.compositionVerification = computeVerification(
      composed.predicted,
      observed,
      preSnapshot,
      post,
      composed.scope,
      'causal',
      durationMs,
      { narrowToScope: false }
    );
  }

  /**
   * Map a workflow step, just before it runs, to the shape
   * {@link composeSignatures} consumes. Only ACTION steps contribute — a step
   * is an action iff it has a `step.action` AND its type is an action-dispatch
   * type (`element-action` / `component-action`). The action name + params +
   * target element id are read exactly as `executeStepInternal` reads them when
   * dispatching to `executor.executeAction`. The element's `reveals` glob list
   * is read from the registry (the same source the executor's signature
   * resolution uses), so a click whose target declares `reveals` predicts those
   * appearances; a click without `reveals` resolves no signature (correct).
   *
   * An element step is marked `customAction` when the target's registration
   * declares a handler of that name, or when the verb is no built-in, which only
   * a custom handler can run. What stays unknown, and unmarked: a built-in verb
   * on a target that is not a registered id. The executor finds that node in the
   * DOM, where it may belong to an element registered under another id.
   */
  private toCompositionStep(
    step: WorkflowStep,
    workflowParams: Record<string, unknown>
  ): CompositionStep | undefined {
    if (step.type !== 'element-action' && step.type !== 'component-action') return undefined;
    const { action, target } = step;
    if (!action) return undefined;
    const params = this.interpolateParams(step.params || {}, workflowParams);
    if (!target) return { action, params };
    if (step.type === 'component-action') return { action, component: { id: target }, params };
    const registered = this.registry.getElement(target);
    const customAction =
      !BUILT_IN_ACTION_VERBS.has(action) || registered?.customActions?.[action] !== undefined;
    return {
      action,
      element: { id: target, reveals: registered?.reveals, customAction },
      params,
    };
  }

  /**
   * Execute a single step
   */
  private async executeStep(
    step: WorkflowStep,
    params: Record<string, unknown>,
    timeout?: number
  ): Promise<WorkflowStepResult> {
    const startTime = performance.now();

    try {
      // Apply timeout if specified
      const timeoutPromise = timeout
        ? new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Step timeout')), timeout)
          )
        : null;

      const executePromise = this.executeStepInternal(step, params);

      const result = timeoutPromise
        ? await Promise.race([executePromise, timeoutPromise])
        : await executePromise;

      // D3: thread a per-step effect verification from the underlying action
      // response, if the executor produced one (read-only — the engine never
      // computes it; it only surfaces what `executeAction` already returned).
      const effectVerification = extractStepEffectVerification(result);

      // An element or component action that resolved `{ success: false }` (a
      // refusal, `focus_not_taken`, an element or component not found) is a
      // failed step, as the native server's handler records it: its `error`
      // becomes the run's `state.error`, and the run stops here.
      const refused = failedActionResponse(step, result);
      if (refused) {
        return {
          stepId: step.id,
          stepType: step.type,
          outcome: 'failed',
          result,
          error: refused.error,
          failureDetails: refused.failureDetails,
          ...(effectVerification ? { effectVerification } : {}),
          durationMs: performance.now() - startTime,
          timestamp: Date.now(),
        };
      }

      const custom = step.type === 'custom' ? customStepVerdict(result) : null;
      if (custom?.outcome === 'failed') {
        return {
          stepId: step.id,
          stepType: step.type,
          outcome: 'failed',
          result,
          error: custom.error,
          durationMs: performance.now() - startTime,
          timestamp: Date.now(),
        };
      }
      if (custom?.outcome === 'unknown') {
        return {
          stepId: step.id,
          stepType: step.type,
          outcome: 'unknown',
          code: custom.code,
          unknownDetail: custom.detail,
          result,
          durationMs: performance.now() - startTime,
          timestamp: Date.now(),
        };
      }

      return {
        stepId: step.id,
        stepType: step.type,
        outcome: 'passed',
        result,
        ...(effectVerification ? { effectVerification } : {}),
        durationMs: performance.now() - startTime,
        timestamp: Date.now(),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof StepUnknownError) {
        return {
          stepId: step.id,
          stepType: step.type,
          outcome: 'unknown',
          code: error.code,
          unknownDetail: message,
          durationMs: performance.now() - startTime,
          timestamp: Date.now(),
        };
      }
      const errorCode = classifyStepError(message);
      return {
        stepId: step.id,
        stepType: step.type,
        outcome: 'failed',
        error: message,
        failureDetails: buildActionFailureDetails(errorCode, message, {
          context: { stepId: step.id, stepType: step.type },
          durationMs: performance.now() - startTime,
        }),
        durationMs: performance.now() - startTime,
        timestamp: Date.now(),
      };
    }
  }

  /**
   * Execute step internal logic
   */
  private async executeStepInternal(
    step: WorkflowStep,
    params: Record<string, unknown>
  ): Promise<unknown> {
    // Interpolate params in step
    const resolvedParams = this.interpolateParams(step.params || {}, params);

    switch (step.type) {
      case 'element-action':
        if (!step.target || !step.action) {
          throw new Error('Element action requires target and action');
        }
        return this.executor.executeAction(step.target, {
          action: step.action,
          params: resolvedParams,
          waitOptions: step.waitOptions,
        });

      case 'component-action':
        if (!step.target || !step.action) {
          throw new Error('Component action requires target and action');
        }
        return this.executor.executeComponentAction(step.target, {
          action: step.action,
          params: resolvedParams,
        });

      case 'wait': {
        if (!step.target) {
          throw new Error('Wait step requires target');
        }
        const waitResult = await this.executor.waitFor(step.target, step.waitOptions || {});
        if (!waitResult.met) {
          throw new Error(waitResult.error || 'Wait condition not met');
        }
        return waitResult;
      }

      case 'assert':
        // An absent `expectedState` is a malformed step (a failure); an EMPTY
        // one is a well-formed step with nothing to judge (`no_expectation`).
        if (!step.target || !step.expectedState) {
          throw new Error('Assert step requires target and expectedState');
        }
        return this.performAssertion(step.target, step.expectedState);

      case 'custom':
        if (!step.handler) {
          throw new Error('Custom step requires handler');
        }
        return step.handler();

      default:
        throw new Error(`Unknown step type: ${step.type}`);
    }
  }

  /**
   * Perform state assertion. Throws a {@link StepUnknownError} when it cannot
   * judge — no expectation (`no_expectation`), or nothing registered to look
   * at (`producer_not_run`) — and a plain error when it looked and the state
   * did not hold (a target missing from a populated registry, a mismatch).
   */
  private async performAssertion(
    target: string,
    expectedState: Record<string, unknown>
  ): Promise<{ checked: string[] }> {
    const expectations = Object.entries(expectedState);
    if (expectations.length === 0) {
      throw new StepUnknownError(
        'no_expectation',
        `Assert step on ${target} has an empty expectedState: there is nothing to judge`
      );
    }

    const snapshot = await this.executor.getSnapshot();
    if (snapshot.elements.length === 0) {
      throw new StepUnknownError(
        'producer_not_run',
        `Assert step on ${target} ran over an empty element registry: nothing is registered to look at`
      );
    }

    const element = snapshot.elements.find((e) => e.id === target);

    if (!element) {
      throw new Error(`Element not found for assertion: ${target}`);
    }

    const differences: string[] = [];

    for (const [key, expected] of expectations) {
      const actual = (element.state as unknown as Record<string, unknown>)[key];
      if (actual !== expected) {
        differences.push(`${key}: expected ${expected}, got ${actual}`);
      }
    }

    if (differences.length > 0) {
      throw new Error(`Assertion failed:\n${differences.join('\n')}`);
    }

    return { checked: expectations.map(([key]) => key) };
  }

  /**
   * Interpolate parameters with {{param}} syntax
   */
  private interpolateParams(
    stepParams: Record<string, unknown>,
    workflowParams: Record<string, unknown>
  ): Record<string, unknown> {
    const result: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(stepParams)) {
      if (typeof value === 'string') {
        result[key] = value.replace(/\{\{(\w+)\}\}/g, (_, name) => {
          return String(workflowParams[name] ?? '');
        });
      } else {
        result[key] = value;
      }
    }

    return result;
  }

  /**
   * Build response from state
   */
  private buildResponse(state: WorkflowRunState): WorkflowRunResponse {
    // The run's verdict is the fold of its steps' verdicts — no steps is
    // `unknown(no_results)`. Three run-level states cap it at `unknown` (a
    // failed step still decides `failed`) without adding a step to
    // `outcomeCounts`: a run that has not finished (`not_reported` — its
    // verdict is not in yet, whatever its status and its steps so far say), a
    // cancelled run (`not_attempted_by_policy` — a run the user stopped did
    // not establish the workflow, even if every step it ran passed), and an
    // engine that threw outside any step (`producer_failed`).
    const verdicts: Verdict[] = state.steps.map((s) => ({ outcome: s.outcome, code: s.code }));
    const folded = foldOutcomes(verdicts);
    const { outcomeCounts } = folded;
    let { outcome, unknownCodes } = folded;
    const runLevel: UnknownCode[] = [];
    if (!state.finished) runLevel.push('not_reported');
    if (state.status === 'cancelled') runLevel.push('not_attempted_by_policy');
    if (state.engineFailed) runLevel.push('producer_failed');
    // The workflow-level composition check (D3 Phase 3b) is the engine's own
    // evidence about the WHOLE run, so it caps the verdict too: a composed
    // prediction that did not hold (`Failure`, `Contradiction`) or that does
    // not explain what the run did (`Surprise`: unpredicted changes, or a
    // match the run cannot be credited with) makes the run `failed`; one that
    // could not read everything it had to (`Partial`) caps it at `unknown`:
    // `hit_test_unmeasurable` when an unmeasured visibility left something unread,
    // `input_missing` when part of the predicted scope was not captured.
    // `Confirmed` leaves the steps' fold alone.
    const composition = state.compositionVerification?.outcome;
    const compositionFailed =
      composition === 'Failure' || composition === 'Contradiction' || composition === 'Surprise';
    if (composition === 'Partial') {
      const { compositionUnmeasured: unmeasured } = state;
      if (unmeasured) runLevel.push('hit_test_unmeasurable');
      if (!unmeasured || state.compositionScopeMiss) runLevel.push('input_missing');
    }
    if (runLevel.length > 0) {
      if (outcome !== 'failed') outcome = 'unknown';
      // A run with no step verdicts keeps `no_results` beside the caps.
      unknownCodes = [...unknownCodes, ...runLevel.filter((c) => !unknownCodes.includes(c))];
    }
    let error = state.error;
    if (compositionFailed) {
      outcome = 'failed';
      const why = `the workflow's composed effect verification read ${composition}`;
      error = error ? `${error}; ${why}` : why;
    }
    return {
      workflowId: state.workflowId,
      runId: state.runId,
      status: state.status,
      outcome,
      outcomeCounts,
      unknownCodes,
      steps: [...state.steps],
      currentStep: state.currentStep,
      totalSteps: state.workflow.steps.length,
      error,
      startedAt: state.startedAt,
      completedAt: state.completedAt,
      durationMs: state.durationMs,
      ...(state.compositionVerification
        ? { compositionVerification: state.compositionVerification }
        : {}),
    };
  }
}

/**
 * Internal workflow run state
 */
interface WorkflowRunState {
  workflowId: string;
  runId: string;
  workflow: Workflow;
  request?: WorkflowRunRequest;
  status: WorkflowRunStatus;
  steps: WorkflowStepResult[];
  currentStep: number;
  startedAt: number;
  completedAt?: number;
  durationMs?: number;
  error?: string;
  /** Set when the engine threw outside any step: caps the run at `unknown(producer_failed)`. */
  engineFailed?: boolean;
  /** Set once `run()` has finished: until then the verdict is `not_reported`. */
  finished?: boolean;
  /** The steps the run's `startStep` / `stopStep` range selects, once resolved. */
  rangeSteps?: WorkflowStep[];
  /** D3 Phase 3b workflow-level composition verification, when enabled. */
  compositionVerification?: EffectVerification;
  /** Did the composed prediction name an element outside the composed scope? */
  compositionScopeMiss?: boolean;
  /** Did an unmeasured visibility leave unread something the composition check must read? */
  compositionUnmeasured?: boolean;
}

/**
 * Create a workflow engine
 */
export function createWorkflowEngine(
  registry: UIBridgeRegistry,
  executor: ActionExecutor,
  options?: WorkflowEngineOptions
): WorkflowEngine {
  return new DefaultWorkflowEngine(registry, executor, options);
}
