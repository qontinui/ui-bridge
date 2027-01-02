/**
 * Control Module Types
 *
 * Types for the control protocol and action execution.
 */

import type { ForcedHoverActionReport } from './forced-hover';
import type {
  ActionActuation,
  ActionRequest,
  ActionResponse,
  ActionFailureDetails,
  ElementIdentifier,
  ElementState,
  SerializedComponentAction,
  WaitOptions,
  ContentMetadata,
  MediaObservation,
  FillResult,
  SerializedElementAction,
} from '../core/types';
import type { SnapshotPageContext } from '../navigation/types';
import type { SnapshotShortcutContext } from '../shortcuts/types';
import type { SnapshotModalContext } from '../modal/types';
import type { SnapshotToastContext } from '../toast/types';
import type { SnapshotRelationshipContext } from '../relationships/types';
import type { SnapshotDragDropContext } from '../drag-drop/types';
import type { SnapshotUndoContext } from '../undo/types';
import type { EffectVerification } from './effect-types';
import type { AssertionOutcome, OutcomeCounts } from '../observation/outcome';
import type { UnknownCode } from '../observation/observation';
// Phase 6 (plan 2026-09-04-effect-calculus-joins-the-component-action-registry).
import type {
  ComponentActionPredictRequest,
  ComponentActionPredictResponse,
} from './effect-predict';
import type { Scrubbed } from '../core/redaction';
import type { KeyModifiers } from '../core/key-events';
import type { SnapshotSignature } from '../core/snapshot-signature';
// Phase 2 (plan 2026-08-20-ui-bridge-action-declaration-shape).
import type { ParamValidationMode } from '../core/param-schema';
import type { FindUnevaluated } from '../core/find-filter';
import type { ElementProjection } from '../core/element-projection';

/**
 * Extended action request with additional options
 */
export interface ControlActionRequest extends ActionRequest {
  /**
   * Target a runner pop-out window for this action; omit → the main window.
   *
   * Discover live window labels via `listWindows()` (the runner returns a
   * structured error naming the missing window if the label is unknown). The
   * runner resolves the target from the `?windowLabel=` **query parameter** on
   * `POST /control/element/:id/action` (`ActionQueryParams.window_label`), so a
   * caller issuing the HTTP request directly must append `?windowLabel=<label>`
   * to the action URL — this typed field documents the option and carries it for
   * transports that forward the request bag verbatim.
   */
  windowLabel?: string;
  /** Unique request ID for tracking */
  requestId?: string;
  /** Capture snapshot after action */
  captureAfter?: boolean;
  /** Retry options if action fails */
  retryOptions?: {
    maxRetries: number;
    retryDelay: number;
    retryOn?: ('timeout' | 'notFound' | 'disabled' | 'error')[];
  };
  /**
   * Wait for idle after the action completes.
   *
   * - `'idle'` — wait for composite idle (all signals)
   * - `string` — wait for a specific signal (e.g., `'network'`, `'dom'`)
   * - `string[]` — wait for multiple signals
   * - `{ indicator: string }` — wait for a CSS selector to disappear
   */
  waitAfter?: 'idle' | string | string[] | { indicator: string };
  /** Timeout for waitAfter in ms (default: 10000) */
  waitAfterTimeout?: number;
  /** Minimum stable time for waitAfter in ms (default: 300) */
  waitAfterMinStable?: number;
  /**
   * D3 effect-calculus: opt into predict-then-verify for THIS action, even when
   * the executor's global `enableEffectVerification` flag is off. When `true`
   * and a handler effect signature resolves for the `(action, element)`, the
   * response carries `effectVerification`. The executor-wide flag still forces
   * verification on for every action when set; this is the per-request override
   * that lets a caller (e.g. the runner's `effect_check` step) request a
   * verified outcome without flipping a server-wide switch.
   */
  verifyEffect?: boolean;
  /**
   * The `BridgeSnapshot.snapshotId` this call was reasoned from. Supplying it
   * opts THIS action into stale-snapshot rejection.
   *
   * **Omitting it preserves today's behaviour exactly.** That is the whole
   * design: a caller that does snapshot-then-several-actions — the normal
   * pattern — is unaffected, while a caller that wants a hard failure instead
   * of a blind click can ask for one. Rejecting unconditionally would break
   * every existing caller; leaving it purely advisory would change nothing,
   * which is the fate of the `_meta.stale` flag that already exists.
   *
   * When supplied and superseded, the action is refused **before it runs**
   * with `errorCode: 'UB-STALE-ELEMENT'` and
   * `failureDetails.staleReason === 'snapshot-superseded'`, and the recovery is
   * to re-snapshot. This is a different question from the pre-existing stale
   * arms: those all mean "this element is gone", discovered by failing to
   * resolve. This one fires on a target that resolves perfectly well and may
   * look identical — the world simply moved under the caller's reasoning.
   *
   * An id this SDK cannot parse is treated as UNKNOWN and does **not** reject;
   * neither does a registry that has never stamped a snapshot. Refusing on
   * "cannot judge" would fail closed on the wrong axis.
   *
   * Not a total guarantee: the fold's `generation` is derived from
   * millisecond-resolution `registeredAt` values, so a remount completed inside
   * one millisecond is invisible to it. See `core/snapshot-signature.ts`.
   */
  fromSnapshotId?: string;
  /**
   * Also return the ranked list of OTHER strategies that would have resolved
   * this element, on `elementResolution.alternates`.
   *
   * The winning strategy and its stability score come back on every action that
   * resolved something — that is O(1) and withholding it would defeat the
   * purpose, since a caller cannot know it acted on a weak match if it has to
   * ask in advance whether it is about to. The ranked alternates are the
   * expensive half (they force the whole chain to run instead of stopping at
   * the first hit), so they are opt-in.
   *
   * A **request** parameter, deliberately not a config setting: a config toggle
   * would make the same call return different shapes on different machines.
   */
  includeResolutionAlternates?: boolean;
}

/**
 * Extended action response with additional info
 */
export interface ControlActionResponse extends ActionResponse {
  /** Request ID if provided */
  requestId?: string;
  /** Snapshot captured after action */
  snapshot?: unknown;
  /** Number of retries attempted */
  retryCount?: number;
  /** Wait duration before action */
  waitDurationMs?: number;
  /**
   * Time spent waiting for idle after the action (ms), when the wait ran to its
   * end. Present exactly when {@link idleWaitOutcome} is.
   */
  idleWaitMs?: number;
  /** How the wait after the action ended — see {@link IdleWaitOutcome}. */
  idleWaitOutcome?: IdleWaitOutcome;
  /** DOM changes caused by the action (populated when captureAfter: true) */
  changes?: ActionChanges;
  /**
   * The forced CSS `:hover` this action applied and/or released
   * (`control/forced-hover.ts`). Present on `hover` (`applied`), `hoverClick`
   * (`applied` + `released`), `unhover` (`released`, `released: false` when
   * nothing was held), and on any write-class action that released a held
   * hover when it completed (`released`, reason `next-action`).
   */
  forcedHover?: ForcedHoverActionReport;
}

/**
 * Component action request
 */
export interface ComponentActionRequest {
  /** Action ID to execute */
  action: string;
  /** Action parameters */
  params?: Record<string, unknown>;
  /** Unique request ID */
  requestId?: string;
  /**
   * Abandon the action if it has not produced a result within this many
   * milliseconds (plan `2026-08-20-ui-bridge-action-declaration-shape`,
   * Phase 3). Omitted = no timeout.
   *
   * This is the **wire-reachable** half of cancellation: an `AbortSignal`
   * cannot be JSON-serialized, so an HTTP or WebSocket caller has no other way
   * to call off a hung handler. In-process callers should prefer the
   * `{ signal }` option bag on `executeComponentAction`, which composes with
   * this one — whichever fires first wins.
   *
   * The abandonment does not depend on the handler observing its signal; the
   * executor races the handler promise. On abandonment the response is
   * `success: false` with `failureDetails.errorCode === 'UB-ACTION-TIMEOUT'`
   * and `failureDetails.cancelReason === 'timeout'`. (The `{ signal }` arm
   * reports `'UB-ACTION-FAILED'` instead — caller cancellation has no
   * dedicated code, a timeout does.)
   *
   * **Validated and clamped at the executor** — the one place every transport
   * funnels through, so no wire caller reaches a timer unchecked. `0` abandons
   * on the next tick; a negative, `NaN`, infinite or non-numeric value is
   * REFUSED with `UB-VALIDATION-ERROR` (silently ignoring it would leave the
   * action uncancellable, and coercing it to `0` would abandon every call);
   * anything above 24h is clamped, because past 2^31-1 `setTimeout` wraps
   * negative and fires immediately. See `core/abortable.ts`
   * `normalizeActionTimeoutMs`.
   */
  timeoutMs?: number;
  /**
   * D3 effect-calculus: control predict-then-verify for THIS component action
   * (Phase 5 of plan
   * `2026-09-04-effect-calculus-joins-the-component-action-registry`).
   *
   * The component path uses the **same** executor-wide switch as the element
   * path — `enableEffectVerification` / `setEffectVerificationEnabled` — so
   * the two surfaces can never disagree about whether verification is on. This
   * is the per-request override on top of it, and it is symmetric:
   *
   *   - `true`  — verify this call even with the executor-wide flag off, the
   *     same meaning `ControlActionRequest.verifyEffect` has on the element
   *     path.
   *   - `false` — do NOT verify this call, even though something else would
   *     have. This arm exists only on the component path, because only there
   *     can an author's declared `ComponentAction.signature` turn verification
   *     on by itself; a declaration is an author's default, and a caller that
   *     needs the two extra snapshots back has to be able to say no.
   *   - omitted — the executor-wide flag, or the action's own declared
   *     signature, decides.
   *
   * Verification runs only when a signature actually resolves. Nothing is
   * predicted for an action nobody described.
   */
  verifyEffect?: boolean;
  /**
   * Wait for idle after the action succeeds, as an element action does
   * ({@link ControlActionRequest.waitAfter}, the same shapes): `'idle'`, a
   * signal name such as a scene's `'scene:<sceneId>'`, several signal names,
   * or `{ indicator: '<CSS selector>' }`. The response then carries
   * `idleWaitMs`. A door with no idle detector refuses it by name, before the
   * action runs, as it refuses a signal its detector does not have
   * (`control/wait-after.ts`).
   */
  waitAfter?: ControlActionRequest['waitAfter'];
  /** Timeout for waitAfter in ms (default: 10000) */
  waitAfterTimeout?: ControlActionRequest['waitAfterTimeout'];
  /** Minimum stable time for waitAfter in ms (default: 300) */
  waitAfterMinStable?: ControlActionRequest['waitAfterMinStable'];
}

