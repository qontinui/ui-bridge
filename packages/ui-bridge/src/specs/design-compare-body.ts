/**
 * Request bodies and answers for `POST /design/compare` and
 * `POST /design/style-fingerprint`, shared by every transport that serves
 * them: the web server handlers and browser relay (through
 * `./design-compare-request`, which supplies the DOM live capture) and
 * `@qontinui/ui-bridge-native` (through `@qontinui/ui-bridge/specs`, which
 * supplies its own native capture). Pure — no DOM access — so the native
 * package can load it.
 *
 * A malformed body throws `DesignCompareInputError` (internal code
 * `INVALID_REQUEST`), which both web transports answer with
 * `UB-VALIDATION-ERROR`. A key this module does not read (an adapter's
 * `tabId`) is ignored; absent and JSON `null` both mean "not given".
 *
 * Neither answer carries a score, total, grade, similarity or any other
 * aggregate: every number is one named quantity of one dimension or component.
 *
 * Plan: 2026-11-13-ui-bridge-compares-a-page-to-a-reference-and-fingerprints-its-style
 * (D3, D8, § API).
 */

import {
  compareNormalizedSnapshots,
  MATCHING_MODES,
  normalizeCompareSide,
  type DesignCompareOptions,
  type DesignComparison,
  type MatchingMode,
} from './design-compare';
import {
  DesignCompareInputError,
  MAX_COMPARE_ELEMENTS,
  normalizeCompareSnapshot,
  type CompareElement,
  type DesignCompareSnapshot,
} from './design-snapshot';
import {
  computeStyleFingerprint,
  fingerprintDistance,
  FINGERPRINT_COMPONENTS,
  STYLE_FINGERPRINT_VERSION,
  type FingerprintComponent,
  type FingerprintDistance,
  type StyleFingerprint,
} from './style-fingerprint';

/** The route paths, used in validation messages. */
export const DESIGN_COMPARE_ROUTE = '/design/compare';
export const STYLE_FINGERPRINT_ROUTE = '/design/style-fingerprint';

/**
 * Default `maxElements` for a `live` side: {@link MAX_COMPARE_ELEMENTS}, the
 * cap derived from the 4 MiB body budget (D9), so a live capture can always be
 * echoed and sent back as a stored side.
 */
export const DEFAULT_LIVE_MAX_ELEMENTS = MAX_COMPARE_ELEMENTS;

// ============================================================================
// Parsed shapes
// ============================================================================

/** What a `live` side asks the transport to capture. */
export interface LiveSideSpec {
  scope: 'registered' | 'document';
  elementIds?: string[];
  maxElements: number;
}

/** One validated side: stored envelopes (1–4, one per viewport) or a live capture. */
export type ParsedCompareSide =
  | { kind: 'snapshot'; snapshots: DesignCompareSnapshot[] }
  | { kind: 'live'; live: LiveSideSpec };

/** A validated `/design/compare` body. */
export interface CompareBody {
  reference: ParsedCompareSide;
  target: ParsedCompareSide;
  options: DesignCompareOptions;
  returnSnapshots: boolean;
}

/** A validated `/design/style-fingerprint` body. */
export interface FingerprintBody {
  side: ParsedCompareSide;
  against?: ParsedCompareSide | { kind: 'fingerprint'; fingerprint: StyleFingerprint };
  returnSnapshot: boolean;
}

// ============================================================================
// Validation
// ============================================================================

type Body = Record<string, unknown>;

function isObject(value: unknown): value is Body {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isGiven(value: unknown): boolean {
  return value !== undefined && value !== null;
}

function fail(route: string, message: string): never {
  throw new DesignCompareInputError(`${route}: ${message}`);
}

function bodyOf(request: unknown, route: string): Body {
  // Absent reads as `{}` (the relay sends `{}` for no body), so both
  // transports then refuse the missing side with one message.
  if (!isGiven(request)) return {};
  if (!isObject(request)) fail(route, 'the request body must be a JSON object');
  return request;
}

function nonNegativeNumberOf(body: Body, key: string, route: string): number | undefined {
  const v = body[key];
  if (!isGiven(v)) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0)
    fail(route, `${key} must be a finite number >= 0`);
  return v;
}

function nonNegativeIntOf(body: Body, key: string, route: string): number | undefined {
  const v = nonNegativeNumberOf(body, key, route);
  if (v !== undefined && !Number.isInteger(v)) fail(route, `${key} must be an integer >= 0`);
  return v;
}

