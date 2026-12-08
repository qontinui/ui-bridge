/**
 * UI Bridge Native Design Review Handlers
 *
 * HTTP handlers for the 8 design review endpoints.
 * Maps registered element styles to the web SDK's design data format.
 */

import type { NativeUIBridgeRegistry } from '../core/registry';
import type { APIResponse, ElementBoundReport, HandlerContext } from './types';
import type {
  ElementDesignData,
  NativeInteractionStateName,
  StateStyles,
  ResponsiveSnapshot,
} from '../design/design-types';
import {
  getNativeElementDesignData,
  captureNativeStateVariations,
  captureNativeResponsiveSnapshot,
} from '../design/design-inspector-native';
import {
  asDesignAuditCore,
  nativeAudit,
  type DesignAuditCoreModule,
  type NativeDesignAuditResponse,
  type NativeStyleGuideConfig,
} from './design-audit-native';

/**
 * The first `@qontinui/ui-bridge` release whose `./specs` entry carries
 * `parseEvaluateRequest`, which native `/design/evaluate` requires.
 */
const EVALUATE_PARSER_RELEASE = '0.58.0';

// Style guide and baseline stored in closure (same pattern as web SDK)
let loadedStyleGuide: NativeStyleGuideConfig | null = null;
let savedBaseline: unknown = null;

// The web SDK's shared design-audit core (optional peer dep, 0.59.0 or later)
let designAudit: DesignAuditCoreModule | null = null;

// Try to load quality evaluator from the web SDK (optional peer dep)
/** The quality-evaluator functions native calls (from `@qontinui/ui-bridge/specs`). */
export type QualityEvaluatorModule = {
  evaluateQuality: (
    elements: ElementDesignData[],
    viewport: { width: number; height: number },
    context?: unknown
  ) => unknown;
  listContexts: () => Array<{ name: string; description: string }>;
  /**
   * The web transports' `/design/evaluate` body parse (0.58.0 and later):
   * validates body, `elementIds`, `viewport`, `customContext` and `context`,
   * resolving the context against the loaded style guide, and throws an
   * error whose `code` is `INVALID_REQUEST`. Absent on an older SDK, whose
   * `/design/evaluate` native then refuses with `EVALUATOR_NOT_AVAILABLE`
   * rather than evaluate under a looser copy of the rules.
   */
  parseEvaluateRequest?: (
    request: unknown,
    styleGuide: unknown
  ) => { elementIds?: string[]; viewport?: { width: number; height: number }; context: unknown };
  createBaseline: (
    elements: ElementDesignData[],
    viewport: { width: number; height: number },
    label?: string
  ) => unknown;
  diffSnapshots: (baseline: unknown, current: ElementDesignData[]) => unknown;
};
let qualityEvaluator: QualityEvaluatorModule | null = null;

/**
 * The web SDK's pure style-inference functions (`@qontinui/ui-bridge/specs`,
 * 0.56.0 or later). The peer range admits older versions that load but lack them, so
 * availability is decided by the functions' presence, not by the `require`.
 */
export interface StyleInferenceModule {
  buildStyleInventory: (
    samples: Array<{ elementId: string; styles: Record<string, string> }>,
    options?: { rootFontSizePx?: number; customProperties?: Record<string, string> }
  ) => unknown;
  inferStyleGuideFromInventory: (
    inventory: unknown,
    options?: { maxPerCategory?: number; limits?: Record<string, number>; name?: string }
  ) => Record<string, unknown>;
  computeTokenDrift: (
    inventory: unknown,
    declared: { tokens?: unknown; customProperties?: Record<string, string | number> },
    options?: { colorDeltaE?: number; px?: number; maxListed?: number; rootFontSizePx?: number }
  ) => Record<string, unknown>;
  /** The web transports' body validation: throws an error whose `code` is `INVALID_REQUEST`. */
  parseInferBody: (request: unknown) => InferBodyLike;
  parseDriftBody: (request: unknown) => InferBodyLike & {
    tolerance: { colorDeltaE?: number; px?: number };
    maxListed?: number;
    source:
      | { kind: 'tokens'; tokens: unknown }
      | { kind: 'customProperties'; customProperties: Record<string, string | number> }
      | { kind: 'pageCustomProperties'; prefix: string }
      | { kind: 'loadedStyleGuide' };
  };
  loadedGuideTokens: (loadedGuide: { tokens?: unknown } | null | undefined) => unknown;
}

/** The sampling fields a parsed body carries (plus the infer-only options). */
interface InferBodyLike {
  scope: 'registered' | 'document';
  elementIds?: string[];
  maxElements: number;
  rootFontSizePx?: number;
  maxPerCategory?: number;
  limits?: Record<string, number>;
  name?: string;
}

let styleInference: StyleInferenceModule | null = null;

/**
 * The web SDK's pure design-compare functions (`@qontinui/ui-bridge/specs`).
 * The peer range admits older versions that load but lack them, so
 * availability is decided by the functions' presence, not by the `require`.
 * Body validation, the comparison and the fingerprint all run in the SDK, so
 * native answers with the web transports' model; native supplies only the
 * live capture.
 */
