/**
 * UI Bridge diagnostics — single source of truth.
 *
 * The code vocabulary, recovery catalog, and canonical `RecoverySuggestion`
 * shape (D6) are generated from `diagnostics/codes.json` into
 * `codes.generated.ts`. This barrel re-exports them and folds the previously
 * hand-maintained `ERROR_SUGGESTIONS` map and `getRecoverySuggestions()` switch
 * onto that single source (plan D6 / §5).
 */

export type {
  UiBridgeErrorCode,
  DiagnosticCategory,
  RecoverySuggestion,
  DiagnosticEntry,
} from './codes.generated';
export { UI_BRIDGE_ERROR_CODES, DIAGNOSTICS } from './codes.generated';

import type { DiagnosticEntry, UiBridgeErrorCode, RecoverySuggestion } from './codes.generated';
import type { UnknownCode } from '../observation/observation';
import { DIAGNOSTICS } from './codes.generated';
// Phase 2 (plan 2026-08-20-ui-bridge-action-declaration-shape). `param-schema`
// has NO imports, so this type-only edge to `../core` creates no module cycle
// even though `core/types.ts` imports from this barrel.
import type { ParamSchemaIssue } from '../core/param-schema';

/**
 * Recovery suggestions per code, sourced from the generated catalog.
 *
 * Replaces the former hand-maintained `ERROR_SUGGESTIONS` map in
 * `ai/error-context.ts` (D6 — one source). Returns a defensive copy so callers
 * may sort/mutate without corrupting the catalog.
 */
export const ERROR_SUGGESTIONS: Record<UiBridgeErrorCode, RecoverySuggestion[]> =
  Object.fromEntries(
    (Object.keys(DIAGNOSTICS) as UiBridgeErrorCode[]).map((code) => [
      code,
      DIAGNOSTICS[code].recoveryTemplate.map((r) => ({ ...r })),
    ])
  ) as Record<UiBridgeErrorCode, RecoverySuggestion[]>;

/**
 * Context map used to render `${key}` placeholders inside recovery templates.
 * Values are coerced to strings at substitution time; `undefined`/`null`
 * entries leave their placeholder untouched (treated as "unknown key").
 */
export type RecoveryRenderContext = Record<string, string | number | boolean | null | undefined>;

const PLACEHOLDER_RE = /\$\{([^}]+)\}/g;

/**
 * Substitute `${key}` placeholders in a template string from a context map.
 *
 * - Any `${key}` present (and non-nullish) in `context` is replaced with its
 *   stringified value (at minimum `${elementId}` / `${waitDurationMs}`, but
 *   any key is supported).
 * - Unknown placeholders (key absent, or value `undefined`/`null`) are left
 *   **verbatim** and nothing is logged (per Phase 3 spec).
 */
function renderTemplateString(template: string, context: RecoveryRenderContext): string {
  if (template.indexOf('${') === -1) return template;
  return template.replace(PLACEHOLDER_RE, (whole, key: string) => {
    const value = context[key];
    if (value === undefined || value === null) return whole;
    return String(value);
  });
}

/**
 * Render a single recovery suggestion's `suggestion` and `command` strings
 * against a failure-context map, returning a fresh object (never mutates the
 * catalog entry).
 */
function renderSuggestion(
  suggestion: RecoverySuggestion,
  context: RecoveryRenderContext
): RecoverySuggestion {
  const rendered: RecoverySuggestion = {
    ...suggestion,
    suggestion: renderTemplateString(suggestion.suggestion, context),
  };
  if (suggestion.command !== undefined) {
    rendered.command = renderTemplateString(suggestion.command, context);
  }
  return rendered;
}

/** One code's public catalog entry, in the shape of a `codes.json` entry. */
export type DiagnosticCatalogEntry = DiagnosticEntry & { code: UiBridgeErrorCode };

/**
 * The public catalog entry of a code, or `undefined` for a code the catalog
 * does not hold. A copy: a caller cannot edit the catalog through it.
 */