function booleanOf(body: Body, key: string, route: string): boolean | undefined {
  const v = body[key];
  if (!isGiven(v)) return undefined;
  if (typeof v !== 'boolean') fail(route, `${key} must be a boolean`);
  return v;
}

function liveOf(raw: unknown, where: string, route: string): LiveSideSpec {
  if (!isObject(raw))
    fail(route, `${where}.live must be an object ({} captures every registered element)`);
  const scope = raw.scope ?? 'registered';
  if (scope !== 'registered' && scope !== 'document')
    fail(route, `${where}.live.scope must be "registered" or "document"`);
  let elementIds: string[] | undefined;
  if (isGiven(raw.elementIds)) {
    const ids = raw.elementIds;
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string'))
      fail(route, `${where}.live.elementIds must be an array of strings`);
    if (scope === 'document')
      fail(route, `${where}.live.elementIds applies to scope "registered" only`);
    elementIds = ids;
  }
  let maxElements = DEFAULT_LIVE_MAX_ELEMENTS;
  if (isGiven(raw.maxElements)) {
    const m = raw.maxElements;
    if (typeof m !== 'number' || !Number.isInteger(m) || m < 1 || m > MAX_COMPARE_ELEMENTS)
      fail(
        route,
        `${where}.live.maxElements must be an integer from 1 to MAX_COMPARE_ELEMENTS = ${MAX_COMPARE_ELEMENTS}`
      );
    maxElements = m;
  }
  return { scope, elementIds, maxElements };
}

function sideOf(raw: unknown, where: string, route: string, single: boolean): ParsedCompareSide {
  if (!isObject(raw)) fail(route, `${where} must be { snapshot } or { live }`);
  const hasSnapshot = isGiven(raw.snapshot);
  const hasLive = isGiven(raw.live);
  if (hasSnapshot === hasLive) fail(route, `${where} must carry exactly one of snapshot or live`);
  if (hasLive) return { kind: 'live', live: liveOf(raw.live, where, route) };
  let snapshots: DesignCompareSnapshot[];
  try {
    snapshots = normalizeCompareSide(raw.snapshot, where);
  } catch (err) {
    if (err instanceof DesignCompareInputError) fail(route, `${where}.snapshot: ${err.message}`);
    throw err;
  }
  if (single && snapshots.length !== 1)
    fail(route, `${where}.snapshot must be one snapshot (a fingerprint is per viewport)`);
  return { kind: 'snapshot', snapshots };
}

function matchingOf(options: Body, route: string): MatchingMode | undefined {
  const m = options.matching;
  if (!isGiven(m)) return undefined;
  if (!MATCHING_MODES.includes(m as MatchingMode))
    fail(
      route,
      `options.matching must be one of ${MATCHING_MODES.map((x) => `"${x}"`).join(', ')}`
    );
  return m as MatchingMode;
}

/** Validate a `/design/compare` body. Throws `DesignCompareInputError`. */
export function parseCompareBody(request: unknown, route = DESIGN_COMPARE_ROUTE): CompareBody {
  const body = bodyOf(request, route);
  if (!isGiven(body.reference)) fail(route, 'reference is required');
  if (!isGiven(body.target)) fail(route, 'target is required');
  const reference = sideOf(body.reference, 'reference', route, false);
  const target = sideOf(body.target, 'target', route, false);
  if (reference.kind === 'live' && target.kind === 'live')
    fail(route, 'at most one side may be live (one page is open per transport)');
  let raw: Body = {};
  if (isGiven(body.options)) {
    if (!isObject(body.options)) fail(route, 'options must be an object');
    raw = body.options;
  }
  const where = `${route} options`;
  const options: DesignCompareOptions = {};
  const tolerance = nonNegativeNumberOf(raw, 'viewportWidthTolerancePx', where);
  if (tolerance !== undefined) options.viewportWidthTolerancePx = tolerance;
  const maxMatchDistance = nonNegativeNumberOf(raw, 'maxMatchDistance', where);
  if (maxMatchDistance !== undefined) options.maxMatchDistance = maxMatchDistance;
  const maxListed = nonNegativeIntOf(raw, 'maxListed', where);
  if (maxListed !== undefined) options.maxListed = maxListed;
  const bandGapPx = nonNegativeNumberOf(raw, 'bandGapPx', where);
  if (bandGapPx !== undefined) options.bandGapPx = bandGapPx;
  const matching = matchingOf(raw, route);
  if (matching !== undefined) options.matching = matching;
  return {
    reference,
    target,
    options,
    returnSnapshots: booleanOf(raw, 'returnSnapshots', where) ?? false,
  };
}