export interface DesignCompareModule {
  compareDesignSnapshots: (...args: unknown[]) => unknown;
  /** Project design data to a `ui-bridge/design-snapshot@1` envelope. */
  toCompareSnapshot: (
    elements: ElementDesignData[],
    context: {
      viewport?: { width: number; height: number } | null;
      scope?: 'registered' | 'document';
      elementCapReached?: boolean;
      rootFontSizePx?: number;
    }
  ) => unknown;
  answerDesignCompare: (request: unknown, capture: NativeLiveCapturer) => unknown;
  answerStyleFingerprint: (request: unknown, capture: NativeLiveCapturer) => unknown;
}

/** The `live` side the SDK asks native to capture. */
interface NativeLiveSpec {
  scope: 'registered' | 'document';
  elementIds?: string[];
  maxElements: number;
}

type NativeLiveCapturer = (live: NativeLiveSpec) => {
  snapshot: unknown;
  capture: Record<string, unknown>;
};

let designCompare: DesignCompareModule | null = null;

function asDesignCompare(specs: unknown): DesignCompareModule | null {
  const s = specs as Partial<DesignCompareModule> | null;
  return s &&
    typeof s.compareDesignSnapshots === 'function' &&
    typeof s.toCompareSnapshot === 'function' &&
    typeof s.answerDesignCompare === 'function' &&
    typeof s.answerStyleFingerprint === 'function'
    ? (s as DesignCompareModule)
    : null;
}

/** A request native refuses inside the SDK's answer (its `code` maps to `INVALID_REQUEST`). */
class NativeCompareRequestError extends Error {
  readonly code = 'INVALID_REQUEST';
}

function asStyleInference(specs: unknown): StyleInferenceModule | null {
  const s = specs as Partial<StyleInferenceModule> | null;
  return s &&
    typeof s.buildStyleInventory === 'function' &&
    typeof s.inferStyleGuideFromInventory === 'function' &&
    typeof s.computeTokenDrift === 'function' &&
    typeof s.parseInferBody === 'function' &&
    typeof s.parseDriftBody === 'function' &&
    typeof s.loadedGuideTokens === 'function'
    ? (s as StyleInferenceModule)
    : null;
}

try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const specs = require('@qontinui/ui-bridge/specs');
  designAudit = asDesignAuditCore(specs);
  qualityEvaluator = specs;
  styleInference = asStyleInference(specs);
  designCompare = asDesignCompare(specs);
} catch {
  // Optional dependency not installed — audit/evaluate endpoints will return an error
}

/** Absent and JSON `null` both mean "not given", as in the web transports' `design-request.ts`. */
function isGiven(value: unknown): boolean {
  return value !== undefined && value !== null;
}

/** A JSON object (not an array), as the web transports' `isObject`. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// ============================================================================
// Request validation — the web transports' rules, messages and order
// ============================================================================
//
// The web transports validate every design body at one shared boundary
// (`design-request.ts` for snapshot/responsive/audit, `quality-request.ts`
// for the evaluate family).
//
// - `/design/evaluate` runs the SDK's own parse (`parseEvaluateRequest`), so
//   its context rules exist once. Without it native checks only the
//   structural fields below (body, `elementIds`, `viewport`) and then answers
//   `EVALUATOR_NOT_AVAILABLE`: a request error is reported ahead of a host
//   capability error, and nothing is evaluated under looser rules.
// - `/design/snapshot`, `/design/responsive` and the baseline routes must work
//   with no SDK installed (the peer is optional), so native carries these
//   copies of their checks, with web's messages and order. A request web
//   refuses is refused here too, even for a field React Native cannot act on
//   (`includePseudoElements`, `viewports`, `budgetMs`). The parity test
//   (`__tests__/design-handlers.request-parity.test.ts`) holds every message
//   equal to the shared parser's, so drift fails CI.

/** Mirrors `MAX_RESPONSIVE_VIEWPORTS` in the SDK's `design-request.ts`. */
const MAX_RESPONSIVE_VIEWPORTS = 16;

/** A malformed request body; answered `INVALID_REQUEST` with its message. */
class NativeRequestError extends Error {}

function invalidRequest<T = unknown>(err: unknown): APIResponse<T> {
  if (err instanceof NativeRequestError) return error(err.message, 'INVALID_REQUEST');
  throw err;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isPositiveNumber(value: unknown): value is number {
  return isFiniteNumber(value) && value > 0;
}

/** The body as an object; absent or `null` is `{}`, anything else not an object is refused. */
function bodyOf(request: unknown, route: string): Record<string, unknown> {
  if (!isGiven(request)) return {};
  if (!isObject(request)) {
    throw new NativeRequestError(`${route}: the request body must be a JSON object`);
  }
  return request;
}

/**
 * The requested ids, or `undefined` (every element) when absent or `null`.
 * A given list selects exactly its ids — an empty one selects nothing, as the
 * web transports' selection does.
 */
function elementIdsOf(body: Record<string, unknown>, route: string): string[] | undefined {
  const ids = body.elementIds;
  if (!isGiven(ids)) return undefined;
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) {
    throw new NativeRequestError(`${route}: elementIds must be an array of strings`);
  }
  return ids;
}