/**
 * Per-invocation options for `ActionExecutor.executeComponentAction`.
 *
 * In-process only — nothing here survives JSON serialization, which is why
 * the wire-reachable timeout lives on {@link ComponentActionRequest} instead.
 */
export interface ComponentActionInvokeOptions {
  /**
   * Cancellation signal owned by the caller. Aborting it abandons the
   * invocation whether or not the handler observes the signal it is given.
   * It abandons the wait after the action (`waitAfter`) too: the answer is the
   * same cancellation, and it carries the handler's `result`, since the action
   * ran: a caller that retries on the failure details' advice runs it again.
   * The wait is abandoned, not stopped: its detector polls on until the target
   * settles or `waitAfterTimeout` runs out.
   */
  signal?: AbortSignal;
  /**
   * What to do when `params` violate the action's declared `paramSchema`
   * (plan `2026-08-20-ui-bridge-action-declaration-shape`, Phase 2).
   *
   * Omitted = whatever `getDefaultParamValidationMode()` currently returns,
   * which starts at `DEFAULT_PARAM_VALIDATION_MODE` (`'warn'`) and is armed
   * process-wide by `setDefaultParamValidationMode()`. Deliberately NOT on
   * {@link ComponentActionRequest}: enforcement is a deployment's policy, not
   * something the caller being validated gets to switch off over the wire.
   *
   * On `'enforce'` the response is `success: false` with
   * `failureDetails.errorCode === 'UB-ACTION-REJECTED'` and
   * `failureDetails.invalidParams` naming each offending param.
   */
  paramValidation?: ParamValidationMode;
  /**
   * The wire door's deadline for the wait after the action (`waitAfter`), as a
   * `performance.now()` time. The executor caps the wait at it when the wait
   * starts: `min(waitAfterTimeout, waitAfterDeadline - now)`, and at or below
   * 0 it does not wait and answers `idleWaitMs: 0` with `idleWaitOutcome:
   * 'budget_exhausted'`. The server routes and the React relay pass their
   * arrival plus `MAX_ACTION_WAIT_TIMEOUT_MS` (a batch, the batch's own
   * deadline), so the handler's run time counts against the runner's command
   * budget. In-process callers pass none and keep `waitAfterTimeout` uncapped.
   * Never a wire field: a caller cannot set it.
   */
  waitAfterDeadline?: number;
}

/**
 * Per-invocation options for `ActionExecutor.executeAction`, in-process only,
 * like {@link ComponentActionInvokeOptions}.
 */
export interface ElementActionInvokeOptions {
  /** As {@link ComponentActionInvokeOptions.waitAfterDeadline}. */
  waitAfterDeadline?: number;
}

/**
 * How a wait after an action (`waitAfter`) ended, answered as
 * `idleWaitOutcome` beside `idleWaitMs`. A wait that did not settle is still
 * not a failure: the action succeeded, and the answer is a success.
 *
 *   - `'settled'` — what `waitAfter` named went idle and stayed idle for
 *     `waitAfterMinStable`.
 *   - `'timed_out'` — the request's own `waitAfterTimeout` ran out first. A
 *     wait that ends at once with `waitAfterTimeout: 0`, or fails within a
 *     millisecond of its timeout (the clocks' slack), is `'timed_out'` too,
 *     never `'target_gone'`: a failure is read as the timeout's whenever the
 *     measured wait reached its timeout less that slack.
 *   - `'target_gone'` — a single-signal wait (`waitAfter: '<signal>'`) ended
 *     before its timeout because its signal went away: unregistered after the
 *     door's check and before the wait began, or a scene's signal disposed
 *     when the scene unmounts. An `'idle'` or array wait does not answer it:
 *     those drop a disposed or unregistered signal from what they wait on, and
 *     may then end `'settled'` on what remains.
 *   - `'detector_disposed'` — the idle detector the wait ran on was destroyed
 *     while it ran, so nothing was left to say whether the target settled.
 *   - `'budget_exhausted'` — the door's deadline (the runner's command budget,
 *     `waitAfterDeadline`) cut the wait shorter than `waitAfterTimeout`, and it
 *     ran out; `idleWaitMs: 0` when nothing was left of it when the wait began.
 */
export type IdleWaitOutcome =
  | 'settled'
  | 'timed_out'
  | 'target_gone'
  | 'detector_disposed'
  | 'budget_exhausted';

/**
 * Component action response
 */
export interface ComponentActionResponse {
  /** Whether the action succeeded */
  success: boolean;
  /** Result from the action */
  result?: unknown;
  /** Error message if failed (human-readable, dual-audience — plan goal #3) */
  error?: string;
  /**
   * Structured failure details. Populated on every `success: false` path
   * (plan Phase 1 — required on failure; optional at the type level only
   * because successful responses omit it). `errorCode` is a canonical
   * `UiBridgeErrorCode`; `suggestedActions` is `RecoverySuggestion[]` (D6).
   */
  failureDetails?: ActionFailureDetails;
  /**
   * The machine-readable `code` a component-action handler attached to the
   * error it threw, hoisted exactly as an element custom action's is
   * (`ActionResponse.code`; `readHandlerErrorEnvelope`). The SDK taxonomy
   * stays in `failureDetails.errorCode`; the code and any other fields the
   * handler attached also ride in `failureDetails.context`. Absent for an
   * untyped error.
   */
  code?: string;
  /** Stack trace if failed */
  stack?: string;
  /**
   * D3 effect-calculus verification: predicted-vs-observed outcome for this
   * action (present only when a signature resolved).
   *
   * The component twin of `ActionResponse.effectVerification`, added by Phase 5
   * of plan `2026-09-04-effect-calculus-joins-the-component-action-registry`.
   * Before it, the response type had no verification field at all, so the whole
   * component surface was outside the calculus no matter what an author
   * declared.
   */
  effectVerification?: EffectVerification;
  /**
   * How the action was actuated: always `handler-invoke`, never user-equivalent,
   * with an `unknown` reachability, since a component action has no box of its
   * own. Present whenever the handler ran; a refused action carries none.
   */
  actuation?: ActionActuation;
  /**
   * Time spent waiting for idle after the action (ms), when the wait ran to its
   * end. Absent when the request asked for no wait, when the wait was refused
   * or the action failed, and when the caller's abort signal abandoned the
   * wait. {@link idleWaitOutcome} says how it ended.
   */
  idleWaitMs?: number;
  /**
   * How the wait after the action ended ({@link IdleWaitOutcome}). Present
   * exactly when {@link idleWaitMs} is.
   */
  idleWaitOutcome?: IdleWaitOutcome;
  /** Duration of the action */
  durationMs: number;
  /** Timestamp when completed */
  timestamp: number;
  /** Request ID if provided */
  requestId?: string;
}

/**
 * Workflow run request
 */
export interface WorkflowRunRequest {
  /** Parameters for the workflow */
  params?: Record<string, unknown>;
  /** Request ID for tracking */
  requestId?: string;
  /** Start from a specific step */
  startStep?: string;
  /** Stop at a specific step */
  stopStep?: string;
  /** Step timeout */
  stepTimeout?: number;
  /** Total workflow timeout */
  workflowTimeout?: number;
}

