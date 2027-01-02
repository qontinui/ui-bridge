/**
 * Relay Handlers — Creates UIBridgeServerHandlers backed by CommandRelay
 *
 * Each handler queues a command to the browser via the relay and returns
 * the result. Server-only handlers (heartbeat, capabilities, render log,
 * metrics) execute directly without relay.
 *
 * This replaces the need for apps to write ~2700 lines of custom handler
 * code. Instead, ~30 lines of setup produces a fully functional handler set.
 */

import type { CommandRelay, QueueCommandOptions } from './command-relay';
import { diagnosticCatalog, mapInternalErrorCode, type UiBridgeErrorCode } from '../diagnostics';
import { diagnosticCodeResponse } from './diagnostic-code';
import { EMPTY_WAIT_PREDICATE_MESSAGE, predicateNamesAField } from '../core/wait-predicate';
import { componentActionInvocation } from './component-action-invocation';
import { scopedCallerRefusal } from './scoped-refusal';
import { buildComponentNotFoundError } from './handlers';
import { describeInnerFailure } from './inner-failure';
import {
  EVICTED_NO_ANSWER_CAUSE,
  MALFORMED_SNAPSHOT_CAUSE,
  NoLiveAnswer,
  answerFromSnapshotCache,
  cacheFallbackMeta,
  isNoLiveAnswer,
  isTabReportedFailure,
  liveRead,
  noLiveAnswerCause,
  notDeliveredCause,
  snapshotCacheAnswer,
  type LiveRead,
  type RefreshOutcome,
  type SnapshotCacheMeta,
  type SnapshotCacheScope,
} from './live-answer';
import { fitMediaOverrideBudget } from '../control/media-override-budget';
import { elementActionParams } from '../control/element-action-params';
import { typeTextRequiredMessage } from '../control/type-text-message';
import {
  componentCaptureRefusalEnvelope,
  parseComponentCaptureRefusal,
  wantsCaptureProps,
} from '../control/component-capture';
import type {
  UIBridgeServerHandlers,
  APIResponse,
  CapabilitiesResponse,
  DOMChangeEvent,
  ElementStateQuery,
  HandlerContext,
  StateSummary,
  ComponentCaptureResponse,
  ComponentCaptureQuery,
} from './types';
import type { InstrumentUnavailableCode } from '../core/instrument-unavailable';
import { RENDER_LOG_QUERY_TYPES, typedQuery } from '../core/query-values';
import type { RenderLogEntry } from '../render-log';
import { selectRenderLogEntries } from '../render-log/select-entries';
import type {
  ControlSnapshot,
  FallbackScreenshot,
  FindResponse,
  EffectRecordEntry,
} from '../control';
import { matchesElementSelector, type MatchableElement } from './selector-match';
import {
  diagnosePageHealth,
  pageHealthInputFromSnapshot,
  pageHealthUnknown,
  type PageWordsNotTold,
} from './page-health';
import { isPageWords, type PageWords } from './page-words';
import { buildVisibilityReport, countLaidOutUnmeasured } from './visibility-report';
import type { SemanticSnapshot } from '../ai';
import { invalidStatesMessage } from '../ai/interaction-states';
import {
  isAssertionRequestError,
  normalizeAssertion,
  normalizeAssertionBatch,
} from '../ai/nl-assertion-parser';
import { assertSemanticSearchCriteria, isSemanticSearchRequestError } from '../ai/semantic-search';
import type { Recency as RecencyType } from '../core/recency';
import { Recency, isSatisfiedBy, parseRecency } from '../core/recency';
import { findElements } from '../core/find';
import { isVisibilityUnmeasured } from '../core/element-state';
import { computeSnapshotSignature } from '../core/snapshot-signature';
import {
  isProjectionRequestError,
  parseProjectionRequest,
  type ElementProjectionRequest,
} from '../core/element-projection';
import type { ElementQuery } from '../core/find';
import {
  applyCanonicalFindFilter,
  isFindRefusalError,
  type CanonicalFindContext,
  type CanonicalFindCriteria,
  type FindFilterableElement,
  type FindUnevaluated,
} from '../core/find-filter';
import {
  parseVisionAssertRequest,
  VisionAssertRequestError,
  type ParsedVisionAssertRequest,
} from '../vision/assertion-request';
import { RESERVED_CALLER_KEY } from './reserved-caller';
import {
  checkNavigationTarget,
  checkNavigationUrl,
  navigationPathForm,
  RELAY_NAVIGATION_BASE,
} from '../core/navigation-url';

// ============================================================================
// Helpers
// ============================================================================

/**
 * The keys `extractTabRouting` reads off the top of a relay payload: the tab
 * to dispatch to (both spellings) and the caller whose tabs it may reach.
 */
const RELAY_ROUTING_KEYS = ['tabId', 'targetTabId', RESERVED_CALLER_KEY] as const;

/**
 * The string-valued routing keys of a caller's request, and nothing else of
 * it. A route that relays a PARSED body instead of the caller's raw one spreads
 * these into it, so tab routing and per-user scoping still apply while no key
 * the route did not validate reaches the tab.
 */
function relayRoutingKeys(request: unknown): Partial<Record<string, string>> {
  const keys: Partial<Record<string, string>> = {};
  if (request === null || typeof request !== 'object' || Array.isArray(request)) return keys;
  for (const key of RELAY_ROUTING_KEYS) {
    const value = (request as Record<string, unknown>)[key];
    if (typeof value === 'string') keys[key] = value;
  }
  return keys;
}

/** Does `url` parse on its own, with no base to resolve it against? */
function isAbsoluteUrl(url: string): boolean {
  try {
    new URL(url);
    return true;
  } catch {
    return false;
  }
}

function success<T>(
  data: T,
  _meta?: {
    stale?: boolean;
    staleSinceMs?: number;
    cacheAgeMs?: number;
    fallback?: boolean;
    reason?: string;
    answeredBy?: string;
  }
): APIResponse<T> {
  const response: APIResponse<T> = { success: true, data, timestamp: Date.now() };
  if (_meta) response._meta = _meta;
  return response;
}

/**
 * `_meta.answeredBy` for a snapshot answer: the tab whose answer the data is,
 * when the relay named one. Absent when it did not — the reader holds the
 * answering tab as UNKNOWN, never as the tab it asked for.
 */
function answeredByMeta(tabId: string | null): { answeredBy?: string } {
  return tabId === null ? {} : { answeredBy: tabId };
}

/**
 * `response` with `_meta.answeredBy` naming `tabId`, the tab whose answer it
 * is — a success or the tab's own failure. Unchanged when `tabId` is `null`:
 * the relay named no tab, and the reader holds the answering tab as UNKNOWN.
 */
function withAnsweredBy<T>(response: APIResponse<T>, tabId: string | null): APIResponse<T> {
  if (tabId === null) return response;
  return { ...response, _meta: { ...response._meta, answeredBy: tabId } };
}

function error(message: string, code?: string, suggestions?: string[]): APIResponse<never> {
  return {
    success: false,
    error: message,
    code: mapInternalErrorCode(code, message),
    timestamp: Date.now(),
    ...(suggestions ? { suggestions } : {}),
  };
}

/**
 * Read a browser-reported FAILURE off a resolved relay result.
 *
 * THE DEFECT this closes: `relayCommand` used to wrap every resolved result in
 * `success(result)`. The browser-side dispatcher
 * (`react/commandHandlers.ts`) reports a failed command by RESOLVING with
 * `{ success: false, error, failureDetails }` — it does not throw — so a
 * genuine failure reached the caller as
 * `{ success: true, data: { success: false, … } }`: HTTP 200, outer success,
 * failure buried one level down. Every consumer that checks the envelope (and
 * that is all of them — it is the documented contract) was told the command
 * worked. The runner's `handle_element_action` reads exactly that top-level
 * `success` field, so a no-op write was recorded as a successful one.
 *
 * This is deliberately NOT per-action. The seam is shared by every relayed
 * command, so a hole here is a hole for all of them; a `sendKeys`-shaped patch
 * would leave the same lie in place for the other eighteen element verbs, for
 * `controlBatch`, `executeComponentAction`, the workflow commands, and
 * everything else routed through this function.
 *
 * Returns `undefined` for anything that is not an object carrying a literal
 * `success: false`, which is the overwhelming majority of relay results
 * (snapshots, element lists, find responses — none of them have a `success`
 * field at all), so their envelopes are untouched.
 *
 * The in-process `executeElementAction` failure arm (`handlers.ts`) answers the
 * same `{success:false, error, code, data}` for an inner failure.
 */
function readRelayInnerFailure(result: unknown): { message: string; code: string } | undefined {
  if (result === null || typeof result !== 'object' || Array.isArray(result)) return undefined;
  if ((result as Record<string, unknown>).success !== false) return undefined;
  // The message / code derivation (a handler's own `code` verbatim, else the
  // SDK `errorCode` mapped onto `UB-*`) is shared with the direct transport.
  const described = describeInnerFailure(
    result,
    `The browser reported the command failed but supplied no error message.`
  );
  // A result that leads its message with an instrument code but carries no
  // code of its own (no hoisted `code`, no `errorCode` at any depth) still
  // answers the canonical code (see below). A code the result does carry wins:
  // `describeInnerFailure` keeps a handler's own code verbatim on purpose.
  return !described.codeFromResult && instrumentUnavailableCode(described.message)
    ? { message: described.message, code: INSTRUMENT_UNAVAILABLE_CANONICAL }
    : { message: described.message, code: described.code };
}

/**
 * The codes a tab answers when the instrument a read needs is not running in
 * the page (`core/instrument-unavailable.ts` `createInstrumentUnavailable`): the read
 * is UNKNOWN, which is neither "no errors" nor "idle" nor "no entries", and never a transport
 * fault to paper over with a cache.
 */
const INSTRUMENT_UNAVAILABLE_CODES: readonly InstrumentUnavailableCode[] = [
  'CAPTURE_UNAVAILABLE',
  'IDLE_DETECTOR_UNAVAILABLE',
  'RENDER_LOG_UNAVAILABLE',
  'METRICS_UNAVAILABLE',
];

/**
 * The canonical `APIResponse.code` every instrument code answers
 * (`INTERNAL_CODE_TO_CANONICAL` in `../diagnostics`): the instrument the read
 * needs never ran, so the observation is unknown. Which instrument is kept
 * verbatim in `data.failureDetails.errorCode`, where every SDK failure carries
 * its raw code.
 */
const INSTRUMENT_UNAVAILABLE_CANONICAL: UiBridgeErrorCode = 'UB-OBS-PRODUCER-NOT-RUN';

/**
 * The instrument-unavailable code a failure message LEADS with, if any. A
 * relayed failed result reaches `rejectCommand` as its message alone, so the
 * tab puts the code first (`CAPTURE_UNAVAILABLE: …`); a code merely mentioned
 * mid-message does not count.
 */
function instrumentUnavailableCode(message: string): string | undefined {
  return INSTRUMENT_UNAVAILABLE_CODES.find((code) => message.startsWith(`${code}:`));
}

/**
 * The failure envelope for a tab's instrument-unavailable failure that reached
 * the relay as its message alone: the canonical code, and the raw instrument
 * code (read from the message's prefix) under `data.failureDetails.errorCode`.
 */
function relayInstrumentUnavailable<T>(message: string, instrumentCode: string): APIResponse<T> {
  return {
    success: false,
    error: message,
    code: INSTRUMENT_UNAVAILABLE_CANONICAL,
    data: { failureDetails: { errorCode: instrumentCode, message } },
    timestamp: Date.now(),
  } as APIResponse<T>;
}

/**
 * The outer failure envelope for a browser-reported inner failure: the verdict
 * changes, and the browser's payload is preserved verbatim under `data`, so
 * nothing that reads `failureDetails`, `elementState` or a handler's own
 * fields loses information. One shape for every relay path that reads a live
 * answer (`relayCommand`, `getElement`'s unpinned read).
 */
function relayInnerFailureResponse<T>(
  innerFailure: { message: string; code: string },
  result: unknown
): APIResponse<T> {
  return {
    success: false,
    error: innerFailure.message,
    code: innerFailure.code as APIResponse['code'],
    data: result,
    timestamp: Date.now(),
  } as APIResponse<T>;
}

/**
 * Did a relayed command fail because its `CommandRelay` was destroyed while
 * the command was in flight (`RelayDestroyedError`)? Read by name and code,
 * like `TabRoutingError`, so an error from a second copy of the module (a
 * duplicated bundle) still matches.
 */
function isRelayDestroyed(e: unknown): boolean {
  const named = e as { name?: unknown; code?: unknown } | null;
  return named?.name === 'RelayDestroyedError' && named.code === 'RELAY_DESTROYED';
}

/**
 * The envelope for a command its relay was destroyed under: the literal
 * `RELAY_DESTROYED` code (contract surface, like `TAB_NOT_FOUND`) and 503,
 * because the server is shutting down or reloading, not the page failing.
 */
function relayDestroyedResponse<T>(message: string): APIResponse<T> {
  return {
    success: false,
    error: message,
    code: 'RELAY_DESTROYED' as APIResponse['code'],
    timestamp: Date.now(),
    httpStatus: 503,
    suggestions: ['The server is shutting down or reloading — retry once it is back'],
  } as APIResponse<T>;
}

/**
 * The relayed capture command's payload: the id, the normalised `props`
 * opt-in, and the query's tab routing (which `relayCommand` lifts out).
 */
function capturePayload(id: string, query: ComponentCaptureQuery | undefined) {
  return {
    id,
    props: wantsCaptureProps(query?.props),
    ...(query?.tabId !== undefined ? { tabId: query.tabId } : {}),
    ...(query?.targetTabId !== undefined ? { targetTabId: query.targetTabId } : {}),
  };
}

/**
 * A relayed component capture's answer, with its typed refusal restored.
 *
 * The in-page relay client posts the dispatcher's `success: false`, which
 * `nextjs.ts` settles through `rejectCommand(…, result)`; `relayCommand` then
 * answers the tab's payload as an inner failure. A tab, adapter or peer
 * instance that predates the posted `result` sends the MESSAGE only, so
 * `reason`, `code` and status can still be gone by the time `relayCommand`
 * answers. The dispatcher therefore encodes the reason in the message
 * (`componentCaptureRefusalMessage`); this recognises it, wherever it landed
 * (`error`, or `data.error`), and answers the same envelope as the direct
 * handler. Every other answer passes through.
 */
function captureRelayAnswer(response: APIResponse<unknown>): ComponentCaptureResponse {
  if (response.success) return response as ComponentCaptureResponse;
  const refusal =
    parseComponentCaptureRefusal(response.error) ??
    parseComponentCaptureRefusal((response.data as { error?: unknown } | undefined)?.error);
  if (!refusal) return response as ComponentCaptureResponse;
  return componentCaptureRefusalEnvelope(refusal.reason, refusal.message);
}

/** The projection options a request named, quoted for a refusal's message. */
function projectionOptionsOf(projection: ElementProjectionRequest): string {
  return [
    ...(projection.properties ? ['`properties`'] : []),
    ...(projection.attributes ? ['`attributes`'] : []),
  ].join(' / ');
}

/** Does `answer` (a state, or one find row) carry a `projection` object? */
function carriesProjection(answer: unknown): boolean {
  if (answer === null || typeof answer !== 'object') return false;
  const projection = (answer as { projection?: unknown }).projection;
  return typeof projection === 'object' && projection !== null && !Array.isArray(projection);
}

/** Does any row a find answered lack the projection the request asked for? */
function anyRowLacksProjection(answer: unknown): boolean {
  const rows =
    answer !== null && typeof answer === 'object'
      ? (answer as { elements?: unknown }).elements
      : undefined;
  return Array.isArray(rows) && rows.some((row) => !carriesProjection(row));
}

/**
 * The refusal for a LIVE answer that lacks the projection its request asked
 * for. The relay validated the request and the tab answered it, but without a
 * `projection`: the page runs a UI Bridge SDK that predates the request-scoped
 * projection (`core/element-projection.ts`), so its dispatcher ignored
 * `properties` / `attributes`. Passing that answer on as a success would hand
 * the caller a state, or rows, that silently lack every value asked for — the
 * answer the cache arm is refused for too. Typed, as that one is.
 */
function projectionMissingFromLiveAnswer(
  what: string,
  projection: ElementProjectionRequest
): APIResponse<never> {
  return error(
    `${what}: the tab answered without the requested ${projectionOptionsOf(projection)}: ` +
      'its UI Bridge SDK predates the request-scoped projection and ignores them. Load an SDK ' +
      'build that serves the projection in the page, or ask without those options.',
    'UB-OBS-CAPABILITY-UNAVAILABLE-IN-BUILD'
  );
}

/** Maximum allowed response size for fallback screenshots (10 MB) */
const MAX_SCREENSHOT_RESPONSE_BYTES = 10 * 1024 * 1024;

/**
 * What a root-width command's page-side deadline leaves of the relay's command
 * timeout: the command's trip to the page and the answer's trip back.
 */
const ROOT_WIDTH_RELAY_MARGIN_MS = 1_000;

/** What an idle wait leaves of the relay's command timeout for its answer to travel, at most a quarter of it. */
const IDLE_WAIT_RELAY_MARGIN_MS = 1_000;

/**
 * Fetch a fallback screenshot from an external screenshot service.
 * Returns null if the service is unavailable or the request fails.
 *
 * Only http: and https: URLs are allowed to prevent SSRF via exotic protocols.
 */
async function fetchFallbackScreenshot(
  url: string,
  reason: FallbackScreenshot['reason']
): Promise<FallbackScreenshot | null> {
  try {
    // Validate URL scheme — only allow http and https to prevent SSRF
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const response = await fetch(url, { signal: controller.signal });
    clearTimeout(timeout);

    if (!response.ok) return null;

    // Guard against oversized responses
    const contentLength = response.headers.get('content-length');
    if (contentLength && parseInt(contentLength, 10) > MAX_SCREENSHOT_RESPONSE_BYTES) {
      return null;
    }

    const text = await response.text();
    if (text.length > MAX_SCREENSHOT_RESPONSE_BYTES) {
      return null;
    }

    const body = JSON.parse(text);
    if (body?.success && body?.data?.screenshot) {
      return {
        base64: body.data.screenshot,
        width: body.data.width ?? 0,
        height: body.data.height ?? 0,
        reason,
      };
    }
    return null;
  } catch {
    // Screenshot service unavailable — not an error, just no fallback
    return null;
  }
}

// ============================================================================
// Factory
// ============================================================================

export interface RelayHandlersOptions {
  /** SDK version string for capabilities endpoint (default: '0.1.0') */
  version?: string;
  /**
   * URL of an external screenshot endpoint to call when the relay cannot
   * reach the browser (timeout, no listeners, empty response).
   *
   * Expected response shape: `{ success: true, data: { screenshot: "<base64>", width: N, height: N } }`
   *
   * Example: `'http://localhost:9876/ui-bridge/vision/capture'`
   * (Phase 2 of the UI Bridge Vision Pipeline replaced the legacy
   * `/ui-bridge/sdk/screenshot` and `/ui-bridge/control/*screenshot*` routes
   * with `/ui-bridge/vision/{capture,annotate,diff,raw,cache,health}`.)
   */
  screenshotFallbackUrl?: string;
  /** Cache TTL in milliseconds for snapshot staleness checks (default: 5000) */
  cacheTtlMs?: number;
  /**
   * Pre-loaded specs to serve from the server without relying on the browser
   * relay or React lifecycle. Pass the result of your app's `getAllSpecs()`
   * function here. The relay will still try the browser for live specs, but
   * falls back to these when the browser is disconnected or unresponsive.
   *
   * @example
   * ```ts
   * import { getAllSpecs } from '../spec-registry';
   * const handlers = createRelayHandlers(relay, {
   *   specs: getAllSpecs(),
   * });
   * ```
   */
  specs?: Array<{ specId: string; config: unknown }>;
}

