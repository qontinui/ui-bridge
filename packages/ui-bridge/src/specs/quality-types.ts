/**
 * Quality Evaluator Types
 *
 * Type definitions for the holistic UI quality evaluation system.
 * Metrics measure density, spacing, color, typography, and cross-element consistency.
 */

import type { ElementDesignData, ElementStructure } from '../core/types';
import type { DensityLandmark } from '../density/schema';

// ============================================================================
// Viewport
// ============================================================================

export interface ViewportDimensions {
  width: number;
  height: number;
  /**
   * The page's scrollable extent and scroll offset, when measured
   * (`/design/evaluate` reads them from the live document). Absent, the
   * structural metrics read the first screen as rect `y` in `[0, height)` and
   * report horizontal page scroll as not measured.
   */
  documentWidth?: number;
  documentHeight?: number;
  scrollX?: number;
  scrollY?: number;
}

// ============================================================================
// Metric IDs
// ============================================================================

export type QualityMetricCategory =
  | 'ux'
  | 'density'
  | 'spacing'
  | 'color'
  | 'typography'
  | 'consistency';

export type QualityMetricId =
  // UX (5)
  | 'contentOverflow'
  | 'aboveFoldRatio'
  | 'informationDensity'
  | 'containerEfficiency'
  | 'viewportUtilization'
  // Density & Layout (6)
  | 'elementDensity'
  | 'whitespaceRatio'
  | 'localDensityBalance'
  | 'horizontalBalance'
  | 'verticalBalance'
  | 'alignmentConsistency'
  // Spacing (4)
  | 'spacingScaleAdherence'
  | 'spacingConsistency'
  | 'lineHeightRatio'
  | 'interGroupSpacingRatio'
  // Color (4)
  | 'uniqueColorCount'
  | 'wcagContrastCompliance'
  | 'colorHarmony'
  | 'saturationConsistency'
  // Typography (4)
  | 'typeScaleAdherence'
  | 'fontWeightConsistency'
  | 'headingHierarchy'
  | 'fontFamilyCount'
  // Consistency (4)
  | 'buttonConsistency'
  | 'cardConsistency'
  | 'inputConsistency'
  | 'touchTargetCompliance'
  // Custom Properties
  | 'customPropertyConsistency';

// ============================================================================
// Metric Results
// ============================================================================

export type MetricFindingSeverity = 'error' | 'warning' | 'info';

export interface MetricFinding {
  severity: MetricFindingSeverity;
  message: string;
  recommendation?: string;
  /** Registered element ids the finding is about. */
  elementIds?: string[];
  /**
   * Regions the finding is about that no evaluated element carries: a
   * functional group's synthetic key (`<kind>#<n>`; a group with a registered
   * id is reported in `elementIds`) or an unregistered text block
   * (`dom:<tag>.<class>#<n>`). Keys
   * are stable within one report only — `<kind>#<n>` is numbered over the
   * evaluated batch. The matching `rawData` hit carries each one's rect.
   */
  regionIds?: string[];
}

export interface MetricResult {
  metricId: QualityMetricId;
  /** 0-100; null when the metric is disabled, or could not measure what it names (`rawData.unmeasured`). */
  score: number | null;
  label: string;
  category: QualityMetricCategory;
  enabled: boolean;
  weight: number;
  findings: MetricFinding[];
  rawData?: Record<string, unknown>;
}

// ============================================================================
// Quality Contexts
// ============================================================================

export interface MetricContextConfig {
  enabled: boolean;
  weight: number; // 0-1
  thresholds: {
    good: number; // score >= good → no issue
    warning: number; // score >= warning → warning, else error
  };
}

export interface QualityContext {
  name: string;
  description: string;
  metrics: Partial<Record<QualityMetricId, MetricContextConfig>>;
}

// ============================================================================
// Evaluation Report
// ============================================================================

/**
 * Elements with more than one registry entry. Each is evaluated once, under
 * its first id.
 */
export interface QualityMergedEntries {
  /** How many elements that are. */
  count: number;
  /** The id each was evaluated under, and its other ids. At most 20. */
  elements: Array<{ elementId: string; mergedIds: string[] }>;
}

/**
 * The `/design/evaluate` report. Values, not verdicts: scores and findings only.
 * There is deliberately no letter grade and no aggregate score (no weighted
 * overall, no UX sub-score) — a grade or a total is a judgment, and the standard a
 * score is judged against belongs to the caller (`domain_spec/ui-bridge`
 * behaviour (3)). Judge the per-metric `score`, `weight` and `findings`.
 */
export interface QualityEvaluationReport {
  contextName: string;
  metrics: MetricResult[];
  topIssues: MetricFinding[];
  totalElements: number;
  viewport: ViewportDimensions;
  timestamp: number;
  durationMs: number;
  /** The elements that had more than one registry entry; absent when none had. */
  mergedEntries?: QualityMergedEntries;
}

// ============================================================================
// Snapshot Diff
// ============================================================================

export interface SnapshotBaseline {
  elements: ElementDesignData[];
  viewport: ViewportDimensions;
  timestamp: number;
  label?: string;
}

export interface StyleChange {
  property: string;
  oldValue: string;
  newValue: string;
}

export interface LayoutShift {
  dx: number;
  dy: number;
  dWidth: number;
  dHeight: number;
}

export interface ElementDiff {
  elementId: string;
  changeType: 'added' | 'removed' | 'modified';
  styleChanges?: StyleChange[];
  layoutShift?: LayoutShift;
}