/**
 * Workflow step result. Its verdict is three-state (the `Verdict` shape of
 * `observation/outcome.ts`):
 * `passed` — the step ran and held (an action that succeeded, an assert whose
 * expectation matched); `failed` — it ran and did not hold (an action that
 * failed or threw, an assert that read a mismatch or found no target in a
 * populated registry); `unknown` — it could not decide, with `code` saying
 * why: an assert with no expectation (`no_expectation`), an assert over an
 * empty element registry (`producer_not_run`), or a step a cancellation or an
 * earlier failure left unrun (`not_attempted_by_policy`).
 */
export interface WorkflowStepResult {
  /** Step ID */
  stepId: string;
  /** Step type */
  stepType: string;
  /** The step's verdict. Only `'passed'` is a pass. */
  outcome: AssertionOutcome;
  /** Present iff `outcome === 'unknown'`: why the step could not decide. */
  code?: UnknownCode;
  /** Present iff `outcome === 'unknown'`: the human-readable why, beside `code`. */
  unknownDetail?: string;
  /** Step result */
  result?: unknown;
  /** Error if failed (human-readable, dual-audience — plan goal #3) */
  error?: string;
  /**
   * Structured failure details. Populated on every `outcome: 'failed'` path
   * (plan Phase 1 — required on failure; optional at the type level only
   * because successful steps omit it). `errorCode` is a canonical
   * `UiBridgeErrorCode`; `suggestedActions` is `RecoverySuggestion[]` (D6).
   */
  failureDetails?: ActionFailureDetails;
  /**
   * D3 per-step effect verification, threaded from the step's underlying action
   * response (`ControlActionResponse.effectVerification`). Present only when the
   * executor has effect verification enabled AND the step's action resolved a
   * signature. Read-only passthrough — the workflow engine never computes it.
   */
  effectVerification?: EffectVerification;
  /** Duration in milliseconds */
  durationMs: number;
  /** Timestamp when completed */
  timestamp: number;
}

/**
 * Workflow run status
 */
export type WorkflowRunStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';

/**
 * Workflow run response. Its verdict is the fold of its steps' verdicts
 * (`foldOutcomes`, `observation/outcome.ts`): any `failed` step → `failed`;
 * else any `unknown` → `unknown`; else `passed`. A run with NO steps is
 * `unknown` with `unknownCodes: ['no_results']` — never a pass. Three run-level
 * states cap the verdict at `unknown` (a failed step still decides `failed`)
 * and add their code to `unknownCodes` without adding a step to
 * `outcomeCounts`: a run that has not finished, whatever its `status`
 * (`not_reported`); a cancelled run, even one whose every run step passed
 * (`not_attempted_by_policy`); and an engine that threw outside any step
 * (`producer_failed`). The workflow-level composition check, when enabled,
 * caps it as well: a `Failure`, `Contradiction` or `Surprise` composition makes
 * the run `failed` (the engine saw the whole run not do only what its steps
 * predicted), a `Partial` one `unknown(input_missing)`. `status` is the
 * run's lifecycle (a cancelled run stays `'cancelled'`); `outcome` is whether
 * it showed anything held. Every response carries `outcome`, including one for
 * a workflow that was never run (`unknown(producer_not_run)`).
 */
export interface WorkflowRunResponse {
  /** Workflow ID */
  workflowId: string;
  /** Run ID for tracking */
  runId: string;
  /** Current status */
  status: WorkflowRunStatus;
  /** The folded verdict of the run. Only `'passed'` is a pass. */
  outcome: AssertionOutcome;
  /**
   * How many of `steps` landed in each outcome (run-level caps — unfinished,
   * cancelled, engine error, composition — change `outcome` and
   * `unknownCodes`, never these counts). A run proxied to the RUNNER's unified
   * engine (the SDK servers' `runWorkflow` / `getWorkflowStatus`) instead
   * counts its ONE run-level verdict (`runnerRunVerdict`), since the runner
   * sends no per-step outcomes; its `steps`, if any, are the runner's own and
   * are not counted here.
   */
  outcomeCounts: OutcomeCounts;
  /**
   * The distinct `code`s of the `unknown` steps, in first-seen order, then any
   * run-level code (`not_reported`, `not_attempted_by_policy`,
   * `producer_failed`, `input_missing`). A run with no step verdicts starts
   * with `no_results` (alone for a finished run with no steps, beside any
   * run-level code otherwise); `[]` when nothing was unknown.
   */
  unknownCodes: UnknownCode[];
  /**
   * Step results: one per step in the run's range. Steps a cancellation or a
   * failure left unrun are recorded as `unknown(not_attempted_by_policy)`.
   */
  steps: WorkflowStepResult[];
  /** Current step index */
  currentStep?: number;
  /** Total steps */
  totalSteps: number;
  /** Error message if failed */
  error?: string;
  /** Start timestamp */
  startedAt: number;
  /** End timestamp */
  completedAt?: number;
  /** Total duration */
  durationMs?: number;
  /**
   * D3 workflow-level effect verification: composed-prediction vs end-to-end
   * observed delta. Present only when effect composition is enabled AND at
   * least one step had a signature.
   * Catches "every step Confirmed individually but the workflow as a whole
   * drifted".
   */
  compositionVerification?: EffectVerification;
}

/**
 * Element info for discovery
 */
export interface DiscoveredElement {
  /** Element ID */
  id: string;
  /** Element type */
  type: string;
  /** Human-readable label. §4.6 CONTENT-bearing — `Scrubbed<string>`. */
  label?: Scrubbed<string>;
  /** Tag name */
  tagName: string;
  /** Role attribute */
  role?: string;
  /** Accessible name. §4.6 CONTENT-bearing — `Scrubbed<string>`. */
  accessibleName?: Scrubbed<string>;
  /** Available actions */
  actions: string[];
  /**
   * The element's custom (application-defined) actions, as
   * {@link SerializedElementAction} objects.
   *
   * **The shape every producer must agree on is whatever
   * `core/element-actions.ts` `serializeElementCustomActions` returns — and
   * the only supported way to produce it is to CALL that function.** It is the
   * single wire projection of `RegisteredElement.customActions`, and
   * `core/registry.ts` `serializeRegisteredElement`, `server/handlers.ts`
   * `materializeElements`, `react/commandHandlers.ts` `elementToFindResult`,
   * `control/action-executor.ts` `find()` (all three category blocks),
   * `ai/search-engine.ts` `toAIDiscoveredElement` and both `native/` handlers
   * all go through it. Do not open-code the projection here or anywhere else.
   *
   * **Why that is stated so bluntly.** This field was declared as `string[]`
   * for one day. Until 2026-09-11 every producer spelled
   * `el.customActions ? Object.keys(el.customActions) : undefined` inline, and
   * plan `2026-09-04-effect-calculus-joins-the-component-action-registry`
   * (Design decision 4 step 3) then widened the canonical projection to
   * objects — mirroring `qontinui-types::ui_bridge::ElementActionInfo`
   * (`Option<Vec<ElementActionInfo>>`, qontinui-schemas #164, whose
   * transitional deserializer still accepts a bare name as `{id}`, so no
   * SDK/runner pairing has a broken window). Every inline copy of the old
   * expression became a silent divergence at that instant: right ids, wrong
   * shape, and the author's `effect` safety class dropped on the floor. The
   * inline copies are gone for that reason, not for tidiness.
   *
   * **`id` is the REGISTRY KEY** — the name a caller must send, because
   * `executeAction` dispatches on `owner.customActions[action]`. `label`,
   * `description` and `effect` are echoed VERBATIM from the registration, and
   * `effect` is **undefaulted**: an un-annotated action arrives with the key
   * absent, which means UNCLASSIFIED, never `'read'`. A consumer that wants
   * the verb-map default applies it itself, and then it knows it is
   * defaulting.
   *
   * **Kept SEPARATE from `actions`, deliberately** — the same split
   * `getSnapshot()` was moved onto the canonical serializer to get. A consumer
   * that wants one flat list folds the two itself (the runner's
   * `advertise_custom_actions_in_payload` does exactly that); a consumer that
   * needs to tell a built-in `click` from an app-defined `writeToTerminal`
   * cannot un-merge them once they are merged. Note that the runner's fold
   * reads NAMES, so it sees this field's `id`s and discards the rest — a
   * reason to read this field directly rather than the folded `actions`.
   *
   * **Absent — not `[]` — for an element with no custom actions**, and absent
   * for an unregistered DOM-scanned node, which has no registration to carry
   * them. (An element that registered an EMPTY record projects to `[]`, which
   * is the one case the two conventions distinguish.) Matching the
   * serializer's undefined-vs-empty convention exactly is what lets a consumer
   * compare two payloads for the same element.
   *
   * Enforced by `control/find-payload-custom-actions.test.ts`, which compares
   * each producer's `{actions, customActions}` projection against the
   * canonical serializer's for the SAME element.
   */
  customActions?: SerializedElementAction[];
  /** Current state */
  state: ElementState;
  /** Whether registered with UI Bridge */
  registered: boolean;
  /**
   * Unix-epoch ms timestamp of the element's **registration** — i.e. which
   * mount it belongs to.
   *
   * This is the only field in a find/discover payload that can make a
   * *same-shape remount* visible. The registry deliberately preserves element
   * ids across a remount (`preserveIdAcrossRemount`), and a component
   * destroyed and rebuilt in the same state renders identical text — so
   * without this, a consumer folding the payload (the runner's
   * `SnapshotSignature.generation`, or `core/snapshot-signature.ts`) folds ids
   * alone and reports "nothing changed" for a click that tore the whole
   * subtree down. See `computeMountFold`.
   *
   * **Absent for elements this SDK has not registered** — a DOM-scanned node
   * has no registration time, and synthesizing "now" would move the generation
   * fold on every single call, turning a blind detector into a lying one. An
   * absent value contributes no bytes to the fold, by the fold's own spec.
   */
  registeredAt?: number;
  /** Whether this is an interactive element, static content, or media */
  category?: 'interactive' | 'content' | 'media';
  /**
   * High-level element kind. `"content"` for plain semantic content
   * (cards/badges/pills) tagged with `data-ui-bridge-content`;
   * `"interactive"` otherwise. Mirrors `category`.
   */
  kind?: 'interactive' | 'content';
  /**
   * A geometry-backed element's domain kind (`plot`, `building`, …). §4.6
   * CONTENT-bearing: `[REDACTED]` inside a `data-bridge-redact` host. Absent
   * on DOM rows.
   */
  entityKind?: Scrubbed<string>;
  /** Normalized text content for data-ui-bridge-content elements. §4.6 CONTENT-bearing — `Scrubbed<string>`. */
  content?: Scrubbed<string>;
  /** CSS className attribute */
  className?: string;
  /** CSS class list as array */
  classes?: string[];
  /** Metadata for content elements */
  contentMetadata?: ContentMetadata;
  /**
   * The media row's observation (see {@link MediaObservation}), §4.6-scrubbed
   * against the element's own verdict. Absent on non-media rows.
   */
  mediaMetadata?: Scrubbed<MediaObservation>;
  /**
   * The request-scoped projection the find asked for (`properties` /
   * `attributes` on {@link FindRequest}): the computed values and allow-listed
   * attributes read off this row's live node, plus every name that could not
   * be read, with its code. Present only when the request asked for one. See
   * `core/element-projection.ts`.
   */
  projection?: ElementProjection;
}

