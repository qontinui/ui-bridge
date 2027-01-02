/**
 * Page Health Diagnostics — Mobile (React Native) variant.
 *
 * Mirrors the runner / web analyzer in
 *   `ui-bridge/packages/ui-bridge/src/server/page-health.ts`
 * and the canonical Rust implementation in
 *   `qontinui-runner/src-tauri/src/mcp/ui_bridge/screenshots.rs::ui_bridge_page_health_handler`
 *
 * Output shape (`summary`/`findings`/`heatmap`/`element_count`/`visible_count`)
 * matches those byte-for-byte so the same `page-health` skill works on web,
 * runner, and mobile without branching per platform.
 *
 * Mobile-specific differences from the web/runner analyzer:
 *
 *   • Layout source: React Native elements expose `state.layout` in *pixels*
 *     (`{x, y, width, height, pageX, pageY}` relative to the device viewport).
 *     We normalize via `Dimensions.get('window')` into the 0-1 space the
 *     analyzer expects. The web/runner analyzer reads pre-normalized
 *     `state.normalizedRect` directly.
 *
 *   • Interactivity detection: mobile elements don't carry a `category` field.
 *     We treat `type ∈ {button, input, switch, checkbox, radio, touchable,
 *     listItem}` as interactive instead.
 *
 *   • CSS class signals: React Native has no class names, so the
 *     `class contains spin|pulse|skeleton|...` heuristic is always empty.
 *     We still emit the `css_signals` field (as `[]`) so the response shape
 *     stays platform-neutral.
 *
 * The answer is an {@link Observation} (producer `sdk-native/page-health`),
 * the same envelope as the web SDK's. "Could not look" is an answer, never a
 * CRITICAL report over nothing:
 *
 *   - no `elements` array at all              → `unknown{input_missing}`
 *   - no usable viewport (absent / 0×0)       → `unknown{input_missing}` —
 *     an unknown screen size must not read as a blank screen
 *   - zero elements AND zero components       → `unknown{producer_not_run}`
 *   - visible elements, none measured yet     → `unknown{input_missing}`
 *   - elements, but EVERY one reports
 *     `visible: false`                        → `unknown{input_missing}` —
 *     what is on screen is not a registered element; not a blank screen
 *   - the analyzer threw                      → `unknown{producer_failed}`
 *
 * Visible elements whose layout has not been measured are COUNTED into
 * `provenance.coverage.unmeasured` (`dimension: "geometry"`), not skipped;
 * elements with no boolean `state.visible` likewise (`dimension: "visibility"`).
 *
 * Fold semantics (see Step 7: Visual anomalies):
 *
 *   The `outside_viewport` count tracks only *horizontal* overflow — elements
 *   whose normalized x is left of the viewport (`x + width < 0`) or right of
 *   it (`x > 1`). Vertical offsets (`y > 1`, `y + height < 0`) are NOT an
 *   anomaly on mobile: ScrollView / FlatList content legitimately extends
 *   above or below the visible fold, and the user reaches it by scrolling.
 *   Flagging those would WARNING every scrollable screen (settings, feed,
 *   list pages). Only horizontal overflow is unreachable by the user on
 *   typical mobile layouts (the viewport is ~full-width, no horizontal
 *   scroll), so that's the meaningful anomaly we surface.
 */

import {
  Observation,
  type ObservationProducer,
  type ObservationProvenanceInit,
  type ObservationTime,
  type UnmeasuredDimension,
} from '../observation';
import type { NativeElementState } from '../core/types';
import { collectPageWords, textSignals, type PageText } from './page-words';

declare const __SDK_VERSION__: string;

// ============================================================================
// Types (mirrors ui-bridge/src/server/page-health.ts)
// ============================================================================

export type PageHealthSeverity = 'OK' | 'WARNING' | 'CRITICAL';

export interface PageHealthFinding {
  check: string;
  severity: PageHealthSeverity;
  detail: string;
  data: Record<string, unknown>;
}

/** The `value` of a `measured` page-health observation. */
export interface PageHealthValue {
  /** Worst severity. Only ever present inside a `measured` observation. */
  summary: PageHealthSeverity;
  findings: PageHealthFinding[];
  heatmap: string[];
  element_count: number;
  visible_count: number;
}

/**
 * Mobile element shape consumed by the analyzer. A loosened subset of the
 * registry's full element record — only fields the analyzer actually reads.
 */