function fingerprintOf(raw: Body, route: string): StyleFingerprint {
  if (raw.version !== STYLE_FINGERPRINT_VERSION)
    fail(
      route,
      `against.version ${JSON.stringify(raw.version)} is not ${STYLE_FINGERPRINT_VERSION}; fingerprints compare only within a version`
    );
  if (!Array.isArray(raw.components)) fail(route, 'against.components must be an array');
  // Every component is read before any distance is taken: a caller-supplied
  // fingerprint is input, never trusted as our own output. Ids this version
  // does not define are dropped.
  const known = new Set<string>(FINGERPRINT_COMPONENTS);
  const components: FingerprintComponent[] = [];
  raw.components.forEach((c: unknown, i: number) => {
    const where = `against.components[${i}]`;
    if (!isObject(c)) fail(route, `${where} must be an object`);
    if (typeof c.id !== 'string') fail(route, `${where}.id must be a string`);
    if (c.status !== 'measured' && c.status !== 'unknown')
      fail(route, `${where}.status must be "measured" or "unknown"`);
    const v = c.value;
    const valueOk = v === null || v === 'none' || (typeof v === 'number' && Number.isFinite(v));
    if (!valueOk) fail(route, `${where}.value must be a finite number, "none" or null`);
    if (!known.has(c.id)) return;
    components.push({
      id: c.id,
      status: c.status,
      value: v as FingerprintComponent['value'],
    } as FingerprintComponent);
  });
  return { version: STYLE_FINGERPRINT_VERSION, components } as unknown as StyleFingerprint;
}

/** Validate a `/design/style-fingerprint` body. Throws `DesignCompareInputError`. */
export function parseFingerprintBody(
  request: unknown,
  route = STYLE_FINGERPRINT_ROUTE
): FingerprintBody {
  const body = bodyOf(request, route);
  if (!isGiven(body.side)) fail(route, 'side is required');
  const side = sideOf(body.side, 'side', route, true);
  let against: FingerprintBody['against'];
  if (isGiven(body.against)) {
    const raw = body.against;
    if (isObject(raw) && !('snapshot' in raw) && !('live' in raw) && 'version' in raw) {
      against = { kind: 'fingerprint', fingerprint: fingerprintOf(raw, route) };
    } else {
      against = sideOf(raw, 'against', route, true);
      if (side.kind === 'live' && against.kind === 'live')
        fail(route, 'at most one of side and against may be live (one page is open per transport)');
    }
  }
  return {
    side,
    against,
    returnSnapshot: booleanOf(body, 'returnSnapshot', route) ?? false,
  };
}

// ============================================================================
// Answers
// ============================================================================

/** What a live capture read, as every transport reports it. */
export interface LiveCaptureReport {
  scope: 'registered' | 'document';
  /** Candidate elements before the cap. */
  elementsAvailable: number;
  /** Elements whose computed styles were read. */
  elementsSampled: number;
  /** Registered entries skipped (no live node, or a geometry row). */
  elementsSkipped: number;
  /** True when `maxElements` cut the capture short. */
  elementCapReached: boolean;
  rootFontSizePx: number;
  /** Limits of this capture a reader should know about. */
  notes: string[];
}

/** A transport's live capture: the snapshot and what was read. */
export type LiveCapturer = (live: LiveSideSpec) => {
  snapshot: DesignCompareSnapshot;
  capture: LiveCaptureReport;
};

/** Where one side's snapshot came from. */
export type CompareSideCapture =
  | { source: 'stored'; snapshots: number }
  | ({ source: 'live' } & LiveCaptureReport);

/** `POST /design/compare` response `data`. */
export interface DesignCompareResponse extends DesignComparison {
  capture: { reference: CompareSideCapture; target: CompareSideCapture };
  /** `returnSnapshots: true`: the normalised envelopes compared, label-stripped (D3). */
  snapshots?: { reference: DesignCompareSnapshot[]; target: DesignCompareSnapshot[] };
  timestamp: number;
  durationMs: number;
}

