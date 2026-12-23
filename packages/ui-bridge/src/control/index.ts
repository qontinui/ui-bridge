/**
 * UI Bridge Control Module
 *
 * HTTP control protocol and action execution.
 */

// Types
export * from './types';

// Action executor
export {
  DefaultActionExecutor,
  createActionExecutor,
  batch,
  controlBatch,
  MAX_BATCH_SIZE,
  ElementKindRefusalError,
} from './action-executor';
export { extractReactState } from './extract-react-state';
// The element-kind refusal marker both dispatchers carry as
// `failureDetails.context.refusal`, exported beside the error that holds it so a
// caller keys on the constant instead of the string.
export { ELEMENT_KIND_REFUSAL, type ElementKindRefusal } from './element-arms';
export {
  ACTION_VERB_SYNONYMS,
  suggestAction,
  describeUnknownAction,
  unknownActionContext,
  UnknownActionError,
  type UnknownActionHint,
  type SuggestOptions,
} from './actionVocabulary';

// Forced CSS pseudo-state (`hover` / `unhover` / `hoverClick`)
export {
  forcePseudoState,
  releaseForcedPseudoState,
  releaseForcedPseudoStateIfOwner,
  getForcedPseudoState,
  snapshotForcedPseudoState,
  reapplyIfIdle,
  FORCED_PSEUDO_STATE_VERSION,
  releaseAfter,
  releaseHeldAfterDispatch,
  releasesForcedPseudoState,
  rewritePseudoSelector,
  selectorHasPseudo,
  pseudoStateAttribute,
  revealSourceOf,
  RESCAN_TIMEOUT_MS as FORCED_PSEUDO_RESCAN_TIMEOUT_MS,
  DEFAULT_HOLD_MS as FORCED_PSEUDO_DEFAULT_HOLD_MS,
  MAX_HOLD_MS as FORCED_PSEUDO_MAX_HOLD_MS,
  DEFAULT_SETTLE_TIMEOUT_MS as FORCED_PSEUDO_DEFAULT_SETTLE_TIMEOUT_MS,
} from './forced-hover';
export type {
  ForcedPseudoStateName,
  ForcedPseudoReleaseReason,
  ForcedPseudoReport,
  ForcedPseudoReleaseReport,
  ForcedPseudoRevealed,
  ForcedPseudoChange,
  ForcedPseudoDrift,
  ForcedPseudoCheck,
  ForcedPseudoRevealIncompleteReason,
  ForcedPseudoRevealRegistry,
  ForcedPseudoSelectorDrift,
  ForcedPseudoHoldSnapshot,
  ForcedPseudoSettle,
  ForcedHoverActionReport,
  ForcedPseudoElementSource,
  ForcePseudoStateOptions,
  ForcedPseudoHoldInfo,
  ReleaseAfterOptions,
} from './forced-hover';

// Request-field lists (browser-safe; the server entry is not needed for these)
export { CONTROL_ACTION_REQUEST_FIELDS } from './request-fields';
export {
  COMPONENT_ACTION_REQUEST_FIELDS,
  componentActionInvocation,
  componentActionRequestFromWire,
  componentActionRequestFields,
  type ComponentActionInvocation,
} from '../server/component-action-invocation';

// The §4.6-gated `readValue` page primitive: the one implementation both the
// standalone server and the React relay dispatch to, gating every element with
// `isValueRedacted`. Exported so a host that answers read-value over its own
// transport (the runner's webview) calls it instead of keeping an ungated copy.
// `server/page-primitives.ts` imports only DOM helpers and `core/` modules.
// `control-entry.browser-safe.test.ts` enforces only that no Node builtin is
// reachable from this entry through relative imports; keeping
// `server/handlers.ts` and npm-only server packages out of this graph is
// still a review responsibility.
export { readValuePrimitive } from '../server/page-primitives';
export type { PrimitiveResult, ReadValueResult, ReadValueHit } from '../server/page-primitives';

// The §4.6-gated text primitives. Their shared matcher (`findElementsByText`)
// never matches an element inside a redaction boundary, and reads a container's
// text with each boundary below it replaced by the sentinel — so neither the
// find hit count nor the click's found/not-found answer confirms redacted text.
// Both click primitives echo the clicked element's text through the same
// boundary-aware CONTENT-axis scrub. Exported for the same reason as
// `readValuePrimitive`: a host that answers find-by-text / click-by-text /
// click-by-selector over its own transport calls these instead of keeping a
// copy that echoes `textContent` raw from inside a `data-bridge-redact`
// boundary.
export {
  findByTextPrimitive,
  clickByTextPrimitive,
  clickBySelectorPrimitive,
} from '../server/page-primitives';
export type { FindByTextHit, ClickEcho } from '../server/page-primitives';

