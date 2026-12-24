/**
 * UI Bridge Core Module
 *
 * Exports all core types and WebSocket client.
 */

// Export all types
export * from './types';

// Action-invocation abandonment primitive (plan
// 2026-08-20-ui-bridge-action-declaration-shape, Phase 3)
export {
  runAbortable,
  inertAbortSignal,
  normalizeActionTimeoutMs,
  MAX_ACTION_TIMEOUT_MS,
} from './abortable';
export type {
  AbortReason,
  AbortableOutcome,
  RunAbortableOptions,
  TimeoutNormalization,
} from './abortable';

// Parameter-schema validation (plan
// 2026-08-20-ui-bridge-action-declaration-shape, Phase 2)
export {
  validateActionParams,
  formatParamValidationFailure,
  DEFAULT_PARAM_VALIDATION_MODE,
  getDefaultParamValidationMode,
  setDefaultParamValidationMode,
  resetDefaultParamValidationMode,
} from './param-schema';
// The ONE param gate every custom-action door calls (plan
// 2026-12-06-game-bridge-followups-scene-adapter, Phase 3).
export { gateActionParams, ParamGateRefusalError } from './param-gate';
export type { ParamGateSubject, ParamGateVerdict, ParamGateRefusal } from './param-gate';
// The TYPES are re-exported by `./types` (which `export *`s above), the same
// way `UiBridgeErrorCode` is — re-exporting them here too would be a duplicate
// export.

// Action effect defaults (plan
// 2026-08-20-ui-bridge-action-declaration-shape, Phase 4). `IREffect` itself
// is declared in `./types` and comes through the `export *` above.
export {
  STANDARD_ACTION_EFFECTS,
  standardActionEffect,
  resolveActionEffect,
} from './action-effect';

// The one role rule (`./aria-role`): ASCII case-insensitive, first recognised
// token wins, a blank request names no role. Exported so a host outside this
// package — `@qontinui/ui-bridge-server`'s semantic search first — reads a role
// by the same rule instead of re-folding it by hand.
export {
  requestedRole,
  roleAttrForMatching,
  roleForMatching,
  ariaRoleFromAttr,
  explicitAriaRole,
} from './aria-role';

// The ONE semantic-search role: the row role a registered element reports
// (`registeredRowRole`) and the role a semantic-search row answers to and
// reports (`semanticRole`). Both semantic-search surfaces — this package's
// `aiSemanticSearch` and the one in `@qontinui/ui-bridge-server` — read it.
export { registeredRowRole } from './a11y';
export { semanticRole } from './element-kind';
// Whether a row's kind answers to a type a caller NAMED (`input` finds a
// `textbox` too; `select`, a `combobox`): the type filter every search reads.
export { answersToNamedType } from './element-kind';

// Realm-safe element check: an iframe's (or any other realm's) element fails
// `instanceof Element` of this realm while being a live element. The engine's
// semantic search and the React-state redaction walk read it.
export { isDomElement } from './dom-node';

// Chainable query DSL
export { UIQuery } from './query-builder';
export type { QueryResult } from './query-builder';

// Recency model for snapshot freshness control
export { Recency, isSatisfiedBy, requiresFetch, mightRequireFetch, parseRecency } from './recency';
export type { Recency as RecencyType } from './recency';

// Push-based change observation
export { ChangeObserver } from './change-observer';
export type { ChangeObserverConfig, DOMChangeEvent } from './change-observer';

// Registry singleton accessor
export {
  UIBridgeRegistry,
  getGlobalRegistry,
  serializeRegisteredElement,
  measureFreshBbox,
  DEFAULT_REMOUNT_CACHE_WINDOW_MS,
} from './registry';

// §4.6 redaction predicates and the sentinel that replaces a redacted string.
// `verdictOf` carries both axes: VALUE (password input OR `data-bridge-redact`
// boundary) and CONTENT (boundary only). Exported so a host that reads the live
// DOM over its own transport, such as the runner's `/tree` subtree read, applies
// the SDK's own verdict instead of re-deriving the boundary walk.
export { REDACTED_VALUE, verdictOf, isValueRedacted, isContentRedacted } from './redaction';
export type { RedactionVerdict } from './redaction';

// The one computed-style projection (ElementState.computedStyles and the
// component capture's styles map).
export { projectComputedStyles, projectExtendedComputedStyles } from './computed-styles';
export type { ProjectedComputedStyles } from './computed-styles';