export interface PageHealthElement {
  type: string;
  /**
   * Typed as required, but `elements` reaches the producer as `unknown` off
   * the wire, so the analyzer reads it defensively: an element with no
   * `state` is counted as visibility-unmeasured, never a throw.
   */
  state: NativeElementState;
  /** What the entry captured of its component's props: its role tells who speaks. */
  props?: Record<string, unknown>;
}

/** What this producer answers with. */
export type PageHealthObservation = Observation<PageHealthValue>;

/** Producer id of the React Native SDK's page-health. */
export const NATIVE_PAGE_HEALTH_PRODUCER_ID = 'sdk-native/page-health';

/** Inputs, handed over AS RECEIVED. */
export interface PageHealthInput {
  /** The registry's elements; anything but an array is `unknown{input_missing}`. */
  elements: unknown;
  /** Components the registry reports, or `null` when it keeps no such count. */
  registeredComponents: number | null;
  /** The device viewport in pixels, or `null` when it could not be resolved. */
  viewport: { width: number; height: number } | null;
  /** When the elements were sampled. */
  observedAt: ObservationTime | null;
}

/** Options for {@link diagnosePageHealth}. */
export interface PageHealthOptions {
  /** Defaults to `sdk-native/page-health` at this package's version. */
  producer?: ObservationProducer;
  /** When the producer ran. Defaults to now. */
  evaluatedAt?: ObservationTime;
}

function defaultProducer(): ObservationProducer {
  return {
    id: NATIVE_PAGE_HEALTH_PRODUCER_ID,
    version: typeof __SDK_VERSION__ === 'string' ? __SDK_VERSION__ : 'unknown',
  };
}

/** An `unknown` page-health observation for a failure hit before inputs existed. */
export function pageHealthUnknown(
  code: 'producer_failed' | 'input_missing' | 'producer_not_run',
  detail: string,
  options: PageHealthOptions = {}
): PageHealthObservation {
  return Observation.unknown(
    code,
    detail,
    Observation.provenance({
      producer: options.producer ?? defaultProducer(),
      evaluatedAt: options.evaluatedAt,
    })
  );
}

// ============================================================================
// Constants (lifted verbatim from the canonical analyzer)
// ============================================================================

const GRID_SIZE = 20;

const NAV_TYPES = new Set(['button', 'heading', 'badge', 'status-message']);

const CONTROL_ROLES = new Set<unknown>(['button', 'link', 'tab', 'menuitem']);
const CONTROL_TYPES = new Set<unknown>([...CONTROL_ROLES, 'pressable', 'touchable']);
const HEADING_ROLES = new Set<unknown>(['heading', 'header']);

const INTERACTIVE_TYPES = new Set([
  'button',
  'input',
  'switch',
  'checkbox',
  'radio',
  'touchable',
  'listItem',
]);

// ============================================================================
// Helpers
// ============================================================================

function severityRank(s: PageHealthSeverity): number {
  if (s === 'CRITICAL') return 3;
  if (s === 'WARNING') return 2;
  return 1;
}

function worstSeverity(findings: PageHealthFinding[]): PageHealthSeverity {
  let worst: PageHealthSeverity = 'OK';
  for (const f of findings) {
    if (severityRank(f.severity) > severityRank(worst)) {
      worst = f.severity;
    }
  }
  return worst;
}

interface NormRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Project a mobile `state.layout` (pixels) into 0-1 viewport coords.
 *
 * Returns null when the element hasn't been measured yet (layout=null) or the
 * viewport is degenerate (width/height ≤ 0) — the analyzer COUNTS those as
 * unmeasured geometry rather than guessing.
 */
function normalizeRect(
  state: NativeElementState,
  viewport: { width: number; height: number }
): NormRect | null {
  const layout = state.layout;
  if (!layout) return null;
  if (viewport.width <= 0 || viewport.height <= 0) return null;
  // pageX/pageY are the absolute device-relative coords — what the analyzer
  // wants. Fall back to x/y (parent-relative) if the platform didn't fill
  // pageX/pageY; this loses absolute positioning but is better than dropping
  // the element entirely.
  const px = layout.pageX ?? layout.x;
  const py = layout.pageY ?? layout.y;
  return {
    x: px / viewport.width,
    y: py / viewport.height,
    width: layout.width / viewport.width,
    height: layout.height / viewport.height,
  };
}

// ============================================================================
// Analyzer
// ============================================================================