// The positioned primary click, ungated and synchronous: the full pointer +
// mouse sequence at `position` (the centre when unset), focusing as a browser
// does, inside its own `sdkDispatch` scopes.
// Exported so a host answering click-by-text / click-by-selector over its own
// transport sends the same click instead of a bare `element.click()`.
export { primaryClickSyncAt } from './pointer-input';

// The gated click those two doors pass the primitives: `primaryClickSyncAt`
// behind the refusals an element action's `click` meets.
export { gatedPrimaryClick } from './gated-click';
export type { ClickRefusal, GatedClickOutcome } from './gated-click';

// Component capture — the structural wire shape the vision-core
// `matches_isolated_render` assertion compares (plan
// 2026-11-13-ui-bridge-matches-isolated-render-assertion). Served by
// `GET /control/{component,element}/:id/capture`.
export {
  captureComponent,
  componentCaptureCommandResult,
  componentCaptureRefusalCode,
  componentCaptureRefusalStatus,
  componentCaptureRefusalEnvelope,
  componentCaptureRefusalMessage,
  parseComponentCaptureRefusal,
  wantsCaptureProps,
  CAPTURE_STYLE_KEYS,
  MAX_CAPTURE_NODES,
  MAX_PORTAL_WALK_FIBERS,
} from './component-capture';
export type {
  CaptureRect,
  ComponentCapture,
  ComponentCaptureTarget,
  ComponentCaptureNode,
  ComponentCapturePortal,
  ComponentCaptureClipAncestor,
  ComponentCaptureRefusal,
  ComponentCaptureRefusalReason,
  ComponentCaptureResult,
  ComponentCaptureRegistry,
  ComponentCaptureRefusalEnvelope,
  ComponentCaptureOptions,
} from './component-capture';
export { extractOwnerComponentProps } from './action-executor';

// Form fill utility
export { fillFormFields } from './fill-form';

// Workflow engine
export { DefaultWorkflowEngine, createWorkflowEngine } from './workflow-engine';
// The verdict of a run of the runner's unified workflow engine (the routes the
// SDK servers proxy to it).
export { runnerRunVerdict, runnerRunStatus, startedRunVerdict } from './runner-run-verdict';
export type { RunnerRunPayload } from './runner-run-verdict';
// A workflow run read as a relay / WebSocket command (only `passed` succeeds).
export {
  workflowCommandVerdict,
  workflowCommandAnswer,
  awaitWorkflowVerdict,
  resolveWorkflowVerdictWait,
  DEFAULT_WORKFLOW_VERDICT_TIMEOUT_MS,
  DEFAULT_WORKFLOW_VERDICT_MAX_TIMEOUT_MS,
  DEFAULT_WORKFLOW_VERDICT_FIRST_POLL_MS,
  DEFAULT_WORKFLOW_VERDICT_POLL_MS,
} from './workflow-command-answer';
export type {
  WorkflowCommandVerdict,
  AwaitWorkflowVerdictOptions,
  WorkflowRunAnswer,
  WorkflowStatusReader,
} from './workflow-command-answer';