/**
 * Find request options
 *
 * Used to find/discover controllable elements in the UI.
 */
export interface FindRequest {
  /**
   * Keep only elements inside the element this CSS selector resolves to. A
   * selector that resolves to nothing is refused (`UB-ELEM-NOT-FOUND`), not
   * read as the whole page; a transport whose rows carry no DOM (a relay's
   * cached snapshot) refuses it typed (`UB-OBS-CAPABILITY-UNAVAILABLE-IN-BUILD`).
   */
  root?: string;
  /** Only find interactive elements */
  interactiveOnly?: boolean;
  /** snake_case wire alias for {@link interactiveOnly}. */
  interactive_only?: boolean;
  /**
   * Include hidden elements.
   *
   * **Defaults to TRUE (breaking change in 0.22.0).** Hidden elements are
   * INCLUDED unless the caller explicitly passes `false` — so
   * `find/discover {interactive_only: false}` returns a superset of the
   * registry elements `/control/snapshot` returns. When `false`, the rows
   * whose returned `state.visible` (the canonical verdict) is `false` are
   * filtered out — occluded, off-screen and fully ancestor-clipped rows
   * included. The verdict is read from where the arm reports `state`: a
   * registry row's `getState().visible` (post-action overlay included), else
   * the row's own `state.visible`, else `readElementVisibility` on its live
   * node (`core/element-state.ts`), else the top-level `visible`; a row with no
   * signal is kept, and so is a row whose `state.visibilityReason` is
   * `unmeasured`: its visibility was not measured. A registered row's
   * top-level `visible` is a separate bounding-box hint and is not what this
   * filter reads for it. See `src/core/find-filter.ts`.
   */
  includeHidden?: boolean;
  /** snake_case wire alias for {@link includeHidden}. Same TRUE default. */
  include_hidden?: boolean;
  /** Maximum elements to return, applied after filtering (`0` = no cap) */
  limit?: number;
  /** Filter by element type */
  types?: string[];
  /** Filter by text content, label, or accessible name (substring match, case-insensitive) */
  text?: string;
  /** Filter by ARIA role */
  role?: string;
  /** Filter by element type (single type — alias for types with one value) */
  element_type?: string;
  /** Filter by label (substring match, case-insensitive) */
  label?: string;
  /** Filter by exact text content or label (case-insensitive, trimmed) */
  exact_text?: string;
  /**
   * Keep only elements matching this CSS selector (the executor also scans
   * with it). Needs a live DOM, like `root`.
   */
  selector?: string;
  /** Filter by data-testid attribute (exact match) */
  testId?: string;
  /**
   * Content (non-interactive) rows are INCLUDED unless this is `false` — the
   * superset invariant (`src/core/find-filter.ts`).
   */
  includeContent?: boolean;
  /** Only return content elements */
  contentOnly?: boolean;
  /** Only return content elements with this `contentMetadata.contentRole` */
  contentRole?: string;
  /**
   * Keep only geometry rows whose `entityKind` equals this exactly
   * (case-sensitive). A row without `entityKind` (every DOM row) never
   * matches, and neither does a row whose kind is redacted (§4.6).
   */
  entityKind?: string;
  /** Skip waiting for DOM to settle (default: false — endpoints wait by default) */
  skipSettle?: boolean;
  /** Max ms to wait for DOM settle (default: 500). Non-fatal on timeout. */
  settleTimeout?: number;
  /**
   * Media rows (images, video, SVG, canvas, …) are INCLUDED unless this is
   * `false` — the superset invariant. Before ui-bridge 0.33.0 the executor
   * arm needed this flag to return any media row at all.
   */
  includeMedia?: boolean;
  /** Only return media elements */
  mediaOnly?: boolean;
  /**
   * Only media of this type (`image`, `picture`, `video`, `svg`, `canvas`,
   * `background-image`). Like every media-fact filter below, it selects media
   * rows only, and is refused typed on a transport whose rows carry no media
   * observation.
   */
  mediaType?: string;
  /** Only return media elements that failed to load */
  brokenOnly?: boolean;
  /** Only return images with no alt text that are not decorative */
  missingAltOnly?: boolean;
  /**
   * Regex matched against the media row's `src` (ReDoS-guarded: an over-long
   * or nested-quantifier pattern is matched as a substring). Matched against
   * the §4.6-SCRUBBED src, so it cannot probe a redacted URL.
   */
  srcPattern?: string;
  /**
   * Only media whose `effectiveResolution` (source pixels per device pixel,
   * DPR- and object-fit-aware) is at least this — e.g. `2` for "twice the
   * pixels the screen shows". A row whose resolution is unmeasured (not yet
   * loaded) is KEPT, its observation saying so; a vector SVG is not.
   */
  oversizeThreshold?: number;
  /**
   * Not a filter: CSS property names whose COMPUTED values each returned row
   * carries in `projection.properties` (`var()` already resolved). Standard
   * names (`border-top-color`, `outline-offset`, `hyphens`, or the camel-cased
   * `borderTopColor`) and custom properties (`--color-accent`). At most 32
   * names, each a CSS ident; a malformed list is refused
   * (`UB-VALIDATION-ERROR`). A name the read cannot answer is listed in
   * `projection.unmeasured` with its code, never reported as `''`. Needs a live
   * DOM: the relay's cached snapshot refuses it
   * (`UB-OBS-CAPABILITY-UNAVAILABLE-IN-BUILD`). See
   * `core/element-projection.ts`.
   */
  properties?: string[];
  /**
   * Not a filter: attribute names each returned row carries in
   * `projection.attributes` — `lang`, `dir`, `id`, `role`, `title`, `alt`,
   * `href` or any `aria-*` name, each answered with its value or `null` when
   * absent. Any other name is refused (`UB-VALIDATION-ERROR`). Values that can
   * carry page content are §4.6-scrubbed. See {@link FindRequest.properties}.
   */
  attributes?: string[];
}

/**
 * F3 registration-diagnostics metadata — the registry's readiness signal.
 *
 * `everHadRegistrations` is a one-way latch: `false` means the page has not
 * hydrated/registered anything yet (caller should poll/wait), while `true`
 * with an empty element list means the page is genuinely empty. Surfaced on
 * snapshots AND find/discover responses so pollers get a typed not-ready
 * signal instead of a bare `elements: []`.
 */
export interface SnapshotRegistrationStats {
  /** Elements currently registered. */
  totalRegistered: number;
  /** One-way latch: true once ANY element has ever registered on this page. */
  everHadRegistrations: boolean;
  /** Per-route registration counts and ids. */
  byRoute: Record<string, { count: number; ids: string[] }>;
  /** Per-window breakdown (only present when a non-default window exists). */
  byRoutePerWindow?: Record<string, Record<string, { count: number; ids: string[] }>>;
  /**
   * Registrable content elements a cap refused a row. Absent = an SDK that
   * predates the field (UNKNOWN, never 0). See
   * `SnapshotRegistrationMetadata.contentDropped`.
   */
  contentDropped?: number;
}