// Element fingerprinting for state discovery
export {
  computeElementFingerprint,
  computeAllFingerprints,
  computeFingerprintsWithMapping,
  findNearestRegisteredElement,
} from './element-fingerprint';
export type { ElementFingerprintData, RepeatPatternData } from './element-fingerprint';

// Stable element references across React re-renders
export { createStableRef, resolveStableRef } from './stable-ref';
export type { StableElementRef, StableRefResolution, ResolveStableRefOptions } from './stable-ref';

// Snapshot identity — the cross-language FNV-1a-64 fold that gives every
// `BridgeSnapshot` a content-addressed id, plus the two comparison predicates
// (`unchanged` / `remounted`) the id was designed to answer on its own.
export {
  computeSnapshotSignature,
  computeMountFold,
  computeSnapshotIdentity,
  formatSnapshotId,
  parseSnapshotId,
  snapshotUnchangedFrom,
  snapshotRemountedFrom,
  generationComparable,
  evaluateSnapshotFreshness,
  supersededSnapshotMessage,
  SNAPSHOT_ID_PREFIX,
} from './snapshot-signature';
export type {
  SnapshotSignature,
  SnapshotIdentity,
  SignatureElementLike,
  SnapshotFreshness,
  SnapshotFreshnessVerdict,
  SnapshotFreshnessArm,
  SnapshotFreshnessBlindSpot,
  SnapshotFreshnessWorld,
} from './snapshot-signature';

// Resolution stability — the ONE ordinal vocabulary both element-resolution
// chains report in. Ordinal class labels, NOT calibrated probabilities.
export {
  scoreResolution,
  buildElementResolution,
  ELEMENT_RESOLUTION_RANK,
  ELEMENT_RESOLUTION_CLASS,
} from './resolution-score';
export type {
  ElementResolution,
  ElementResolutionCandidate,
  ElementResolutionStrategy,
  ResolutionStabilityClass,
} from './resolution-score';

// Structured NL-disambiguation query — rank elements by metadata without
// pixel inspection. Replaces the VLM-for-disambiguation path.
export { findElements } from './find';
export type { FindableElement, ElementQuery, ElementMatch } from './find';

// Canonical find/discover filter — the ONE FindRequest filter implementation
// shared by the executor, the React command handlers, the direct server
// handlers, and the relay handlers. Do not re-implement find filtering
// anywhere else. A request it cannot honour throws `FindRefusalError`.
export {
  applyCanonicalFindFilter,
  INTERACTIVE_ELEMENT_TYPES,
  FindRefusalError,
  isFindRefusalError,
} from './find-filter';
export type {
  CanonicalFindCriteria,
  CanonicalFindContext,
  FindFilterableElement,
  FindRefusal,
  FindTransport,
  FindUnevaluated,
} from './find-filter';

// Request-scoped style / attribute projection — the ONE read behind
// `properties` / `attributes` on find, discover and element state, and behind
// the `ai/assert` style and attribute checks.
export {
  MAX_PROJECTED_NAMES,
  MAX_PROJECTION_NAME_LENGTH,
  MAX_PROJECTION_QUERY_LENGTH,
  PROJECTABLE_ATTRIBUTES,
  PROJECTION_OPTIONS,
  ProjectionRequestError,
  cssPropertyName,
  isProjectableAttribute,
  isProjectablePropertyName,
  isProjectionRequestError,
  parseProjectionRequest,
  projectElement,
} from './element-projection';
export type {
  ElementProjection,
  ElementProjectionRequest,
  ProjectionRedacted,
  ProjectionUnmeasured,
} from './element-projection';

// Page-level sentinel ids (`document`, `body`, `window`) — the ONE resolver
// every sentinel site asks: a scroll of the page, and a read of `<html>`
// (`document` only), which has no registry entry.
export {
  PAGE_SENTINEL_IDS,
  isPageSentinelId,
  pageSentinelState,
  resolvePageSentinel,
} from './page-sentinel';
export type { PageSentinelId, PageSentinelState, PageSentinelUse } from './page-sentinel';

// Readers for a media row's observation envelope (`mediaMetadata`).
export { isMediaObservation, mediaFactsOf, unmeasuredMediaDimension } from './media-observation';