export function diagnosticCatalogEntry(code: string): DiagnosticCatalogEntry | undefined {
  if (!Object.prototype.hasOwnProperty.call(DIAGNOSTICS, code)) return undefined;
  const known = code as UiBridgeErrorCode;
  const entry = DIAGNOSTICS[known];
  return {
    code: known,
    category: entry.category,
    description: entry.description,
    commonCauses: [...entry.commonCauses],
    recoveryTemplate: entry.recoveryTemplate.map((r) => ({ ...r })),
  };
}

/** Every code's catalog entry, for `GET /diagnostics/catalog`. */
export function diagnosticCatalog(): { codes: DiagnosticCatalogEntry[]; count: number } {
  const codes = (Object.keys(DIAGNOSTICS) as UiBridgeErrorCode[]).map(
    (code) => diagnosticCatalogEntry(code)!
  );
  return { codes, count: codes.length };
}

/**
 * Generate recovery suggestions for an error code.
 *
 * The one source of recovery suggestions for every door (D6).
 * Unknown codes fall back to the generic `UB-UNKNOWN-ERROR` template.
 *
 * When `context` is supplied, every `${key}` placeholder in each suggestion's
 * `suggestion`/`command` is substituted from it (Phase 3 — sync failure paths
 * pass `${elementId}` / `${waitDurationMs}` / etc.). Unknown placeholders are
 * left untouched. Without `context` the static catalog template is returned
 * (defensive copy).
 */
export function getRecoverySuggestions(
  errorCode: UiBridgeErrorCode,
  context?: RecoveryRenderContext
): RecoverySuggestion[] {
  const entry = DIAGNOSTICS[errorCode] ?? DIAGNOSTICS['UB-UNKNOWN-ERROR'];
  if (!context) {
    return entry.recoveryTemplate.map((r) => ({ ...r }));
  }
  return entry.recoveryTemplate.map((r) => renderSuggestion(r, context));
}

/**
 * Error codes for which retrying the original action is recommended.
 * Derived from the catalog: a code is retry-recommended when any of its
 * recovery template entries is `retryable: true`.
 */
function isRetryRecommended(errorCode: UiBridgeErrorCode): boolean {
  const entry = DIAGNOSTICS[errorCode] ?? DIAGNOSTICS['UB-UNKNOWN-ERROR'];
  return entry.recoveryTemplate.some((r) => r.retryable);
}

/**
 * Structured-failure shape mirror of `core/types.ts` `ActionFailureDetails`.
 * Re-declared structurally here (rather than imported) to keep the
 * diagnostics barrel free of a back-edge into `core`; the field set is the
 * subset every failure surface populates.
 */
export interface BuiltActionFailureDetails {
  errorCode: UiBridgeErrorCode;
  message: string;
  elementId?: string;
  suggestedActions: RecoverySuggestion[];
  retryRecommended: boolean;
  context?: Record<string, unknown>;
  durationMs?: number;
  timeoutMs?: number;
  /** Typed-reason discriminators (Phase 3) — mirror `ActionFailureDetails`. */
  disabledReason?: 'native' | 'aria' | 'pointer-none';
  visibilityReason?: 'hidden' | 'off-screen' | 'occluded' | 'no-layout' | 'unmeasured';
  occludedBy?: string;
  occludedPct?: number;
  /**
   * `'snapshot-superseded'` is the opt-in stale-*snapshot* arm — the element
   * resolves fine, the snapshot the caller reasoned from does not. See
   * `ActionFailureDetails.staleReason`.
   */
  staleReason?: 'unmounted' | 'rerendered' | 'detached' | 'snapshot-superseded';
  waitCondition?: string;
  waitTimedOutAfterMs?: number;
  timeoutType?: 'network' | 'navigation' | 'computation';
  /**
   * Why an action was abandoned before producing a result. `'timeout'` pairs
   * with `errorCode: 'UB-ACTION-TIMEOUT'`; `'signal'` pairs with
   * `'UB-ACTION-FAILED'` and is the discriminator that stands in for a
   * dedicated caller-cancellation code. Mirrors
   * `ActionFailureDetails.cancelReason` — see it for why only one arm needs a
   * discriminator.
   */
  cancelReason?: 'signal' | 'timeout';
  /**
   * Which params failed the action's declared `paramSchema` (Phase 2). Mirrors
   * `ActionFailureDetails.invalidParams`; paired with
   * `errorCode: 'UB-ACTION-REJECTED'`.
   */
  invalidParams?: ParamSchemaIssue[];
}