function stringOf(body: Record<string, unknown>, key: string, route: string): string | undefined {
  const value = body[key];
  if (!isGiven(value)) return undefined;
  if (typeof value !== 'string') {
    throw new NativeRequestError(`${route}: ${key} must be a string`);
  }
  return value;
}

function viewportOf(
  body: Record<string, unknown>,
  route: string
): { width: number; height: number } | undefined {
  const viewport = body.viewport;
  if (!isGiven(viewport)) return undefined;
  if (
    !isObject(viewport) ||
    !isPositiveNumber(viewport.width) ||
    !isPositiveNumber(viewport.height)
  ) {
    throw new NativeRequestError(
      `${route}: viewport must be { width, height }, each a finite number greater than 0`
    );
  }
  return { width: viewport.width, height: viewport.height };
}

/** The states native can read, in the order `captureNativeStateVariations` reports them. */
const NATIVE_INTERACTION_STATES: readonly NativeInteractionStateName[] = [
  'default',
  'pressed',
  'focused',
  'disabled',
];

/**
 * The requested states, or `undefined` (every state) when absent or `null`.
 *
 * The web doors' `invalidStatesMessage` (`ai/interaction-states.ts`), over
 * native's names and with its messages: a value that is not an array, or an
 * entry that names no native state, is refused rather than dropped, so a
 * typo or a web-only state (`hover`) is never answered as "no such style".
 */
function statesOf(
  body: Record<string, unknown>,
  route: string
): NativeInteractionStateName[] | undefined {
  const states = body.states;
  if (!isGiven(states)) return undefined;
  const accepted = NATIVE_INTERACTION_STATES.join(', ');
  if (!Array.isArray(states)) {
    throw new NativeRequestError(`${route}: 'states' must be an array of: ${accepted}`);
  }
  const unknown = states
    .filter(
      (s) =>
        !(typeof s === 'string' && (NATIVE_INTERACTION_STATES as readonly string[]).includes(s))
    )
    .map((s) => (typeof s === 'string' ? s : (JSON.stringify(s) ?? String(s))));
  if (unknown.length > 0) {
    throw new NativeRequestError(
      `${route}: Unknown interaction state(s): ${unknown.join(', ')}. Accepted: ${accepted}`
    );
  }
  return states as NativeInteractionStateName[];
}

function booleanOf(body: Record<string, unknown>, key: string, route: string): boolean | undefined {
  const value = body[key];
  if (!isGiven(value)) return undefined;
  if (typeof value !== 'boolean') {
    throw new NativeRequestError(`${route}: ${key} must be a boolean`);
  }
  return value;
}

function positiveIntegerOf(
  body: Record<string, unknown>,
  key: string,
  route: string
): number | undefined {
  const value = body[key];
  if (!isGiven(value)) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new NativeRequestError(`${route}: ${key} must be an integer >= 1`);
  }
  return value;
}

function limitOf(body: Record<string, unknown>, route: string): number | undefined {
  return positiveIntegerOf(body, 'limit', route);
}

/**
 * Checks a responsive request's `viewports` as the SDK's `viewportsOf` does:
 * a non-empty `{ label: width }` object or width array, each width a positive
 * finite number, at most `MAX_RESPONSIVE_VIEWPORTS`. React Native cannot
 * constrain its width, so native only validates it.
 */
function checkViewports(body: Record<string, unknown>, route: string): void {
  const viewports = body.viewports;
  if (!isGiven(viewports)) return;
  const valid = Array.isArray(viewports)
    ? viewports.length > 0 && viewports.every(isPositiveNumber)
    : isObject(viewports) &&
      Object.keys(viewports).length > 0 &&
      Object.values(viewports).every(isPositiveNumber);
  if (!valid) {
    throw new NativeRequestError(
      `${route}: viewports must be a non-empty { label: width } object or width array, ` +
        'each width a finite number greater than 0'
    );
  }
  const count = Array.isArray(viewports)
    ? viewports.length
    : Object.keys(viewports as Record<string, unknown>).length;
  if (count > MAX_RESPONSIVE_VIEWPORTS) {
    throw new NativeRequestError(
      `${route}: at most ${MAX_RESPONSIVE_VIEWPORTS} viewports per request (got ${count})`
    );
  }
}

/** Checks `budgetMs` as the SDK's `rootWidthBudgetOf` does (native has no capture to bound). */
function checkBudgetMs(body: Record<string, unknown>, route: string): void {
  const budget = body.budgetMs;
  if (isGiven(budget) && !isPositiveNumber(budget)) {
    throw new NativeRequestError(`${route}: budgetMs must be a finite number greater than 0`);
  }
}

/** `items` cut to `limit` with the cut reported; uncut and unreported when `limit` is absent. */
function boundedBy<T>(
  items: T[],
  limit: number | undefined
): { kept: T[]; report: ElementBoundReport | undefined } {
  if (limit === undefined) return { kept: items, report: undefined };
  const kept = items.slice(0, limit);
  return {
    kept,
    report: {
      totalElements: items.length,
      returned: kept.length,
      limit,
      truncated: kept.length < items.length,
    },
  };
}