/**
 * Find response
 *
 * Response from finding/discovering controllable elements.
 */
export interface FindResponse {
  /** Found elements */
  elements: DiscoveredElement[];
  /** Total elements found */
  total: number;
  /** Find duration */
  durationMs: number;
  /** Timestamp */
  timestamp: number;
  /**
   * The identity fold over `elements` — the same `{ count, content,
   * generation, mountEvidence }` a `BridgeSnapshot` carries.
   *
   * A find/discover payload is what off-process drivers actually fold to
   * detect a click that changed nothing (the runner's
   * `mcp/ui_bridge/helpers.rs` re-derives exactly this shape in Rust from the
   * raw JSON). Emitting it here means such a driver compares two folds instead
   * of re-implementing one — and, more importantly, can read **`mountEvidence`
   * and know whether its own comparison is worth anything**. Zero means no
   * element in this payload carried a `registeredAt`, so the `generation` half
   * folded ids alone and a same-shape remount is invisible to it: *cannot
   * judge*, never *nothing changed*.
   *
   * **Optional, and its absence is UNKNOWN, not evidence.** A payload from an
   * SDK build predating this field carries no signature at all; a consumer
   * must treat that the same way it treats `mountEvidence: 0`, rather than
   * assuming the elements were unchanged.
   */
  signature?: SnapshotSignature;
  /**
   * Registry readiness signal (F3). `everHadRegistrations: false` + empty
   * `elements` ⇒ the page has not hydrated/registered yet — poll again;
   * `true` + empty ⇒ the page is genuinely empty. Optional because older
   * browser-side SDKs don't emit it.
   */
  registration?: SnapshotRegistrationStats;
  /**
   * Present when the request carried a media-fact filter (`mediaType`,
   * `brokenOnly`, `missingAltOnly`, `srcPattern`, `oversizeThreshold`): the
   * rows such a filter could NOT evaluate — an image whose effective
   * resolution is unmeasured because it has not loaded, a capture that
   * failed — with the option and the code. They are not in `elements` (a
   * filter never passes a row it cannot evaluate) and not silently gone
   * either. `[]` states that every row was evaluated.
   */
  unevaluated?: FindUnevaluated[];
}

/**
 * @deprecated Use FindRequest instead
 */
export type DiscoveryRequest = FindRequest;

/**
 * @deprecated Use FindResponse instead
 */
export type DiscoveryResponse = FindResponse;

/**
 * Viewport and page scroll context included in ControlSnapshot.
 */
export interface SnapshotViewportContext {
  /** Viewport (window) width in pixels */
  viewportWidth: number;
  /** Viewport (window) height in pixels */
  viewportHeight: number;
  /** Page horizontal scroll offset */
  scrollX: number;
  /** Page vertical scroll offset */
  scrollY: number;
  /** Full document width */
  documentWidth: number;
  /** Full document height */
  documentHeight: number;
  /** Whether the page can scroll further down */
  canScrollDown: boolean;
  /** Whether the page can scroll further right */
  canScrollRight: boolean;
  /**
   * Which container the scroll fields were read from: the viewport (the
   * window scrolls the page) or `<body>` (the SPA / Tauri layout, where the
   * body is its own scroll container and the window never moves).
   */
  container?: 'viewport' | 'body';
}

/**
 * Error summary included in control snapshots.
 * Gives AI agents a quick health overview without a separate API call.
 */
export interface SnapshotErrorSummary {
  /** Number of errors in the last 30 seconds */
  errorCount: number;
  /** Number of warnings in the last 30 seconds */
  warningCount: number;
  /** Most recent critical error, if any */
  mostRecentError?: {
    message: string;
    timestamp: number;
    /** Extracted source file:line, if available */
    sourceLocation?: string;
  };
  /** Overall health assessment */
  health: 'healthy' | 'degraded' | 'broken';
  /** Framework error overlays currently visible on the page */
  errorOverlays?: import('../debug/captures/framework-overlays').DetectedErrorOverlay[];
}

/**
 * Fallback screenshot captured when the UI Bridge relay cannot reach the browser.
 * Provides visual context (via an external screenshot service) even when
 * the in-browser SDK is unresponsive, disconnected, or erroring.
 */
export interface FallbackScreenshot {
  /** Base64-encoded PNG screenshot */
  base64: string;
  /** Screenshot width in pixels */
  width: number;
  /** Screenshot height in pixels */
  height: number;
  /**
   * Why the fallback was triggered. `malformed_response`: the tab answered,
   * but not with a control snapshot (missing `elements` / `components` /
   * `workflows` arrays or a numeric `timestamp`).
   */
  reason: 'timeout' | 'no_listeners' | 'empty_response' | 'malformed_response';
}

/**
 * Control snapshot - full state of controllable UI
 */