const MALFORMED_SNAPSHOT_MESSAGE =
  'The tab answered a malformed control snapshot (elements, components or workflows is not an array, or timestamp is not a number)';

/**
 * Is a relayed `getControlSnapshot` answer shaped like a snapshot the shared
 * cache can hold?
 *
 * Every cache reader below indexes `elements` / `components` / `workflows`
 * directly, so a tab that answers without one of them (an older or broken
 * SDK, an error object) used to be CACHED and then make every later call
 * throw a `TypeError`. The answer is validated once, at the two cache-write
 * sites, rather than guarded at each of the dozen reads: a malformed answer
 * is never cached and is handled exactly like a relay failure (the previous
 * good snapshot is kept and marked stale). Defaulting the missing arrays to
 * `[]` is deliberately NOT done — that would render "could not see" as
 * "nothing is there".
 */
function isControlSnapshot(value: unknown): value is ControlSnapshot {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.timestamp === 'number' &&
    Number.isFinite(v.timestamp) &&
    Array.isArray(v.elements) &&
    Array.isArray(v.components) &&
    Array.isArray(v.workflows)
  );
}

/** Say WHY a relayed snapshot was refused, so "tab is broken" is not read as "tab is slow". */
function warnMalformedSnapshot(value: unknown): void {
  const shape =
    typeof value === 'object' && value !== null
      ? `keys=[${Object.keys(value).join(', ')}]`
      : `type=${value === null ? 'null' : typeof value}`;
  console.warn(`[ui-bridge relay] refused a malformed control snapshot (${shape})`);
}

/**
 * Create a full UIBridgeServerHandlers implementation backed by a CommandRelay.
 *
 * Every action/query wraps `relay.queueCommand()`. Server-only handlers
 * (heartbeat, capabilities, render log management) execute directly.
 *
 * @example
 * ```ts
 * import { CommandRelay, createRelayHandlers } from '@qontinui/ui-bridge/server';
 *
 * const relay = new CommandRelay();
 * const handlers = createRelayHandlers(relay);
 * ```
 */