// WebSocket client (web-specific)
export { UIBridgeWSClient, UIBridgeRequestError, createWSClient } from './websocket-client';

// SVG-safe className helpers — always use instead of `.className.split(...)`.
export { classString, classList } from './class-name';

// Code-point-safe truncation — always use instead of `.slice(0, n)` /
// `.substring(0, n)` on user text. A raw slice splits surrogate pairs, and the
// resulting lone surrogate makes the whole JSON response unparseable for a
// strict-UTF-8 consumer such as the Rust runner.
export { truncateCodePoints } from './text';

// Shared keyboard-event primitives — the ONE key-name grammar and dispatch
// loop behind the element-scoped `sendKeys` action and the document-scoped
// `sendKeysToPage` page primitive. Do not hand-roll KeyboardEvent dispatch.
export {
  NON_PRINTABLE_KEYS,
  keyToCode,
  // Legacy `keyCode`/`which`/`charCode` derivation plus the ONE synthetic
  // `KeyboardEventInit` builder. Exported for the same reason as the dispatch
  // targets below: an out-of-repo consumer must not hand-roll an init that
  // omits the legacy fields and silently reaches no handler.
  keyToKeyCode,
  buildKeyboardEventInit,
  normalizeKeyDescriptors,
  dispatchKeySequence,
  // The ONE dispatch-target vocabulary. Exported so an out-of-repo consumer —
  // notably the runner's `POST /ui-bridge/control/key` handler — can adopt the
  // same targets, the same `document` default and the same reject-by-name
  // behaviour instead of hand-rolling a third copy of the switch.
  KEY_DISPATCH_TARGETS,
  DEFAULT_KEY_DISPATCH_TARGET,
  resolveKeyTarget,
} from './key-events';
export type {
  KeyModifiers,
  KeyDescriptor,
  KeyEventType,
  KeyNormalizeResult,
  KeyDispatchOutcome,
  KeyDispatchTarget,
  KeyTargetFailure,
  KeyTargetResult,
} from './key-events';

// Element custom-action wire projection (plan
// 2026-09-04-effect-calculus-joins-the-component-action-registry, Design
// decision 4 step 3). The ONE place `RegisteredElement.customActions` becomes
// its wire shape — exported because the runner's background-observer snapshot
// builder is a ninth emitter outside this repo and must not re-implement it.
export { serializeElementCustomActions } from './element-actions';

// Used with `event.isTrusted`, never alone: it marks the TRUSTED events the
// browser fires synchronously because of an SDK click, submit or `execCommand`.
// The SDK's own synthetic events are untrusted, and most run outside the scope
// (sdk-dispatch.ts states the gaps left open). Only the check is public:
// `sdkDispatch`, which opens the scope, would let a host mark its own events as
// the SDK's.
export { isSdkDispatching } from './sdk-dispatch';

// Dev controls — the opt-in gate for page-altering commands (the media
// override). See dev-controls.ts for who may opt in and why.
export {
  enableDevControls,
  devControlsEnabled,
  devControlsSource,
  DEV_CONTROLS_DISABLED_CODE,
} from './dev-controls';
export type { DevControlsSource } from './dev-controls';

// Geometry-backed elements — registry entries with no DOM node of their own
// (a 3D entity drawn in a WebGL canvas), registered through
// `registerElement(id, host, { geometry })`. `GeometryReading` is exported
// with the other core types. Plan 2026-12-05-ui-bridge-scene-adapter-for-webgl-worlds, D1.
export { isGeometryElement, GEOMETRY_TAG_NAME } from './geometry-element';
export type { GeometryRegisteredElement } from './geometry-element';

// The DOM occluder naming the registry's visibility verdict uses, exported so
// a hit-test outside core (a 3D scene's DOM-occlusion pass) names a DOM
// occluder exactly the way core does.
export { describeOccluder, describeOccluderAt } from './element-state';

// The refusal for a render log command with no render log running, exported so
// `@qontinui/ui-bridge-server` answers it exactly as this package's transports do.
export { noRenderLog } from './instrument-unavailable';
export type { InstrumentUnavailable, InstrumentUnavailableCode } from './instrument-unavailable';

// "This state's visibility was not measured": the one test every reader of
// `state.visible` uses to tell UNKNOWN from hidden.
export { isVisibilityUnmeasured } from './element-state';