/**
 * Map a loosely-typed internal/legacy error code (the historical
 * `error(msg, 'NOT_FOUND')`-style strings used across `handlers.ts` /
 * `relay-handlers.ts`) plus its prose message to a canonical
 * `UiBridgeErrorCode`.
 *
 * Single source for the server handlers' and adapters' `error()` helpers
 * (Phase 1). The
 * legacy strings are an internal SDK convention, not a public wire vocabulary
 * (no `legacy:[]` recognition surface — D1); this mapper exists only to
 * convert them at the response boundary so `APIResponse.code` is canonical.
 *
 * Resolution order: explicit code mapping → message heuristic →
 * `UB-UNKNOWN-ERROR`.
 */
export const INTERNAL_CODE_TO_CANONICAL: Readonly<Record<string, UiBridgeErrorCode>> = {
  NOT_FOUND: 'UB-ELEM-NOT-FOUND',
  ELEMENT_NOT_FOUND: 'UB-ELEM-NOT-FOUND',
  COMPONENT_NOT_FOUND: 'UB-ELEM-NOT-FOUND',
  // `GET /control/idle-status/:signal` naming no registered idle signal: the
  // request's parameter names nothing, which is a validation failure the
  // caller fixes, not a missing element to wait or scroll for.
  SIGNAL_NOT_FOUND: 'UB-VALIDATION-ERROR',
  // `GET /ai/diff?since=` naming no snapshot the door retains (an id it never
  // issued, an instant older than its history, a seconds value): the caller
  // changes `since` (`../ai/semantic-diff-door.ts`).
  SEMANTIC_DIFF_BASELINE_UNAVAILABLE: 'UB-VALIDATION-ERROR',
  INVALID_REQUEST: 'UB-VALIDATION-ERROR',
  VALIDATION_ERROR: 'UB-VALIDATION-ERROR',
  // The navigation URL gate's refusals (`../core/navigation-url.ts`): a
  // dangerous or non-http(s) scheme, and a URL that does not parse.
  INVALID_URL_PROTOCOL: 'UB-VALIDATION-ERROR',
  INVALID_URL_FORMAT: 'UB-VALIDATION-ERROR',
  NOT_IMPLEMENTED: 'UB-UNSUPPORTED-ACTION',
  // The three runner-backing causes are three different facts and get three
  // different codes (pinned by `diagnostics.runner-causes.test.ts`):
  //   - the build does not serve the route at all → a CAPABILITY statement,
  //     not an action rejection (nothing was attempted);
  //   - the runner could not be reached;
  //   - the runner was reached and answered with an error.
  RUNNER_REQUIRED: 'UB-CAPABILITY-UNAVAILABLE',
  RUNNER_UNAVAILABLE: 'UB-OBS-APP-UNREACHABLE',
  RUNNER_ERROR: 'UB-OBS-PRODUCER-FAILED',
  COMMAND_FAILED: 'UB-ACTION-FAILED',
  // A recovery attempt that ran and did not act (the runner maps the same
  // token to `ACTION_FAILED`).
  RECOVERY_FAILED: 'UB-ACTION-FAILED',
  // A recovery attempt the server itself failed (the 500 arm): never coded
  // from message heuristics.
  RECOVERY_ERROR: 'UB-UNKNOWN-ERROR',
  HEADLESS_SPAWN_UNSUPPORTED_ON_RELAY: 'UB-UNSUPPORTED-ACTION',
  HEADLESS_SPAWN_DISABLED: 'UB-ACTION-REJECTED',
  HEADLESS_PEER_MISSING: 'UB-UNSUPPORTED-ACTION',
  HEADLESS_LAUNCH_FAILED: 'UB-ACTION-FAILED',
  WAIT_ERROR: 'UB-ACTION-TIMEOUT',
  // The relay handlers' timeout classification (a typed `NoLiveAnswer`
  // `unanswered`, or an untyped message naming a timeout): mapped by code so
  // the canonical code does not depend on the message's wording.
  TIMEOUT: 'UB-ACTION-TIMEOUT',
  UNSUPPORTED_ACTION: 'UB-UNSUPPORTED-ACTION',
  PAGE_HEALTH_ERROR: 'UB-UNKNOWN-ERROR',
  QUERY_ERROR: 'UB-VALIDATION-ERROR',
  CDP_DISABLED: 'UB-ACTION-REJECTED',
  CLIPBOARD_DENIED: 'UB-ACTION-REJECTED',
  // The in-process clipboard routes' codes. A browser that denies the clipboard
  // does it by making the call fail.
  CLIPBOARD_PERMISSION_DENIED: 'UB-ACTION-REJECTED',
  CLIPBOARD_READ_ERROR: 'UB-ACTION-REJECTED',
  CLIPBOARD_WRITE_ERROR: 'UB-ACTION-REJECTED',
  CLIPBOARD_UNAVAILABLE: 'UB-UNSUPPORTED-ACTION',
  UNAUTHORIZED: 'UB-ACTION-REJECTED',
  INTERNAL_ERROR: 'UB-UNKNOWN-ERROR',
  // A transport-level failure carried as a typed code (see `codeOfThrown`).
  NETWORK_ERROR: 'UB-NET-ERROR',
  // A read whose instrument is not running (`core/instrument-unavailable.ts`
  // `createInstrumentUnavailable`, used in the page and by the direct
  // transport): no browser capture, no idle detector, no render log, no metrics
  // collector. The observation is unknown — neither "no errors" nor "idle" nor
  // "no entries". The raw code stays in `failureDetails.errorCode`.
  CAPTURE_UNAVAILABLE: 'UB-OBS-PRODUCER-NOT-RUN',
  IDLE_DETECTOR_UNAVAILABLE: 'UB-OBS-PRODUCER-NOT-RUN',
  RENDER_LOG_UNAVAILABLE: 'UB-OBS-PRODUCER-NOT-RUN',
  METRICS_UNAVAILABLE: 'UB-OBS-PRODUCER-NOT-RUN',
  CHANGE_BUFFER_UNAVAILABLE: 'UB-OBS-PRODUCER-NOT-RUN',
  // Node socket errors, which carry their cause as a string `code`.
  ECONNREFUSED: 'UB-NET-ERROR',
  ECONNRESET: 'UB-NET-ERROR',
  ENOTFOUND: 'UB-NET-ERROR',
  EAI_AGAIN: 'UB-NET-ERROR',
  ETIMEDOUT: 'UB-ACTION-TIMEOUT',
};