/** `POST /design/style-fingerprint` response `data`. */
export interface StyleFingerprintResponse {
  version: typeof STYLE_FINGERPRINT_VERSION;
  fingerprint: StyleFingerprint;
  /** With `against`: one entry per component, never summed. */
  distance?: FingerprintDistance;
  capture: {
    side: CompareSideCapture;
    against?: CompareSideCapture | { source: 'fingerprint' };
  };
  /** `returnSnapshot: true`: the normalised envelope fingerprinted, label-stripped (D3). */
  snapshot?: DesignCompareSnapshot;
  timestamp: number;
  durationMs: number;
}

/** The envelope without any `label` key: labels are a matching input, never an output (D3). */
export function stripCompareLabels(snapshot: DesignCompareSnapshot): DesignCompareSnapshot {
  return {
    ...snapshot,
    elements: snapshot.elements.map((el): CompareElement => {
      const { label: _label, ...rest } = el;
      return rest;
    }),
  };
}

function resolveSide(
  side: ParsedCompareSide,
  capture: LiveCapturer
): { snapshots: DesignCompareSnapshot[]; report: CompareSideCapture } {
  if (side.kind === 'snapshot') {
    return {
      snapshots: side.snapshots,
      report: { source: 'stored', snapshots: side.snapshots.length },
    };
  }
  const live = capture(side.live);
  const c = live.capture;
  return {
    // Normalised here, once: what is compared and what is echoed are one envelope.
    snapshots: [normalizeCompareSnapshot(live.snapshot)],
    report: {
      source: 'live',
      scope: c.scope,
      elementsAvailable: c.elementsAvailable,
      elementsSampled: c.elementsSampled,
      elementsSkipped: c.elementsSkipped,
      elementCapReached: c.elementCapReached,
      rootFontSizePx: c.rootFontSizePx,
      notes: c.notes,
    },
  };
}

/**
 * Answer `POST /design/compare`: validate the body, capture the live side (if
 * any) through the transport's `capture`, and compare dimension by dimension.
 * Throws `DesignCompareInputError` on a malformed body.
 */
export function answerDesignCompare(
  request: unknown,
  capture: LiveCapturer
): DesignCompareResponse {
  const started = Date.now();
  const body = parseCompareBody(request);
  const reference = resolveSide(body.reference, capture);
  const target = resolveSide(body.target, capture);
  const comparison = compareNormalizedSnapshots(
    reference.snapshots,
    target.snapshots,
    body.options
  );
  const response: DesignCompareResponse = {
    ...comparison,
    capture: { reference: reference.report, target: target.report },
    timestamp: 0,
    durationMs: 0,
  };
  if (body.returnSnapshots) {
    response.snapshots = {
      reference: reference.snapshots.map(stripCompareLabels),
      target: target.snapshots.map(stripCompareLabels),
    };
  }
  response.timestamp = Date.now();
  response.durationMs = response.timestamp - started;
  return response;
}

/**
 * Answer `POST /design/style-fingerprint`: the per-component style vector of
 * one side and, with `against`, the per-component distance to another side or
 * a stored fingerprint. Throws `DesignCompareInputError` on a malformed body
 * or a fingerprint of another version.
 */
export function answerStyleFingerprint(
  request: unknown,
  capture: LiveCapturer
): StyleFingerprintResponse {
  const started = Date.now();
  const body = parseFingerprintBody(request);
  const side = resolveSide(body.side, capture);
  const fingerprint = computeStyleFingerprint(side.snapshots[0]);
  const response: StyleFingerprintResponse = {
    version: STYLE_FINGERPRINT_VERSION,
    fingerprint,
    capture: { side: side.report },
    timestamp: 0,
    durationMs: 0,
  };
  if (body.against) {
    let other: StyleFingerprint;
    if (body.against.kind === 'fingerprint') {
      other = body.against.fingerprint;
      response.capture.against = { source: 'fingerprint' };
    } else {
      const resolved = resolveSide(body.against, capture);
      other = computeStyleFingerprint(resolved.snapshots[0]);
      response.capture.against = resolved.report;
    }
    response.distance = fingerprintDistance(fingerprint, other);
  }
  if (body.returnSnapshot) response.snapshot = stripCompareLabels(side.snapshots[0]);
  response.timestamp = Date.now();
  response.durationMs = response.timestamp - started;
  return response;
}