function success<T>(data: T): APIResponse<T> {
  return { success: true, data, timestamp: Date.now() };
}

function error<T = unknown>(message: string, code?: string): APIResponse<T> {
  return { success: false, error: message, code, timestamp: Date.now() };
}

/**
 * Design handler interface (subset of NativeServerHandlers)
 */
export interface NativeDesignHandlers {
  getElementStyles: (ctx: HandlerContext) => Promise<APIResponse<ElementDesignData>>;
  getElementStateStyles: (
    ctx: HandlerContext
  ) => Promise<APIResponse<{ elementId: string; stateStyles: StateStyles[] }>>;
  getDesignSnapshot: (
    ctx: HandlerContext
  ) => Promise<
    APIResponse<{ elements: ElementDesignData[]; timestamp: number } & Partial<ElementBoundReport>>
  >;
  getResponsiveSnapshots: (
    ctx: HandlerContext
  ) => Promise<APIResponse<Array<ResponsiveSnapshot & Partial<ElementBoundReport>>>>;
  runDesignAudit: (ctx: HandlerContext) => Promise<APIResponse<NativeDesignAuditResponse>>;
  loadStyleGuide: (ctx: HandlerContext) => Promise<APIResponse<{ loaded: boolean }>>;
  getStyleGuide: (ctx: HandlerContext) => Promise<APIResponse<unknown>>;
  clearStyleGuide: (ctx: HandlerContext) => Promise<APIResponse<{ cleared: boolean }>>;
  evaluateQuality: (ctx: HandlerContext) => Promise<APIResponse<unknown>>;
  getQualityContexts: (
    ctx: HandlerContext
  ) => Promise<APIResponse<Array<{ name: string; description: string }>>>;
  saveBaseline: (
    ctx: HandlerContext
  ) => Promise<APIResponse<{ saved: boolean; elementCount: number }>>;
  diffBaseline: (ctx: HandlerContext) => Promise<APIResponse<unknown>>;
  inferStyleGuide: (ctx: HandlerContext) => Promise<APIResponse<unknown>>;
  diffDesignTokens: (ctx: HandlerContext) => Promise<APIResponse<unknown>>;
  compareDesigns: (ctx: HandlerContext) => Promise<APIResponse<unknown>>;
  styleFingerprint: (ctx: HandlerContext) => Promise<APIResponse<unknown>>;
}

/** Options for `createDesignHandlers`. */
export interface DesignHandlerOptions {
  /**
   * The style-inference functions to use. Absent: the optional
   * `@qontinui/ui-bridge/specs` peer, when it carries them. `null`: none
   * (the routes answer `INFERENCE_NOT_AVAILABLE`). Tests inject the module
   * because `vi.mock` does not intercept this file's CJS `require`.
   */
  styleInference?: StyleInferenceModule | null;
  /**
   * The shared audit core `/design/audit` runs. Absent: the optional peer's,
   * when it carries one. `null`: none (`VALIDATOR_NOT_AVAILABLE`). Injectable
   * for the same reason.
   */
  designAudit?: DesignAuditCoreModule | null;
  /**
   * The quality evaluator the `/design/evaluate` family runs. Absent: the
   * optional peer's. `null`: none (`EVALUATOR_NOT_AVAILABLE`). Injectable for
   * the same reason.
   */
  qualityEvaluator?: QualityEvaluatorModule | null;
  /**
   * The design-compare functions `/design/compare` and
   * `/design/style-fingerprint` run. Absent: the optional peer's, when it
   * carries them. `null`: none (`COMPARE_NOT_AVAILABLE`). Injectable for the
   * same reason.
   */
  designCompare?: DesignCompareModule | null;
}

/** A request-validation error from the shared parser (its `code` is `INVALID_REQUEST`). */
function isInvalidRequest(err: unknown): err is Error {
  return err instanceof Error && (err as { code?: unknown }).code === 'INVALID_REQUEST';
}

/**
 * Create design review handlers.
 *
 * @param registry - the registered native element registry
 * @param viewportProvider - optional injected viewport getter. Same shape as
 *   the `viewportProvider` consumed by `handlers.ts`/`getPageHealth`. This is
 *   injected by `createServerHandlers` from the `NativeServerConfig` the host
 *   passes to `UIBridgeNativeProvider`/`NativeUIBridgeServer`, which in turn
 *   reads `Dimensions.get('screen')` (or `'window'`). The indirection exists
 *   because `require('react-native')` from this file crashes the host RN
 *   app the moment any design endpoint is invoked: Metro/Hermes raise
 *   `unknownModuleError` past every try/catch and tear down the JS thread.
 *   This was the same latent crash that took out 0.6.3/0.6.4 page-health
 *   handler — the design handlers had it too, just hiding on unused
 *   endpoints until `POST /design/responsive` was first called.
 *
 *   When the injected provider is absent (tests, custom hosts) the design
 *   handlers fall back to `{width:0, height:0}` — the responsive snapshot
 *   degenerates to "zero-dimension viewport" rather than crashing.
 */