export function mapInternalErrorCode(internalCode?: string, message?: string): UiBridgeErrorCode {
  if (internalCode) {
    // Already canonical — pass through.
    if (Object.prototype.hasOwnProperty.call(DIAGNOSTICS, internalCode)) {
      return internalCode as UiBridgeErrorCode;
    }
    if (Object.prototype.hasOwnProperty.call(INTERNAL_CODE_TO_CANONICAL, internalCode)) {
      return INTERNAL_CODE_TO_CANONICAL[internalCode];
    }
    // Generic `*_ERROR` convention → categorise by family below, else unknown.
    if (internalCode.endsWith('_ERROR')) {
      const m = (message ?? '').toLowerCase();
      if (m.includes('not found') || m.includes('does not exist')) return 'UB-ELEM-NOT-FOUND';
      if (m.includes('timeout') || m.includes('timed out')) return 'UB-ACTION-TIMEOUT';
      return 'UB-UNKNOWN-ERROR';
    }
  }

  const m = (message ?? '').toLowerCase();
  if (m.includes('not found') || m.includes('does not exist')) return 'UB-ELEM-NOT-FOUND';
  if (m.includes('not visible') || m.includes('hidden')) return 'UB-ELEM-NOT-VISIBLE';
  if (m.includes('disabled')) return 'UB-ELEM-DISABLED';
  if (m.includes('timeout') || m.includes('timed out')) return 'UB-ACTION-TIMEOUT';
  if (m.includes('required') || m.includes('invalid')) return 'UB-VALIDATION-ERROR';
  if (m.includes('network') || m.includes('disconnected')) return 'UB-NET-ERROR';

  return 'UB-UNKNOWN-ERROR';
}