// D3 Effect Calculus — predict-then-verify subsystem
export type {
  EffectOutcome,
  ReversibilityKind,
  EffectCause,
  PredictedDelta,
  ObservabilityScope,
  ActionParams,
  EffectSignature,
  EffectSignatureId,
  ObservedDelta,
  EffectVerification,
  UnobservableChange,
  OcclusionAbsorption,
  MayChangeAbsorption,
  MayChangeEntry,
  MayChangeKind,
  MayChangeProperty,
} from './effect-types';
export { computeVerification } from './effect-containment';
export { DEFAULT_SETTLE_MS, FALLBACK_SETTLE_MS, settleMsForAction } from './settle-windows';
export {
  createDefaultSignatureRegistry,
  resolveSignature,
  componentSignatureId,
  normalizeDeclaredComponentSignature,
} from './effect-signatures';
export type {
  SignatureLookup,
  SignatureLookupElement,
  ComponentSignatureArms,
  DeclaredComponentSignatureSource,
  DefaultSignatureRegistryOptions,
} from './effect-signatures';
export { EffectVerifier } from './effect-verifier';
export type { EffectVerifierDeps } from './effect-verifier';
export {
  assertSignatureEffectConsistency,
  assertComponentActionEffectConsistency,
  describeSignatureDisagreement,
} from './effect-authoring';
export type { SignatureArmSummary, SignatureDisagreement } from './effect-authoring';
// D3 Effect Calculus — Phase 6: query the twin before acting.
export {
  buildComponentActionPrediction,
  unresolvedComponentActionPrediction,
  UNCLASSIFIED_CAVEAT_PREFIX,
} from './effect-predict';
export type {
  ComponentActionPrediction,
  ComponentActionPredictionInputs,
  ComponentActionPredictionStatus,
  ComponentActionPredictRequest,
  ComponentActionPredictResponse,
} from './effect-predict';
// D3 Effect Calculus — Phase 2 (settle-window attribution + effect store)
export {
  ActionWindowRegistry,
  getGlobalActionWindowRegistry,
  setGlobalActionWindowRegistry,
  resetGlobalActionWindowRegistry,
  MAX_UNANCHORED_WINDOW_MS,
  UNANCHORED_WINDOW_TIMEOUT_MARGIN_MS,
  unanchoredBoundForTimeout,
} from './action-window-registry';
export type { ActionWindow, ActionWindowHandle } from './action-window-registry';
export {
  EffectStore,
  getGlobalEffectStore,
  setGlobalEffectStore,
  resetGlobalEffectStore,
} from './effect-store';
export type { EffectRecordEntry } from './effect-store';
// D3 Effect Calculus — Phase 3b (workflow composition)
export { composeSignatures } from './effect-composition';
export type { CompositionStep, ComposedPrediction } from './effect-composition';
export type { WorkflowEngineOptions } from './workflow-engine';
// D3 Effect Calculus — Phase 4 (signature inference from recording history)
export {
  cooccurrenceToEffectRecords,
  inferSignatures,
  fingerprintToCriteria,
} from './effect-inference';
export type {
  EffectRecord,
  InferenceOptions,
  InferredFact,
  InferredSignatureEntry,
  InferredSignatureTable,
} from './effect-inference';
export { createInferredSignatureRegistry } from './effect-signatures';
export type { InferredRegistryOptions } from './effect-signatures';

// In-situ asset override — a dev control (plan 2026-10-13-image-generation-
// and-visual-judgment, Phase 18). Exported so an embedded host (the
// qontinui-runner's own webview hook) can serve the same engine the relay
// dispatcher does.
export {
  applyMediaOverride,
  restoreMediaOverrides,
  listMediaOverrides,
  validateMediaOverrideRequest,
  DEFAULT_OVERRIDE_TTL_MS,
  MIN_OVERRIDE_TTL_MS,
  MAX_OVERRIDE_TTL_MS,
  DEFAULT_DECODE_TIMEOUT_MS,
  MAX_DECODE_TIMEOUT_MS,
  POST_DECODE_WAIT_MS,
  MEDIA_OVERRIDE_TRANSPORT_HEADROOM_MS,
  fitMediaOverrideBudget,
} from './media-override';
export type {
  MediaOverrideRequest,
  MediaOverrideRestoreRequest,
  MediaOverrideSource,
  MediaOverrideMode,
  MediaOverrideErrorCode,
  MediaOverrideFailure,
  MediaOverrideReadiness,
  MediaOverrideTarget,
  MediaOverrideSuccess,
  MediaOverrideRestoreSuccess,
  MediaOverrideListEntry,
  MediaOverrideListSuccess,
  RestoreMismatch,
  RestoreResult,
  ValidatedMediaOverride,
} from './media-override';

// Text visibility — a dev control (same plan, Phase 16): hide every glyph for
// frame B of a text-over-image measurement, then restore exactly. Exported for
// an embedded host, as the media override is.
export {
  setTextVisibility,
  textHidden,
  validateTextVisibilityRequest,
  DEFAULT_TEXT_VISIBILITY_TTL_MS,
  MIN_TEXT_VISIBILITY_TTL_MS,
  MAX_TEXT_VISIBILITY_TTL_MS,
} from './text-visibility';
export type {
  TextVisibilityRequest,
  TextVisibilityErrorCode,
  TextVisibilityFailure,
  TextVisibilityCoverage,
  TextVisibilityHideSuccess,
  TextVisibilityShowSuccess,
  TextVisibilityRestore,
  TextVisibilityDrift,
  TextVisibilityResult,
  ValidatedTextVisibility,
} from './text-visibility';