export function createDesignHandlers(
  registry: NativeUIBridgeRegistry,
  viewportProvider?: () => { width: number; height: number },
  options: DesignHandlerOptions = {}
): NativeDesignHandlers {
  const inference = 'styleInference' in options ? (options.styleInference ?? null) : styleInference;
  const auditCore = 'designAudit' in options ? (options.designAudit ?? null) : designAudit;
  const evaluator =
    'qualityEvaluator' in options ? (options.qualityEvaluator ?? null) : qualityEvaluator;
  const compare = 'designCompare' in options ? (options.designCompare ?? null) : designCompare;

  /**
   * Style samples for the inference routes: the flattened StyleSheet of each
   * registered element, mapped to the web SDK's computed-style shape. React
   * Native has no CSS custom properties and no document, so the capture says so.
   */
  function inferenceSamples(body: InferBodyLike): {
    samples: Array<{ elementId: string; styles: Record<string, string> }>;
    capture: Record<string, unknown>;
  } {
    const elements = selectElements(body.elementIds);
    const available = elements.length;
    const notes = [
      "React Native: styles are each element's flattened StyleSheet; there are no CSS custom properties and no cascade",
    ];
    if (body.elementIds && available === 0) notes.push('elementIds matched no registered element');
    const capped = elements.slice(0, body.maxElements);
    const samples = capped.map((el) => {
      const state = el.getState();
      const data = getNativeElementDesignData(el.id, el.label, el.type, el.flatStyle, state.layout);
      return { elementId: el.id, styles: data.styles as unknown as Record<string, string> };
    });
    const rootFontSizePx = body.rootFontSizePx ?? 16;
    return {
      samples,
      capture: {
        scope: 'registered',
        elementsAvailable: available,
        elementsSampled: samples.length,
        elementsSkipped: 0,
        elementCapReached: capped.length < available,
        customPropertiesSeen: 0,
        rootFontSizePx,
        notes,
      },
    };
  }

  /** Native's refusal of a request the web transports accept but RN cannot answer. */
  function unsupportedOnNative(body: InferBodyLike): string | null {
    return body.scope === 'document'
      ? 'scope must be "registered" on React Native (there is no document)'
      : null;
  }

  /**
   * A `live` side, captured from the registered elements: each element's
   * flattened StyleSheet and measured layout. React Native has no document,
   * no scroll offset and no DOM parentage, so the snapshot is
   * `viewport-unknown-scroll` with a geometric structure.
   */
  const nativeCompareCapture: NativeLiveCapturer = (live) => {
    if (live.scope === 'document') {
      throw new NativeCompareRequestError(
        'live.scope must be "registered" on React Native (there is no document)'
      );
    }
    const elements = selectElements(live.elementIds);
    const available = elements.length;
    const notes = [
      "React Native: styles are each element's flattened StyleSheet; rects are layout in screen coordinates with no scroll offset, and there is no DOM parentage",
    ];
    if (live.elementIds && available === 0) notes.push('elementIds matched no registered element');
    const capped = elements.slice(0, live.maxElements);
    const screen = getScreenDimensions();
    const viewport = screen.width > 0 && screen.height > 0 ? screen : null;
    if (viewport === null) notes.push('no viewport provider: geometry is unknown');
    const rootFontSizePx = 16;
    const elementCapReached = capped.length < available;
    const snapshot = compare!.toCompareSnapshot(designDataFor(capped), {
      viewport,
      scope: 'registered',
      elementCapReached,
      rootFontSizePx,
    });
    return {
      snapshot,
      capture: {
        scope: 'registered',
        elementsAvailable: available,
        elementsSampled: capped.length,
        elementsSkipped: 0,
        elementCapReached,
        rootFontSizePx,
        notes,
      },
    };
  };

  function compareUnavailable<T>(): APIResponse<T> {
    return error(
      'Install a @qontinui/ui-bridge release containing design compare (compareDesignSnapshots).',
      'COMPARE_NOT_AVAILABLE'
    );
  }

  function inferenceUnavailable<T>(): APIResponse<T> {
    return error(
      'Install a @qontinui/ui-bridge release containing style inference (0.56.0 or later).',
      'INFERENCE_NOT_AVAILABLE'
    );
  }

  // Helper to get screen dimensions via the injected provider.
  //
  // The 0.6.3/0.6.4 implementation called `require('react-native')` here
  // inside a try/catch; Metro/Hermes still surfaced `unknownModuleError`
  // up the stack and tore down the JS thread the moment any design endpoint
  // was touched. The fix is to take the viewport as an injected dependency
  // (parity with `getPageHealth`) so this file has no `react-native` dep
  // at all — see the doc comment on `createDesignHandlers` above and the
  // project memory entry `feedback_metro_require_gotcha.md`.
  function getScreenDimensions(): { width: number; height: number } {
    return viewportProvider?.() ?? { width: 0, height: 0 };
  }

  /** The registered elements a validated `elementIds` selects (all when absent). */
  function selectElements(elementIds: readonly string[] | undefined) {
    const elements = registry.getAllElements();
    if (!elementIds) return elements;
    const idSet = new Set(elementIds);
    return elements.filter((e) => idSet.has(e.id));
  }

  /** Native design data for the given elements. */
  function designDataFor(elements: ReturnType<typeof selectElements>): ElementDesignData[] {
    return elements.map((el) => {
      const state = el.getState();
      return getNativeElementDesignData(el.id, el.label, el.type, el.flatStyle, state.layout);
    });
  }

  /** Native design data for the selected elements. */
  function designDataOf(elementIds: readonly string[] | undefined): ElementDesignData[] {
    return designDataFor(selectElements(elementIds));
  }

  /** `/design/evaluate` on a host whose SDK cannot parse its request. */
  function evaluateUnavailable<T>(): APIResponse<T> {
    return error(
      `Install a @qontinui/ui-bridge release containing parseEvaluateRequest (${EVALUATE_PARSER_RELEASE} or later).`,
      'EVALUATOR_NOT_AVAILABLE'
    );
  }

  /** The contexts and baseline routes on a host with no SDK. */
  function qualitySdkUnavailable<T>(): APIResponse<T> {
    return error(
      'Install @qontinui/ui-bridge for quality evaluation support.',
      'EVALUATOR_NOT_AVAILABLE'
    );
  }

  return {
    // 1. GET /design/element/:id/styles
    getElementStyles: async (ctx) => {
      const { id } = ctx.params;
      const element = registry.getElement(id);

      if (!element) {
        return error('Element not found: ' + id, 'ELEMENT_NOT_FOUND');
      }

      const state = element.getState();
      const data = getNativeElementDesignData(
        id,
        element.label,
        element.type,
        element.flatStyle,
        state.layout
      );

      return success(data);
    },

    // 2. POST /design/element/:id/state-styles
    getElementStateStyles: async (ctx) => {
      const { id } = ctx.params;
      const route = '/design/element/:id/state-styles';

      // Checked before the element is looked up, as on web.
      let states: NativeInteractionStateName[] | undefined;
      try {
        states = statesOf(bodyOf(ctx.body, route), route);
      } catch (err) {
        return invalidRequest(err);
      }

      const element = registry.getElement(id);
      if (!element) {
        return error('Element not found: ' + id, 'ELEMENT_NOT_FOUND');
      }

      // `default` is always read, as on web; a given list reads only its
      // other states, so `[]` reads only `default`. Unlike web, the order is
      // capture order (not the request's), a repeated name is returned once,
      // and a state whose style does not differ from `default` is omitted.
      const stateStyles = captureNativeStateVariations(
        element.flatStyle,
        element.stateStyles
      ).filter((s) => s.state === 'default' || states === undefined || states.includes(s.state));

      return success({ elementId: id, stateStyles });
    },

    // 3. POST /design/snapshot
    //
    // Validated in the web transports' `parseDesignSnapshotRequest` order and
    // with its messages: body, elementIds, includePseudoElements, limit. A
    // given `limit` is applied and the cut reported as web reports it
    // (`totalElements`, `returned`, `limit`, `truncated`); with none the list
    // is unbounded. `includePseudoElements` has no React Native meaning (there
    // are no pseudo-elements), so it is validated and otherwise ignored.
    getDesignSnapshot: async (ctx) => {
      const route = '/design/snapshot';
      let elementIds: string[] | undefined;
      let limit: number | undefined;
      try {
        const body = bodyOf(ctx.body, route);
        elementIds = elementIdsOf(body, route);
        booleanOf(body, 'includePseudoElements', route);
        limit = limitOf(body, route);
      } catch (err) {
        return invalidRequest(err);
      }
      const { kept, report } = boundedBy(selectElements(elementIds), limit);
      return success({ elements: designDataFor(kept), ...report, timestamp: Date.now() });
    },

    // 4. POST /design/responsive
    //
    // Platform limitation: RN cannot constrain screen width at runtime, so
    // this returns a single snapshot at the current device dimensions.
    // Validated in the web transports' `parseResponsiveSnapshotsRequest` order
    // and with its messages: body, elementIds, viewports, budgetMs, limit.
    // `viewports` and `budgetMs` have no React Native meaning, so they are
    // validated and otherwise ignored. A given `limit` is applied and the cut
    // reported on the snapshot (`totalElements`, `returned`, `limit`,
    // `truncated`); with none the list is unbounded.
    getResponsiveSnapshots: async (ctx) => {
      const route = '/design/responsive';
      let elementIds: string[] | undefined;
      let limit: number | undefined;
      try {
        const body = bodyOf(ctx.body, route);
        elementIds = elementIdsOf(body, route);
        checkViewports(body, route);
        checkBudgetMs(body, route);
        limit = limitOf(body, route);
      } catch (err) {
        return invalidRequest(err);
      }
      const { kept: elements, report } = boundedBy(selectElements(elementIds), limit);
      const elementData = elements.map((el) => {
        const state = el.getState();
        return {
          id: el.id,
          label: el.label,
          type: el.type,
          flatStyle: el.flatStyle,
          layout: state.layout,
        };
      });

      const snapshots = captureNativeResponsiveSnapshot(elementData, getScreenDimensions());
      return success(
        report ? snapshots.map((snapshot) => ({ ...snapshot, ...report })) : snapshots
      );
    },

    // 5. POST /design/audit
    runDesignAudit: async (ctx) => {
      // The web transports' shared core (`auditDesign`) parses the body in
      // their order and with their messages, applies `limit`, `includePassed`
      // and `maxResults`, and answers `mode: 'style-guide'` with a guide or
      // `mode: 'heuristic'` without one — see `./design-audit-native` for the
      // native adapter and the differences React Native forces.
      if (!auditCore) {
        return error(
          'Install a @qontinui/ui-bridge release containing the shared design audit (0.59.0 or later).',
          'VALIDATOR_NOT_AVAILABLE'
        );
      }
      try {
        return success(nativeAudit(registry, ctx.body, loadedStyleGuide, auditCore));
      } catch (err) {
        if (isInvalidRequest(err)) return error(err.message, 'INVALID_REQUEST');
        return error(
          'Audit failed: ' + (err instanceof Error ? err.message : String(err)),
          'DESIGN_AUDIT_ERROR'
        );
      }
    },

    // 6. POST /design/style-guide/load
    loadStyleGuide: async (ctx) => {
      const body = ctx.body as { guide?: unknown } | undefined;

      if (!body?.guide) {
        return error('Style guide is required in request body', 'INVALID_REQUEST');
      }

      // The shape the audit route's guide check (the web transports'
      // `guideOf`) requires: an object with a `rules` array, refused with
      // its message rather than stored and failing later in the validator.
      // Checked through its own binding so `body.guide` keeps its `unknown`
      // type and the store below casts from `unknown`, as before the check.
      const guide: unknown = body.guide;
      if (!(isObject(guide) && Array.isArray(guide.rules))) {
        return error(
          '/design/style-guide/load: guide must be a style guide object with a rules array',
          'INVALID_REQUEST'
        );
      }

      loadedStyleGuide = body.guide as NativeStyleGuideConfig;
      return success({ loaded: true });
    },

    // 7. GET /design/style-guide
    getStyleGuide: async () => {
      return success(loadedStyleGuide);
    },

    // 8. DELETE /design/style-guide
    clearStyleGuide: async () => {
      loadedStyleGuide = null;
      return success({ cleared: true });
    },

    // 9. POST /design/evaluate
    evaluateQuality: async (ctx) => {
      // The SDK's own parse when it carries one — the web transports' rules,
      // messages and order (body, elementIds, viewport, customContext,
      // context) — so the context rules exist once. Without it, native checks
      // the structural fields it owns and then answers EVALUATOR_NOT_AVAILABLE:
      // a malformed request is reported as the caller's error, ahead of the
      // host's missing capability.
      const route = '/design/evaluate';
      if (!evaluator?.parseEvaluateRequest) {
        try {
          const body = bodyOf(ctx.body, route);
          elementIdsOf(body, route);
          viewportOf(body, route);
        } catch (err) {
          return invalidRequest(err);
        }
        return evaluateUnavailable();
      }

      let elementIds: string[] | undefined;
      let viewport: { width: number; height: number };
      let context: unknown;
      try {
        const parsed = evaluator.parseEvaluateRequest(ctx.body, loadedStyleGuide);
        elementIds = parsed.elementIds;
        viewport = parsed.viewport ?? getScreenDimensions();
        context = parsed.context;
      } catch (err) {
        if (isInvalidRequest(err)) return error(err.message, 'INVALID_REQUEST');
        throw err;
      }

      const designData = designDataOf(elementIds);

      try {
        const report = evaluator.evaluateQuality(designData, viewport, context);
        return success(report);
      } catch (err) {
        return error(
          'Evaluation failed: ' + (err instanceof Error ? err.message : String(err)),
          'QUALITY_EVALUATION_ERROR'
        );
      }
    },

    // 10. GET /design/evaluate/contexts
    getQualityContexts: async () => {
      if (!evaluator) return qualitySdkUnavailable();
      return success(evaluator.listContexts());
    },

    // 11. POST /design/evaluate/baseline
    saveBaseline: async (ctx) => {
      // Validated as the web transports' `captureQualityBaseline` does, before
      // the evaluator check, so a malformed request is the caller's error.
      const route = '/design/evaluate/baseline';
      let elementIds: string[] | undefined;
      let label: string | undefined;
      try {
        const body = bodyOf(ctx.body, route);
        elementIds = elementIdsOf(body, route);
        label = stringOf(body, 'label', route);
      } catch (err) {
        return invalidRequest(err);
      }

      if (!evaluator) return qualitySdkUnavailable();

      try {
        const designData = designDataOf(elementIds);
        const viewport = getScreenDimensions();
        savedBaseline = evaluator.createBaseline(designData, viewport, label);
        return success({ saved: true, elementCount: designData.length });
      } catch (err) {
        // Answered, not thrown, as the web transports answer it.
        return error(err instanceof Error ? err.message : String(err), 'SAVE_BASELINE_ERROR');
      }
    },

    // 12. POST /design/evaluate/diff
    diffBaseline: async (ctx) => {
      // With an evaluator: the baseline check, then the web transports'
      // `diffQualityBaseline` validation — web's handlers check the baseline
      // first too. With none: validation, then EVALUATOR_NOT_AVAILABLE, never
      // NO_BASELINE, because on such a host `saveBaseline` cannot succeed
      // either, so "call saveBaseline first" would send the caller nowhere.
      const route = '/design/evaluate/diff';
      if (evaluator && !savedBaseline) {
        return error('No baseline saved. Call saveBaseline first.', 'NO_BASELINE');
      }
      let elementIds: string[] | undefined;
      try {
        elementIds = elementIdsOf(bodyOf(ctx.body, route), route);
      } catch (err) {
        return invalidRequest(err);
      }
      if (!evaluator) return qualitySdkUnavailable();
      const designData = designDataOf(elementIds);

      try {
        const report = evaluator.diffSnapshots(savedBaseline, designData);
        return success(report);
      } catch (err) {
        return error(
          'Diff failed: ' + (err instanceof Error ? err.message : String(err)),
          'DIFF_BASELINE_ERROR'
        );
      }
    },

    // 13. POST /design/style-guide/infer
    inferStyleGuide: async (ctx) => {
      if (!inference) return inferenceUnavailable();
      const started = Date.now();
      try {
        const body = inference.parseInferBody(ctx.body);
        const refusal = unsupportedOnNative(body);
        if (refusal) return error(refusal, 'INVALID_REQUEST');
        const { samples, capture } = inferenceSamples(body);
        const inventory = inference.buildStyleInventory(samples, {
          rootFontSizePx: capture.rootFontSizePx as number,
        });
        const inferred = inference.inferStyleGuideFromInventory(inventory, {
          maxPerCategory: body.maxPerCategory,
          limits: body.limits,
          name: body.name,
        });
        return success({
          ...inferred,
          capture,
          timestamp: Date.now(),
          durationMs: Date.now() - started,
        });
      } catch (err) {
        if (isInvalidRequest(err)) return error(err.message, 'INVALID_REQUEST');
        return error(
          'Inference failed: ' + (err instanceof Error ? err.message : String(err)),
          'STYLE_INFERENCE_ERROR'
        );
      }
    },

    // 14. POST /design/tokens/drift
    diffDesignTokens: async (ctx) => {
      if (!inference) return inferenceUnavailable();
      const started = Date.now();
      try {
        const body = inference.parseDriftBody(ctx.body);
        const refusal = unsupportedOnNative(body);
        if (refusal) return error(refusal, 'INVALID_REQUEST');
        let declared: { tokens?: unknown; customProperties?: Record<string, string | number> };
        switch (body.source.kind) {
          case 'tokens':
            declared = { tokens: body.source.tokens };
            break;
          case 'customProperties':
            declared = { customProperties: body.source.customProperties };
            break;
          case 'pageCustomProperties':
            return error(
              'pageCustomPropertyPrefix is not available on React Native (no CSS custom properties)',
              'INVALID_REQUEST'
            );
          case 'loadedStyleGuide':
            declared = {
              tokens: inference.loadedGuideTokens(loadedStyleGuide as { tokens?: unknown } | null),
            };
            break;
        }
        const { samples, capture } = inferenceSamples(body);
        const rootFontSizePx = capture.rootFontSizePx as number;
        const inventory = inference.buildStyleInventory(samples, { rootFontSizePx });
        const report = inference.computeTokenDrift(inventory, declared, {
          ...body.tolerance,
          maxListed: body.maxListed,
          rootFontSizePx,
        });
        return success({
          ...report,
          declaredSource: body.source.kind,
          capture,
          timestamp: Date.now(),
          durationMs: Date.now() - started,
        });
      } catch (err) {
        if (isInvalidRequest(err)) return error(err.message, 'INVALID_REQUEST');
        return error(
          'Drift failed: ' + (err instanceof Error ? err.message : String(err)),
          'TOKEN_DRIFT_ERROR'
        );
      }
    },

    // 15. POST /design/compare — the SDK's own body validation and comparison
    // (answerDesignCompare); native supplies only the live capture.
    compareDesigns: async (ctx) => {
      if (!compare) return compareUnavailable();
      try {
        return success(compare.answerDesignCompare(ctx.body, nativeCompareCapture));
      } catch (err) {
        if (isInvalidRequest(err)) return error(err.message, 'INVALID_REQUEST');
        return error(
          'Compare failed: ' + (err instanceof Error ? err.message : String(err)),
          'DESIGN_COMPARE_ERROR'
        );
      }
    },

    // 16. POST /design/style-fingerprint
    styleFingerprint: async (ctx) => {
      if (!compare) return compareUnavailable();
      try {
        return success(compare.answerStyleFingerprint(ctx.body, nativeCompareCapture));
      } catch (err) {
        if (isInvalidRequest(err)) return error(err.message, 'INVALID_REQUEST');
        return error(
          'Fingerprint failed: ' + (err instanceof Error ? err.message : String(err)),
          'STYLE_FINGERPRINT_ERROR'
        );
      }
    },
  };
}