export function createRelayHandlers(
  relay: CommandRelay,
  options?: RelayHandlersOptions
): UIBridgeServerHandlers {
  const version = options?.version ?? '0.1.0';
  const screenshotFallbackUrl = options?.screenshotFallbackUrl;
  const injectedSpecs = options?.specs ?? [];

  /**
   * The relay's command timeout for a page-side wait to fit under. A relay
   * double without the getter (a test stub) is held to the SSE default, the
   * smaller one.
   */
  const relayCommandBudgetMs = (): number => {
    const budget = (relay as Partial<Pick<CommandRelay, 'commandBudgetMs'>>).commandBudgetMs;
    return typeof budget === 'number' && budget > 0 ? budget : 8_000;
  };

  /**
   * A root-width request with its `budgetMs` fitted under the relay's command
   * timeout, leaving `ROOT_WIDTH_RELAY_MARGIN_MS` for the round trip. A
   * caller's smaller budget is kept; a malformed one is passed through for the
   * page to refuse.
   */
  const fitRootWidthBudget = (request: unknown): unknown => {
    if (request !== undefined && request !== null && typeof request !== 'object') return request;
    if (Array.isArray(request)) return request;
    const body = (request ?? {}) as Record<string, unknown>;
    const cap = Math.max(1, relayCommandBudgetMs() - ROOT_WIDTH_RELAY_MARGIN_MS);
    const asked = body.budgetMs;
    if (asked === undefined || asked === null) return { ...body, budgetMs: cap };
    if (typeof asked === 'number' && Number.isFinite(asked) && asked > 0) {
      return { ...body, budgetMs: Math.min(asked, cap) };
    }
    return body;
  };

  /**
   * An idle wait with its `timeout` fitted under the relay's command timeout, so
   * the page's own answer arrives (the signals, and the requests it waited for)
   * instead of a bare relay timeout. An absent one is filled and a longer one
   * lowered: the page's text names the time it waited. Anything else is passed
   * through for the page to read.
   */
  const fitIdleWait = (request: unknown): Record<string, unknown> => {
    const body = (request ?? {}) as Record<string, unknown>;
    const budget = relayCommandBudgetMs();
    const cap = Math.max(1, budget - Math.min(IDLE_WAIT_RELAY_MARGIN_MS, budget / 4));
    const asked = body.timeout ?? cap;
    return typeof asked === 'number' ? { ...body, timeout: Math.min(asked, cap) } : body;
  };

  // Server-side render log, fed by `__addRenderLogEntry`. Its entries name no
  // tab or user, so only the unscoped caller reads it (per-user tab scoping,
  // §4.2).
  let renderLogEntries: RenderLogEntry[] = [];
  const MAX_ENTRIES = 50;

  /**
   * What the relay handlers cache from a caller's tabs. Per-user tab scoping
   * (§4.2): a scoped caller (one the adapter names from `X-Caller-User-Id`)
   * has a cache of its own, filled only by commands dispatched with its
   * `ownerCheck`, so a cached read answers only from tabs that caller owns.
   * The unscoped caller (no identity: the admin or single-user mode) keeps the
   * one shared cache. Nothing a scoped call reads or writes is shared.
   */
  interface CallerCache {
    controlSnapshot: ControlSnapshot;
    /**
     * The tab whose answer `controlSnapshot` is, or `null` while that is
     * unknown (the empty seed, or a relay that named no tab). Set at every
     * write of `controlSnapshot`, and reported as `_meta.answeredBy` when the
     * cache answers a snapshot read.
     */
    controlSnapshotAnsweredBy: string | null;
    /**
     * The last semantic snapshot a tab answered, and when it was read.
     * Served, marked as the cache's with its age, only when a later read got
     * no live answer.
     */
    semanticSnapshot: {
      data: SemanticSnapshot;
      readAt: number;
      /** The tab that answered it, or `null` when the relay named none. */
      answeredBy: string | null;
    } | null;
    /**
     * The last ungrouped console-errors DATA a tab answered, and when it was
     * read. Served, marked as the cache's (`cacheFallbackMeta`) with its age,
     * only when a later read got no live answer.
     */
    consoleErrors: { data: unknown; readAt: number } | null;
    /**
     * Has a tab ever filled `controlSnapshot`? Until one has, it is the empty
     * seed, and a read with no live answer has nothing to answer from (D5).
     * Set at every write of `controlSnapshot`.
     */
    filled: boolean;
    /** When this cache was first known stale, or `null` while it is fresh. */
    staleSince: number | null;
    /**
     * Why the most recent refresh of this cache failed, or `null` after a good
     * one. See the note on refresh failures below.
     */
    lastRefreshFailure: 'relay_failed' | 'live_failure' | 'malformed_response' | null;
    /**
     * The refresh in flight, shared by concurrent reads of this cache: each
     * of them sees the one outcome it reports.
     */
    inflightRefresh: Promise<RefreshOutcome> | null;
  }

  /** A caller and the cache its reads may use. */
  interface CallerScope {
    /** The scoped caller, or undefined for the unscoped (admin) caller. */
    userId: string | undefined;
    /**
     * The tab the read is pinned to, or undefined. A pinned scope's cache is
     * its own and lives for one request: the caller's cache is last-writer-
     * wins across ALL the caller's tabs, so a pinned read can never be served
     * from it, and a pinned read never writes into it.
     */
    tabId: string | undefined;
    cache: CallerCache;
    /** A pinned scope's last refresh rejection, answered by `pinnedRefreshRefusal`. */
    refreshError?: unknown;
  }

  function emptyCallerCache(): CallerCache {
    return {
      controlSnapshot: {
        timestamp: Date.now(),
        elements: [],
        components: [],
        workflows: [],
        activeRuns: [],
      },
      controlSnapshotAnsweredBy: null,
      semanticSnapshot: null,
      consoleErrors: null,
      filled: false,
      staleSince: null,
      lastRefreshFailure: null,
      inflightRefresh: null,
    };
  }

  const unscopedCache = emptyCallerCache();
  const scopedCaches = new Map<string, CallerCache>();
  /** How many scoped callers keep a cache; past it, the least recently used is dropped. */
  const MAX_SCOPED_CACHES = 256;

  /**
   * The scope for `userId`: its own cache when scoped, the shared one
   * otherwise. Pinned to `tabId`, a fresh, empty cache that only that tab
   * fills (see `CallerScope.tabId`), so the first read refreshes from the tab.
   */
  function scopeOf(userId: string | undefined, tabId?: string): CallerScope {
    if (tabId !== undefined) return { userId, tabId, cache: emptyCallerCache() };
    if (!userId) return { userId: undefined, tabId: undefined, cache: unscopedCache };
    const cache = scopedCaches.get(userId) ?? emptyCallerCache();
    // Re-insert so iteration order is least recently used first.
    scopedCaches.delete(userId);
    scopedCaches.set(userId, cache);
    if (scopedCaches.size > MAX_SCOPED_CACHES) {
      const oldest = scopedCaches.keys().next().value;
      if (oldest !== undefined) scopedCaches.delete(oldest);
    }
    return { userId, tabId: undefined, cache };
  }

  /** The `ownerCheck` a relay dispatch carries on behalf of `userId`, if any. */
  function ownedBy(userId: string | undefined): { ownerCheck: { userId: string } } | undefined {
    return userId ? { ownerCheck: { userId } } : undefined;
  }

  /**
   * The relay options for a dispatch on behalf of `userId`, pinned to `tabId`
   * when there is one: a pinned dispatch reaches that tab or fails with a
   * routing error, never another tab.
   */
  function routedTo(
    userId: string | undefined,
    tabId: string | undefined
  ): { targetTabId?: string; ownerCheck?: { userId: string } } | undefined {
    if (tabId === undefined) return ownedBy(userId);
    return { targetTabId: tabId, ...ownedBy(userId) };
  }

  /**
   * What the page of the cached snapshot says about itself. Asked of the tab
   * that gave the snapshot and of no other: a tab with an older SDK refuses the
   * command, and another tab's texts are another page's.
   */
  async function relayedPageWords(scope: CallerScope): Promise<PageWords | PageWordsNotTold> {
    const tab = scope.cache.controlSnapshotAnsweredBy;
    if (tab === null) return { notTold: 'the relay does not know which tab to ask' };
    try {
      const words = await relay.queueCommand<unknown>(
        'readPageWords',
        {},
        routedTo(scope.userId, tab)
      );
      if (isPageWords(words)) return words;
      return { notTold: 'the tab answered something else; its SDK may be older' };
    } catch (err) {
      return {
        notTold: `the tab did not answer; its SDK may be older (${err instanceof Error ? err.message : String(err)})`,
      };
    }
  }

  /**
   * The tab a request is pinned to: the payload's own `tabId`/`targetTabId`
   * first, then the pin the adapter read from `?tabId=` or the
   * `X-UI-Bridge-Tab-Id` header (`HandlerContext.targetTabId`), which is the
   * only channel that reaches a handler taking no body or query.
   */
  function pinOf(payloadTabId: string | undefined, context?: HandlerContext): string | undefined {
    // An empty pin is no pin, in either place: the relay routes `''` as unpinned.
    return payloadTabId || context?.targetTabId || undefined;
  }

  /**
   * A pinned scope whose refresh failed answers that failure — the tab's
   * routing or timeout error, or the malformed-snapshot refusal — never its
   * empty per-request cache as a success. `undefined` when the scope is not
   * pinned or its refresh succeeded.
   */
  function pinnedRefreshRefusal(scope: CallerScope): APIResponse<never> | undefined {
    if (scope.tabId === undefined) return undefined;
    if (scope.cache.lastRefreshFailure === 'malformed_response') {
      return error(MALFORMED_SNAPSHOT_MESSAGE);
    }
    if (
      scope.cache.lastRefreshFailure === 'relay_failed' ||
      scope.cache.lastRefreshFailure === 'live_failure'
    ) {
      return relayErrorResponse<never>(scope.refreshError, ownedBy(scope.userId)?.ownerCheck);
    }
    return undefined;
  }

  /** The scope of a request: its caller, and the tab it is pinned to. */
  function requestScope(payload: unknown, context?: HandlerContext): CallerScope {
    const { targetTabId, callerUserId } = extractTabRouting(payload ?? {});
    return scopeOf(scopedCaller(callerUserId, context), pinOf(targetTabId, context));
  }

  /**
   * Extract `targetTabId` from a relay-command payload — Item #4 routing.
   *
   * Callers (the Next.js / Express adapter, in particular) thread `tabId`
   * into the request body so every handler downstream sees it without
   * per-handler plumbing. We strip it here so the browser-side dispatcher
   * doesn't receive a stray `tabId`/`targetTabId` field it doesn't expect.
   *
   * Both spellings are accepted: external `?tabId` query / `tabId` body
   * field uses the public name; the internal relay option is `targetTabId`.
   *
   * Two locations are checked:
   *   1. The top-level payload object (e.g. `relayCommand('find', payload)`)
   *   2. The nested `payload.request` object (the common pattern for
   *      action-style handlers: `relayCommand('executeElementAction',
   *      { id, request })` — `request` is the body the adapter threaded
   *      `tabId` into).
   *
   * Top-level wins over nested when both exist.
   */
  function extractTabRouting(payload: unknown): {
    targetTabId: string | undefined;
    callerUserId: string | undefined;
    cleaned: unknown;
  } {
    if (payload === null || payload === undefined || typeof payload !== 'object') {
      return { targetTabId: undefined, callerUserId: undefined, cleaned: payload };
    }
    const obj = payload as Record<string, unknown>;
    const topTarget = typeof obj.targetTabId === 'string' ? (obj.targetTabId as string) : undefined;
    const topPublic = typeof obj.tabId === 'string' ? (obj.tabId as string) : undefined;
    const topCallerUserId =
      typeof obj.__callerUserId === 'string' ? (obj.__callerUserId as string) : undefined;

    // Inspect the nested `request` wrapper used by action-style handlers.
    let nestedTabId: string | undefined;
    let nestedCaller: string | undefined;
    let cleanedRequest: unknown = obj.request;
    let requestRewritten = false;
    if (obj.request !== null && typeof obj.request === 'object' && !Array.isArray(obj.request)) {
      const req = obj.request as Record<string, unknown>;
      const nestedTarget =
        typeof req.targetTabId === 'string' ? (req.targetTabId as string) : undefined;
      const nestedPublic = typeof req.tabId === 'string' ? (req.tabId as string) : undefined;
      nestedTabId = nestedTarget ?? nestedPublic;
      nestedCaller =
        typeof req.__callerUserId === 'string' ? (req.__callerUserId as string) : undefined;
      if (nestedTabId !== undefined || nestedCaller !== undefined) {
        const { targetTabId: _omitT, tabId: _omitP, __callerUserId: _omitC, ...restReq } = req;
        cleanedRequest = restReq;
        requestRewritten = true;
      }
    }

    const targetTabId = topTarget ?? topPublic ?? nestedTabId;
    const callerUserId = topCallerUserId ?? nestedCaller;
    if (targetTabId === undefined && callerUserId === undefined) {
      return { targetTabId: undefined, callerUserId: undefined, cleaned: payload };
    }

    const {
      targetTabId: _omitTarget,
      tabId: _omitPublic,
      __callerUserId: _omitCaller,
      ...rest
    } = obj;
    if (requestRewritten) {
      (rest as Record<string, unknown>).request = cleanedRequest;
    }
    return { targetTabId, callerUserId, cleaned: rest };
  }

  // The user whose tabs a command may reach (§4.2). The verified context
  // outranks a payload-supplied `__callerUserId`: over HTTP the payload is
  // request data (a GET query, a body), so a payload identity counts only
  // when no context names a caller, as for an in-process caller that routes
  // by payload alone. The HTTP adapters also strip a request-supplied
  // `__callerUserId` (see `reserved-caller.ts`); this ranking holds even
  // where a transport does not.
  function scopedCaller(
    payloadCallerUserId: string | undefined,
    context?: HandlerContext
  ): string | undefined {
    return context?.callerUserId ?? payloadCallerUserId;
  }

  // Helper: relay a command, return success/error. Honors `targetTabId`
  // sourced from either the explicit `opts` argument (used by a couple of
  // handlers that destructure it manually) or the payload itself (the
  // catch-all Item #4 path — nextjs/express adapters stuff `tabId` into the
  // body so every handler picks it up uniformly). Per-user tab scoping
  // (§4.2) lifts the consumer-provided `__callerUserId` into `ownerCheck`
  // so the relay enforces the dispatch boundary regardless of which
  // handler the request lands on. `OwnerMismatchError` is re-stamped as
  // `TAB_NOT_FOUND` at the envelope so the response shape mirrors a
  // genuine missing-tab case (no enumeration leak).
  //
  // Per-user tab scoping (§4.2) closing-the-hole pass: the `opts.context`
  // is the explicit channel for handlers whose signature has no request
  // bag (zero-arg `captureSnapshot()`, id-only `getElementState(id)`,
  // etc.). The adapter passes `{callerUserId}` as the final positional arg
  // and the handler forwards it here via `opts.context` so the ownership
  // check fires even when there's no payload to splice `__callerUserId`
  // into. Precedence (highest first): explicit `opts.ownerCheck` →
  // `opts.context.callerUserId` → payload-supplied `__callerUserId`
  // (`scopedCaller`).
  type RelayDispatchOpts = {
    targetTabId?: string;
    ownerCheck?: { userId: string };
    context?: HandlerContext;
    /** Told the tab whose answer settled the command (`QueueCommandOptions.onAnsweredBy`). */
    onAnsweredBy?: (tabId: string) => void;
  };

  /**
   * Resolve a relayed command's routing: the payload with its routing fields
   * stripped, the relay options (pin and owner scope), and the owner scope the
   * failure envelope is built under. One resolution for `relayCommand` and
   * `liveRelayRead`, so a read and a write route alike.
   */
  function relayDispatch(
    payload: unknown,
    opts: RelayDispatchOpts | undefined
  ): {
    cleaned: unknown;
    relayOpts: QueueCommandOptions | undefined;
    ownerCheck: { userId: string } | undefined;
  } {
    const { targetTabId: payloadTabId, callerUserId, cleaned } = extractTabRouting(payload);
    const effectiveTabId = opts?.targetTabId || pinOf(payloadTabId, opts?.context);
    const scopedUserId = scopedCaller(callerUserId, opts?.context);
    const ownerCheck = opts?.ownerCheck ?? (scopedUserId ? { userId: scopedUserId } : undefined);
    const relayOpts =
      effectiveTabId || ownerCheck || opts?.onAnsweredBy
        ? {
            ...(effectiveTabId ? { targetTabId: effectiveTabId } : {}),
            ...(ownerCheck ? { ownerCheck } : {}),
            ...(opts?.onAnsweredBy ? { onAnsweredBy: opts.onAnsweredBy } : {}),
          }
        : undefined;
    return { cleaned, relayOpts, ownerCheck };
  }

  async function relayCommand<T>(
    action: string,
    payload: unknown = {},
    opts?: RelayDispatchOpts
  ): Promise<APIResponse<T>> {
    const { cleaned, relayOpts, ownerCheck } = relayDispatch(payload, opts);
    try {
      const result = await relay.queueCommand<T>(action, cleaned, relayOpts);
      // An inner `success: false` is a FAILURE — it must never surface as an
      // outer success. See `readRelayInnerFailure`; the envelope keeps the
      // payload verbatim under `data` (`relayInnerFailureResponse`).
      const innerFailure = readRelayInnerFailure(result);
      if (innerFailure) return relayInnerFailureResponse<T>(innerFailure, result);
      return success(result);
    } catch (e) {
      return relayErrorResponse<T>(e, ownerCheck);
    }
  }

  /**
   * `relayCommand`, with the answer naming the tab whose answer it is in
   * `_meta.answeredBy`: the tab that settled the command (`onAnsweredBy`) on a
   * success or a resolved inner failure, and the tab that ran it and reported
   * its failure (`TabReportedFailure.tabId` — a diff door's baseline refusal
   * crosses the relay this way). Each tab's page keeps its own `/ai/diff`
   * history, so a diff read is only as meaningful as the tab it came from. Any
   * other rejection (no live answer, a routing or owner refusal) names no tab.
   */
  async function relayCommandNamingTab<T>(
    action: string,
    payload: unknown,
    opts?: RelayDispatchOpts
  ): Promise<APIResponse<T>> {
    let answeringTab: string | null = null;
    const { cleaned, relayOpts, ownerCheck } = relayDispatch(payload, {
      ...opts,
      onAnsweredBy: (tabId) => {
        answeringTab = tabId;
      },
    });
    try {
      const result = await relay.queueCommand<T>(action, cleaned, relayOpts);
      const innerFailure = readRelayInnerFailure(result);
      const response = innerFailure
        ? relayInnerFailureResponse<T>(innerFailure, result)
        : success(result);
      return withAnsweredBy(response, answeringTab);
    } catch (e) {
      const reportingTab = isTabReportedFailure(e) && e.tabId ? e.tabId : null;
      return withAnsweredBy(relayErrorResponse<T>(e, ownerCheck), reportingTab);
    }
  }

  /**
   * A relay READ that asks the tab, answered by the one rule every such read
   * follows (D5, `liveRead` in `./live-answer`): a live answer is the answer —
   * a success through `onSuccess`, the tab's inner failure
   * (`relayInnerFailureResponse`), or a live rejection (`relayErrorResponse`)
   * — and only NO live answer comes back as `no_live_answer`, for the reader
   * to answer from its cache (marked) or as a failure
   * (`noLiveAnswerResponse`). Routes exactly as `relayCommand` does.
   */
  async function liveRelayRead<T>(
    action: string,
    payload: unknown,
    opts: RelayDispatchOpts | undefined,
    onSuccess: (result: unknown) => APIResponse<T> = (result) => success(result as T)
  ): Promise<LiveRead<T>> {
    const { cleaned, relayOpts, ownerCheck } = relayDispatch(payload, opts);
    return liveRead<T>(action, relay.queueCommand(action, cleaned, relayOpts), {
      resolved: (result) => {
        const innerFailure = readRelayInnerFailure(result);
        if (innerFailure) return relayInnerFailureResponse<T>(innerFailure, result);
        return onSuccess(result);
      },
      rejected: (e) => relayErrorResponse<T>(e, ownerCheck),
    });
  }

  /**
   * The failure a read answers when there was no live answer and no cache may
   * answer for the tab: the relay's own rejection, under the read's owner
   * scope. Never an empty success (D5).
   */
  function noLiveAnswerResponse<T>(
    live: Extract<LiveRead<unknown>, { kind: 'no_live_answer' }>,
    ownerCheck: { userId: string } | undefined
  ): APIResponse<T> {
    return relayErrorResponse<T>(live.error, ownerCheck);
  }

  // The failure envelope for a relayed command that REJECTED. Shared by
  // `relayCommand` and `liveRelayRead`, so a rejection answers the same
  // envelope whichever path relayed it. `ownerCheck` is the dispatch's owner
  // scope.
  function relayErrorResponse<T>(
    e: unknown,
    ownerCheck: { userId: string } | undefined
  ): APIResponse<T> {
    const msg = e instanceof Error ? e.message : String(e);
    // Per-tab routing errors get a dedicated code so callers can branch
    // without parsing prose (Item #4). Bypass `mapInternalErrorCode` and
    // return the literal `TAB_NOT_FOUND` / `TAB_STALE` codes — these are
    // contract surface (multi-machine drivers branch on them), same shape
    // as the `WRONG_TYPE_PARAM` envelope in `executeElementAction`.
    const tabErr = e as { code?: unknown; name?: unknown };
    // Per-user tab scoping (§4.2): a scoped caller cannot distinguish "tab
    // exists but not yours" from "tab does not exist". OwnerMismatchError
    // and, for a scoped dispatch, a missing tab both get this one answer:
    // no tab id, no tab list. The structured fields (`callerUserId` /
    // `storedUserId`) stay in the relay's exception for server-side
    // observability and never reach the wire.
    const unaddressableTab = (): APIResponse<T> =>
      ({
        success: false,
        error:
          `tabId is not in connectedTabs. ` +
          `Use GET /tabs to discover live tab ids, or omit tabId to dispatch to the primary tab.`,
        code: 'TAB_NOT_FOUND' as APIResponse['code'],
        timestamp: Date.now(),
        httpStatus: 404,
        suggestions: [
          'GET /tabs?activeOnly=true to discover currently live tabs',
          'Omit tabId to fall back to the relay primary tab',
        ],
      }) as APIResponse<T>;
    if (tabErr?.name === 'OwnerMismatchError') return unaddressableTab();
    if (ownerCheck && tabErr?.name === 'TabRoutingError' && tabErr.code === 'TAB_NOT_FOUND') {
      return unaddressableTab();
    }
    if (tabErr?.name === 'TabRoutingError' && typeof tabErr.code === 'string') {
      // Surface HTTP-level status codes so adapters (Express / Next.js)
      // translate the per-tab routing failure into the documented
      // status, not the default 200. The vet for multi-tab routing
      // (mtc post-vet) explicitly required HTTP 404 when a pinned
      // `?tabId=<id>` is not registered. TAB_STALE → 410 Gone reads
      // as "the tab existed but is no longer routable", consistent
      // with the RFC 7231 semantic. Callers that branch on the
      // envelope code keep working unchanged.
      const httpStatus =
        tabErr.code === 'TAB_NOT_FOUND' ? 404 : tabErr.code === 'TAB_STALE' ? 410 : undefined;
      return {
        success: false,
        error: msg,
        code: tabErr.code as APIResponse['code'],
        timestamp: Date.now(),
        ...(httpStatus !== undefined ? { httpStatus } : {}),
        suggestions: [
          'GET /tabs?activeOnly=true to discover currently live tabs',
          'Omit tabId to fall back to the relay primary tab',
          'Wait for the target tab to reconnect, then retry',
        ],
      } as APIResponse<T>;
    }
    // The relay was torn down while this command was in flight (server
    // shutdown or hot reload). Answered before the listener check below:
    // `destroy()` forgets every listener, so that check would tell the
    // caller to open the app when the server itself is going away.
    if (isRelayDestroyed(e)) return relayDestroyedResponse<T>(msg);
    // A tab ran the command and reported a failure, and posted its verdict
    // (`TabReportedFailure.result`: the SSE settle in `nextjs.ts`, or the bus
    // on `ok: false`). It answers the envelope a RESOLVED inner failure gets
    // (`relayInnerFailureResponse`): the tab's own code, its payload verbatim
    // under `data`. With no payload, the generic arm below answers as before.
    if (isTabReportedFailure(e)) {
      const innerFailure = readRelayInnerFailure(e.result);
      if (innerFailure) return relayInnerFailureResponse<T>(innerFailure, e.result);
    }
    // The tab said it cannot measure (no console capture / idle detector) and
    // the rejection carried its message alone (no posted `result`): keep the
    // code its message leads with rather than flattening it to COMMAND_FAILED.
    const instrumentCode = instrumentUnavailableCode(msg);
    if (instrumentCode) return relayInstrumentUnavailable<T>(msg, instrumentCode);
    const hasListeners = relay.hasCommandListeners() || relay.getWebSocketClientCount() > 0;
    // The relay's own errors are typed (`NoLiveAnswer`), so read the type, not
    // the words: its timeout says "timed out", which the word match never
    // caught, and its not-delivered messages name `timeoutMs`, which it did.
    // An `unanswered` command evicted from a full queue ran out no timer, so
    // it is not a timeout. The word match stays for untyped errors only.
    const typedNoAnswer = isNoLiveAnswer(e);
    const evicted = typedNoAnswer && e.noAnswerCause === EVICTED_NO_ANSWER_CAUSE;
    const noResultArrived = typedNoAnswer && e.reason === 'unanswered' && !evicted;
    const isTimeout = noResultArrived || (!typedNoAnswer && /timeout/i.test(msg));
    // An `unanswered` message already says the tab may have run the command
    // and its result may have been refused or lost (plan D6), so it gets no
    // "the browser did not respond" hint, which would contradict it.
    const hint = !hasListeners
      ? ' No browser tab is connected — ensure the app is open and the UI Bridge SDK is loaded.'
      : isTimeout && !noResultArrived
        ? ' The browser did not respond in time — the page may be unresponsive or navigating.'
        : '';
    const isUnsupported =
      msg.includes('unsupported') || msg.includes('Unsupported') || msg.includes('not supported');
    const suggestions = evicted
      ? [
          'The relay dropped this command under load; it may already have reached a tab: read the page state before retrying an action that changes it',
          'Send fewer concurrent commands to this relay',
        ]
      : noResultArrived
        ? [
            'The tab may have run the command: read the page state before retrying an action that changes it',
            'The page may be navigating or loading heavy content',
            'Try again after the page settles',
          ]
        : isTimeout
          ? [
              'Check if the browser tab is responsive',
              'The page may be navigating or loading heavy content',
              'Try again after the page settles',
            ]
          : !hasListeners
            ? [
                'Ensure the app is open in a browser tab',
                'Verify the UI Bridge SDK is loaded in the app',
              ]
            : isUnsupported
              ? [
                  'Check that the action is supported for this element type',
                  'Use getControlSnapshot() to see element capabilities',
                  'Supported actions: click, type, select, toggle, scroll, focus',
                ]
              : undefined;
    const code = isTimeout ? 'TIMEOUT' : isUnsupported ? 'UNSUPPORTED_ACTION' : 'COMMAND_FAILED';
    return error(`${msg}${hint}`, code, suggestions);
  }

  /**
   * A relay READ with a default value for when the tab could not be asked
   * (plan 2026-11-08-relayed-ui-bridge-actions-have-no-browser-case, D6). It
   * is `liveRelayRead`'s rule (D5): a live success passes through, the tab's
   * inner failure is `relayInnerFailureResponse`, and a live rejection,
   * `RELAY_DESTROYED` included, is `relayErrorResponse`. Only NO live answer
   * reaches `fallback`, and even then the verdict is the failure
   * (`noLiveAnswerResponse`): `data` carries the default and `_meta` the
   * `{ fallback: true, reason }` marker (`cacheFallbackMeta`), so a reader of
   * `data` keeps working while a reader of `success` is no longer told an
   * empty list is the page's answer.
   */
  async function relayWithFallback<T>(
    action: string,
    payload: unknown = {},
    fallback: T,
    context?: HandlerContext
  ): Promise<APIResponse<T>> {
    const opts = ctxOpts(context);
    const live = await liveRelayRead<T>(action, payload, opts);
    if (live.kind === 'answer') return live.response;
    return noLiveAnswerWithDefault(action, payload, opts, live, fallback);
  }

  /**
   * `relayWithFallback`'s no-live-answer arm: the failure
   * (`noLiveAnswerResponse`) with `fallback` under `data` and the
   * `{ fallback: true, reason }` marker. A tab that posted a payload with its
   * no-case refusal keeps it, under `_meta.tabFailure`, since `data` holds the
   * default.
   */
  function noLiveAnswerWithDefault<T>(
    action: string,
    payload: unknown,
    opts: RelayDispatchOpts | undefined,
    live: Extract<LiveRead<T>, { kind: 'no_live_answer' }>,
    fallback: T
  ): APIResponse<T> {
    const failure = noLiveAnswerResponse<T>(live, relayDispatch(payload, opts).ownerCheck);
    const tabFailure = failure.data;
    return {
      ...failure,
      data: fallback,
      _meta: {
        ...cacheFallbackMeta(action, live.cause, 'a default value, not the page'),
        ...(tabFailure !== undefined ? { tabFailure } : {}),
      },
    };
  }

  // Helper: resolve callerUserId from optional context. Returns the
  // `relayCommand` opts shape (just the `context` slot — preserves
  // existing precedence rules). Centralizes the per-handler boilerplate
  // for the dozens of handlers that need to thread context into the
  // relay layer.
  function ctxOpts(context?: HandlerContext): { context?: HandlerContext } | undefined {
    return context ? { context } : undefined;
  }

  // Helper: filter cached snapshot elements using find/discover criteria.
  // Filtering delegates to the canonical `applyCanonicalFindFilter`
  // (src/core/find-filter.ts) — shared with the executor, the React command
  // handlers and the direct server handlers so the historical copies cannot
  // drift again. Only the DiscoveredElement-compatible shape mapping stays
  // relay-specific.
  //
  // The cached rows are serialized JSON: no DOM node behind them. So the
  // filter is told `liveDom: false`, and `root` / `selector` are REFUSED,
  // typed, rather than silently ignored as they were; a media-fact filter
  // over rows that carry no observation envelope (a snapshot from an SDK
  // build predating it) is refused the same way. Throws `FindRefusalError`.
  function filterCachedElements(
    elements: ControlSnapshot['elements'],
    criteria: Record<string, unknown>
  ): { rows: Array<Record<string, unknown>>; unevaluated?: FindUnevaluated[] } {
    const filterCtx: CanonicalFindContext = {
      transport: 'relay-cache',
      liveDom: false,
      registrySize: elements.length,
    };
    const filtered = applyCanonicalFindFilter(
      elements as unknown as FindFilterableElement[],
      criteria as CanonicalFindCriteria,
      filterCtx
    );
    // Map to DiscoveredElement-compatible shape (add missing fields)
    const rows = filtered.map((e) => ({
      ...e,
      tagName: e.type,
      registered: true,
    }));
    return { rows, unevaluated: filterCtx.unevaluated };
  }

  // Helper: refresh the cached control snapshot based on Recency requirements
  const cacheTtlMs = options?.cacheTtlMs ?? 5000;
  const defaultRecency = Recency.MaxAge(cacheTtlMs);
  /**
   * Cache-age multiplier above which `staleMeta()` reports `stale: true`
   * even when the refresh path never flagged a relay failure. Captures the
   * "tab disconnected, never reconnected" failure mode where the cache
   * silently ages out without anyone marking it stale. 5× the TTL is
   * conservative — at the 5s default, a tab idle ≥25s starts surfacing
   * stale=true to callers.
   */
  const STALE_AGE_MULTIPLIER = 5;
  /*
   * Refresh failures (`CallerCache.lastRefreshFailure`): why the most recent
   * snapshot refresh failed, or `null` after a good one.
   * A malformed answer, a failure the tab answered (`live_failure`) and no
   * live answer (`relay_failed`) all keep the previous snapshot (none is ever
   * cached), but they are different facts: the tab ANSWERED without a usable
   * `elements` array, the tab answered with a failure, or the tab could not
   * be reached. Over an empty cache page health reports them as
   * `input_missing`, `producer_failed` and `app_unreachable`; over a
   * populated one all are `stale_input`, and this field picks the detail text.
   *
   * Written at BOTH cache-write sites — `refreshSnapshotIfNeeded` and
   * `getControlSnapshot` — in every outcome (good → `null`, malformed, relay
   * failure), so it always describes the latest attempt whichever path made
   * it. Its only reader today is page health, which reads it only after a
   * FORCED refresh (an empty cache, or one already marked stale, makes
   * `refreshSnapshotIfNeeded` fetch or await the in-flight fetch), and that
   * fetch overwrites the reason before it is read. So the `getControlSnapshot` writes and the clear-on-good-
   * refresh writes are defensive: unobservable through page health, they keep
   * the field truthful for any reader that does not refresh first. The
   * relay-pageHealth tests pin the consequence — page health classifies from
   * its OWN refresh, never from an older attempt's reason.
   */

  function staleMeta({ cache }: CallerScope): {
    stale: boolean;
    staleSinceMs?: number;
    cacheAgeMs: number;
  } {
    const cacheAgeMs = Date.now() - cache.controlSnapshot.timestamp;
    if (cache.staleSince) {
      return { stale: true, staleSinceMs: Date.now() - cache.staleSince, cacheAgeMs };
    }
    // Item B (iter-3 manual-test remediation): mark stale on age-based decay
    // even when the relay never flagged a failure. Without this, a tab that
    // disconnected silently (or never connected at all) returns
    // `stale: false` indefinitely because `snapshotStaleSince` is only set
    // when `relay.queueCommand` actively throws. Callers reading e.g.
    // `getControlSnapshot()` on a fresh server with no tab attached would
    // see `{stale:false, cacheAgeMs: 60_000}` and assume the empty payload
    // was current.
    if (cacheAgeMs > cacheTtlMs * STALE_AGE_MULTIPLIER) {
      return { stale: true, cacheAgeMs };
    }
    return { stale: false, cacheAgeMs };
  }

  /**
   * Refresh the cached snapshot if the given Recency requirement is not
   * satisfied, and report what happened (`RefreshOutcome`), which the reader
   * answers through (`answerFromSnapshotCache`).
   *
   * - `Any` + non-empty → `cached`, no relay command
   * - `Current` → always fetch fresh from the browser
   * - `MaxAge(ms)` → fetch only if cache is older than `ms`
   *
   * Concurrent callers share one fetch, and so its one outcome.
   */
  async function refreshSnapshotIfNeeded(
    scope: CallerScope,
    recency: RecencyType,
    isEmpty: boolean
  ): Promise<RefreshOutcome> {
    const { cache } = scope;
    // Fast path: Recency.Any accepts any cached value as long as it's non-empty
    if (recency.kind === 'any' && !isEmpty) return { kind: 'cached' };

    const ageMs = Date.now() - cache.controlSnapshot.timestamp;
    if (!isEmpty && isSatisfiedBy(recency, ageMs)) return { kind: 'cached' };

    // Need to fetch — deduplicate concurrent refresh requests
    if (cache.inflightRefresh) return cache.inflightRefresh;

    cache.inflightRefresh = (async (): Promise<RefreshOutcome> => {
      try {
        // A scoped cache is filled from the caller's own tabs only, and a
        // pinned one from its tab only.
        let answeringTab: string | null = null;
        const result = await relay.queueCommand<unknown>(
          'getControlSnapshot',
          {},
          {
            ...routedTo(scope.userId, scope.tabId),
            onAnsweredBy: (tabId) => {
              answeringTab = tabId;
            },
          }
        );
        if (!isControlSnapshot(result)) {
          // A malformed answer is handled like a relay failure — never cached,
          // the last good snapshot kept and marked stale — but recorded as
          // its own reason.
          warnMalformedSnapshot(result);
          cache.lastRefreshFailure = 'malformed_response';
          if (!cache.staleSince) cache.staleSince = Date.now();
          return { kind: 'malformed' };
        }
        cache.controlSnapshot = result;
        cache.controlSnapshotAnsweredBy = answeringTab;
        cache.filled = true;
        cache.staleSince = null;
        cache.lastRefreshFailure = null;
        return { kind: 'refreshed' };
      } catch (e) {
        // Keep the last good snapshot, and track when we first started
        // returning stale data. A tab that ANSWERED with a failure is a live
        // answer (`noLiveAnswerCause`): its readers answer that failure.
        scope.refreshError = e;
        if (!cache.staleSince) cache.staleSince = Date.now();
        const cause = noLiveAnswerCause('getControlSnapshot', e);
        if (cause === undefined) {
          cache.lastRefreshFailure = 'live_failure';
          return { kind: 'live_failure', error: e };
        }
        cache.lastRefreshFailure = 'relay_failed';
        return { kind: 'no_live_answer', cause, error: e };
      }
    })();

    try {
      return await cache.inflightRefresh;
    } finally {
      cache.inflightRefresh = null;
    }
  }

  /**
   * The message of the live failure a refresh got, for an answer's detail
   * text: the outcome's own error (shared by every caller of one in-flight
   * refresh), else the scope's last refresh rejection.
   */
  function refreshFailureMessage(outcome: RefreshOutcome, scope: CallerScope): string {
    const e = outcome.kind === 'live_failure' ? outcome.error : scope.refreshError;
    return e instanceof Error ? e.message : String(e);
  }

  /** A caller's cache as `answerFromSnapshotCache` reads it. */
  function cacheView(scope: CallerScope): SnapshotCacheScope {
    return {
      staleMeta: () => staleMeta(scope),
      liveFailure: (e) => relayErrorResponse<never>(e, ownedBy(scope.userId)?.ownerCheck),
      filled: () => scope.cache.filled,
      unfilled: (outcome) =>
        outcome.kind === 'malformed'
          ? error(MALFORMED_SNAPSHOT_MESSAGE)
          : relayErrorResponse<never>(outcome.error, ownedBy(scope.userId)?.ownerCheck),
    };
  }

  // Backward-compatible wrapper: resolves recency from options or uses default
  function resolveRecency(opts?: { recency?: string }): RecencyType {
    return opts?.recency ? parseRecency(opts.recency) : defaultRecency;
  }

  // Change event ring buffer for push-based observation
  const changeEventBuffer: DOMChangeEvent[] = [];
  const MAX_CHANGE_EVENTS = 5000;
  const changeEventSubscribers = new Set<(event: DOMChangeEvent) => void>();

  function pushChangeEvent(event: DOMChangeEvent): void {
    changeEventBuffer.push(event);
    if (changeEventBuffer.length > MAX_CHANGE_EVENTS) {
      changeEventBuffer.splice(0, changeEventBuffer.length - MAX_CHANGE_EVENTS);
    }
    // Mark snapshots stale when a change event arrives. The event names no
    // tab or user, so every cache is marked: the cost is a refresh, never
    // another user's data.
    const now = Date.now();
    for (const cache of [unscopedCache, ...scopedCaches.values()]) {
      if (!cache.staleSince) cache.staleSince = now;
    }
    // Notify subscribers
    for (const sub of changeEventSubscribers) {
      try {
        sub(event);
      } catch {
        /* subscriber errors are non-fatal */
      }
    }
  }

  const handlers: UIBridgeServerHandlers = {
    // ========================================================================
    // Render Log (server-side)
    // ========================================================================

    async getRenderLog(query, context) {
      const { cleaned, callerUserId, targetTabId } = extractTabRouting(query ?? {});
      const effectiveUserId = scopedCaller(callerUserId, context);
      const pinned = pinOf(targetTabId, context);
      const routing = routedTo(effectiveUserId, pinned);
      // The tab's own log first, and a live answer is the answer (D5): its
      // `entries`, or its failure. A live answer WITHOUT `entries` is a
      // malformed answer, a failure, never an empty list.
      const live = await liveRelayRead<RenderLogEntry[]>(
        'getRenderLog',
        cleaned,
        routing,
        (result) => {
          if (result && typeof result === 'object' && 'entries' in result) {
            return success((result as { entries: RenderLogEntry[] }).entries);
          }
          return error(
            'The tab answered getRenderLog without an `entries` list, so it reported no render log'
          );
        }
      );
      if (live.kind === 'answer') return live.response;
      // No live answer. The server-side log below names no tab or user, so a
      // scoped or pinned caller gets the failure rather than entries it cannot
      // tell are its own tab's.
      if (effectiveUserId || pinned !== undefined) {
        return noLiveAnswerResponse(live, routing?.ownerCheck);
      }
      const typed = typedQuery(query ?? {}, RENDER_LOG_QUERY_TYPES);
      if (!typed.ok) return error(typed.message, 'INVALID_REQUEST');
      // As in the tab: what the log holds is evidence, that it holds nothing is
      // not, because no tab said so. Never an empty success (D5).
      const entries = selectRenderLogEntries(renderLogEntries, typed.query);
      if (entries.length === 0) return noLiveAnswerResponse(live, routing?.ownerCheck);
      return success(
        entries,
        cacheFallbackMeta('getRenderLog', live.cause, "the server's render log, which names no tab")
      );
    },

    async clearRenderLog(context) {
      // The server-side log is shared and names no user: a scoped caller
      // clears only its own tabs' logs, below.
      const unscoped = !context?.callerUserId && context?.targetTabId === undefined;
      if (unscoped) renderLogEntries = [];
      // Also relay the clear to the browser so live render log entries are cleared.
      // Per-user tab scoping (§4.2): when invoked through the HTTP layer
      // with `X-Caller-User-Id`, the adapter passes the userId via `context`
      // so the live-relay leg dispatches only to the caller's tabs.
      const routing = routedTo(context?.callerUserId, context?.targetTabId);
      // The answer names the clear's EFFECT (D6): a success only when a tab
      // confirmed it, the tab's failure when it reported one. With no live
      // answer the browser's log was not established as cleared, so that is a
      // failure. Every failure's `data.serverLogCleared` says whether the
      // server-side log (cleared above, for an unscoped caller only) was; a
      // tab's failure keeps its own verdict, code and payload beside it.
      const live = await liveRelayRead<undefined>('clearRenderLog', {}, routing, () =>
        success(undefined)
      );
      const failure =
        live.kind === 'answer'
          ? live.response
          : noLiveAnswerResponse<undefined>(live, routing?.ownerCheck);
      if (failure.success) return failure;
      const payload: unknown = failure.data;
      return {
        ...failure,
        data:
          payload !== null && typeof payload === 'object' && !Array.isArray(payload)
            ? { ...(payload as Record<string, unknown>), serverLogCleared: unscoped }
            : { serverLogCleared: unscoped },
      } as unknown as APIResponse<undefined>;
    },

    async captureSnapshot(context) {
      return relayCommand('captureSnapshot', {}, ctxOpts(context));
    },

    async getRenderLogPath() {
      return success({ path: '/api/ui-bridge/render-log' });
    },

    // ========================================================================
    // Control — Elements
    // ========================================================================

    async getElements(options, context) {
      const { targetTabId: payloadTabId, callerUserId, cleaned } = extractTabRouting(options ?? {});
      const targetTabId = pinOf(payloadTabId, context);
      const opts = (cleaned ?? {}) as NonNullable<typeof options> & { revealsAny?: string };

      // Apply substring filters via the shared matcher. The relay works
      // against snapshot data (no live DOM), so the matcher's accessible-name
      // fallback chain (label → id) is what actually fires here.
      // Phase 3.2 adds the `revealsAny` filter which acts on each element's
      // `reveals` array — passed through verbatim by `serializeRegisteredElement`.
      const applyFilters = (elements: ControlSnapshot['elements']): ControlSnapshot['elements'] => {
        if (!(opts.title || opts.aria_label || opts.text || opts.revealsAny)) return elements;
        return elements.filter((el) =>
          matchesElementSelector(el as unknown as MatchableElement, {
            title: opts.title as string | undefined,
            aria_label: opts.aria_label as string | undefined,
            text: opts.text as string | undefined,
            revealsAny: opts.revealsAny,
          })
        );
      };

      // P0 (plan 2026-06-12 item 1): a PINNED read must never be served from
      // the shared cross-tab cache — dispatch a live snapshot to that tab and
      // propagate routing errors instead of another tab's elements.
      if (targetTabId !== undefined) {
        const effectiveUserId = scopedCaller(callerUserId, context);
        const live = await relayCommand<ControlSnapshot>(
          'getControlSnapshot',
          {},
          {
            targetTabId,
            ...(effectiveUserId ? { ownerCheck: { userId: effectiveUserId } } : {}),
          }
        );
        if (!live.success) {
          return live as unknown as APIResponse<ControlSnapshot['elements']>;
        }
        if (!isControlSnapshot(live.data)) {
          warnMalformedSnapshot(live.data);
          return error(MALFORMED_SNAPSHOT_MESSAGE);
        }
        return success(applyFilters(live.data.elements), { stale: false, cacheAgeMs: 0 });
      }

      const scope = scopeOf(scopedCaller(callerUserId, context));
      const recency = resolveRecency(opts);
      const outcome = await refreshSnapshotIfNeeded(
        scope,
        recency,
        scope.cache.controlSnapshot.elements.length === 0
      );
      return answerFromSnapshotCache(cacheView(scope), outcome, () =>
        applyFilters(scope.cache.controlSnapshot.elements)
      );
    },

    async rankElements(request, context) {
      const scope = requestScope(request, context);
      // Rank against the cached relay snapshot — the disambiguation
      // metadata is passthrough from the browser tab's registry, so no
      // live relay call is needed. Respects the caller's recency hint
      // so a stale snapshot can be refreshed first.
      const recency = resolveRecency(request as { recency?: string } | undefined);
      const outcome = await refreshSnapshotIfNeeded(
        scope,
        recency,
        scope.cache.controlSnapshot.elements.length === 0
      );
      const rankRefusal = pinnedRefreshRefusal(scope);
      if (rankRefusal) return rankRefusal;
      const query = (request ?? {}) as ElementQuery;
      // Which snapshot the ranking came from (`staleMeta`), and whether it
      // was the cache's for want of a live one.
      return answerFromSnapshotCache(cacheView(scope), outcome, () =>
        findElements(
          scope.cache.controlSnapshot.elements as unknown as Parameters<typeof findElements>[0],
          query
        ).map((m) => ({
          id: m.id,
          score: m.score,
          reasons: m.reasons,
          element: m.element as unknown as ControlSnapshot['elements'][0],
        }))
      );
    },

    async listWindows() {
      // Runner-only: the relay dispatches to a connected browser tab, which has
      // no Tauri runner windows. Discover runner windows via direct HTTP to the
      // runner (GET /control/runner-windows), not over the browser-tab relay.
      return error(
        'listWindows is runner-only — query the qontinui-runner directly (GET /control/runner-windows), not the browser-tab relay',
        'NOT_IMPLEMENTED'
      );
    },

    async getElement(id, options, context) {
      const { targetTabId: payloadTabId, callerUserId } = extractTabRouting(options ?? {});
      const targetTabId = pinOf(payloadTabId, context);
      const effectiveUserId = scopedCaller(callerUserId, context);

      // P0 (plan 2026-06-12 item 1): a PINNED read must never fall back to
      // the shared cross-tab cache — propagate the routing/timeout error.
      // `relayCommand` returns the tab's own not-found (the dispatcher's
      // returned `ELEMENT_NOT_FOUND`) as a failure envelope; the dispatcher
      // never answers `null`, so there is no null arm to handle here.
      if (targetTabId !== undefined) {
        return relayCommand<ControlSnapshot['elements'][0]>(
          'getElement',
          { id },
          {
            targetTabId,
            ...(effectiveUserId ? { ownerCheck: { userId: effectiveUserId } } : {}),
          }
        );
      }

      const scope = scopeOf(effectiveUserId);
      // Live first, and a LIVE answer is the answer, exactly as the pinned
      // read answers it: an element is a success, and a failure the tab
      // reported — the dispatcher's `ELEMENT_NOT_FOUND` for an id the page
      // just said is gone, resolved as `{ success: false, … }` or, over the
      // in-page relay client, rejected with its message — is a failure
      // envelope, never overruled by the cache, which can be stale or another
      // tab's. The cache answers only when there was NO live answer
      // (`noLiveAnswerCause`: no connected tab, a timeout, or a tab whose SDK
      // predates the dispatcher's `getElement` case), and its answer is marked
      // `_meta.fallback` with the cause, the way `relayWithFallback` marks
      // its default.
      const liveOpts = effectiveUserId ? { ownerCheck: { userId: effectiveUserId } } : undefined;
      const live = await liveRelayRead<ControlSnapshot['elements'][0]>(
        'getElement',
        { id },
        liveOpts
      );
      if (live.kind === 'answer') return live.response;
      // Every answer from here on is the cache's, the not-found included.
      const fallbackMeta = cacheFallbackMeta('getElement', live.cause);
      let element = scope.cache.controlSnapshot.elements.find((e) => e.id === id);
      if (!element) {
        // Refresh and retry — element may have been registered after the cached snapshot
        const recency = resolveRecency(options);
        const outcome = await refreshSnapshotIfNeeded(
          scope,
          recency.kind === 'any' ? Recency.Current : recency,
          true
        );
        // A tab that answered the refresh with a failure is that failure, and
        // a cache no tab ever filled holds no answer (as `find`'s cache arm).
        const cacheAnswer = snapshotCacheAnswer(cacheView(scope), outcome, {
          action: 'getElement',
          cause: live.cause,
        });
        if (cacheAnswer.kind === 'failure') return cacheAnswer.response;
        element = scope.cache.controlSnapshot.elements.find((e) => e.id === id);
      }
      if (!element) {
        const count = scope.cache.controlSnapshot.elements.length;
        return {
          ...error(
            `Element "${id}" not found in the cached snapshot (${count} elements registered). Use find() or getControlSnapshot() to see available elements.`,
            'ELEMENT_NOT_FOUND',
            [
              'Use find() to search for elements by description or type',
              'Use getControlSnapshot() to see all available elements',
              'The element may not be rendered yet — wait for the page to fully load',
            ]
          ),
          _meta: fallbackMeta,
        };
      }
      return success(element, fallbackMeta);
    },

    async getElementState(id, context?: HandlerContext, query?: ElementStateQuery) {
      // The request-scoped projection (`properties` / `attributes`) is
      // validated HERE, before anything is queued: a malformed list never
      // reaches a tab. What travels is the normalised request (arrays).
      let projection: ElementProjectionRequest | undefined;
      try {
        projection = parseProjectionRequest(query, 'query');
      } catch (err) {
        if (isProjectionRequestError(err)) return error(`element state ${err.message}`, err.code);
        throw err;
      }
      const payload = { id, ...(projection ?? {}) };
      // Per-user tab scoping (§4.2): the adapter threads the
      // authenticated caller's userId via the `context` final argument so
      // the dispatch is gated on the caller's tabs, NEVER on whichever
      // tab happens to be `primaryTabId` (which could belong to a
      // different user). The query follows the context
      // (`RouteDefinition.queryAfterContext`), so an `(id, context)` caller
      // keeps its scoping; `?tabId=` pins the read too, as it does for
      // `getElement`.
      const { targetTabId: payloadTabId, callerUserId } = extractTabRouting(query ?? {});
      const targetTabId = pinOf(payloadTabId, context);
      const effectiveUserId = scopedCaller(callerUserId, context);
      const ownerCheck = effectiveUserId ? { userId: effectiveUserId } : undefined;
      const liveOpts = ownerCheck ? { ownerCheck } : undefined;

      // P0 (plan 2026-06-12 item 1): a PINNED read must never fall back to
      // the shared cross-tab cache — propagate the routing/timeout error.
      if (targetTabId !== undefined) {
        const pinned = await relayCommand('getElementState', payload, {
          targetTabId,
          ...liveOpts,
        });
        // A live answer that lacks the projection asked for came from a tab
        // whose SDK predates it — see `projectionMissingFromLiveAnswer`.
        if (projection && pinned.success && !carriesProjection(pinned.data)) {
          return projectionMissingFromLiveAnswer(`Element state for ${id}`, projection);
        }
        return pinned;
      }

      // Live first, and a LIVE answer is the answer, under the rule
      // `getElement`'s unpinned read follows: the tab's state is a success,
      // and a failure the tab reported is a failure envelope — the
      // dispatcher THROWS `Element <id> not found` for an id the page does
      // not hold, so it reaches the relay as a rejection, and
      // `relayErrorResponse` answers it as `relayCommand` would. The caller's
      // cached snapshot (only the caller's own tabs when the caller is
      // scoped, §4.2) answers only when there was NO live answer
      // (`noLiveAnswerCause`: no connected tab, a timeout, or a tab whose SDK
      // has no `getElementState` case), and its answer is marked
      // `_meta.fallback` with the cause.
      const live = await liveRelayRead<unknown>('getElementState', payload, liveOpts, (result) =>
        projection && !carriesProjection(result)
          ? projectionMissingFromLiveAnswer(`Element state for ${id}`, projection)
          : success(result)
      );
      if (live.kind === 'answer') return live.response;
      const noLiveAnswer = live.cause;
      // The cached snapshot is serialized JSON: no node behind it to read a
      // projection from. Refused, typed — never answered with a state that
      // silently lacks the values asked for.
      if (projection) {
        return error(
          `Element state for ${id}: the relay's cached snapshot carries no DOM node, so it ` +
            `cannot read the requested ${projectionOptionsOf(projection)} (no live answer: ${noLiveAnswer})`,
          'UB-OBS-CAPABILITY-UNAVAILABLE-IN-BUILD'
        );
      }
      // Every answer from here on is the cache's, the not-found included.
      const fallbackMeta = cacheFallbackMeta('getElementState', noLiveAnswer);
      const scope = scopeOf(effectiveUserId);
      const element = scope.cache.controlSnapshot.elements.find((e) => e.id === id);
      if (element && 'state' in element) {
        return success((element as { state: unknown }).state, fallbackMeta);
      }
      return {
        ...error(
          `Element state for "${id}" is not in the cached snapshot, and the relay got no live answer (${noLiveAnswer}).`,
          'NOT_FOUND'
        ),
        _meta: fallbackMeta,
      };
    },

    async getElementReactState(id, context) {
      return relayCommand('getElementReactState', { id }, ctxOpts(context));
    },

    async getElementCapture(id, query?: ComponentCaptureQuery, context?: HandlerContext) {
      return captureRelayAnswer(
        await relayCommand('getElementCapture', capturePayload(id, query), ctxOpts(context))
      );
    },

    async executeElementAction(id, request, context) {
      // Item A (iter-3 manual-test remediation): contract enforcement for the
      // `type` action. The docs (`docs-site/docs/api/runner-features.md` §
      // "Per-action param names") promise that `type` returns HTTP 400 when
      // the caller sends `value` instead of `text`, but the relay
      // pass-through used to forward the malformed payload to the browser,
      // where the runtime would silently no-op (or, worse, substitute the
      // element's `type` HTML attribute as the typed text). Validate here
      // so misuse surfaces immediately with an actionable error envelope.
      // NEVER fall back to element.type — the docs explicitly call this out.
      //
      // The error envelope deliberately bypasses `mapInternalErrorCode` so
      // callers see the documented literal `WRONG_TYPE_PARAM` / `MISSING_PARAM`
      // codes rather than the canonical-UB family bucket. These codes are
      // contract surface (manual-test report + docs reference them by name).
      //
      // The params the tab will run with: `params`, with the request's flat
      // root fields folded in (`elementActionParams`), so a root `text` is the
      // `text` param it is on every door. A `params` the root fields cannot be
      // folded into is refused here, with the code and message both SDK doors
      // answer it with, rather than relayed for the tab to refuse.
      // A pre-check refusal's `data` is the refusal's detail, not a
      // `ControlActionResponse`: the handler's response type names only the
      // success shape, so each refusal's detail crosses that one cast here.
      const refusalData = (detail: Record<string, unknown>) =>
        detail as unknown as import('../control').ControlActionResponse;
      const reading = request ? elementActionParams(request) : undefined;
      // Echoed under `data` on each refusal below, as the HTTP route echoes it
      // on its own pre-check refusal (`server/handlers.ts`).
      const requestId =
        typeof (request as { requestId?: unknown } | undefined)?.requestId === 'string'
          ? (request as { requestId: string }).requestId
          : undefined;
      const echo = requestId !== undefined ? { requestId } : {};
      if (reading && !reading.ok) {
        return {
          success: false,
          error: reading.message,
          code: reading.code as APIResponse['code'],
          data: refusalData({
            field: 'params',
            ...echo,
          }),
          httpStatus: 400,
          timestamp: Date.now(),
        };
      }
      if (reading && (request as { action?: string }).action === 'type') {
        const params = reading.params;
        const hasText = params != null && typeof params['text'] === 'string';
        const hasValue = params != null && typeof params['value'] === 'string';
        if (!hasText) {
          // Both arms carry the message every door refuses this request with
          // (`typeTextRequiredMessage`); the codes stay this pre-check's own.
          const message = typeTextRequiredMessage(params);
          if (hasValue) {
            return {
              success: false,
              error: message,
              code: 'WRONG_TYPE_PARAM' as APIResponse['code'],
              data: refusalData({
                hint: { provided: ['value'], required: ['text'] },
                ...echo,
              }),
              httpStatus: 400,
              timestamp: Date.now(),
            };
          }
          return {
            success: false,
            error: message,
            code: 'MISSING_PARAM' as APIResponse['code'],
            data: refusalData({
              required: ['text'],
              ...echo,
            }),
            httpStatus: 400,
            timestamp: Date.now(),
          };
        }
      }
      return relayCommand('executeElementAction', { id, request }, ctxOpts(context));
    },

    // ========================================================================
    // Control — Components
    // ========================================================================

    async getComponents(options, context) {
      const { targetTabId: payloadTabId, callerUserId, cleaned } = extractTabRouting(options ?? {});
      const targetTabId = pinOf(payloadTabId, context);

      // P0 (plan 2026-06-12 item 1): a PINNED read must never be served from
      // the shared cross-tab cache — dispatch a live snapshot to that tab and
      // propagate routing errors instead of another tab's components.
      if (targetTabId !== undefined) {
        const effectiveUserId = scopedCaller(callerUserId, context);
        const live = await relayCommand<ControlSnapshot>(
          'getControlSnapshot',
          {},
          {
            targetTabId,
            ...(effectiveUserId ? { ownerCheck: { userId: effectiveUserId } } : {}),
          }
        );
        if (!live.success) {
          return live as unknown as APIResponse<{
            components: ControlSnapshot['components'];
          }>;
        }
        if (!isControlSnapshot(live.data)) {
          warnMalformedSnapshot(live.data);
          return error(MALFORMED_SNAPSHOT_MESSAGE);
        }
        return success({ components: live.data.components }, { stale: false, cacheAgeMs: 0 });
      }

      const scope = scopeOf(scopedCaller(callerUserId, context));
      const recency = resolveRecency(cleaned as typeof options);
      const outcome = await refreshSnapshotIfNeeded(
        scope,
        recency,
        scope.cache.controlSnapshot.components.length === 0
      );
      // F2 (Direction B): wrap the array in `{components: [...]}` so the
      // envelope is `{success: true, data: {components: [...]}}`, matching
      // every other rich endpoint convention and aligning with the runner's
      // direct `/ui-bridge/control/components` route.
      return answerFromSnapshotCache(cacheView(scope), outcome, () => ({
        components: scope.cache.controlSnapshot.components,
      }));
    },

    async getComponent(id, options, context) {
      const scope = requestScope(options, context);
      // Refresh under the caller's recency BEFORE the lookup, as
      // `getComponents` does: components mount and unmount with page
      // navigation, so a cached HIT can be as stale as a miss. A miss the
      // cache satisfied without a fetch is retried live (a component may have
      // mounted after the cached snapshot).
      const recency = resolveRecency(options);
      const lookup = () => scope.cache.controlSnapshot.components.find((c) => c.id === id);
      let outcome = await refreshSnapshotIfNeeded(
        scope,
        recency,
        scope.cache.controlSnapshot.components.length === 0
      );
      if (!lookup() && outcome.kind === 'cached') {
        outcome = await refreshSnapshotIfNeeded(scope, Recency.Current, true);
      }
      const componentRefusal = pinnedRefreshRefusal(scope);
      if (componentRefusal) return componentRefusal;
      const answer = snapshotCacheAnswer(cacheView(scope), outcome);
      if (answer.kind === 'failure') return answer.response;
      const component = lookup();
      if (!component) {
        const available = scope.cache.controlSnapshot.components.map((c) => c.id);
        // The cached snapshot may carry Phase-1.2 registration metadata
        // (`byRoute` with per-route ids) and a top-level `route`; use both
        // to inject the cross-route hint when the missing id lives elsewhere.
        const enriched = scope.cache.controlSnapshot as ControlSnapshot & {
          registration?: { byRoute?: Record<string, { count: number; ids: string[] }> };
          route?: string;
        };
        const message = buildComponentNotFoundError(
          id,
          available,
          enriched.registration?.byRoute,
          enriched.route
        );
        return {
          ...error(message, 'NOT_FOUND', [
            'Use getControlSnapshot() to see all available components',
            'Navigate to the page containing this component first',
            'Components mount/unmount with page navigation — ensure the correct page is active',
          ]),
          // The not-found is the snapshot's too: which one, and whether it
          // was the cache's for want of a live one.
          _meta: answer.meta,
        };
      }
      return success(component, answer.meta);
    },

    async getComponentState(id, context) {
      return relayCommand('getComponentState', { id }, ctxOpts(context));
    },

    async getComponentCapture(id, query?: ComponentCaptureQuery, context?: HandlerContext) {
      return captureRelayAnswer(
        await relayCommand('getComponentCapture', capturePayload(id, query), ctxOpts(context))
      );
    },

    async executeComponentAction(id, request, context) {
      return relayCommand('executeComponentAction', { id, request }, ctxOpts(context));
    },

    // `POST /control/component/:id/action/:actionId`: the route's own handler,
    // whose parameters match its URL params, so the trailing context always
    // arrives and the per-user ownership check (§4.2) applies. Routing fields
    // the adapter spliced into the body ride on the request, where
    // `extractTabRouting` lifts them, and never in `params`.
    async invokeComponentAction(id, actionId, request, context) {
      const { request: actionRequest, routing } = componentActionInvocation(actionId, request);
      return relayCommand(
        'executeComponentAction',
        { id, request: { ...actionRequest, ...routing } },
        ctxOpts(context)
      );
    },

    /**
     * Phase 6 — relay arm of `POST
     * /control/component/:id/action/:actionId/predict`.
     *
     * No argument sniffing here, unlike its invocation twin above: the route
     * declares `params: ['id','actionId']` and this handler's signature names
     * both, so the Express and Next.js adapters hand it exactly the arguments
     * it expects and the third slot is unambiguously the body.
     *
     * The prediction is computed browser-side (that is where the registry, the
     * signatures and the DOM to snapshot live), so this forwards rather than
     * answering — the relay tab's `predictComponentAction` command in
     * `react/commandHandlers.ts` is the other end.
     */
    async predictComponentAction(id, actionId, request, context) {
      return relayCommand(
        'predictComponentAction',
        { id, actionId, request: request ?? {} },
        ctxOpts(context)
      );
    },

    // ========================================================================
    // Find / Discovery
    // ========================================================================

    async find(request, context) {
      const {
        targetTabId,
        recency: recencyParam,
        ...payload
      } = (request as Record<string, unknown> & { targetTabId?: string; recency?: string }) || {};
      // P0 (plan 2026-06-12 item 1): detect explicit tab pinning across BOTH
      // spellings — the destructured internal `targetTabId` and the public
      // `tabId` the adapters splice into the body (relayCommand extracts and
      // strips the latter via extractTabRouting).
      // An empty pin is no pin, in every spelling (see `pinOf`).
      const pinnedTabId =
        targetTabId ||
        (typeof (payload as { tabId?: unknown }).tabId === 'string'
          ? (payload as { tabId: string }).tabId
          : undefined) ||
        context?.targetTabId ||
        undefined;
      // A malformed projection (`properties` / `attributes`) is refused HERE,
      // before anything is queued. The tab's canonical filter would refuse it
      // too, but a request that can only be refused never has to reach a tab.
      let projection: ElementProjectionRequest | undefined;
      try {
        projection = parseProjectionRequest(payload, 'body');
      } catch (err) {
        if (isProjectionRequestError(err)) return error(`find ${err.message}`, err.code);
        throw err;
      }
      // The caller, as `relayCommand` resolves it: the verified context first.
      const findCaller = scopedCaller(extractTabRouting(payload).callerUserId, context);
      // A live answer is the answer (D5): the tab's find, its typed refusal
      // (a request the canonical filter will not honour, carrying `refusal`),
      // and any other failure it reported (a handler that threw, an unready
      // page) alike. Only NO live answer reaches the cache below.
      const live = await liveRelayRead<FindResponse>(
        'find',
        payload,
        { targetTabId: targetTabId || undefined, context },
        (result) =>
          // A live answer whose rows lack the projection asked for came from a
          // tab whose SDK predates it — see `projectionMissingFromLiveAnswer`.
          projection && anyRowLacksProjection(result)
            ? projectionMissingFromLiveAnswer('find', projection)
            : success(result as FindResponse)
      );
      if (live.kind === 'answer') return live.response;
      const noLiveAnswer = noLiveAnswerResponse<FindResponse>(
        live,
        findCaller ? { userId: findCaller } : undefined
      );
      // P0 (plan 2026-06-12 item 1): a PINNED read must NEVER be answered from
      // the caller's snapshot cache — that cache is last-writer-wins across
      // ALL the caller's tabs, so serving it would silently return another
      // tab's elements as `success: true`. Propagate the routing/timeout
      // error envelope (TAB_NOT_FOUND / TAB_STALE / TIMEOUT / ...) instead.
      if (pinnedTabId !== undefined) return noLiveAnswer;
      // Unpinned, no live answer — fall back to filtering cached snapshot elements
      const scope = scopeOf(findCaller);
      const recency = parseRecency(recencyParam);
      const outcome = await refreshSnapshotIfNeeded(
        scope,
        recency,
        scope.cache.controlSnapshot.elements.length === 0
      );
      // The answer is the cache's because `find` got no live answer: it is
      // marked with that cause, whatever the refresh did; a tab that answered
      // the refresh with a failure is that failure.
      const cacheAnswer = snapshotCacheAnswer(cacheView(scope), outcome, {
        action: 'find',
        cause: live.cause,
      });
      if (cacheAnswer.kind === 'failure') return cacheAnswer.response;
      let filtered: Array<Record<string, unknown>>;
      let unevaluated: FindUnevaluated[] | undefined;
      try {
        ({ rows: filtered, unevaluated } = filterCachedElements(
          scope.cache.controlSnapshot.elements,
          payload
        ));
      } catch (err) {
        // The cache was consulted because the live find failed: a refusal the
        // cache raises (a projection, `root` or `selector` over rows with no
        // DOM node, …) names that cause too, as `getElementState`'s does.
        if (isFindRefusalError(err)) {
          return error(`${err.message} (no live answer: ${noLiveAnswer.error})`, err.code);
        }
        throw err;
      }
      return success(
        {
          elements: filtered as unknown as FindResponse['elements'],
          total: filtered.length,
          // Stamped on the DEGRADED arm too. A payload that silently omits the
          // fold is indistinguishable from one produced by a build that never
          // had it, and the whole point of `mountEvidence` is that a consumer
          // can tell what its comparison was worth. See `FindResponse.signature`.
          signature: computeSnapshotSignature(filtered),
          durationMs: 0,
          timestamp: Date.now(),
          // F3 readiness signal (item 5): carry the cached snapshot's
          // registration block so a caller polling through the post-reload
          // dead window sees a typed not-ready (`everHadRegistrations:
          // false`) instead of a bare empty result.
          ...(scope.cache.controlSnapshot.registration
            ? { registration: scope.cache.controlSnapshot.registration }
            : {}),
          // Rows a media-fact filter could not evaluate. See
          // `FindResponse.unevaluated`.
          ...(unevaluated ? { unevaluated } : {}),
        },
        cacheAnswer.meta
      ) as APIResponse<FindResponse>;
    },

    /**
     * @deprecated Use {@link find} instead. `discover()` is a back-compat alias
     * that forwards to `find()`. The runner only dispatches the `find` action,
     * so browser-side wrappers no longer need a separate `discover` handler.
     * Will be removed in a future major version.
     */
    async discover(request, context) {
      return handlers.find(request, context);
    },

    // Vision pipeline (Phase 2 of plan 2026-05-13) — relay-mode stubs.
    // The runner answers `/vision/*` directly without going through the
    // browser relay; the SDK relay-handler factory only needs to satisfy
    // the `UIBridgeServerHandlers` interface so apps that share this
    // factory don't crash if those routes are mounted.
    async visionCapture(_request, _context) {
      return error('route is runner-direct, mount the runner', 'RUNNER_REQUIRED');
    },

    async visionAnnotate(_request, _context) {
      return error('route is runner-direct, mount the runner', 'RUNNER_REQUIRED');
    },

    async visionDiff(_request, _context) {
      return error('route is runner-direct, mount the runner', 'RUNNER_REQUIRED');
    },

    async visionRaw(_request, _context) {
      return error('route is runner-direct, mount the runner', 'RUNNER_REQUIRED');
    },

    async visionCacheStream(_sha256, _context) {
      return error('route is runner-direct, mount the runner', 'RUNNER_REQUIRED');
    },

    async visionHealth(_context) {
      return error('route is runner-direct, mount the runner', 'RUNNER_REQUIRED');
    },

    async visionExtract(_request, _context) {
      return error('route is runner-direct, mount the runner', 'RUNNER_REQUIRED');
    },

    async visionDescribe(_request, _context) {
      return error('route is runner-direct, mount the runner', 'RUNNER_REQUIRED');
    },

    async visionAnalyze(_request, _context) {
      return error('route is runner-direct, mount the runner', 'RUNNER_REQUIRED');
    },

    // `vision/assert` is evaluated IN THE TAB (vision/dom-assertions.ts, a
    // port of vision-core): the five snapshot-reading kinds answer from the
    // live page, every other kind answers `unknown{capability_unavailable_in_
    // build}` per result. The body is validated HERE, before anything is
    // queued, so a malformed or oversized one is refused with
    // UB-VALIDATION-ERROR and never reaches a tab (the tab validates again,
    // for a WS client that dispatches the command directly). What crosses the
    // relay is the PARSED `{ assertions }` plus the routing keys, never the
    // caller's raw body: a key the parser did not read is not carried into a
    // user's tab, and neither is a settle knob (`settleTimeout`, `skipSettle`)
    // — the tab settles for its own default 500 ms at most, which the
    // `MAX_VISION_ASSERTIONS` budget counts. The runner serves this route
    // natively and is unaffected.
    async visionAssert(request, context) {
      let parsed: ParsedVisionAssertRequest;
      try {
        parsed = parseVisionAssertRequest(request);
      } catch (err) {
        if (err instanceof VisionAssertRequestError) return error(err.message, err.code);
        throw err;
      }
      return relayCommand(
        'visionAssert',
        { assertions: parsed.assertions, ...relayRoutingKeys(request) },
        ctxOpts(context)
      );
    },

    async visionBaseline(_request, _context) {
      return error('route is runner-direct, mount the runner', 'RUNNER_REQUIRED');
    },

    async visionBaselinesList(_context) {
      return error('route is runner-direct, mount the runner', 'RUNNER_REQUIRED');
    },

    async visionMutationOccurred(_context) {
      return error('route is runner-direct, mount the runner', 'RUNNER_REQUIRED');
    },

    async getControlSnapshot(request, context) {
      const recency = parseRecency(request?.recency);
      const { targetTabId: payloadTabId, callerUserId } = extractTabRouting(request ?? {});
      const targetTabId = pinOf(payloadTabId, context);
      const effectiveUserId = scopedCaller(callerUserId, context);
      const scope = scopeOf(effectiveUserId);

      // Item 3 (plan 2026-06-12): an explicitly PINNED snapshot read (either
      // spelling — public `?tabId=`/body `tabId` or internal `targetTabId`)
      // must NEVER be answered from the caller's snapshot cache: the cache is
      // last-writer-wins across ALL the caller's tabs, so a per-tab read from
      // it is structurally impossible. Bypass every cache fast path and
      // dispatch live to that tab; on failure propagate the routing error
      // (TAB_NOT_FOUND / TAB_STALE / TIMEOUT) instead of another tab's data.
      // The pinned result deliberately does NOT overwrite the cache —
      // that would re-introduce the cross-tab pollution this fixes.
      if (targetTabId !== undefined) {
        let pinnedAnsweredBy: string | null = null;
        const result = await relayCommand<ControlSnapshot>(
          'getControlSnapshot',
          {},
          {
            targetTabId,
            ...(effectiveUserId ? { ownerCheck: { userId: effectiveUserId } } : {}),
            onAnsweredBy: (tabId) => {
              pinnedAnsweredBy = tabId;
            },
          }
        );
        if (!result.success) return result;
        // Not cached here, but still never handed back as a successful snapshot
        // (an empty `data` included).
        if (!isControlSnapshot(result.data)) {
          warnMalformedSnapshot(result.data);
          return error(MALFORMED_SNAPSHOT_MESSAGE);
        }
        return success(result.data, {
          stale: false,
          cacheAgeMs: 0,
          ...answeredByMeta(pinnedAnsweredBy),
        });
      }

      // Every answer from the cache names the tab that filled it, when known.
      const cachedAnsweredBy = (): { answeredBy?: string } =>
        answeredByMeta(scope.cache.controlSnapshotAnsweredBy);

      // Fast path: Recency.Any returns cached snapshot immediately
      if (recency.kind === 'any' && scope.cache.controlSnapshot.elements.length > 0) {
        const _meta = staleMeta(scope);
        return success(scope.cache.controlSnapshot, { ..._meta, ...cachedAnsweredBy() });
      }

      // Check for no listeners before attempting the command
      const hasListeners = relay.hasCommandListeners() || relay.getWebSocketClientCount() > 0;

      if (!hasListeners) {
        // No browser connected, and no tab ever filled the cache: no answer.
        if (!scope.cache.filled) {
          return relayErrorResponse(
            new NoLiveAnswer(
              'SDK_DISCONNECTED: No browser connected to receive getControlSnapshot command.',
              'not_delivered'
            ),
            ownedBy(effectiveUserId)?.ownerCheck
          );
        }
        // No browser connected — return cached snapshot with fallback screenshot.
        // The copy and what describes it (its staleness, its tab) are taken in
        // one synchronous step: a refill of the shared cache while the
        // screenshot is awaited must not relabel this copy.
        const snapshot = { ...scope.cache.controlSnapshot, timestamp: Date.now() };
        const copyMeta = { ...staleMeta(scope), ...cachedAnsweredBy() };
        if (screenshotFallbackUrl) {
          const fallback = await fetchFallbackScreenshot(screenshotFallbackUrl, 'no_listeners');
          if (fallback) {
            snapshot.fallbackScreenshot = fallback;
          }
        }
        // The cache's answer for want of a live one: nothing could carry the read.
        return success(snapshot, {
          ...copyMeta,
          ...cacheFallbackMeta('getControlSnapshot', notDeliveredCause()),
        });
      }

      // MaxAge path: skip relay command if cache is fresh enough
      if (recency.kind === 'maxAge') {
        const ageMs = Date.now() - scope.cache.controlSnapshot.timestamp;
        if (isSatisfiedBy(recency, ageMs) && scope.cache.controlSnapshot.elements.length > 0) {
          const _meta = staleMeta(scope);
          return success(scope.cache.controlSnapshot, { ..._meta, ...cachedAnsweredBy() });
        }
      }

      // The cache answers only when there was no live snapshot: nothing
      // answered (`noLiveAnswerCause`), or the tab answered a malformed one
      // (never cached, the 2026-10-01 design). Either way it is marked
      // `_meta.fallback` with the cause and carries the fallback screenshot.
      // A tab that answered with a FAILURE is that failure.
      let fallbackReason: FallbackScreenshot['reason'];
      let cause: string;
      let noAnswerError: unknown;
      try {
        // The tab whose answer this is: the primary, or the one a failover
        // settled on. Unnamed (a broadcast), it stays null — UNKNOWN.
        let liveAnsweredBy: string | null = null;
        const result = await relay.queueCommand<unknown>(
          'getControlSnapshot',
          {},
          {
            ...ownedBy(effectiveUserId),
            onAnsweredBy: (tabId) => {
              liveAnsweredBy = tabId;
            },
          }
        );
        if (isControlSnapshot(result)) {
          scope.cache.controlSnapshot = result;
          scope.cache.controlSnapshotAnsweredBy = liveAnsweredBy;
          scope.cache.filled = true;
          scope.cache.staleSince = null;
          scope.cache.lastRefreshFailure = null;

          // If the snapshot came back empty (no elements, no components), the app
          // may be in an error state — attach a fallback screenshot for context
          const isEmpty = result.elements.length === 0 && result.components.length === 0;
          if (isEmpty && screenshotFallbackUrl) {
            const fallback = await fetchFallbackScreenshot(screenshotFallbackUrl, 'empty_response');
            if (fallback) {
              return success(
                { ...result, fallbackScreenshot: fallback },
                { stale: false, cacheAgeMs: 0, ...answeredByMeta(liveAnsweredBy) }
              );
            }
          }

          return success(result, {
            stale: false,
            cacheAgeMs: 0,
            ...answeredByMeta(liveAnsweredBy),
          });
        }
        // A malformed answer: never cached, previous good snapshot returned
        // and marked stale.
        warnMalformedSnapshot(result);
        scope.cache.lastRefreshFailure = 'malformed_response';
        fallbackReason = 'malformed_response';
        cause = MALFORMED_SNAPSHOT_CAUSE;
      } catch (e) {
        const noAnswer = noLiveAnswerCause('getControlSnapshot', e);
        if (!scope.cache.staleSince) scope.cache.staleSince = Date.now();
        if (noAnswer === undefined) {
          scope.cache.lastRefreshFailure = 'live_failure';
          return relayErrorResponse(e, ownedBy(effectiveUserId)?.ownerCheck);
        }
        scope.cache.lastRefreshFailure = 'relay_failed';
        fallbackReason = 'timeout';
        cause = noAnswer;
        noAnswerError = e;
      }
      if (!scope.cache.staleSince) scope.cache.staleSince = Date.now();
      // No tab ever filled the cache: there is nothing to answer from.
      if (!scope.cache.filled) {
        return fallbackReason === 'malformed_response'
          ? error(MALFORMED_SNAPSHOT_MESSAGE)
          : relayErrorResponse(noAnswerError, ownedBy(effectiveUserId)?.ownerCheck);
      }
      // The copy and what describes it are taken together, before the await
      // (as on the no-listeners path above).
      const snapshot = { ...scope.cache.controlSnapshot, timestamp: Date.now() };
      const copyMeta = { ...staleMeta(scope), ...cachedAnsweredBy() };
      if (screenshotFallbackUrl) {
        const fallback = await fetchFallbackScreenshot(screenshotFallbackUrl, fallbackReason);
        if (fallback) {
          snapshot.fallbackScreenshot = fallback;
        }
      }
      return success(snapshot, {
        ...copyMeta,
        ...cacheFallbackMeta('getControlSnapshot', cause),
      });
    },

    // ========================================================================
    // Workflows
    // ========================================================================

    async getWorkflows(options, context) {
      const scope = requestScope(options, context);
      const recency = resolveRecency(options);
      const outcome = await refreshSnapshotIfNeeded(
        scope,
        recency,
        scope.cache.controlSnapshot.workflows.length === 0
      );
      const workflowsRefusal = pinnedRefreshRefusal(scope);
      if (workflowsRefusal) return workflowsRefusal;
      return answerFromSnapshotCache(
        cacheView(scope),
        outcome,
        () => scope.cache.controlSnapshot.workflows
      );
    },

    async runWorkflow(id, request, context) {
      return relayCommand('runWorkflow', { id, request }, ctxOpts(context));
    },

    async getWorkflowStatus(runId, context) {
      return relayCommand('getWorkflowStatus', { runId }, ctxOpts(context));
    },

    // ========================================================================
    // Debug
    // ========================================================================

    async getActionHistory(query, context) {
      const limit = Number(query?.limit) || undefined;
      return relayWithFallback('getActionHistory', { limit }, [] as unknown[], context);
    },

    // D3 Effect Calculus (Phase 2) — recent predict-then-verify cycles live in
    // the browser-side effect store (where actions execute), so relay through.
    async getRecentEffects(options, context) {
      return relayWithFallback(
        'getRecentEffects',
        { limit: options?.limit },
        [] as EffectRecordEntry[],
        context
      );
    },

    // The page's collector holds the figures, or refuses when none runs. No
    // fallback: with no tab to ask, the metrics are unknown, not zero.
    async getMetrics(context) {
      return relayCommand('getMetrics', {}, ctxOpts(context));
    },

    async highlightElement(id, context) {
      return relayCommand('highlightElement', { id }, ctxOpts(context));
    },

    async getElementTree(context) {
      return relayCommand('getElementTree', {}, ctxOpts(context));
    },

    async getConsoleErrors(params, context) {
      type ConsoleErrorsResult = {
        errors: import('../debug/browser-capture-types').CapturedError[];
        count: number;
        nextSinceId?: number;
        droppedCount?: number;
        bufferedCount?: number;
      };
      type GroupedResult = {
        groups: unknown[];
        totalErrors: number;
        totalGroups: number;
      };
      // Every adapter types `group` (`queryTypes`); a direct caller may still
      // pass the wire's string, which reads the same.
      const group: unknown = params?.group;
      const isGrouped = group === true || group === 'true';
      const { cleaned } = extractTabRouting(params ?? {});
      const scope = requestScope(params, context);
      const routing = routedTo(scope.userId, scope.tabId);
      // A live answer is the answer (D5): the tab's errors, or its failure.
      // A destroyed relay answers so, through `relayErrorResponse`.
      const live = await liveRelayRead<ConsoleErrorsResult | GroupedResult>(
        'getConsoleErrors',
        cleaned,
        routing,
        (result) => {
          // Keep the DATA and its read time (ungrouped only), for a later read
          // that gets no live answer.
          if (!isGrouped && result && typeof result === 'object') {
            scope.cache.consoleErrors = { data: result, readAt: Date.now() };
          }
          return success(result as ConsoleErrorsResult | GroupedResult);
        }
      );
      if (live.kind === 'answer') return live.response;
      // No live answer: the last ungrouped read, marked as the cache's with its
      // age. A pinned scope's cache is its own and empty, so a pinned tab that
      // did not answer is its error. With nothing cached the answer is the
      // failure — never `{ errors: [] }`, which reads as "no errors" from a
      // relay that could not look.
      const cached = scope.cache.consoleErrors;
      if (!isGrouped && cached) {
        return success(cached.data as ConsoleErrorsResult, {
          ...cacheFallbackMeta('getConsoleErrors', live.cause, 'the last console-errors read'),
          cacheAgeMs: Date.now() - cached.readAt,
        });
      }
      return noLiveAnswerResponse(live, routing?.ownerCheck);
    },

    async clearConsoleErrors(context) {
      return relayCommand('clearConsoleErrors', {}, ctxOpts(context));
    },

    // ========================================================================
    // AI-Native
    // ========================================================================

    async aiSearch(criteria, context) {
      return relayCommand('aiSearch', criteria, ctxOpts(context));
    },

    async aiFind(request, context) {
      return relayCommand('aiFind', request, ctxOpts(context));
    },

    async aiExecute(request, context) {
      return relayCommand('aiExecute', request, ctxOpts(context));
    },

    // A malformed assertion request is refused HERE, typed
    // (UB-VALIDATION-ERROR), before anything is queued: the tab would refuse
    // it too, but its failure crosses the relay as a message alone, so its
    // code would arrive as a generic command failure.
    async aiAssert(request, context) {
      try {
        normalizeAssertion(request);
      } catch (err) {
        if (isAssertionRequestError(err)) return error(err.message, err.code);
        throw err;
      }
      return relayCommand('aiAssert', request, ctxOpts(context));
    },

    async aiAssertBatch(request, context) {
      try {
        normalizeAssertionBatch(request);
      } catch (err) {
        if (isAssertionRequestError(err)) return error(err.message, err.code);
        throw err;
      }
      return relayCommand('aiAssertBatch', request, ctxOpts(context));
    },

    async getSemanticSnapshot(options, context) {
      const { cleaned } = extractTabRouting(options ?? {});
      const scope = requestScope(options, context);
      const routing = routedTo(scope.userId, scope.tabId);
      // A live answer is the answer (D5); the cache answers only when there
      // was none, marked as the cache's. A pinned scope's cache is empty.
      // The answer names its tab (`_meta.answeredBy`), so a caller can pin
      // the `GET /ai/diff` that passes this snapshot's id to the tab whose
      // history holds it.
      let answeringTab: string | null = null;
      const live = await liveRelayRead<SemanticSnapshot>(
        'getSemanticSnapshot',
        cleaned,
        {
          ...routing,
          onAnsweredBy: (tabId) => {
            answeringTab = tabId;
          },
        },
        (result) => {
          scope.cache.semanticSnapshot = {
            data: result as SemanticSnapshot,
            readAt: Date.now(),
            answeredBy: answeringTab,
          };
          return success(result as SemanticSnapshot, answeredByMeta(answeringTab));
        }
      );
      if (live.kind === 'answer') return live.response;
      const cachedSemantic = scope.cache.semanticSnapshot;
      if (cachedSemantic) {
        return success(cachedSemantic.data, {
          ...cacheFallbackMeta('getSemanticSnapshot', live.cause, 'the last semantic snapshot'),
          cacheAgeMs: Date.now() - cachedSemantic.readAt,
          ...answeredByMeta(cachedSemantic.answeredBy),
        });
      }
      return noLiveAnswerResponse(live, routing?.ownerCheck);
    },

    async getSemanticDiff(query, context) {
      // The page's diff door is the only reader of `since`
      // (`../ai/semantic-diff-door.ts`). The answer names the tab whose
      // history it is (`relayCommandNamingTab`).
      return relayCommandNamingTab('getSemanticDiff', { since: query?.since }, ctxOpts(context));
    },

    async getPageSummary(context) {
      return relayCommand('getPageSummary', {}, ctxOpts(context));
    },

    async getScreenAnalysis(context) {
      return relayCommand('getScreenAnalysis', {}, ctxOpts(context));
    },

    // ========================================================================
    // Change Tracking
    // ========================================================================

    async executeWithDiff(request, context) {
      return relayCommand('executeWithDiff', request, ctxOpts(context));
    },

    async waitForChange(request, context) {
      return relayCommand('waitForChange', request, ctxOpts(context));
    },

    async categorizeLastDiff(context) {
      return relayCommandNamingTab('categorizeLastDiff', {}, ctxOpts(context));
    },

    async getScopedDiff(request, context) {
      return relayCommandNamingTab('getScopedDiff', request, ctxOpts(context));
    },

    async summarizeDiff(request, context) {
      return relayCommandNamingTab('summarizeDiff', request, ctxOpts(context));
    },

    async analyzeStructuredChanges(request, context) {
      return relayCommandNamingTab('analyzeStructuredChanges', request, ctxOpts(context));
    },

    // ========================================================================
    // Change Buffer
    // ========================================================================

    async enableChangeBuffer(context) {
      return relayCommand('enableChangeBuffer', {}, ctxOpts(context));
    },

    async disableChangeBuffer(context) {
      return relayCommand('disableChangeBuffer', {}, ctxOpts(context));
    },

    async drainChangeBuffer(context) {
      return relayCommand('drainChangeBuffer', {}, ctxOpts(context));
    },

    async getChangeBufferSize(context) {
      return relayCommand('getChangeBufferSize', {}, ctxOpts(context));
    },

    // ========================================================================
    // Snapshot Bookmarks
    // ========================================================================

    async saveBookmark(request, context) {
      return relayCommand('saveBookmark', request, ctxOpts(context));
    },

    async getBookmark(name, context) {
      return relayCommand('getBookmark', { name }, ctxOpts(context));
    },

    async deleteBookmark(name, context) {
      return relayCommand('deleteBookmark', { name }, ctxOpts(context));
    },

    async listBookmarks(context) {
      return relayCommand('listBookmarks', {}, ctxOpts(context));
    },

    async diffFromBookmark(name, context) {
      return relayCommand('diffFromBookmark', { name }, ctxOpts(context));
    },

    // ========================================================================
    // Semantic Search
    // ========================================================================

    async aiSemanticSearch(criteria, context) {
      // Refused, typed, before anything is queued: a tab's failure crosses the
      // relay as its message alone (see `SemanticSearchRequestError`).
      try {
        assertSemanticSearchCriteria(criteria);
      } catch (err) {
        if (isSemanticSearchRequestError(err)) return error(err.message, err.code);
        throw err;
      }
      return relayCommand('aiSemanticSearch', criteria, ctxOpts(context));
    },

    // ========================================================================
    // State Management
    // ========================================================================

    async getStates(context) {
      return relayWithFallback('getStates', {}, [], context);
    },

    async getState(id, context) {
      return relayCommand('getState', { id }, ctxOpts(context));
    },

    async getActiveStates(context) {
      return relayWithFallback('getActiveStates', {}, [], context);
    },

    async activateState(id, context) {
      return relayCommand('activateState', { id }, ctxOpts(context));
    },

    async deactivateState(id, context) {
      return relayCommand('deactivateState', { id }, ctxOpts(context));
    },

    async getStateGroups(context) {
      return relayWithFallback('getStateGroups', {}, [], context);
    },

    async activateStateGroup(id, context) {
      return relayCommand('activateStateGroup', { id }, ctxOpts(context));
    },

    async deactivateStateGroup(id, context) {
      return relayCommand('deactivateStateGroup', { id }, ctxOpts(context));
    },

    async getTransitions(context) {
      return relayWithFallback('getTransitions', {}, [], context);
    },

    async canExecuteTransition(id, context) {
      return relayCommand('canExecuteTransition', { id }, ctxOpts(context));
    },

    async executeTransition(id, context) {
      return relayCommand('executeTransition', { id }, ctxOpts(context));
    },

    async findPath(request, context) {
      return relayCommand('findPath', request, ctxOpts(context));
    },

    async navigateTo(request, context) {
      return relayCommand('navigateTo', request, ctxOpts(context));
    },

    async getStateSnapshot(context) {
      return relayWithFallback(
        'getStateSnapshot',
        {},
        {
          timestamp: Date.now(),
          activeStates: [],
          states: [],
          groups: [],
          transitions: [],
        },
        context
      );
    },

    // ========================================================================
    // Intent
    // ========================================================================

    async executeIntent(request, context) {
      return relayCommand('executeIntent', request, ctxOpts(context));
    },

    // `POST /control/intent/:name/execute`. Only the intent, its params and
    // the routing fields the adapter spliced into the body (lifted by
    // `extractTabRouting`) travel; nothing else in the body does.
    async executeNamedIntent(name, request, context) {
      const body = (request ?? {}) as Record<string, unknown>;
      const routing = Object.fromEntries(
        ['tabId', 'targetTabId', '__callerUserId']
          .filter((k) => typeof body[k] === 'string')
          .map((k) => [k, body[k]])
      );
      return relayCommand(
        'executeIntent',
        { ...routing, intentId: name, params: request?.params },
        ctxOpts(context)
      );
    },

    async findIntent(request, context) {
      return relayCommand('findIntent', request, ctxOpts(context));
    },

    async listIntents(context) {
      return relayWithFallback('listIntents', {}, [], context);
    },

    async registerIntent(intent, context) {
      return relayCommand('registerIntent', intent, ctxOpts(context));
    },

    async executeIntentFromQuery(request, context) {
      return relayCommand('executeIntentFromQuery', request, ctxOpts(context));
    },

    async deleteIntent(name, context) {
      return relayCommand('deleteIntent', { name }, ctxOpts(context));
    },

    // ========================================================================
    // Recovery
    // ========================================================================

    async attemptRecovery(request, context) {
      return relayCommand('attemptRecovery', request, ctxOpts(context));
    },

    // ========================================================================
    // Cross-App Analysis
    // ========================================================================

    async analyzePageData(context) {
      return relayCommand('analyzePageData', {}, ctxOpts(context));
    },

    async analyzePageRegions(context) {
      return relayCommand('analyzePageRegions', {}, ctxOpts(context));
    },

    async analyzeStructuredData(context) {
      return relayCommand('analyzeStructuredData', {}, ctxOpts(context));
    },

    async crossAppCompare(request, context) {
      return relayCommand('crossAppCompare', request, ctxOpts(context));
    },

    // ========================================================================
    // Page Navigation
    // ========================================================================

    async pageRefresh(context) {
      return relayCommand('pageRefresh', {}, ctxOpts(context));
    },

    async pageNavigate(request, context) {
      const { targetTabId, ...payload } = request as unknown as Record<string, unknown> & {
        targetTabId?: string;
      };
      // Reject dangerous URL protocols before relaying to the browser.
      // A javascript: or data: URL relayed to the browser executes arbitrary JS
      // and can permanently break the SSE relay connection.
      const url = (payload as { url?: string }).url;
      if (!url) {
        return error('URL is required', 'INVALID_REQUEST');
      }
      // The relay-only FORMAT rule: a URL that is not absolute must be a
      // root-relative path. (The page resolves a bare `settings` against
      // itself; the relay has no page to resolve it against.)
      if (!isAbsoluteUrl(url) && !url.startsWith('/')) {
        return error(
          'Invalid URL format. Only http, https, and relative paths starting with "/" are allowed.',
          'INVALID_URL_FORMAT'
        );
      }
      // Then the one navigation URL gate (`../core/navigation-url.ts`).
      const verdict = checkNavigationUrl(url, RELAY_NAVIGATION_BASE);
      if (!verdict.ok) return error(verdict.message, verdict.code);
      return relayCommand('pageNavigate', payload, { targetTabId, context });
    },

    async pageGoBack(context) {
      return relayCommand('pageGoBack', {}, ctxOpts(context));
    },

    async pageGoForward(context) {
      return relayCommand('pageGoForward', {}, ctxOpts(context));
    },

    async pageEvaluate(request: unknown, context) {
      return relayCommand('pageEvaluate', request, ctxOpts(context));
    },

    async pageScroll(request: unknown, context) {
      return relayCommand('pageScroll', request, ctxOpts(context));
    },

    // In-situ asset override — the browser-side dispatcher enforces the
    // dev-controls gate; a tab that has not opted in answers
    // `capability_unavailable_in_build`.
    //
    // Relay budget: the page-side waits (an apply's `decodeTimeoutMs`, a
    // restore's `verifyTimeoutMs`) are fitted below the relay's command
    // timeout (`relay.commandBudgetMs`: min of wsTimeoutMs 10 s / sseTimeoutMs
    // 8 s by default) minus MEDIA_OVERRIDE_TRANSPORT_HEADROOM_MS (2 s): an
    // absent wait is filled (6 s by default), a larger one is refused, so a
    // slow swap answers with its typed DECODE_TIMEOUT + rollback, or an
    // unverified restore, instead of a bare relay timeout.
    async mediaOverride(request: unknown, context) {
      const fit = fitMediaOverrideBudget('apply', request, relayCommandBudgetMs());
      if (!fit.ok) return error(fit.error, 'INVALID_REQUEST');
      return relayCommand('mediaOverride', fit.payload, ctxOpts(context));
    },

    async mediaOverrideRestore(request: unknown, context) {
      const fit = fitMediaOverrideBudget('restore', request, relayCommandBudgetMs());
      if (!fit.ok) return error(fit.error, 'INVALID_REQUEST');
      return relayCommand('mediaOverrideRestore', fit.payload, ctxOpts(context));
    },

    async mediaOverrideList(context) {
      return relayCommand('mediaOverrideList', {}, ctxOpts(context));
    },

    // Text visibility — a dev control too; the tab enforces the gate. Hide
    // and show are synchronous on the page (no decode or load wait), so the
    // relay's command timeout needs no budget fitting.
    async textVisibility(request: unknown, context) {
      return relayCommand('textVisibility', request ?? {}, ctxOpts(context));
    },

    // ========================================================================
    // Annotations
    // ========================================================================

    async getAnnotations(context) {
      return relayWithFallback('getAnnotations', {}, {}, context);
    },

    async getAnnotation(id, context) {
      return relayCommand('getAnnotation', { id }, ctxOpts(context));
    },

    async setAnnotation(id, annotation, context) {
      return relayCommand('setAnnotation', { id, annotation }, ctxOpts(context));
    },

    async deleteAnnotation(id, context) {
      return relayCommand('deleteAnnotation', { id }, ctxOpts(context));
    },

    async importAnnotations(config, context) {
      return relayCommand('importAnnotations', config, ctxOpts(context));
    },

    async exportAnnotations(context) {
      return relayCommand('exportAnnotations', {}, ctxOpts(context));
    },

    async getAnnotationCoverage(context) {
      return relayCommand('getAnnotationCoverage', {}, ctxOpts(context));
    },

    // ========================================================================
    // Clipboard (relayed to browser for gesture-based access)
    // ========================================================================

    /**
     * @deprecated Use {@link setClipboard} instead. `clipboardWrite()` is a
     * back-compat alias that forwards to `setClipboard()`. The runner only
     * dispatches the `setClipboard` action.
     * Will be removed in a future major version.
     */
    async clipboardWrite(request: unknown, context) {
      return handlers.setClipboard(request as Parameters<typeof handlers.setClipboard>[0], context);
    },

    /**
     * @deprecated Use {@link getClipboard} instead. `clipboardRead()` is a
     * back-compat alias that forwards to `getClipboard()`. The runner only
     * dispatches the `getClipboard` action.
     * Will be removed in a future major version.
     */
    async clipboardRead(context) {
      return handlers.getClipboard(context);
    },

    // ========================================================================
    // Performance Diagnostics
    // ========================================================================

    async getPerformanceEntries(context) {
      return relayCommand('getPerformanceEntries', {}, ctxOpts(context));
    },

    async clearPerformanceEntries(context) {
      return relayCommand('clearPerformanceEntries', {}, ctxOpts(context));
    },

    async getBrowserEvents(params, context) {
      return relayCommand('getBrowserEvents', params ?? {}, ctxOpts(context));
    },

    async getTimeline(params, context) {
      return relayCommand('getTimeline', params ?? {}, ctxOpts(context));
    },

    // ========================================================================
    // Health & Error Debugging
    // ========================================================================

    async getHealthReport(params, context) {
      return relayCommand('getHealthReport', params ?? {}, ctxOpts(context));
    },

    async getNetworkChains(params, context) {
      return relayCommand('getNetworkChains', params ?? {}, ctxOpts(context));
    },

    async startErrorSession(request, context) {
      return relayCommand('startErrorSession', request, ctxOpts(context));
    },

    async endErrorSession(context) {
      return relayCommand('endErrorSession', {}, ctxOpts(context));
    },

    async getErrorSessions(context) {
      return relayCommand('getErrorSessions', {}, ctxOpts(context));
    },

    async captureErrorBaseline(request, context) {
      return relayCommand('captureErrorBaseline', request, ctxOpts(context));
    },

    async compareErrorBaseline(request, context) {
      return relayCommand('compareErrorBaseline', request, ctxOpts(context));
    },

    async getErrorSnapshots(params, context) {
      return relayCommand('getErrorSnapshots', params ?? {}, ctxOpts(context));
    },

    async getErrorReport(context) {
      return relayCommand('getErrorReport', {}, ctxOpts(context));
    },

    // ========================================================================
    // Design Review
    // ========================================================================

    async getElementStyles(id, context) {
      return relayCommand('getElementStyles', { id }, ctxOpts(context));
    },

    async getElementStateStyles(id, request, context) {
      // Refuse a bad state list HERE, before any tab is consulted (as
      // waitForElementRegistered does): a tab running an older SDK would drop
      // an unknown name silently, and "no tab connected" would hide the
      // caller's mistake.
      const invalid = invalidStatesMessage(request?.states);
      if (invalid) return error(invalid, 'VALIDATION_ERROR');
      // A `null` list means the default; it is dropped rather than forwarded,
      // so a tab on an older SDK applies its own default instead of throwing.
      const states = request?.states ?? undefined;
      return relayCommand(
        'getElementStateStyles',
        { id, ...(states ? { states } : {}) },
        ctxOpts(context)
      );
    },

    async getDesignSnapshot(request, context) {
      return relayCommand('getDesignSnapshot', request ?? {}, ctxOpts(context));
    },

    // Both mutate the root width under the page's root-width lock, whose
    // deadline is fitted under this relay's command timeout: a capture stops
    // (and restores the page) before the caller is told "timeout", and a
    // queued constraint is refused rather than landing after it.
    async getResponsiveSnapshots(request, context) {
      return relayCommand('getResponsiveSnapshots', fitRootWidthBudget(request), ctxOpts(context));
    },

    async setViewportConstraints(request, context) {
      return relayCommand('setViewportConstraints', fitRootWidthBudget(request), ctxOpts(context));
    },

    async runDesignAudit(request, context) {
      return relayCommand('runDesignAudit', request ?? {}, ctxOpts(context));
    },

    async loadStyleGuide(request, context) {
      return relayCommand('loadStyleGuide', request, ctxOpts(context));
    },

    async getStyleGuide(context) {
      return relayCommand('getStyleGuide', {}, ctxOpts(context));
    },

    async clearStyleGuide(context) {
      return relayCommand('clearStyleGuide', {}, ctxOpts(context));
    },

    async inferStyleGuide(request, context) {
      return relayCommand('inferStyleGuide', request ?? {}, ctxOpts(context));
    },

    async diffDesignTokens(request, context) {
      return relayCommand('diffDesignTokens', request ?? {}, ctxOpts(context));
    },

    async compareDesigns(request, context) {
      return relayCommand('compareDesigns', request ?? {}, ctxOpts(context));
    },

    async styleFingerprint(request, context) {
      return relayCommand('styleFingerprint', request ?? {}, ctxOpts(context));
    },

    // ========================================================================
    // Quality Evaluation
    // ========================================================================

    async evaluateQuality(request, context) {
      return relayCommand('evaluateQuality', request ?? {}, ctxOpts(context));
    },

    async getQualityContexts(context) {
      return relayCommand('getQualityContexts', {}, ctxOpts(context));
    },

    async saveBaseline(request, context) {
      return relayCommand('saveBaseline', request ?? {}, ctxOpts(context));
    },

    async diffBaseline(request, context) {
      return relayCommand('diffBaseline', request ?? {}, ctxOpts(context));
    },

    // ========================================================================
    // Form State Awareness
    // ========================================================================

    async getForms(context) {
      return relayCommand('getForms', {}, ctxOpts(context));
    },

    async fillForm(request, context) {
      return relayCommand('fillForm', request, ctxOpts(context));
    },

    async snapshotForms(context) {
      return relayCommand('snapshotForms', {}, ctxOpts(context));
    },

    async diffForms(request, context) {
      return relayCommand('diffForms', request, ctxOpts(context));
    },

    // ========================================================================
    // Clipboard
    // ========================================================================

    async getClipboard(context) {
      return relayCommand('getClipboard', {}, ctxOpts(context));
    },

    async setClipboard(request, context) {
      return relayCommand('setClipboard', request, ctxOpts(context));
    },

    // ========================================================================
    // Network Request Monitoring
    // ========================================================================

    async getNetworkRequests(params, context) {
      return relayCommand('getNetworkRequests', params ?? {}, ctxOpts(context));
    },

    async getNetworkRequestsInFlight(context) {
      return relayCommand('getNetworkRequestsInFlight', {}, ctxOpts(context));
    },

    async waitForNetworkRequest(request, context) {
      return relayCommand('waitForNetworkRequest', request, ctxOpts(context));
    },

    async getNetworkRequest(id, context) {
      return relayCommand('getNetworkRequest', { id }, ctxOpts(context));
    },

    // ========================================================================
    // State Summary (Phase 1.3, plan 2026-05-03)
    // ========================================================================

    async getStateSummary(context?: HandlerContext): Promise<APIResponse<StateSummary>> {
      const scope = scopeOf(context?.callerUserId, context?.targetTabId);
      // A PINNED summary is synthesized from the pinned tab alone: its scope
      // starts empty (`scopeOf`), so its snapshot and console errors are read
      // live from that tab rather than from the caller's cache, which holds
      // whichever of the caller's tabs answered last (finding 3df6267e).
      // A pinned tab that cannot be read answers its routing or timeout
      // error, as every pinned read does, never a summary of nothing.
      // Why the pinned tab's console errors are UNKNOWN, when they are.
      let pinnedErrorsUnmeasured: string | null = null;
      if (scope.tabId !== undefined) {
        let pinnedAnsweredBy: string | null = null;
        const live = await relayCommand<ControlSnapshot>(
          'getControlSnapshot',
          {},
          {
            ...routedTo(scope.userId, scope.tabId),
            onAnsweredBy: (tabId) => {
              pinnedAnsweredBy = tabId;
            },
          }
        );
        if (!live.success) return live as unknown as APIResponse<StateSummary>;
        if (!isControlSnapshot(live.data)) {
          warnMalformedSnapshot(live.data);
          return error(MALFORMED_SNAPSHOT_MESSAGE);
        }
        scope.cache.controlSnapshot = live.data;
        scope.cache.controlSnapshotAnsweredBy = pinnedAnsweredBy;
        scope.cache.filled = true;
        // The pinned tab's console errors, classified by the one rule every
        // relay read follows (`liveRelayRead`): a successful object answer is
        // cached for this request (a pinned scope's cache is its own, and
        // never the caller's), and anything else leaves `hasErrors` UNKNOWN
        // with why. The tab's own failure — a capture-less tab answers
        // `CAPTURE_UNAVAILABLE: …`, REJECTED in production (the in-page
        // client posts it as a failure, the relay raises a
        // `TabReportedFailure`) or RESOLVED as `{ success: false }` on a
        // bus / legacy path — is a live answer: its message is the reason.
        const errorsRead = await liveRelayRead<unknown>(
          'getConsoleErrors',
          {},
          routedTo(scope.userId, scope.tabId),
          (result) => {
            if (result && typeof result === 'object') {
              scope.cache.consoleErrors = { data: result, readAt: Date.now() };
            }
            return success(result);
          }
        );
        if (errorsRead.kind === 'no_live_answer') {
          pinnedErrorsUnmeasured = `the pinned tab did not answer getConsoleErrors (${errorsRead.cause}), so its console errors are UNKNOWN (not zero)`;
        } else if (!errorsRead.response.success) {
          const failure = errorsRead.response.error;
          // A missing instrument already says what is UNKNOWN in its own
          // `CAPTURE_UNAVAILABLE: …` words, so it travels verbatim; any other
          // failure (a routing or owner refusal) is wrapped so the reason
          // still names the read and what it leaves unmeasured.
          pinnedErrorsUnmeasured = !failure
            ? 'the pinned tab answered getConsoleErrors with a failure and no message, so its console errors are UNKNOWN (not zero)'
            : instrumentUnavailableCode(failure)
              ? failure
              : `the pinned tab's getConsoleErrors failed (${failure}), so its console errors are UNKNOWN (not zero)`;
        }
      }
      // The snapshot's provenance, as every snapshot-cache reader reports it.
      // A pinned summary just read its tab live.
      let meta: SnapshotCacheMeta = { stale: false, cacheAgeMs: 0 };
      if (scope.tabId === undefined) {
        // An unpinned summary reuses the caller's cached snapshot — the same
        // data a fresh `/control/snapshot` call would synthesize, without the
        // round-trip; the point of state-summary is to skip the five separate
        // calls a caller would otherwise make. But a cache no tab ever filled
        // is the empty seed, not a measurement, so the tab is read once then
        // (`Recency.Any` accepts any filled cache as-is), and a summary no tab
        // could measure is the relay's refusal, never `visibleElementCount: 0`.
        // The refusal comes before the idle round-trip below.
        const outcome = await refreshSnapshotIfNeeded(scope, Recency.Any, !scope.cache.filled);
        const answer = snapshotCacheAnswer(cacheView(scope), outcome);
        if (answer.kind === 'failure') return answer.response;
        meta = answer.meta;
      }
      const snapshot = scope.cache.controlSnapshot as ControlSnapshot & {
        route?: string;
        activeTab?: string;
      };
      // The tab this snapshot is from, read with it: the cache may be refilled
      // by another read while the idle status below is awaited.
      const snapshotAnsweredBy = scope.cache.controlSnapshotAnsweredBy;
      const visibleElementCount = snapshot.elements.reduce((acc, el) => {
        const state = el.state as
          | {
              rect?: { width: number; height: number };
              visible?: boolean;
              visibilityReason?: string;
            }
          | undefined;
        const rect = state?.rect;
        const hasLayout = !!rect && (rect.width > 0 || rect.height > 0);
        const isVisible = state?.visible !== false && !isVisibilityUnmeasured(state);
        return acc + (hasLayout && isVisible ? 1 : 0);
      }, 0);
      const visibilityUnmeasuredCount = countLaidOutUnmeasured(snapshot.elements);
      const modalOpen = (snapshot.modalStack?.count ?? 0) > 0;

      // hasErrors: from the console-errors read this scope holds (the pinned
      // tab's, read above, or the caller's cache). An unpinned summary does
      // NOT trigger a fresh round-trip — state-summary's contract is
      // "synthesize from what we already have", not "make extra calls" — so
      // with nothing cached the buffer was not measured: `null` plus why,
      // never a default `false`.
      let hasErrors: boolean | null = null;
      let hasErrorsUnmeasuredReason: string | null = null;
      const cached = scope.cache.consoleErrors?.data as
        | { count?: unknown; errors?: unknown }
        | undefined;
      if (pinnedErrorsUnmeasured !== null) {
        hasErrorsUnmeasuredReason = pinnedErrorsUnmeasured;
      } else if (!cached) {
        hasErrorsUnmeasuredReason =
          scope.tabId !== undefined
            ? 'the pinned tab answered getConsoleErrors with no errors object, so its console errors are UNKNOWN (not zero)'
            : 'no console-errors read is cached for this caller, so its console errors are UNKNOWN (not zero)';
      } else if (typeof cached.count === 'number') {
        hasErrors = cached.count > 0;
      } else if (Array.isArray(cached.errors)) {
        hasErrors = cached.errors.length > 0;
      } else {
        hasErrorsUnmeasuredReason =
          'the console-errors read carries neither a numeric count nor an errors array, so its console errors are UNKNOWN (not zero)';
      }

      // idleSignals: the relay doesn't cache idle status, but a single
      // round-trip is still cheaper than four. Fall back to null on error
      // so callers can detect "idle detection unavailable" without 500ing.
      let idleSignals: StateSummary['idleSignals'] = null;
      try {
        const idleResp = await relayCommand<NonNullable<StateSummary['idleSignals']>>(
          'getIdleStatus',
          {},
          ctxOpts(context)
        );
        if (idleResp.success && idleResp.data) idleSignals = idleResp.data;
      } catch {
        idleSignals = null;
      }

      return success(
        {
          visibleElementCount,
          visibilityUnmeasuredCount,
          modalOpen,
          hasErrors,
          hasErrorsUnmeasuredReason,
          idleSignals,
          registeredComponents: snapshot.components.length,
          route: snapshot.route ?? null,
          activeTab: snapshot.activeTab ?? null,
        },
        // The summary is read off one tab's snapshot: name it when known.
        { ...meta, ...answeredByMeta(snapshotAnsweredBy) }
      );
    },

    // ========================================================================
    // Page Health Diagnostics
    // ========================================================================
    //
    // Pure data-over-snapshot analyzer (mirrors the runner's
    // `/control/page-health` handler step-for-step). The relay variant
    // computes the report server-side from the cached snapshot — no extra
    // round-trip to the browser tab is required because every input
    // (`state.visible`, `state.normalizedRect`, `category`, `classes`,
    // `state.textContent`) already lives in the snapshot relay maintains.

    // Occlusion sweep over the cached snapshot.
    //
    // The sweep is `buildVisibilityReport` in `./visibility-report`, the same
    // function the in-page handler calls. This variant only supplies different
    // inputs: the cached snapshot's elements and its `modalStack`, rather than
    // a live registry.
    //
    // Both surfaces run the SAME single arm — the `elementFromPoint` hit-test.
    // The in-page handler does not run a second, geometric one: that model
    // lives in ui-bridge-auto, which depends on this package, so importing it
    // would make the two mutually dependent. Relay findings are therefore
    // equivalent to the in-page endpoint's over the same snapshot, not a
    // subset of them.
    //
    // (This comment previously claimed the in-page handler ran "both arms" and
    // that relay findings were a SUBSET of it. Neither was ever true. The two
    // implementations were hand-duplicated, so nothing forced the description
    // to track the code; sharing one function is what fixes that.)
    //
    // The hit-test survives the trip because the page already ran it and
    // stamped `occludedBy` / `occludedPct` / `clippedPct` onto each element's state, so this
    // is a projection of a measurement, not a re-derivation of one.
    async visibility(
      params?: {
        minRatio?: number;
        includeExpected?: boolean;
        recency?: string;
      },
      context?: HandlerContext
    ) {
      const scope = requestScope(params, context);
      try {
        // Populate the cache before reading it. Every other cache-reading
        // handler here (`getElements`, `rankElements`, `getComponents`, …)
        // refreshes first; `visibility` did not, so it answered from whatever
        // snapshot an EARLIER call happened to leave behind — and from the
        // pristine empty one when it was called first. That is the normal case
        // for an autonomous audit, which has no reason to take a snapshot
        // before asking whether anything is covered.
        //
        // The failure shape is the bad one: not an error a caller notices, but
        // `verdict: "unknown_empty_registry"` against a live page with a full
        // registry — an UNKNOWN that reads like a considered answer, produced
        // for a reason that has nothing to do with the page. The verdict field
        // exists so UNKNOWN is not mistaken for a PASS; this made it mean
        // "nobody asked the browser" instead.
        //
        // Measured end-to-end against a real Chromium tab driven through
        // `@qontinui/ui-bridge-headless`: /control/discover reported 23
        // registered elements while /control/visibility reported 0 on the very
        // same page. With the refresh, the same first call reports 25 and the
        // expected findings.
        const recency = resolveRecency(params);
        const outcome = await refreshSnapshotIfNeeded(
          scope,
          recency,
          scope.cache.controlSnapshot.elements.length === 0
        );
        const visibilityRefusal = pinnedRefreshRefusal(scope);
        if (visibilityRefusal) return visibilityRefusal;

        const snapshot = scope.cache.controlSnapshot as ControlSnapshot;
        const elements = (snapshot?.elements ?? []) as Array<{
          id: string;
          label?: string;
          state?: {
            occludedBy?: string;
            occludedPct?: number;
            clippedPct?: number;
            clipScrollable?: boolean;
            textContent?: string;
            visibilityReason?: string;
          };
        }>;

        // Report WHICH snapshot the finding came from. This endpoint's whole
        // contract is that an UNKNOWN must not read as a PASS; a `clear`
        // derived from a snapshot the relay could not refresh is exactly
        // that trap, so the answer carries `stale` and, when the cache
        // answered for want of a live snapshot, the fallback marker. A tab
        // that answered the refresh with a failure is that failure.
        return answerFromSnapshotCache(cacheView(scope), outcome, () =>
          buildVisibilityReport({
            elements: elements.map((el) => ({
              id: el.id,
              label: el.label,
              occludedBy: el.state?.occludedBy,
              occludedPct: el.state?.occludedPct,
              // Stamped by the page beside `occludedBy`, so the relay reads the
              // page's clip measurement rather than re-deriving one.
              clippedPct: el.state?.clippedPct,
              clipScrollable: el.state?.clipScrollable,
              textContent: el.state?.textContent,
              visibilityReason: el.state?.visibilityReason,
            })),
            modalContext: snapshot?.modalStack,
            minRatio: params?.minRatio,
            includeExpected: params?.includeExpected,
          })
        );
      } catch (err) {
        return error((err as Error).message, 'VISIBILITY_ERROR');
      }
    },

    // Answers `Observation<PageHealthValue>` over the relay's cached
    // snapshot, refreshed first exactly as `visibility` is: answering from a
    // never-refreshed cache would analyze the pristine empty snapshot and
    // describe "nobody asked the browser", not the page. What the refresh
    // could not fix stays visible: a failed refresh over an empty cache is
    // `unknown{app_unreachable}` when the tab could not be reached and
    // `unknown{input_missing}` when it answered a malformed snapshot (no
    // `elements` array — never cached, see `isControlSnapshot`). Over a
    // populated cache it is `unknown{stale_input}`: analyzing the cached
    // snapshot would answer `measured` about a page the relay could not look
    // at now. `provenance.observedAt` is the cached snapshot's own (old)
    // timestamp, with `_meta` carrying the stale flag.
    async pageHealth(context?: HandlerContext) {
      const scope = scopeOf(context?.callerUserId, context?.targetTabId);
      try {
        // Both cache-write sites validate the snapshot (`isControlSnapshot`),
        // so `elements` is an array; it is still read through `Array.isArray`
        // because an unknown is an answer and a throw here is not one.
        const cachedElements = (scope.cache.controlSnapshot as { elements?: unknown }).elements;
        // A cache already marked stale (a DOM change event, or another call's
        // failed fetch) is refreshed too, so `stale_input` below means the
        // refresh this call made (or awaited) failed, not an older attempt's.
        const outcome = await refreshSnapshotIfNeeded(
          scope,
          resolveRecency(undefined),
          !Array.isArray(cachedElements) ||
            cachedElements.length === 0 ||
            scope.cache.staleSince !== null
        );
        const healthRefusal = pinnedRefreshRefusal(scope);
        if (healthRefusal) return healthRefusal;
        const raw = scope.cache.controlSnapshot as {
          elements?: unknown;
          components?: unknown;
          timestamp?: number;
          snapshotId?: unknown;
        };
        if (
          scope.cache.staleSince !== null &&
          Array.isArray(raw.elements) &&
          raw.elements.length === 0
        ) {
          const failure = scope.cache.lastRefreshFailure;
          return success(
            failure === 'malformed_response'
              ? pageHealthUnknown(
                  'input_missing',
                  `${MALFORMED_SNAPSHOT_MESSAGE}; the relay refused it and holds none cached`
                )
              : failure === 'live_failure'
                ? // The tab ANSWERED, with a failure: it was reached, so this is
                  // not `app_unreachable`; what produces the snapshot failed.
                  pageHealthUnknown(
                    'producer_failed',
                    `the browser tab answered the snapshot read with a failure (${refreshFailureMessage(outcome, scope)}) and the relay holds none cached`
                  )
                : pageHealthUnknown(
                    'app_unreachable',
                    'the relay could not fetch a snapshot from the browser tab and holds none cached'
                  ),
            staleMeta(scope)
          );
        }
        if (scope.cache.staleSince !== null) {
          // The refresh failed but a snapshot is cached: analyzing it would
          // answer `measured` about a page the relay could not look at now.
          return success(
            pageHealthUnknown(
              'stale_input',
              scope.cache.lastRefreshFailure === 'malformed_response'
                ? `${MALFORMED_SNAPSHOT_MESSAGE}; the relay refused it, and the cached snapshot is stale`
                : scope.cache.lastRefreshFailure === 'live_failure'
                  ? `the browser tab answered the snapshot read with a failure (${refreshFailureMessage(outcome, scope)}); the cached snapshot is stale`
                  : 'the relay could not refresh the snapshot from the browser tab; the cached one is stale',
              { observedAt: typeof raw.timestamp === 'number' ? raw.timestamp : null }
            ),
            staleMeta(scope)
          );
        }
        const pageWords = await relayedPageWords(scope);
        return success(
          diagnosePageHealth({ ...pageHealthInputFromSnapshot(raw), pageWords }),
          staleMeta(scope)
        );
      } catch (err) {
        // An unknown is an answer: never let a malformed cache turn into a
        // rejected handler.
        return success(
          pageHealthUnknown(
            'producer_failed',
            `relay page-health failed: ${err instanceof Error ? err.message : String(err)}`
          )
        );
      }
    },

    // ========================================================================
    // Idle Detection
    // ========================================================================

    async getIdleStatus(context) {
      return relayCommand('getIdleStatus', {}, ctxOpts(context));
    },

    async getIdleSignalStatus(signal, context) {
      return relayCommand('getIdleSignalStatus', { signal }, ctxOpts(context));
    },

    async waitForIdle(request, context) {
      return relayCommand('waitForIdle', fitIdleWait(request), ctxOpts(context));
    },

    async waitForSignalIdle(signal, request, context) {
      return relayCommand(
        'waitForSignalIdle',
        { signal, ...fitIdleWait(request) },
        ctxOpts(context)
      );
    },

    async waitForTargets(request, context) {
      return relayCommand('waitForTargets', fitIdleWait(request), ctxOpts(context));
    },

    // ========================================================================
    // Undo/Redo
    // ========================================================================

    async getUndoState(context) {
      return relayCommand('getUndoState', {}, ctxOpts(context));
    },

    async executeUndo(context) {
      return relayCommand('executeUndo', {}, ctxOpts(context));
    },

    async executeRedo(context) {
      return relayCommand('executeRedo', {}, ctxOpts(context));
    },

    // ========================================================================
    // API Discovery (server-only)
    // ========================================================================

    async getCapabilities(): Promise<APIResponse<CapabilitiesResponse>> {
      return success({
        version,
        categories: {
          control: {
            description: 'Element and component control',
            endpoints: [
              { method: 'GET', path: '/control/elements', description: 'List registered elements' },
              { method: 'GET', path: '/control/snapshot', description: 'Get control snapshot' },
              { method: 'POST', path: '/control/find', description: 'Find elements' },
              {
                method: 'POST',
                path: '/control/element/:id/action',
                description: 'Execute element action',
              },
            ],
          },
          ai: {
            description: 'AI-native search and execution',
            endpoints: [
              { method: 'POST', path: '/ai/search', description: 'Semantic element search' },
              {
                method: 'POST',
                path: '/ai/execute',
                description: 'Natural language action execution',
              },
              { method: 'POST', path: '/ai/assert', description: 'UI assertion' },
              { method: 'GET', path: '/ai/snapshot', description: 'Semantic snapshot' },
            ],
          },
          debug: {
            description: 'Debugging and diagnostics',
            endpoints: [
              { method: 'GET', path: '/debug/metrics', description: 'Server metrics' },
              { method: 'GET', path: '/control/health', description: 'Health report' },
              { method: 'GET', path: '/control/browser-events', description: 'Browser events' },
            ],
          },
        },
      });
    },

    // ========================================================================
    // Heartbeat (server-only)
    // ========================================================================

    async receiveHeartbeat() {
      relay.receiveHeartbeat();
      return success({ received: true });
    },

    // ========================================================================
    // Media Discovery & Analysis — removed in Phase 2 of the UI Bridge
    // Vision Pipeline (2026-05-13). The new `/vision/*` routes are
    // runner-direct (see the `visionCapture`/`visionAnnotate`/`visionDiff`/
    // `visionRaw`/`visionCacheStream`/`visionHealth` stubs above).
    // ========================================================================

    async getSpecs(context?: HandlerContext) {
      // The server-injected specs (options.specs), answered when the tab
      // could not be asked, or answered that it holds none.
      const injected =
        injectedSpecs.length > 0
          ? Object.fromEntries(injectedSpecs.map((spec) => [spec.specId, spec.config]))
          : undefined;
      const opts = ctxOpts(context);
      const live = await liveRelayRead<Record<string, unknown>>('getSpecs', {}, opts);
      if (live.kind === 'answer') {
        // A live failure (the tab's, a routing refusal, a destroyed relay) is
        // the answer, never overruled by the server's specs.
        const { response } = live;
        const empty = !response.data || Object.keys(response.data).length === 0;
        return response.success && empty && injected ? success(injected) : response;
      }
      if (injected) return success(injected);
      return noLiveAnswerWithDefault('getSpecs', {}, opts, live, {} as Record<string, unknown>);
    },

    async getElementHistory(elementId, options, context) {
      return relayWithFallback(
        'getElementHistory',
        { elementId, options },
        [] as unknown[],
        context
      );
    },

    // ========================================================================
    // Change Observation (push-based)
    // ========================================================================

    async getChangesSince(params, context) {
      // The change-event buffer (fed by `__pushChangeEvent`) names no tab or
      // user, so it is served to the unscoped caller only (§4.2).
      if (context?.callerUserId) {
        return {
          ...scopedCallerRefusal('The change-event buffer'),
          httpStatus: 403,
        } as unknown as APIResponse<{ events: DOMChangeEvent[]; count: number }>;
      }
      const since = params?.since ?? 0;
      const limit = params?.limit ?? 100;
      const events = changeEventBuffer.filter((e) => e.timestamp > since).slice(-limit);
      return success({ events, count: events.length });
    },

    // Tier 3.1 — relay to browser context so the JS SDK can do registry polling
    async waitForElementByCondition(request, context) {
      return relayCommand('waitForElementByCondition', request, ctxOpts(context));
    },

    // Testing-friendliness — relay route-change waits to the browser
    // context, which owns the ChangeTracker state.
    async waitForRouteChange(request, context) {
      return relayCommand('waitForRouteChange', request, ctxOpts(context));
    },
    async waitForElementRegistered(request, context) {
      // Refuse an empty predicate HERE, before any tab is consulted, so the
      // relay answers it with the same UB-VALIDATION-ERROR the server
      // handler gives — not the COMMAND_FAILED a browser-side throw would
      // become, and not a "no tab connected" that hides the caller's error.
      if (!predicateNamesAField(request?.predicate)) {
        return error(EMPTY_WAIT_PREDICATE_MESSAGE, 'INVALID_REQUEST');
      }
      return relayCommand('waitForElementRegistered', request, ctxOpts(context));
    },

    // Phase 2.1 (plan 2026-05-03) — relay element-predicate assertion to
    // the browser. The runtime dispatcher evaluates the predicate against
    // the live registry; we forward the verdict and re-stamp the 422
    // semantics so external consumers see the same status code regardless
    // of whether the in-process or relay path serves the request.
    async expectElement(id, request, context) {
      const relayed = await relayCommand<{
        passed: boolean;
        observedState: { registered: boolean; state: Record<string, unknown> | null } | null;
        durationMs: number;
      }>('expectElement', { id, request }, ctxOpts(context));
      if (!relayed.success || !relayed.data) return relayed;
      if (relayed.data.passed === false) {
        return {
          ...relayed,
          httpStatus: 422,
        };
      }
      return relayed;
    },

    // Phase 4.1 (plan 2026-05-03) — spawn-headless is a server-side-only
    // feature. The relay routes traffic between an external HTTP client
    // and a browser-resident SDK, so it has no business launching a
    // separate Chromium process. Return 501 so the route shows up in
    // capability advertisements without pretending to fulfill the contract.
    async spawnHeadless() {
      return {
        success: false,
        error:
          'spawn-headless is not supported on the relay transport. ' +
          'Call /control/sdk/spawn-headless against the in-process server ' +
          '(createHandlers) instead.',
        code: mapInternalErrorCode('HEADLESS_SPAWN_UNSUPPORTED_ON_RELAY'),
        timestamp: Date.now(),
        httpStatus: 501,
      };
    },

    // Tier 3.2 — relay batch to browser context. The page runs it through
    // `../control/control-batch.ts`; a failed or skipped step answers
    // `success: false`, which `relayCommand` lifts to a failure envelope that
    // keeps the batch body (every step result) under `data`.
    async controlBatch(request, context) {
      return relayCommand('controlBatch', request, ctxOpts(context));
    },

    // App-agnostic convenience endpoints
    async clickByText(request, context) {
      return relayCommand('clickByText', request, ctxOpts(context));
    },
    async clickBySelector(request, context) {
      return relayCommand('clickBySelector', request, ctxOpts(context));
    },
    async typeInto(request, context) {
      return relayCommand('typeInto', request, ctxOpts(context));
    },
    async readValue(request, context) {
      return relayCommand('readValue', request, ctxOpts(context));
    },
    async findByText(request, context) {
      return relayCommand('findByText', request, ctxOpts(context));
    },
    async sendKeysToPage(request, context) {
      return relayCommand('sendKeysToPage', request, ctxOpts(context));
    },

    // Diagnostics
    async getDiagnostics(context) {
      return relayCommand('getDiagnostics', {}, ctxOpts(context));
    },
    // The error-code catalog ships with the SDK: answered here, never relayed.
    async getDiagnosticsCatalog() {
      return success(diagnosticCatalog());
    },
    async getDiagnosticCode(code) {
      return diagnosticCodeResponse(code);
    },

    // Navigation adapter
    async getRoutes(context) {
      return relayCommand('getRoutes', {}, ctxOpts(context));
    },
    async navigateByAdapter(request, context) {
      // The page gates `page` too; refusing here means a dangerous URL never
      // reaches a tab (`../core/navigation-url.ts`).
      const page = (request as { page?: unknown } | undefined)?.page;
      if (typeof page !== 'string' || navigationPathForm(page) === '') {
        return error('navigateByAdapter: "page" must be a non-empty string', 'INVALID_REQUEST');
      }
      // The page's own gate (`checkNavigationTarget`): a bare route name is
      // checked as its path form, so the relay never refuses a name the page
      // accepts.
      const verdict = checkNavigationTarget(page, RELAY_NAVIGATION_BASE);
      if (!verdict.ok) return error(verdict.message, verdict.code);
      return relayCommand('navigateByAdapter', request, ctxOpts(context));
    },
  };

  // Expose render log entry addition for external use
  (handlers as unknown as Record<string, unknown>).__addRenderLogEntry = (
    entry: RenderLogEntry
  ) => {
    renderLogEntries.push(entry);
    while (renderLogEntries.length > MAX_ENTRIES) renderLogEntries.shift();
  };

  (handlers as unknown as Record<string, unknown>).__addRenderLogEntries = (
    entries: RenderLogEntry[]
  ) => {
    for (const entry of entries) {
      renderLogEntries.push(entry);
      while (renderLogEntries.length > MAX_ENTRIES) renderLogEntries.shift();
    }
  };

  // Expose push-based change observation for external wiring
  (handlers as unknown as Record<string, unknown>).__pushChangeEvent = pushChangeEvent;

  (handlers as unknown as Record<string, unknown>).__subscribeChanges = (
    callback: (event: DOMChangeEvent) => void
  ): (() => void) => {
    changeEventSubscribers.add(callback);
    return () => {
      changeEventSubscribers.delete(callback);
    };
  };

  return handlers;
}