/** The messages browsers and Node give a `fetch` that failed to reach the network. */
const FETCH_FAILURE_MESSAGE = /^(?:Failed to fetch|fetch failed|NetworkError\b.*)$/;

/**
 * The canonical code of a thrown value, read from its TYPE and never from its
 * message.
 *
 * A thrown error names its cause with a duck-typed `code` (the
 * `{ readonly code }` convention the SDK's error classes already use), which
 * is mapped through {@link mapInternalErrorCode} with NO message argument, so
 * rewording a message cannot change the code. A value with no code is
 * `UB-UNKNOWN-ERROR`. A thrown value whose `name` is `TimeoutError` (an
 * `AbortSignal.timeout` `DOMException`) is `UB-ACTION-TIMEOUT`, by name and not
 * by message. The one arm that is not a `code`: a fetch failure is a
 * `TypeError` the platform throws with no code to carry, so it is recognised by
 * the platform's own exact strings (`Failed to fetch`, `fetch failed`,
 * `NetworkError when attempting to fetch resource.`) and is `UB-NET-ERROR`.
 * Any other `TypeError` is not a network failure.
 *
 * Shared by both transports' thrown-error arms (the relay client's
 * `runCommand` and the direct server's control-action handler).
 */
export function codeOfThrown(e: unknown): UiBridgeErrorCode {
  if (e instanceof TypeError && FETCH_FAILURE_MESSAGE.test(e.message)) return 'UB-NET-ERROR';
  if ((e as { name?: unknown } | null | undefined)?.name === 'TimeoutError') {
    return 'UB-ACTION-TIMEOUT';
  }
  const code = (e as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' && code !== '' ? mapInternalErrorCode(code) : 'UB-UNKNOWN-ERROR';
}

/**
 * Build canonical structured failure details from an error code + prose
 * message. Single source for the `failureDetails` field added to
 * `ComponentActionResponse` / `WorkflowStepResult` in Phase 1 (and reused by
 * the server `createFailureDetails`). `suggestedActions` and
 * `retryRecommended` are both derived from the generated catalog (D6) — no
 * hand-maintained tables.
 */
export function buildActionFailureDetails(
  errorCode: UiBridgeErrorCode,
  message: string,
  options: {
    elementId?: string;
    context?: Record<string, unknown>;
    durationMs?: number;
    timeoutMs?: number;
    /**
     * Failure-context map for rendering `${...}` placeholders in the catalog
     * recovery templates (Phase 3). `elementId` is auto-merged in when set.
     */
    renderContext?: RecoveryRenderContext;
    /** Typed-reason discriminators (Phase 3). */
    disabledReason?: 'native' | 'aria' | 'pointer-none';
    visibilityReason?: 'hidden' | 'off-screen' | 'occluded' | 'no-layout' | 'unmeasured';
    /** What covers the target, and how much of it. Paired with `UB-ELEM-BLOCKED`. */
    occludedBy?: string;
    occludedPct?: number;
    staleReason?: 'unmounted' | 'rerendered' | 'detached' | 'snapshot-superseded';
    waitCondition?: string;
    waitTimedOutAfterMs?: number;
    timeoutType?: 'network' | 'navigation' | 'computation';
    /**
     * Why an action was abandoned (Phase 3). `'timeout'` is paired with
     * `errorCode: 'UB-ACTION-TIMEOUT'`, `'signal'` with `'UB-ACTION-FAILED'` —
     * see `ActionFailureDetails.cancelReason`.
     */
    cancelReason?: 'signal' | 'timeout';
    /**
     * Which params failed the declared `paramSchema` (Phase 2). Paired with
     * `errorCode: 'UB-ACTION-REJECTED'` — see
     * `ActionFailureDetails.invalidParams`.
     */
    invalidParams?: ParamSchemaIssue[];
  } = {}
): BuiltActionFailureDetails {
  // The element id is always a valid `${elementId}` substitution source even
  // when the caller didn't pass an explicit renderContext.
  const renderContext: RecoveryRenderContext | undefined =
    options.renderContext || options.elementId !== undefined
      ? { elementId: options.elementId, ...options.renderContext }
      : undefined;

  return {
    errorCode,
    message,
    elementId: options.elementId,
    suggestedActions: getRecoverySuggestions(errorCode, renderContext),
    retryRecommended: isRetryRecommended(errorCode),
    context: options.context,
    durationMs: options.durationMs,
    timeoutMs: options.timeoutMs,
    disabledReason: options.disabledReason,
    visibilityReason: options.visibilityReason,
    occludedBy: options.occludedBy,
    occludedPct: options.occludedPct,
    staleReason: options.staleReason,
    waitCondition: options.waitCondition,
    waitTimedOutAfterMs: options.waitTimedOutAfterMs,
    timeoutType: options.timeoutType,
    cancelReason: options.cancelReason,
    invalidParams: options.invalidParams,
  };
}

/**
 * The diagnostic-registry code for each observation {@link UnknownCode}:
 * `UB-OBS-<CODE-IN-UPPER-KEBAB>`. One code per cause — the map is injective
 * (pinned by test), so an agent reading a diagnostic code can recover exactly
 * which `unknown.code` produced it.
 */
export const UNKNOWN_CODE_DIAGNOSTICS: Readonly<Record<UnknownCode, UiBridgeErrorCode>> = {
  app_unreachable: 'UB-OBS-APP-UNREACHABLE',
  capability_unavailable_in_build: 'UB-OBS-CAPABILITY-UNAVAILABLE-IN-BUILD',
  producer_failed: 'UB-OBS-PRODUCER-FAILED',
  producer_not_run: 'UB-OBS-PRODUCER-NOT-RUN',
  input_missing: 'UB-OBS-INPUT-MISSING',
  below_confidence_floor: 'UB-OBS-BELOW-CONFIDENCE-FLOOR',
  model_reply_unparseable: 'UB-OBS-MODEL-REPLY-UNPARSEABLE',
  needs_multi_frame_input: 'UB-OBS-NEEDS-MULTI-FRAME-INPUT',
  stale_input: 'UB-OBS-STALE-INPUT',
  frontier_open: 'UB-OBS-FRONTIER-OPEN',
  ledger_schema_absent: 'UB-OBS-LEDGER-SCHEMA-ABSENT',
  ledger_write_failing: 'UB-OBS-LEDGER-WRITE-FAILING',
  no_observations: 'UB-OBS-NO-OBSERVATIONS',
  to_node_unobserved: 'UB-OBS-TO-NODE-UNOBSERVED',
  performance_observer_unsupported: 'UB-OBS-PERFORMANCE-OBSERVER-UNSUPPORTED',
  no_event_before_timeout: 'UB-OBS-NO-EVENT-BEFORE-TIMEOUT',
  no_results: 'UB-OBS-NO-RESULTS',
  no_expectation: 'UB-OBS-NO-EXPECTATION',
  not_attempted_destructive: 'UB-OBS-NOT-ATTEMPTED-DESTRUCTIVE',
  not_attempted_write: 'UB-OBS-NOT-ATTEMPTED-WRITE',
  not_attempted_by_policy: 'UB-OBS-NOT-ATTEMPTED-BY-POLICY',
  not_reported: 'UB-OBS-NOT-REPORTED',
  hit_test_unmeasurable: 'UB-OBS-HIT-TEST-UNMEASURABLE',
};