/**
 * Run the page-health producer over the mobile registry's elements and answer
 * with an {@link Observation}. Never throws.
 *
 * The pipeline mirrors the canonical analyzer step-for-step:
 *
 *   1. Visible filter (state.visible + measurable layout); visible elements
 *      whose layout is unmeasured are counted into `coverage.unmeasured`
 *   2. Spatial coverage on a 20x20 grid + left/right halves
 *   3. Layout regions (sidebar/header/content) by center-point
 *   4. Element diversity (nav-only flag)
 *   5. Text signal scanning (errors / loading / empty)
 *   6. Interactive readiness (disabled ratio across interactive types)
 *   7. Visual anomalies (zero-size, outside-viewport)
 *   8. ASCII heatmap
 *   9. Worst severity rollup
 */
export function diagnosePageHealth(
  input: PageHealthInput,
  options: PageHealthOptions = {}
): PageHealthObservation {
  const producer = options.producer ?? defaultProducer();
  try {
    return observe(input, producer, options.evaluatedAt);
  } catch (err) {
    return Observation.unknown(
      'producer_failed',
      `page-health producer threw: ${err instanceof Error ? err.message : String(err)}`,
      Observation.provenance({ producer })
    );
  }
}

function observe(
  input: PageHealthInput,
  producer: ObservationProducer,
  evaluatedAt: ObservationTime | undefined
): PageHealthObservation {
  const base: ObservationProvenanceInit = {
    producer,
    observedAt: input.observedAt,
    evaluatedAt,
  };

  if (!Array.isArray(input.elements)) {
    return Observation.unknown(
      'input_missing',
      'the registry handed over no `elements` array, so there was nothing to analyze; ' +
        'this says nothing about the screen itself',
      Observation.provenance({ ...base, observedAt: null })
    );
  }
  const elements = input.elements as PageHealthElement[];

  const viewport = input.viewport;
  if (!viewport || !(viewport.width > 0) || !(viewport.height > 0)) {
    return Observation.unknown(
      'input_missing',
      viewport
        ? `the device viewport is degenerate (${viewport.width}x${viewport.height}), so no ` +
            'element can be placed on screen — pass `body.viewport` or wire `viewportProvider`'
        : 'the device viewport is unknown, so no element can be placed on screen — pass ' +
            '`body.viewport` or wire `viewportProvider`',
      Observation.provenance(base)
    );
  }

  if (elements.length === 0 && (input.registeredComponents ?? 0) === 0) {
    return Observation.unknown(
      'producer_not_run',
      'the registry reports zero elements and zero components — nothing has registered ' +
        'yet, so there was nothing to look at',
      Observation.provenance(base)
    );
  }

  return analyze(elements, viewport, base);
}

/**
 * Why a registry that HAS elements left the producer nothing to place on
 * screen. Either inputs were missing (no boolean `state.visible`, or visible
 * elements whose layout has not been measured — counted in
 * `coverage.unmeasured`), or every element reports `visible: false` (its
 * route is off-screen via `markRouteOffscreen`, or it is unmounted): then whatever IS on screen is
 * not a registered element, and a screen the producer cannot see is not a
 * blank screen.
 */
function nothingOnScreenDetail(
  elements: PageHealthElement[],
  visibleCount: number,
  visibilityUnstated: number
): string {
  if (visibilityUnstated === 0 && visibleCount > 0) {
    return (
      `all ${visibleCount} visible element(s) have no measured layout yet, so spatial ` +
      'coverage, layout regions and visual anomalies cannot be measured'
    );
  }
  if (visibilityUnstated > 0) {
    const geometry =
      visibleCount > 0
        ? ` and none of the ${visibleCount} visible one(s) has a measured layout`
        : '';
    return (
      `${visibilityUnstated} of ${elements.length} element(s) carry no boolean ` +
      `\`state.visible\`${geometry}, so no element can be placed on screen; spatial ` +
      'coverage, layout regions and visual anomalies cannot be measured'
    );
  }
  const unmounted = elements.filter((el) => el.state?.mounted === false).length;
  return (
    `all ${elements.length} registered element(s) report visible: false (unmounted=${unmounted}, ` +
    `off-screen route or otherwise=${elements.length - unmounted}), so ` +
    'whatever is on screen is not a registered element and there is nothing on screen to ' +
    'measure; this says nothing about whether the screen is blank'
  );
}

/** These hold something even when they have no text. */
const FIELD_TYPES = new Set(['input', 'switch', 'checkbox', 'radio']);

/**
 * The registered texts with what their own props say about them. There is no
 * page to read on React Native, so an unregistered alert around a registered
 * text stays unknown, and so does everything about an entry without props.
 */