export interface ControlSnapshot {
  /** Timestamp */
  timestamp: number;
  /** All registered elements */
  elements: Array<{
    id: string;
    type: string;
    /** Human-readable label. §4.6 CONTENT-bearing — `Scrubbed<string>`. */
    label?: Scrubbed<string>;
    actions: string[];
    /**
     * Custom (application-defined) actions. Since 0.22.0 the executor path
     * emits the canonical shape, which keeps custom actions here rather than
     * merged into `actions` (the registry paths always did).
     *
     * **Widened from `string[]` to {@link SerializedElementAction} objects on
     * 2026-09-11** by plan
     * `2026-09-04-effect-calculus-joins-the-component-action-registry`, so an
     * element's custom action can carry the author's `effect` safety class —
     * the thing a snapshot consumer needs to exclude a `'destructive'` action
     * from an automatic walk. Undefaulted: an un-annotated action arrives with
     * `effect` absent, which means UNCLASSIFIED, not `'read'`.
     */
    customActions?: SerializedElementAction[];
    state: ElementState;
    /**
     * Identifier bundle for locating the element (xpath/selector always
     * present). Emitted by both the registry serializer and the DOM-fallback
     * materializer; optional here because pre-0.22.0 servers omitted it on
     * the fallback path.
     */
    identifier?: ElementIdentifier;
    /**
     * Unix-epoch ms timestamp when the element was registered (canonical
     * `UIBridgeElement` requires it). Synthesized as materialization time
     * for DOM-fallback scans.
     */
    registeredAt: number;
    /** Whether the element is currently mounted (true for DOM-fallback scans). */
    mounted: boolean;
    category?: 'interactive' | 'content' | 'media';
    /**
     * High-level element kind — `"interactive"` for clickable/typeable/etc.
     * elements, `"content"` for semantic plain-content elements (cards,
     * badges, pills) tagged with `data-ui-bridge-content`. Mirrors
     * `category`. Callers can pass `?interactiveOnly=true` on the snapshot
     * endpoint to filter `kind: "content"` entries out.
     */
    kind?: 'interactive' | 'content';
    /**
     * A geometry-backed element's domain kind (`plot`, `building`, …). §4.6
     * CONTENT-bearing: `[REDACTED]` inside a `data-bridge-redact` host.
     * Absent on DOM rows.
     */
    entityKind?: Scrubbed<string>;
    /**
     * Normalized text content for semantic content elements tagged with
     * `data-ui-bridge-content` (whitespace-collapsed, trimmed). Lets tests
     * assert on card/badge/pill text without `/control/page/evaluate`.
     * §4.6 CONTENT-bearing — `Scrubbed<string>`.
     */
    content?: Scrubbed<string>;
    /**
     * Canonical ARIA role per W3C ARIA-in-HTML mapping: the explicit `role`
     * attribute's first recognised token, otherwise the tag's implicit role
     * (e.g. `<button>` → `"button"`). Source of truth for
     * `IrElementCriteria.role`. Every row carries the registered row role
     * (`registeredRowRole`, `core/a11y`): it falls back to a recognised
     * registration role (the `role` option or `data-ui-bridge-role`) only
     * when the element has no recognised W3C role. The registry serializer
     * (`serializeRegisteredElement`), the engine's `materializeElements`
     * (among others `/control/elements`, `/control/element/:id`, find,
     * rank, the `/ai/wait-for-element*` routes, and `/control/snapshot`'s
     * empty-snapshot fallbacks) and the relay `find`/`discover` rows all
     * report it.
     */
    role?: string;
    /**
     * Lowercased HTML tag name (e.g. `"button"`, `"input"`, `"a"`).
     * Source of truth for `IrElementCriteria.tag_name`.
     */
    tagName?: string;
    /**
     * Explicit `aria-label`, with `aria-labelledby` reference resolution
     * fallback. Distinct from `accessibleName`.
     * Source of truth for `IrElementCriteria.aria_label`.
     * §4.6 CONTENT-bearing — `Scrubbed<string>`.
     */
    ariaLabel?: Scrubbed<string>;
    /**
     * W3C accessible-name algorithm output. Source of truth for
     * `IrElementCriteria.accessible_name`.
     * §4.6 CONTENT-bearing — `Scrubbed<string>`.
     */
    accessibleName?: Scrubbed<string>;
    /**
     * Visible text content (innerText-equivalent), whitespace collapsed
     * and trimmed. Source of truth for `IrElementCriteria.text`.
     * §4.6 CONTENT-bearing — `Scrubbed<string>`.
     */
    text?: Scrubbed<string>;
    /**
     * The element's own `title` attribute, for attribute-level filtering
     * (`GET /control/elements?title=`). Emitted by `materializeElements`
     * (`server/materialize-elements.ts`); absent on a geometry row, which has
     * no node of its own. §4.6 CONTENT-bearing — `Scrubbed<string>`.
     */
    title?: Scrubbed<string>;
    contentMetadata?: ContentMetadata;
    /** §4.6-scrubbed media observation (see {@link MediaObservation}). */
    mediaMetadata?: Scrubbed<MediaObservation>;
    /**
     * Live viewport-relative bounding box (CSS pixels) tracked by
     * `useUIElement`'s ResizeObserver + scroll/resize listeners. Present for
     * SDK-registered elements whose ref attached (or matched via the
     * `[data-ui-bridge-id]` fallback). Runners use this to dispatch clicks
     * via DOM coordinates and skip VLM pixel grounding.
     */
    bbox?: { x: number; y: number; width: number; height: number };
    /**
     * Live visibility signal (`bbox.width > 0 && bbox.height > 0`). Paired
     * with `bbox`. A cheap "rendered" hint — not a full hit-test like
     * `state.visible`.
     */
    visible?: boolean;
    /**
     * Semantic role / intent hint for disambiguation (e.g. `"primary"`,
     * `"destructive"`). Passthrough from `useUIElement` options — see
     * `RegisteredElement.variant` for common values. Lets NL queries like
     * "the destructive Confirm" rank candidates without VLM grounding.
     */
    variant?: string;
    /**
     * Positional hint for disambiguation (e.g. `"bottom-right"`).
     * Passthrough from `useUIElement` options.
     */
    position?: string;
    /**
     * Dominant color hint as seen by the user (CSS name / hex / design-token
     * alias). Passthrough from `useUIElement` options.
     */
    color?: string;
    /**
     * Hierarchical semantic path for ranking across duplicate labels
     * (e.g. `"settings-modal > theme-section > accent-color"`).
     * Passthrough from `useUIElement` options.
     */
    contextPath?: string;
  }>;
  /** All registered components */
  components: Array<{
    id: string;
    name: string;
    description?: string;
    /**
     * `ComponentActionInfo` objects, a superset of the canonical
     * `{ id, label?, description? }`. Was `string[]` of bare action ids before
     * 0.22.0.
     *
     * ⚠️ **Two projections share this type, and they do NOT emit the same
     * fields.** Which one you are holding depends on where it came from:
     *
     * | Producer | Emits |
     * |---|---|
     * | `getSnapshot()` / `createSnapshot()` → `core/registry.ts` `serializeRegisteredComponent` — i.e. THIS interface's own snapshot | `{ id, label?, description?, effect? }` — **no `paramSchema`, no `path`** |
     * | `GET /control/components` and `/control/component/:id`, whose handlers return `ControlSnapshot['components'][number]` and build it by spreading the whole registered action (`server/handlers.ts` `annotateComponentWithInvocationPaths`) | the above **plus** `paramSchema` (when declared) and a concrete `path` |
     *
     * That is why every field beyond `id` on {@link SerializedComponentAction}
     * is optional: one type has to serve both, and a required `paramSchema`
     * would not type-check against the snapshot projection.
     *
     * `handler` is dropped by both, and only because a function does not
     * survive `JSON.stringify`.
     *
     * (An earlier revision of this comment said the snapshot carried
     * `paramSchema`. It does not — read it off `/control/component/:id`, not
     * off `/control/snapshot`.)
     */
    actions: SerializedComponentAction[];
    /** URL template for invoking an action — substitute `{actionId}`. */
    actionInvocationPath?: string;
    elementIds?: string[];
    /** Unix-epoch ms registration timestamp (canonical UIBridgeComponent requires it). */
    registeredAt: number;
    /** Whether the component is currently mounted. */
    mounted: boolean;
    scope?: 'global' | 'route';
  }>;
  /** Available workflows */
  workflows: Array<{
    id: string;
    name: string;
    stepCount: number;
  }>;
  /**
   * Active workflow runs — present only where a workflow runtime answers for
   * them (`DefaultActionExecutor.getSnapshot`, the relay and Next.js paths).
   * The registry's own snapshot (`UIBridgeRegistry.createSnapshot`) has no
   * workflow engine and omits it, which is why it is optional: an absent
   * `activeRuns` is UNKNOWN, never "no runs". Optional also lets a real
   * `UIBridgeRegistry` satisfy `RegistryLike` (`server/handlers.ts`) without a
   * cast.
   */
  activeRuns?: Array<{
    runId: string;
    workflowId: string;
    status: WorkflowRunStatus;
    currentStep: number;
    totalSteps: number;
  }>;
  /** Error/warning summary from browser event capture (populated by server handlers) */
  errorSummary?: SnapshotErrorSummary;
  /** Current page/route context (populated by server handlers via NavigationTracker) */
  page?: SnapshotPageContext;
  /** Keyboard shortcuts discovered in the application (populated by server handlers via ShortcutTracker) */
  shortcuts?: SnapshotShortcutContext;
  /** Modal/dialog stack — active modals/dialogs/drawers (populated by server handlers via ModalDetector) */
  modalStack?: SnapshotModalContext;
  /** Toast/notification snapshot — active and recently dismissed toasts (populated by server handlers via ToastCapture) */
  toasts?: SnapshotToastContext;
  /** Viewport dimensions and page scroll position */
  viewport?: SnapshotViewportContext;
  /** Element relationships — declared + auto-detected from ARIA/HTML (populated by server handlers via RelationshipTracker) */
  relationships?: SnapshotRelationshipContext;
  /** Drag sources and drop zones detected in the UI (populated by server handlers via DragDropDetector) */
  dragDrop?: SnapshotDragDropContext;
  /** Undo/redo availability and state (populated by server handlers via UndoTracker) */
  undoRedo?: SnapshotUndoContext;
  /** Fallback screenshot when the browser is unresponsive (populated by relay handlers) */
  fallbackScreenshot?: FallbackScreenshot;
  /**
   * Registry readiness signal (F3) — emitted by the browser-side
   * `getControlSnapshot` handler. See {@link SnapshotRegistrationStats}.
   */
  registration?: SnapshotRegistrationStats;
  /** Current page route (pathname) at snapshot time, when available. */
  route?: string;
}

/**
 * React state extracted from a DOM element's React fiber internals.
 * Used by the `/control/element/:id/react-state` endpoint.
 */
export interface ReactStateInfo {
  /** Props from __reactProps$ (functions replaced with "[Function]") */
  props: Record<string, unknown>;
  /** useState / useReducer values from the fiber memoizedState chain */
  fiberState: unknown[];
  /** Display name of the nearest React component */
  componentName?: string;
  /** Informational note (e.g. when no React internals found) */
  note?: string;
}

/**
 * Describes a single field-level change between pre- and post-action snapshots.
 */
export interface ElementFieldChange {
  /** Element ID */
  elementId: string;
  /** Field that changed (e.g. "value", "textContent", "visible") */
  field: string;
  /** Value before the action */
  before: unknown;
  /** Value after the action */
  after: unknown;
}

/**
 * Summary of DOM changes caused by an action, returned when `captureAfter: true`.
 */
export interface ActionChanges {
  /** Element IDs that appeared after the action */
  appeared: string[];
  /** Element IDs that disappeared after the action */
  disappeared: string[];
  /** Fields that changed on existing elements */
  stateChanged: ElementFieldChange[];
}

/**
 * Action types for keyboard input
 */
export interface KeyboardAction {
  /** Key to press */
  key: string;
  /** Key modifiers */
  modifiers?: {
    ctrl?: boolean;
    shift?: boolean;
    alt?: boolean;
    meta?: boolean;
  };
  /** Hold duration for key press */
  holdDuration?: number;
}

/**
 * SendKeys action — dispatches real KeyboardEvent sequences on an element.
 *
 * Unlike `type` (which sets input/textarea values via the DOM), `sendKeys`
 * fires keydown → keypress → keyup events.  This is required for elements
 * that consume keyboard events directly (e.g. xterm.js terminals, canvas
 * games, custom editors).
 */
export interface SendKeysAction {
  /**
   * Sequence of keys to dispatch. Each element is a descriptor, or a bare
   * key-name string (`"Enter"`, `"ctrl+a"`) as shorthand for one. Any other
   * element is rejected rather than skipped.
   */
  keys: Array<KeyboardAction | string>;
  /** Delay between each key (ms, default 0) */
  delay?: number;
}