export interface SnapshotDiffReport {
  added: ElementDiff[];
  removed: ElementDiff[];
  modified: ElementDiff[];
  cumulativeLayoutShift: number;
  hasSignificantChanges: boolean;
}

// ============================================================================
// Metric Function Signature
// ============================================================================

/**
 * A visible run of text on the page that no registered element carries — a
 * subtitle in a `<span>`, an intro in an untagged `<div>`. Read in the page
 * (scrubbed) so the redundant-text check sees what a reader sees, not only
 * what the registry holds. `id` is synthetic (`dom:<tag>.<class>#<n>`, in
 * document order) and `rect` is viewport-relative, so a finding still maps to
 * a region of the frame.
 */
export interface QualityTextBlock {
  id: string;
  tagName: string;
  text: string;
  rect: { x: number; y: number; width: number; height: number };
  /** The nearest registered ancestor, when one exists. */
  parentId?: string;
  group?: ElementStructure['group'];
  /** The nearest landmark ancestor in the DOM (the block itself included), registered or not; null when none. */
  landmark?: DensityLandmark | null;
}

/** A box in the window, in px. */
export type QualityRect = ElementDesignData['rect'];

/** A space between two neighbours on a row's line, and what made it (`ai/design-row-space.ts`). */
export interface QualityRowSpace {
  /**
   * `gap`: margins, paddings, column gaps, word spaces and empty boxes of a
   * set width fill it. `free`: the layout left some of it over. `unknown`:
   * the page cannot say (`reason`).
   */
  kind: 'gap' | 'free' | 'unknown';
  reason?: string;
  /** In px, up to the painted box around a neighbour, if there is one. */
  width: number;
  /**
   * The paddings in it of boxes nobody can see: unpainted, each with the same
   * padding on both sides. They belong to the distance or to the boxes.
   */
  paddings?: number[];
  /** Two painted boxes that touch: one control in two parts, or a gap that is missing. */
  isJoint?: boolean;
  /** The nearest element both neighbours sit in, numbered. Only gaps of one container are compared. */
  container: number;
}

/** Everything painted on the line of one row of registered siblings, left to right. */
export interface QualityRowLine {
  /** The registered siblings of the row, left to right. */
  elementIds: string[];
  /** For each of them, which of `things` it is (or is part of). */
  at: number[];
  /** What is painted on the line, with or without an entry. */
  things: Array<{ x1: number; x2: number }>;
  /** `spaces[i]` lies between `things[i]` and `things[i + 1]`. */
  spaces: QualityRowSpace[];
}

/** The box of one thing the page shows: a text, a control, an image (`ai/design-paint.ts`). */
export interface QualityPaintBox {
  /** The registered element it is the box of. Absent: what it shows has no entry. */
  elementId?: string;
  /** As much of it as its ancestors let it paint. What a scroller hides is not cut off. */
  rect: QualityRect;
  /** What of it shows as the page is scrolled now, when that is less; `null`: nothing. */
  inView?: QualityRect | null;
  /** The nearest registered ancestor, when one exists. */
  parentId?: string;
  /** As `ElementStructure.occludedPct`. */
  occludedPct?: number;
  /**
   * What stands in it: for a registered control with registered elements inside,
   * such as a card that is a link. The boxes of the page do not repeat it.
   */
  holds?: QualityPaintBox[];
}

/** A margin of an element, as its style names it. */
export type QualityMargin = 'marginTop' | 'marginRight' | 'marginBottom' | 'marginLeft';

/** Page-level data beside the registered elements (`/design/evaluate` collects it). */
export interface QualityPageData {
  /** Unregistered text blocks within the first two screens. Absent: not collected. */
  textBlocks?: QualityTextBlock[];
  /**
   * True when the collector cut text blocks (past its window or its cap): copy
   * beyond them is UNKNOWN to the text metrics. An explicit `false`: it cut
   * nothing. ABSENT, with `textBlocks` supplied: whether anything was cut is
   * itself UNKNOWN, and is reported as such. The collector always sets it.
   */
  textBlocksTruncated?: boolean;
  /**
   * What stands between the siblings of each row. Absent: not collected, and
   * the distances between registered elements are not measured.
   */
  rowLines?: QualityRowLine[];
  /**
   * What the page shows, with or without an entry. Absent: not collected, and
   * the area metrics speak of the registered content only.
   */
  paintBoxes?: QualityPaintBox[];
  /**
   * How many things are left out of `paintBoxes` for their size, as large as the
   * main pane of a page. Such a log, button or blank box counts by what it holds.
   */
  panes?: number;
  /**
   * In place of `paintBoxes`, for a request that names elements: what shows of
   * them as the page is scrolled now, by element id, when an ancestor hides
   * some of it; `null`: nothing, also of an element that paints nothing.
   * Absent: not collected, and each element counts with its whole box.
   */
  inView?: ReadonlyMap<string, QualityRect | null>;
  /**
   * The non-zero margins nobody set: `auto`, by element id. Absent: not
   * collected, and every margin counts as set.
   */
  autoMargins?: ReadonlyMap<string, readonly QualityMargin[]>;
  /** Non-zero margins of which this browser cannot say whether they are `auto`. */
  marginsNotReadable?: number;
}

export type MetricFunction = (
  elements: ElementDesignData[],
  viewport: ViewportDimensions,
  page?: QualityPageData
) => MetricResult;

// ============================================================================
// Evaluate Request (for server handlers)
// ============================================================================

export interface EvaluateRequest {
  context?: string;
  customContext?: QualityContext;
  elementIds?: string[];
  viewport?: ViewportDimensions;
}