function textsOf(elements: PageHealthElement[]): PageText[] {
  return elements
    .filter((el) => el.state?.visible !== false)
    .flatMap(({ type, state, props }) => {
      const text = state?.textContent;
      if (!text && !FIELD_TYPES.has(type)) return [];
      const sign = signOf(type, props);
      // A message that can be tapped is a message, not the label of a control.
      const isMessage = sign === 'alert' || sign === 'status';
      return {
        text: text || null,
        sign,
        heading: type === 'heading' || HEADING_ROLES.has(roleOf(props)),
        control: !isMessage && (CONTROL_TYPES.has(type) || CONTROL_ROLES.has(roleOf(props))),
      };
    });
}

const roleOf = (props: Record<string, unknown> | undefined): unknown =>
  props?.role ?? props?.accessibilityRole;

function signOf(type: string, props: Record<string, unknown> | undefined): PageText['sign'] {
  const role = roleOf(props);
  if (role === 'alert') return 'alert';
  if (type === 'listItem') return 'data';
  const live = props?.['aria-live'] ?? props?.accessibilityLiveRegion;
  if (role === 'status' || live === 'polite' || live === 'assertive') return 'status';
  return props ? null : undefined;
}

function analyze(
  elements: PageHealthElement[],
  viewport: { width: number; height: number },
  base: ObservationProvenanceInit
): PageHealthObservation {
  const findings: PageHealthFinding[] = [];

  // Considered = elements that are, or may be, on screen: the visible ones
  // plus those whose state never said whether they are visible. Measured =
  // the visible ones whose layout projects. The difference is COUNTED, never
  // silently dropped.
  const onScreen = elements.filter((el) => el.state?.visible === true);
  const visibilityUnstated = elements.filter(
    (el) => typeof (el.state as { visible?: unknown } | undefined)?.visible !== 'boolean'
  ).length;
  const visible = onScreen.flatMap((el) => {
    const rect = normalizeRect(el.state, viewport);
    return rect ? [{ el, rect }] : [];
  });
  const withoutGeometry = onScreen.length - visible.length;
  const unmeasured: UnmeasuredDimension[] = [];
  if (withoutGeometry > 0) {
    unmeasured.push({ dimension: 'geometry', count: withoutGeometry, code: 'input_missing' });
  }
  if (visibilityUnstated > 0) {
    unmeasured.push({ dimension: 'visibility', count: visibilityUnstated, code: 'input_missing' });
  }
  const coverage = {
    considered: onScreen.length + visibilityUnstated,
    measured: visible.length,
    unmeasured,
  };

  if (elements.length > 0 && visible.length === 0) {
    // Elements exist but none can be placed on screen: the spatial checks
    // would report a CRITICAL blank screen over nothing looked at.
    return Observation.unknown(
      'input_missing',
      nothingOnScreenDetail(elements, onScreen.length, visibilityUnstated),
      Observation.provenance({ ...base, coverage })
    );
  }

  // --- Step 2: Spatial coverage ---------------------------------------------
  const grid: boolean[][] = Array.from({ length: GRID_SIZE }, () =>
    Array.from({ length: GRID_SIZE }, () => false)
  );

  for (const { rect } of visible) {
    const colStart = Math.max(0, Math.floor(rect.x * GRID_SIZE));
    const colEnd = Math.min(GRID_SIZE, Math.ceil((rect.x + rect.width) * GRID_SIZE));
    const rowStart = Math.max(0, Math.floor(rect.y * GRID_SIZE));
    const rowEnd = Math.min(GRID_SIZE, Math.ceil((rect.y + rect.height) * GRID_SIZE));
    for (let r = rowStart; r < rowEnd; r++) {
      for (let c = colStart; c < colEnd; c++) {
        grid[r][c] = true;
      }
    }
  }

  const totalCells = GRID_SIZE * GRID_SIZE;
  const halfCells = totalCells / 2;
  let filled = 0;
  let leftFilled = 0;
  let rightFilled = 0;
  const half = GRID_SIZE / 2;
  for (let r = 0; r < GRID_SIZE; r++) {
    for (let c = 0; c < GRID_SIZE; c++) {
      if (grid[r][c]) {
        filled++;
        if (c < half) leftFilled++;
        else rightFilled++;
      }
    }
  }
  const coveragePct = Math.round((filled / totalCells) * 100);
  const leftHalfPct = Math.round((leftFilled / halfCells) * 100);
  const rightHalfPct = Math.round((rightFilled / halfCells) * 100);

  let spatialSeverity: PageHealthSeverity = 'OK';
  if (coveragePct < 15) spatialSeverity = 'CRITICAL';
  else if (coveragePct < 30) spatialSeverity = 'WARNING';
  if (rightHalfPct < 5 && leftHalfPct > 20) spatialSeverity = 'CRITICAL';

  findings.push({
    check: 'spatial_coverage',
    severity: spatialSeverity,
    detail: `Elements cover ${coveragePct}% of viewport. Left=${leftHalfPct}%, Right=${rightHalfPct}%`,
    data: {
      coverage_pct: coveragePct,
      left_half_pct: leftHalfPct,
      right_half_pct: rightHalfPct,
    },
  });

  // --- Step 3: Layout regions -----------------------------------------------
  let sidebar = 0;
  let header = 0;
  let content = 0;
  for (const { rect } of visible) {
    const cx = rect.x + rect.width / 2;
    const cy = rect.y + rect.height / 2;
    if (cx < 0.2) sidebar++;
    else if (cy < 0.08) header++;
    else content++;
  }

  let layoutSeverity: PageHealthSeverity = 'OK';
  if (content === 0) layoutSeverity = 'CRITICAL';
  else if (content < 3) layoutSeverity = 'WARNING';

  findings.push({
    check: 'layout_regions',
    severity: layoutSeverity,
    detail: `sidebar=${sidebar}, header=${header}, content=${content}`,
    data: { sidebar, header, content },
  });

  // --- Step 4: Element diversity --------------------------------------------
  const typeCounts: Record<string, number> = {};
  for (const el of elements) {
    const t = el.type || 'unknown';
    typeCounts[t] = (typeCounts[t] ?? 0) + 1;
  }
  const allNav = elements.length > 5 && Object.keys(typeCounts).every((k) => NAV_TYPES.has(k));
  const diversitySeverity: PageHealthSeverity = allNav ? 'WARNING' : 'OK';

  findings.push({
    check: 'element_diversity',
    severity: diversitySeverity,
    detail: `${Object.keys(typeCounts).length} type(s) across ${elements.length} elements${
      allNav ? ' (navigation-only)' : ''
    }`,
    data: { types: typeCounts },
  });

  // --- Step 5: Text signal scanning -----------------------------------------
  // No CSS-class scan on RN (no class names): `css_signals` is always empty.
  const words = collectPageWords(textsOf(elements));
  findings.push({
    check: 'text_signals',
    ...textSignals(words, [], words.untold > 0 ? 'its entry carries no props' : null),
  });

  // --- Step 6: Interactive readiness ----------------------------------------
  let interactiveTotal = 0;
  let interactiveDisabled = 0;
  for (const el of elements) {
    if (!INTERACTIVE_TYPES.has(el.type)) continue;
    interactiveTotal++;
    if (el.state?.enabled === false) interactiveDisabled++;
  }
  const interactiveSeverity: PageHealthSeverity =
    interactiveTotal > 0 && interactiveDisabled / interactiveTotal > 0.5 ? 'WARNING' : 'OK';

  findings.push({
    check: 'interactive_readiness',
    severity: interactiveSeverity,
    detail: `${interactiveTotal} interactive elements, ${interactiveDisabled} disabled`,
    data: { total: interactiveTotal, disabled: interactiveDisabled },
  });

  // --- Step 7: Visual anomalies ---------------------------------------------
  // `outside_viewport` counts only *horizontal* overflow. Below-fold and
  // above-fold content is normal on scrollable mobile screens and must not
  // flag — see the fold-semantics note at the top of this file.
  let zeroSize = 0;
  let outsideViewport = 0;
  for (const { rect } of visible) {
    if (rect.width === 0 || rect.height === 0) zeroSize++;
    if (rect.x + rect.width < 0 || rect.x > 1) {
      outsideViewport++;
    }
  }
  const anomalySeverity: PageHealthSeverity =
    zeroSize > 0 || outsideViewport > 0 ? 'WARNING' : 'OK';

  findings.push({
    check: 'visual_anomalies',
    severity: anomalySeverity,
    detail: `zero_size=${zeroSize}, outside_viewport=${outsideViewport} (horizontal-overflow only; below/above-fold scrollable content is not an anomaly)`,
    data: { zero_size: zeroSize, outside_viewport: outsideViewport },
  });

  // --- Step 8: ASCII heatmap ------------------------------------------------
  const heatmap: string[] = grid.map((row) => row.map((cell) => (cell ? '#' : '.')).join(''));

  return Observation.measured(
    {
      summary: worstSeverity(findings),
      findings,
      heatmap,
      element_count: elements.length,
      visible_count: visible.length,
    },
    // A deduction over the registry, not an estimate.
    Observation.provenance({ ...base, coverage })
  );
}