/**
 * Drag action parameters
 *
 * Drags the source element to a target element or position by dispatching
 * pointer and mouse event pairs: pointerdown/mousedown → pointermove/mousemove
 * × N → pointerup/mouseup (the pointer half only where `PointerEvent` exists).
 * Optionally dispatches HTML5 drag events (dragstart, dragover, drop, dragend)
 * for applications that listen to those instead.
 */
export interface DragAction {
  /** Target element to drag to (resolved via registry or DOM query) */
  target?: {
    /** UI Bridge element ID (checked in registry first) */
    elementId?: string;
    /** CSS selector */
    selector?: string;
  };
  /** Target coordinates (absolute client position, alternative to target element) */
  targetPosition?: { x: number; y: number };
  /**
   * Where the drag starts on the source element, in CSS px from the element's
   * top-left (its border-box corner, the origin of `MouseAction.position`); the
   * centre when unset.
   */
  sourceOffset?: { x: number; y: number };
  /**
   * Where the drag ends on the target element, in CSS px from the element's
   * top-left (its border-box corner); the centre when unset. Not read when
   * `targetPosition` is given.
   */
  targetOffset?: { x: number; y: number };
  /**
   * Modifier keys held for the whole drag: set on every pointer and mouse
   * event of the sequence (a shift-drag, a ctrl-drag that copies), and on the
   * HTML5 `dragstart`/`dragover`/`drop`/`dragend` events that `html5` adds. A
   * flag not named, or not exactly `true`, is not held.
   */
  modifiers?: KeyModifiers;
  /** Number of intermediate move steps — each is a pointermove + mousemove pair (default: 10) */
  steps?: number;
  /**
   * Delay in ms between intermediate move steps (default: 0). Raise it (e.g.
   * 16) for a widget that moves with the pointer and must re-render before
   * the next step is hit-tested.
   */
  stepDelay?: number;
  /** Delay in ms between mousedown and first move (default: 100) */
  holdDelay?: number;
  /** Delay in ms after mouseup (default: 50) */
  releaseDelay?: number;
  /**
   * Also dispatch HTML5 drag events (dragstart/dragover/drop/dragend) alongside
   * the pointer and mouse events, where `DragEvent` exists (default: false). The
   * React relay defaults it to true, so send `false` there to turn them off.
   */
  html5?: boolean;
}

/**
 * One file a `setFiles` action hands to the page, given as its BYTES. Never a
 * path, a URL or a script: the page receives exactly these bytes, wherever the
 * caller read them from.
 */
export interface SetFilesFile {
  /** The file's name, as `File.name` reads it: a bare name, no `/` or `\`. */
  name: string;
  /** The file's MIME type, as `File.type` reads it (`''` when unset). */
  mimeType?: string;
  /** The bytes, base64-encoded (RFC 4648, with padding). Exactly one of `base64` and `bytes`. */
  base64?: string;
  /** The bytes, as integers 0-255 (the JSON spelling) or a `Uint8Array` (in-process). */
  bytes?: readonly number[] | Uint8Array;
  /** `File.lastModified`, in ms since the epoch; the time of the action when unset. */
  lastModified?: number;
}

/**
 * `setFiles` action parameters.
 *
 * On an `<input type="file">` the files become its `files` (through a
 * `DataTransfer`), followed by a bubbling `input` and `change`, as a user's
 * pick fires them. On any other element they are dropped: `dragenter`,
 * `dragover` and `drop`, each carrying a `DataTransfer` holding the files, at
 * the element's centre.
 */
export interface SetFilesAction {
  /** At least one file. An `<input type="file">` without `multiple` takes exactly one. */
  files: SetFilesFile[];
}

/** What a `setFiles` action answers as its `result`. */
export interface SetFilesResult {
  /** `input`: set on an `<input type="file">`; `drop`: dropped on the element. */
  mode: 'input' | 'drop';
  /** The files the page received, as `File` reads them back. */
  files: Array<{ name: string; type: string; size: number }>;
  /**
   * Drop only: whether a `dragover` listener called `preventDefault()`, which
   * is how a page accepts a drop. A browser fires `drop` only when it did; the
   * SDK fires it either way and reports this instead.
   */
  dragoverPrevented?: boolean;
  /** Drop only: whether a `drop` listener called `preventDefault()`, as a drop handler does. */
  dropPrevented?: boolean;
}

/**
 * Action types for mouse input: the parameters of the pointer verbs (`click`,
 * `doubleClick`, `rightClick`, `middleClick`, `hover`, `hoverClick`), which
 * `control/pointer-input.ts` dispatches. `ActionRequest.params` (`core/types`)
 * says, verb by verb, which of them each reads.
 */
export interface MouseAction {
  /**
   * Modifier keys held for the whole action: `ctrlKey`, `shiftKey`, `altKey`
   * and `metaKey` are set on every pointer and mouse event it dispatches, and
   * every flag not named here, or not exactly `true`, is false. Read by every
   * pointer verb. Which button is pressed is the verb's: `click`,
   * `doubleClick` and `hoverClick` press the primary, `rightClick` the
   * secondary and `middleClick` the auxiliary.
   */
  modifiers?: KeyModifiers;
  /**
   * How many primary clicks `click` and `hoverClick` dispatch: a whole number
   * from 1 to 10 (rounded, and a larger value is held to 10; absent, below 1 or
   * not a finite number, 1), `detail` 1..n, with a `dblclick` after the second.
   * `doubleClick` always clicks twice. With `holdDuration`, the action's total
   * hold is bounded (see there).
   */
  clickCount?: number;
  /**
   * The point aimed at, in CSS px from the element's border-box top-left; the
   * element's centre when unset (an axis that is not a finite number falls
   * back to the centre on its own). Every event of the action is dispatched at
   * that point. Read by every pointer verb.
   */
  position?: { x: number; y: number };
  /**
   * How long, in ms, each primary click holds the button between its press and
   * its release: rounded, at most 10000; absent, 0, negative or not a finite
   * number, no hold. Read by `click`, `doubleClick` and `hoverClick`. The whole
   * action holds at most 10000 ms in total: with `clickCount` n, each press
   * holds at most `floor(10000 / n)` ms.
   */
  holdDuration?: number;
}

/**
 * Action types for scroll input
 */
export interface ScrollAction {
  /** Scroll direction */
  direction?: 'up' | 'down' | 'left' | 'right';
  /** Scroll amount in pixels */
  amount?: number;
  /**
   * Vertical scroll delta in pixels, using wheel-event semantics:
   * positive = scroll DOWN, negative = scroll UP.
   * Takes precedence over direction+amount when provided.
   */
  deltaY?: number;
  /**
   * Horizontal scroll delta in pixels, using wheel-event semantics:
   * positive = scroll RIGHT, negative = scroll LEFT.
   * Takes precedence over direction+amount when provided.
   */
  deltaX?: number;
  /** Scroll to specific position */
  position?: { x: number; y: number };
  /** Scroll to element */
  toElement?: string;
  /** Smooth scroll */
  smooth?: boolean;
}

/**
 * Vertical/horizontal alignment for scrollIntoView (standard Web API type).
 */
export type ScrollLogicalPosition = 'start' | 'center' | 'end' | 'nearest';

/**
 * Action types for scrollIntoView — scrolls the target element into the visible area
 */
export interface ScrollIntoViewAction {
  /** Smooth scroll animation */
  smooth?: boolean;
  /** Vertical alignment: 'start' | 'center' | 'end' | 'nearest' (default: 'center') */
  block?: ScrollLogicalPosition;
  /** Horizontal alignment: 'start' | 'center' | 'end' | 'nearest' (default: 'nearest') */
  inline?: ScrollLogicalPosition;
}

/**
 * Type action for text input
 */
export interface TypeAction {
  /** Text to type */
  text: string;
  /** Clear existing value first */
  clear?: boolean;
  /**
   * Milliseconds between characters. Above 0, a text field is written one
   * character at a time, each with its own focus → input → onChange → change
   * sequence. A date, time or colour input is written whole and ignores it.
   */
  delay?: number;
}

/**
 * Select action for dropdowns
 */
export interface SelectAction {
  /** Value(s) to select */
  value: string | string[];
  /** Select by label instead of value */
  byLabel?: boolean;
  /** For multi-select: add to selection */
  additive?: boolean;
}

/**
 * Autocomplete action for inputs with suggestion dropdowns.
 * Types text, waits for suggestions to appear, then selects a match.
 */
export interface AutocompleteAction {
  /** Text to type to trigger suggestions */
  searchText: string;
  /** Value to select from the suggestion list (matched by text content) */
  selectValue: string;
  /** Max time (ms) to wait for suggestions to appear (default: 2000) */
  suggestionTimeout?: number;
  /** Clear existing value first (default: true) */
  clear?: boolean;
}

/**
 * Wait condition result
 */
export interface WaitResult {
  /** Whether the condition was met */
  met: boolean;
  /** Time waited in milliseconds */
  waitedMs: number;
  /** Final state when resolved */
  state?: ElementState;
  /** Error if timed out */
  error?: string;
  /**
   * `true` when the wait ran out on a `state: { visible: true }` condition
   * alone, over a state whose visibility was not measured: every other
   * condition held, and whether that one does is not known.
   */
  visibilityUnmeasured?: true;
}

/**
 * Page navigation request
 */
export interface PageNavigateRequest {
  /** URL to navigate to */
  url: string;
  /**
   * Optional navigation mode (F1).
   *
   * - `"hard"`: full webview reload via `window.location.href = url`, even
   *   when a navigate-handler is registered. Resets all injected state.
   *   A bare route name (`settings`) differs by transport: on the page (SDK)
   *   command path it is assigned as `/<name>` and reloads, handler or not;
   *   the in-process direct handlers instead treat it as a tab ID and only
   *   dispatch the `ui-bridge-navigate` event (no reload). A caller that
   *   wants a tab switch through a registered handler omits `mode`.
   * - omitted (back-compat): a registered navigate-handler's client-side
   *   push (answered as `mode: "soft"`), else the `"hard"` reload.
   * - `"soft"`: SPA-friendly client-side navigation using
   *   `history.pushState` + synthetic `popstate` / `ui-bridge:navigate`
   *   events. Preserves `window.<custom-globals>` (fetch patches, spies,
   *   test tokens).
   *
   * Any other value is rejected with a 400.
   */
  mode?: 'hard' | 'soft';
  /**
   * Legacy boolean flag (pre-F1). `true` bypasses the registered navigation
   * handler and forces a full reload even when a React Router / Next.js
   * adapter is available. Kept for back-compat; prefer `mode` for new code.
   */
  hard?: boolean;
}

/**
 * Page navigation response
 */
export interface PageNavigationResponse {
  /** Whether the navigation succeeded */
  success: boolean;
  /** Current URL after navigation */
  url?: string;
  /**
   * The ONLY reload witness: `true` only when the SDK assigned
   * `window.location.href` (a full reload), `false` whenever nothing was
   * assigned — every soft path, and the in-process tab-ID branch. Read this,
   * not `mode`, to learn whether the page reloaded.
   */
  hard?: boolean;
  /**
   * The path taken, not the mode requested: `"hard"` for the hard path,
   * `"soft"` for the client-side path (`mode: "soft"`, or an omitted mode
   * served by a registered navigate-handler). It does not by itself say a
   * reload happened: the in-process handlers' bare-name tab-ID branch answers
   * `mode: "hard"`, `hard: false` — it only dispatches `ui-bridge-navigate`
   * and assigns nothing. Populated on every F1+ response.
   */
  mode?: 'hard' | 'soft';
  /**
   * `true` on the page (SDK) command path's client-side (soft) answers —
   * `mode: "soft"` whether or not a navigate-handler was registered, and an
   * omitted mode served by a registered handler. Absent on a reload.
   */
  clientSideNavigation?: boolean;
  /** Timestamp */
  timestamp: number;
}

/**
 * Fill form request - fill multiple form fields atomically
 */
export interface FillFormRequest {
  /** Map of registered element ID, field name, element ID or selector to value */
  fields: Record<string, string | boolean | string[]>;
  /** The form to stay inside: its id, or the id a form snapshot gives it */
  formId?: string;
  /** Whether to trigger validation after filling (default: true) */
  triggerValidation?: boolean;
  /** Whether a text field is cleared before it is filled (default: true) */
  clearFirst?: boolean;
}

// ============================================================================
// Server-Side Batch Types (matches Rust POST /ui-bridge/batch endpoint)
// ============================================================================

/**
 * A single operation in a server-side batch request.
 * Maps to the Rust `BatchOperation` struct.
 */
export interface ServerBatchOperation {
  /** Unique ID for this operation within the batch (for result correlation) */
  id: string;
  /** The operation type (e.g., "get_elements", "execute_action", "discover") */
  operation: string;
  /** Operation-specific parameters */
  params?: Record<string, unknown>;
}

/**
 * Options for the server-side batch() call.
 */
export interface ServerBatchOptions {
  /** If true, stop executing on first error (default: false) */
  stopOnError?: boolean;
}

/**
 * Result of a single operation within a server-side batch response.
 * Maps to the Rust `BatchOperationResult` struct.
 */
export interface ServerBatchOperationResult {
  /** Correlation ID matching the request operation */
  id: string;
  /** Whether the operation succeeded */
  success: boolean;
  /** Operation result data */
  data?: unknown;
  /** Error message if failed */
  error?: string;
  /** Structured error detail */
  errorDetail?: {
    code: string;
    message: string;
    recoveryHint?: string;
  };
  /** Duration of this operation in milliseconds */
  durationMs: number;
}

/**
 * Response from a server-side batch execution.
 * Maps to the Rust `BatchResponse` struct.
 */
export interface ServerBatchResponse {
  /** True only if all operations succeeded */
  success: boolean;
  /** Per-operation results in request order */
  results: ServerBatchOperationResult[];
  /** Total wall-clock time for the entire batch in milliseconds */
  totalDurationMs: number;
}

/**
 * A single step in a control batch request (simplified form for the
 * standalone `controlBatch()` helper).
 */
export interface ControlBatchStep {
  /** Target element ID */
  elementId: string;
  /** Action name (e.g., "click", "type", "select") */
  action: string;
  /** Action-specific parameters */
  params?: Record<string, unknown>;
}

/**
 * Per-step result returned by the `/control/batch` endpoint.
 */
export interface ControlBatchStepResult {
  /** Zero-based step index */
  step: number;
  /** Whether the step succeeded */
  success: boolean;
  /** Wall-clock time in ms */
  durationMs: number;
  /** Target element ID */
  elementId: string;
  /** Action executed */
  action: string;
  /** Raw response from the step */
  response: Record<string, unknown>;
}

/**
 * Response from the `/control/batch` endpoint.
 */
export interface ControlBatchResponse {
  /** True only if every executed step succeeded */
  success: boolean;
  /** Per-step results in request order */
  results: ControlBatchStepResult[];
  /** Total wall-clock time in ms */
  totalMs: number;
  /** Snapshot diff (element IDs added / removed) */
  snapshotDiff: Record<string, unknown> | null;
  /** Whether execution was stopped early due to an error */
  stoppedEarly: boolean;
}

/**
 * Action executor interface
 */
export interface ActionExecutor {
  /**
   * Execute an action on an element.
   *
   * For a `scroll`, the virtual ids `document`, `body` and `window` name the
   * page itself rather than a registered element: an implementation resolves
   * them to the page's scroll container. The NL executor sends a bare
   * "scroll down" as a `document` scroll, so an implementation without the
   * sentinel answers that instruction with an element-not-found failure.
   */
  executeAction(
    elementId: string,
    action: ControlActionRequest,
    options?: ElementActionInvokeOptions
  ): Promise<ControlActionResponse>;

  /**
   * Execute an action on a component.
   *
   * `options.signal` lets an in-process caller abandon the invocation;
   * `action.timeoutMs` is the wire-reachable equivalent (Phase 3).
   */
  executeComponentAction(
    componentId: string,
    action: ComponentActionRequest,
    options?: ComponentActionInvokeOptions
  ): Promise<ComponentActionResponse>;

  /**
   * Ask the effect twin what invoking a component action WOULD do, **without
   * invoking it** (Phase 6 of plan
   * `2026-09-04-effect-calculus-joins-the-component-action-registry`).
   *
   * Resolves the action's {@link EffectSignature}, captures a pre-snapshot and
   * evaluates `predicts(params, omegaPre)`. The handler is never called, no
   * settle window is opened, and nothing is written to the effect store.
   *
   * A `predicted: null` answer means UNCLASSIFIED — nobody described the
   * action — and never "harmless"; the response says so in `status` and in
   * `coverageCaveat` rather than leaving it to be inferred from an absent
   * field [policy: unknown-must-not-render-as-a-default].
   */
  predictComponentAction(
    componentId: string,
    actionId: string,
    request?: ComponentActionPredictRequest
  ): Promise<ComponentActionPredictResponse>;

  /** Wait for a condition */
  waitFor(elementId: string, options: WaitOptions): Promise<WaitResult>;

  /** Find controllable elements */
  find(options?: FindRequest): Promise<FindResponse>;

  /**
   * @deprecated Use find() instead
   */
  discover(options?: FindRequest): Promise<FindResponse>;

  /** Get control snapshot */
  getSnapshot(): Promise<ControlSnapshot>;

  /** Fill multiple form fields atomically */
  fillForm(request: FillFormRequest): Promise<FillResult>;
}

/**
 * Workflow engine interface
 */
export interface WorkflowEngine {
  /** Run a workflow */
  run(workflowId: string, request?: WorkflowRunRequest): Promise<WorkflowRunResponse>;

  /** Get workflow run status */
  getRunStatus(runId: string): Promise<WorkflowRunResponse | null>;

  /** Cancel a running workflow */
  cancel(runId: string): Promise<boolean>;

  /** List active runs */
  listActiveRuns(): Promise<WorkflowRunResponse[]>;
}
