/**
 * Quality Metrics
 *
 * 22 metric functions measuring holistic UI quality across
 * density, spacing, color, typography, and consistency.
 * All functions are pure — no DOM or browser APIs.
 */

import type { ElementDesignData, TokenAttribution } from '../core/types';
import { ARIA_ROLES } from '../core/a11y';
import { answersToNamedType } from '../core/element-kind';
import { REDACTED_VALUE } from '../core/redaction';
import type { MetricFinding, MetricFunction, QualityMetricId } from './quality-types';
import { makeResult } from './quality/metric-result';
import { contentOverflow } from './quality/overflow';
import { informationDensity } from './quality/information-density';
import { elementDensity, whitespaceRatio } from './quality/coverage';
import { isInteractive } from './quality/functional-groups';
import {
  clip,
  contains,
  exclusionReason,
  isRendered,
  renderedLeaves,
  unionArea,
  visibleLeaves,
  type ExclusionReason,
  type Rect,
} from './quality/geometry';

export { contentOverflow, informationDensity, elementDensity, whitespaceRatio };
import {
  parseColor,
  rgbToHsl,
  contrastRatio,
  clusterColors,
  isGrayscale,
  hueDistance,
  isVisibleColor,
  compositeOver,
  type RGBA,
} from './color-utils';

// ============================================================================
// Helpers
// ============================================================================

function parsePx(value: string): number {
  const n = parseFloat(value);
  return isNaN(n) ? 0 : n;
}

function coefficientOfVariation(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  if (mean === 0) return 0;
  const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance) / Math.abs(mean);
}

function elementArea(el: ElementDesignData): number {
  return el.rect.width * el.rect.height;
}

/** The area of a rect, 0 for none (a `clip` that did not overlap). */
function areaOf(rect: { width: number; height: number } | null): number {
  return rect ? rect.width * rect.height : 0;
}

// ============================================================================
// UX Helpers
// ============================================================================

const CONTENT_BEARING_TYPES = new Set([
  'heading',
  'paragraph',
  'label',
  'metric-value',
  'badge',
  'input',
  'textbox',
  'textarea',
  'select',
  'combobox',
  'listbox',
  'list-item',
  'table-cell',
  'table-header',
  'caption',
  'description-text',
  'status-message',
  'code-block',
  'blockquote',
  'nav-text',
]);

function isContentBearing(el: ElementDesignData): boolean {
  return CONTENT_BEARING_TYPES.has(el.type.toLowerCase());
}

/** Split a CSS value on whitespace outside parentheses (`1px solid rgb(0, 0, 0)` -> 3 tokens). */
function cssTokens(value: string): string[] {
  const tokens: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of value.trim()) {
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && (ch === ' ' || ch === '\t' || ch === '\n')) {
      if (current) tokens.push(current);
      current = '';
    } else current += ch;
  }
  if (current) tokens.push(current);
  return tokens;
}

const BORDER_STYLES = new Set([
  'none',
  'hidden',
  'dotted',
  'dashed',
  'solid',
  'double',
  'groove',
  'ridge',
  'inset',
  'outset',
]);

/**
 * The `border` shorthand as a surface edge: `visible` (a non-zero width, a
 * drawn style and a visible colour), `none`, or `unreadable`. Unreadable is
 * an empty shorthand (only the shorthand is collected, and a computed
 * shorthand is `""` when the four sides differ, so an empty value says
 * nothing about the border) or a colour that cannot be parsed (the token, or
 * the text colour a colourless or `currentcolor` border falls back to).
 * `currentcolor` is the text colour.
 *
 * Known inflation: ui-bridge-native's `borderToCss` also emits `""` when no
 * border is set at all, and `ExtendedComputedStyles` carries no other border
 * signal to tell the two apart, so on native design data `borderUnreadable`
 * counts borderless candidates too. It stays a count beside the score; it
 * never detects a surface.
 */
function readBorder(el: ElementDesignData): 'visible' | 'none' | 'unreadable' {
  const border = parseBorderShorthand(el);
  if (!border) return 'unreadable';
  const { width, style, colour } = border;
  if (width <= 0 || !style || style === 'none' || style === 'hidden') return 'none';
  // No colour in the shorthand: the border is drawn in the text colour. A
  // colour token that cannot be parsed is unreadable, as for a shadow layer.
  const token = colour?.toLowerCase() === 'currentcolor' ? undefined : colour;
  // A colour that cannot be parsed, whether the token or the text colour it
  // falls back to, is unreadable rather than "no border".
  const c = parseColor(token ?? el.styles.color);
  if (c === null) return 'unreadable';
  return isVisibleColor(c) ? 'visible' : 'none';
}

/**
 * The `border` shorthand's width (`<number>px`), style and colour tokens.
 * Null when the shorthand is absent or empty.
 */
function parseBorderShorthand(
  el: ElementDesignData
): { width: number; style: string; colour: string | undefined } | null {
  const raw: unknown = el.styles.border;
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  let width = 0;
  let style = '';
  const colour: string[] = [];
  for (const token of cssTokens(raw)) {
    const lower = token.toLowerCase();
    if (!style && BORDER_STYLES.has(lower)) style = lower;
    else if (!width && /^[\d.]+px$/.test(lower)) width = parsePx(lower);
    else colour.push(token);
  }
  return { width, style, colour: colour.length > 0 ? colour.join(' ') : undefined };
}

/** Split a CSS list on commas outside parentheses (`box-shadow` layers). */
function cssLayers(value: string): string[] {
  const layers: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of value) {
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      layers.push(current);
      current = '';
    } else current += ch;
  }
  layers.push(current);
  return layers.map((l) => l.trim()).filter((l) => l !== '');
}

/**
 * What a `box-shadow` paints: `visible` when a layer has a visible colour (a
 * layer with no colour token, or a `currentcolor` one, is drawn in the text
 * colour; an unreadable text colour makes the layer unreadable) AND a non-zero
 * length — x or y offset, blur or spread (`inset` still counts); a layer with
 * every length 0 paints nothing, whatever its colour (e.g. Tailwind's ring-0 /
 * shadow-none layers). A layer whose colour token the parser cannot read
 * (`color-mix()`, a `var()` fallback) is never drawn in the text colour: it
 * makes no surface, and when no other layer paints the shadow is `unreadable`
 * (counted, like an unreadable border) — unless every length of that layer is
 * 0, when it paints nothing either way.
 */
function readShadow(el: ElementDesignData): 'visible' | 'none' | 'unreadable' {
  const shadow: unknown = el.styles.boxShadow;
  if (typeof shadow !== 'string' || shadow.trim().toLowerCase() === 'none') return 'none';
  let unreadable = false;
  for (const layer of cssLayers(shadow)) {
    let colour: string | undefined;
    let paints = false;
    let unknown = false;
    for (const token of cssTokens(layer)) {
      // `currentcolor` is the text colour, the same as no colour token.
      if (token.toLowerCase() === 'inset' || token.toLowerCase() === 'currentcolor') continue;
      const n = parseFloat(token);
      if (!isNaN(n)) {
        if (n !== 0) paints = true;
      } else if (parseColor(token) !== null) colour = token;
      else unknown = true;
    }
    // A layer with every length 0 paints nothing, readable colour or not.
    if (!paints) continue;
    if (unknown) {
      unreadable = true;
      continue;
    }
    const c = parseColor(colour ?? el.styles.color);
    // The text colour a colourless or currentcolor layer falls back to may
    // itself be unreadable (absent on native data, var(), color(display-p3)).
    if (c === null) {
      unreadable = true;
      continue;
    }
    if (isVisibleColor(c)) return 'visible';
  }
  return unreadable ? 'unreadable' : 'none';
}

/**
 * A surface: an element that paints a box — a visible background, a visible
 * border, or a box shadow with a visible layer. (A computed transparent
 * background is `rgba(0, 0, 0, 0)`, which parses: only a VISIBLE background
 * counts.)
 */
function isSurface(el: ElementDesignData): boolean {
  if (isVisibleColor(parseColor(el.styles.backgroundColor))) return true;
  if (readBorder(el) === 'visible') return true;
  return readShadow(el) === 'visible';
}

/**
 * A surface candidate skipped only because its border could not be read:
 * no background, no shadow, and an empty `border` shorthand or a border
 * colour token that cannot be parsed.
 */
function borderUnreadable(el: ElementDesignData): boolean {
  return !isSurface(el) && readBorder(el) === 'unreadable';
}

/** A surface candidate whose shadow colour could not be read, and that paints nothing else. */
function shadowUnreadable(el: ElementDesignData): boolean {
  return !isSurface(el) && readShadow(el) === 'unreadable';
}

function isLargeEnoughBox(el: ElementDesignData): boolean {
  return el.rect.width >= 100 && el.rect.height >= 80;
}

function hasBoxShape(el: ElementDesignData): boolean {
  const hasRadius = parsePx(el.styles.borderRadius) > 0;
  const hasPadding = parsePx(el.styles.paddingTop) > 0 || parsePx(el.styles.paddingLeft) > 0;
  return (hasRadius || hasPadding) && isLargeEnoughBox(el);
}

function isContainerElement(el: ElementDesignData): boolean {
  return isRendered(el) && isSurface(el) && hasBoxShape(el);
}

// ============================================================================
// UX (5 metrics)
// ============================================================================

export const aboveFoldRatio: MetricFunction = (elements, viewport) => {
  const contentElements = elements.filter(isContentBearing);
  if (contentElements.length === 0)
    return makeResult('aboveFoldRatio', 'Above Fold Ratio', 'ux', null, [], {
      unmeasured: 'no content-bearing element',
    });

  const visibleCount = contentElements.filter(
    (el) => el.rect.y + el.rect.height <= viewport.height
  ).length;
  const score = (visibleCount / contentElements.length) * 100;
  const findings: MetricFinding[] = [];

  if (score < 70) {
    const belowCount = contentElements.length - visibleCount;
    findings.push({
      severity: score < 40 ? 'error' : 'warning',
      message: `Only ${visibleCount} of ${contentElements.length} content elements are above the fold (${belowCount} require scrolling).`,
      recommendation: 'Move critical content above the fold or reduce vertical space usage.',
    });
  }

  return makeResult('aboveFoldRatio', 'Above Fold Ratio', 'ux', score, findings, {
    visibleCount,
    totalCount: contentElements.length,
  });
};

/**
 * The share of each visible container that its DIRECT rendered children cover
 * (the union of their rects, so overlapping children count once). Direct means
 * by `parentId` when structure was collected, else the smallest rendered
 * container whose rect holds the child. Until 2026-11 it summed every
 * geometrically contained element, grandchildren and hidden ones included.
 */
export const containerEfficiency: MetricFunction = (elements, _viewport) => {
  const rendered = elements.filter(isRendered);
  const containers = rendered.filter(isContainerElement);
  const containerBorderUnreadable = rendered.filter(
    (el) => hasBoxShape(el) && borderUnreadable(el)
  ).length;
  const containerShadowUnreadable = rendered.filter(
    (el) => hasBoxShape(el) && shadowUnreadable(el)
  ).length;
  if (containers.length === 0)
    return makeResult('containerEfficiency', 'Container Efficiency', 'ux', null, [], {
      unmeasured: 'no surface element detected',
      borderUnreadable: containerBorderUnreadable,
      shadowUnreadable: containerShadowUnreadable,
    });

  const containerIds = new Set(containers.map((c) => c.elementId));
  const haveStructure = rendered.every((el) => el.structure);
  const parentOf = (el: ElementDesignData): string | undefined => {
    if (haveStructure) {
      const p = el.structure?.parentId;
      return p && containerIds.has(p) ? p : undefined;
    }
    let best: ElementDesignData | undefined;
    for (const c of containers) {
      if (c === el || !contains(c.rect, el.rect)) continue;
      if (contains(el.rect, c.rect)) continue; // the same box
      if (!best || elementArea(c) < elementArea(best)) best = c;
    }
    return best?.elementId;
  };
  const childrenOf = new Map<string, ElementDesignData[]>();
  for (const el of rendered) {
    const p = parentOf(el);
    if (!p) continue;
    const list = childrenOf.get(p);
    if (list) list.push(el);
    else childrenOf.set(p, [el]);
  }

  const efficiencies: number[] = [];
  const inefficientContainers: string[] = [];

  for (const container of containers) {
    const children = childrenOf.get(container.elementId) ?? [];
    if (children.length === 0) continue;

    const containerArea = elementArea(container);
    if (containerArea === 0) continue;
    const inside = children
      .map((c) => clip(c.rect, container.rect))
      .filter((r): r is NonNullable<typeof r> => r !== null);
    const efficiency = Math.min(1, unionArea(inside) / containerArea);
    efficiencies.push(efficiency);

    if (efficiency < 0.2) {
      inefficientContainers.push(container.elementId);
    }
  }

  if (efficiencies.length === 0)
    return makeResult('containerEfficiency', 'Container Efficiency', 'ux', null, [], {
      unmeasured: 'no detected container has a rendered child',
      borderUnreadable: containerBorderUnreadable,
      shadowUnreadable: containerShadowUnreadable,
    });

  const avgEfficiency = efficiencies.reduce((s, v) => s + v, 0) / efficiencies.length;
  // Ideal: avg >= 0.3
  const score = avgEfficiency >= 0.3 ? 100 : (avgEfficiency / 0.3) * 100;
  const findings: MetricFinding[] = [];

  if (inefficientContainers.length > 0) {
    findings.push({
      severity: avgEfficiency < 0.15 ? 'error' : 'warning',
      message: `${inefficientContainers.length} container(s) are oversized for their content (avg efficiency: ${(avgEfficiency * 100).toFixed(0)}%).`,
      recommendation: 'Reduce container dimensions to better fit their child content.',
      elementIds: inefficientContainers.slice(0, 10),
    });
  }

  return makeResult('containerEfficiency', 'Container Efficiency', 'ux', score, findings, {
    avgEfficiency,
    containerCount: efficiencies.length,
    inefficientCount: inefficientContainers.length,
    borderUnreadable: containerBorderUnreadable,
    shadowUnreadable: containerShadowUnreadable,
  });
};

export const viewportUtilization: MetricFunction = (allElements, viewport) => {
  // The bounding box of the rendered leaves: a hidden element, or a container
  // larger than its content, does not use the viewport.
  const elements = renderedLeaves(allElements);
  if (elements.length === 0)
    return makeResult('viewportUtilization', 'Viewport Utilization', 'ux', null, [], {
      unmeasured: 'no rendered leaf',
    });

  // Compute bounding box of all elements
  const minX = Math.max(0, Math.min(...elements.map((el) => el.rect.x)));
  const minY = Math.max(0, Math.min(...elements.map((el) => el.rect.y)));
  const maxX = Math.min(
    viewport.width,
    Math.max(...elements.map((el) => el.rect.x + el.rect.width))
  );
  const maxY = Math.min(
    viewport.height,
    Math.max(...elements.map((el) => el.rect.y + el.rect.height))
  );

  const usedWidth = maxX - minX;
  const usedHeight = maxY - minY;

  const widthRatio = viewport.width > 0 ? usedWidth / viewport.width : 1;
  const heightRatio = viewport.height > 0 ? usedHeight / viewport.height : 1;
  const utilization = (widthRatio + heightRatio) / 2;

  // Ideal: >= 0.7 utilization
  const score = utilization >= 0.7 ? 100 : (utilization / 0.7) * 100;
  const findings: MetricFinding[] = [];

  if (score < 70) {
    const issues: string[] = [];
    if (widthRatio < 0.6) issues.push(`width (${(widthRatio * 100).toFixed(0)}% used)`);
    if (heightRatio < 0.6) issues.push(`height (${(heightRatio * 100).toFixed(0)}% used)`);
    findings.push({
      severity: 'warning',
      message: `Low viewport utilization: ${issues.join(', ')}. Content occupies only ${(utilization * 100).toFixed(0)}% of available space.`,
      recommendation:
        'Expand content to use more of the available viewport, or center content meaningfully.',
    });
  }

  return makeResult('viewportUtilization', 'Viewport Utilization', 'ux', score, findings, {
    widthRatio,
    heightRatio,
    utilization,
    boundingBox: { minX, minY, maxX, maxY },
    leafCount: elements.length,
  });
};

// ============================================================================
// Density & Layout (6 metrics)
// ============================================================================

export const localDensityBalance: MetricFunction = (allElements, viewport) => {
  // Rendered leaves, clipped to the viewport: nested containers, hidden elements
  // and content below the first screen carry no weight of their own.
  const elements = visibleLeaves(allElements, viewport);
  if (elements.length < 4)
    return makeResult('localDensityBalance', 'Local Density Balance', 'density', null, [], {
      unmeasured: 'fewer than 4 rendered leaves in the viewport',
    });

  const gridCols = 4;
  const gridRows = 4;
  const cellW = viewport.width / gridCols;
  const cellH = viewport.height / gridRows;
  const densities: number[] = [];

  for (let row = 0; row < gridRows; row++) {
    for (let col = 0; col < gridCols; col++) {
      const cellX = col * cellW;
      const cellY = row * cellH;
      let cellArea = 0;
      for (const el of elements) {
        const overlapX = Math.max(
          0,
          Math.min(el.rect.x + el.rect.width, cellX + cellW) - Math.max(el.rect.x, cellX)
        );
        const overlapY = Math.max(
          0,
          Math.min(el.rect.y + el.rect.height, cellY + cellH) - Math.max(el.rect.y, cellY)
        );
        cellArea += overlapX * overlapY;
      }
      densities.push(cellArea / (cellW * cellH));
    }
  }

  const cv = coefficientOfVariation(densities);
  const findings: MetricFinding[] = [];

  let score: number;
  if (cv <= 0.3) {
    score = 100;
  } else if (cv >= 1.0) {
    score = 0;
    findings.push({
      severity: 'error',
      message: `Highly unbalanced density distribution (CV=${cv.toFixed(2)}). Some regions are much denser than others.`,
      recommendation: 'Redistribute content more evenly across the page.',
    });
  } else {
    score = 100 - ((cv - 0.3) / 0.7) * 100;
    if (score < 60) {
      findings.push({
        severity: 'warning',
        message: `Uneven density distribution (CV=${cv.toFixed(2)}).`,
        recommendation: 'Balance content distribution across page regions.',
      });
    }
  }

  return makeResult('localDensityBalance', 'Local Density Balance', 'density', score, findings, {
    cv,
    gridDensities: densities,
    leafCount: elements.length,
  });
};

export const horizontalBalance: MetricFunction = (allElements, viewport) => {
  // Rendered leaves, clipped to the viewport: nested containers, hidden elements
  // and content below the first screen carry no weight of their own.
  const elements = visibleLeaves(allElements, viewport);
  if (elements.length === 0)
    return makeResult('horizontalBalance', 'Horizontal Balance', 'density', null, [], {
      unmeasured: 'no rendered leaf in the viewport',
    });

  // Each leaf's (viewport-clipped) area is split at the midline, so a
  // full-width leaf weighs the same on both sides and a 1 px shift moves the
  // balance by 1 px of area, not by the whole leaf.
  // The leaves are already clipped to the viewport, so its halves bound them.
  const midX = viewport.width / 2;
  const leftHalf = { x: 0, y: 0, width: midX, height: viewport.height };
  const rightHalf = { x: midX, y: 0, width: viewport.width - midX, height: viewport.height };
  let leftArea = 0;
  let rightArea = 0;

  for (const el of elements) {
    leftArea += areaOf(clip(el.rect, leftHalf));
    rightArea += areaOf(clip(el.rect, rightHalf));
  }

  const total = leftArea + rightArea;
  if (total === 0)
    return makeResult('horizontalBalance', 'Horizontal Balance', 'density', null, [], {
      unmeasured: 'the rendered leaves in the viewport have no area',
    });

  const ratio = Math.min(leftArea, rightArea) / Math.max(leftArea, rightArea);
  const findings: MetricFinding[] = [];

  // Ratio 0.8-1.0 = good
  let score: number;
  if (ratio >= 0.8) {
    score = 100;
  } else {
    score = (ratio / 0.8) * 100;
    const heavier = leftArea > rightArea ? 'left' : 'right';
    findings.push({
      severity: ratio < 0.5 ? 'warning' : 'info',
      message: `Horizontal imbalance: ${heavier} side is heavier (ratio=${ratio.toFixed(2)}).`,
      recommendation: `Consider redistributing visual weight toward the ${heavier === 'left' ? 'right' : 'left'} side.`,
    });
  }

  return makeResult('horizontalBalance', 'Horizontal Balance', 'density', score, findings, {
    ratio,
    leftArea,
    rightArea,
    method: 'area-split-at-midline',
    leafCount: elements.length,
  });
};

export const verticalBalance: MetricFunction = (allElements, viewport) => {
  // Rendered leaves, clipped to the viewport: nested containers, hidden elements
  // and content below the first screen carry no weight of their own.
  const elements = visibleLeaves(allElements, viewport);
  if (elements.length === 0)
    return makeResult('verticalBalance', 'Vertical Balance', 'density', null, [], {
      unmeasured: 'no rendered leaf in the viewport',
    });

  // Each leaf's (viewport-clipped) area is split at the midline, as in
  // horizontalBalance; the viewport's halves bound the clipped leaves.
  const midY = viewport.height / 2;
  const topHalf = { x: 0, y: 0, width: viewport.width, height: midY };
  const bottomHalf = { x: 0, y: midY, width: viewport.width, height: viewport.height - midY };
  let topArea = 0;
  let bottomArea = 0;

  for (const el of elements) {
    topArea += areaOf(clip(el.rect, topHalf));
    bottomArea += areaOf(clip(el.rect, bottomHalf));
  }

  const total = topArea + bottomArea;
  if (total === 0)
    return makeResult('verticalBalance', 'Vertical Balance', 'density', null, [], {
      unmeasured: 'the rendered leaves in the viewport have no area',
    });

  const ratio = Math.min(topArea, bottomArea) / Math.max(topArea, bottomArea);
  const findings: MetricFinding[] = [];

  let score: number;
  if (ratio >= 0.8) {
    score = 100;
  } else {
    score = (ratio / 0.8) * 100;
    const heavier = topArea > bottomArea ? 'top' : 'bottom';
    findings.push({
      severity: ratio < 0.5 ? 'warning' : 'info',
      message: `Vertical imbalance: ${heavier} half is heavier (ratio=${ratio.toFixed(2)}).`,
      recommendation: `Consider redistributing visual weight toward the ${heavier === 'top' ? 'bottom' : 'top'}.`,
    });
  }

  return makeResult('verticalBalance', 'Vertical Balance', 'density', score, findings, {
    ratio,
    topArea,
    bottomArea,
    method: 'area-split-at-midline',
    leafCount: elements.length,
  });
};

export const alignmentConsistency: MetricFunction = (elements, _viewport) => {
  if (elements.length < 3)
    return makeResult('alignmentConsistency', 'Alignment Consistency', 'density', null, [], {
      unmeasured: 'fewer than 3 elements',
    });

  const tolerance = 2; // px
  const xEdges = elements.map((el) => el.rect.x);
  const yEdges = elements.map((el) => el.rect.y);

  function countOnLines(values: number[]): number {
    const sorted = [...values].sort((a, b) => a - b);
    let onLine = 0;
    let i = 0;
    while (i < sorted.length) {
      let j = i + 1;
      while (j < sorted.length && sorted[j] - sorted[i] <= tolerance) j++;
      if (j - i >= 2) onLine += j - i; // at least 2 elements share this line
      i = j;
    }
    return onLine;
  }

  const xOnLine = countOnLines(xEdges);
  const yOnLine = countOnLines(yEdges);
  const totalChecks = elements.length * 2;
  const aligned = xOnLine + yOnLine;
  const ratio = totalChecks > 0 ? aligned / totalChecks : 1;

  const score = ratio * 100;
  const findings: MetricFinding[] = [];

  if (score < 60) {
    findings.push({
      severity: 'warning',
      message: `Only ${(ratio * 100).toFixed(0)}% of elements align to shared grid lines.`,
      recommendation: 'Use a consistent grid system to align element edges.',
    });
  }

  return makeResult('alignmentConsistency', 'Alignment Consistency', 'density', score, findings, {
    ratio,
    xOnLine,
    yOnLine,
  });
};

// ============================================================================
// Spacing (4 metrics)
// ============================================================================

export const spacingScaleAdherence: MetricFunction = (elements) => {
  const spacingValues: number[] = [];

  for (const el of elements) {
    for (const prop of [
      'marginTop',
      'marginRight',
      'marginBottom',
      'marginLeft',
      'paddingTop',
      'paddingRight',
      'paddingBottom',
      'paddingLeft',
    ] as const) {
      const v = parsePx(el.styles[prop]);
      if (v > 0) spacingValues.push(v);
    }
  }

  if (spacingValues.length === 0)
    return makeResult('spacingScaleAdherence', 'Spacing Scale Adherence', 'spacing', null, [], {
      unmeasured: 'no non-zero margin or padding',
    });

  const onGrid = spacingValues.filter((v) => v % 4 === 0).length;
  const ratio = onGrid / spacingValues.length;
  const score = ratio * 100;
  const findings: MetricFinding[] = [];

  if (score < 70) {
    const offGrid = spacingValues.filter((v) => v % 4 !== 0);
    const uniqueOffGrid = [...new Set(offGrid)].sort((a, b) => a - b).slice(0, 5);
    findings.push({
      severity: 'warning',
      message: `${((1 - ratio) * 100).toFixed(0)}% of spacing values are not multiples of 4px.`,
      recommendation: `Off-grid values: ${uniqueOffGrid.map((v) => v + 'px').join(', ')}. Snap to 4px grid.`,
    });
  }

  return makeResult(
    'spacingScaleAdherence',
    'Spacing Scale Adherence',
    'spacing',
    score,
    findings,
    { ratio, total: spacingValues.length }
  );
};

/** A row of siblings: elements of one parent in one 5 px y band, left to right. */
interface SiblingRow {
  parentId: string;
  items: ElementDesignData[];
}

/** Band elements into rows: an element joins the band while its y is within `tolerance` of the previous one's. */
function yBands(elements: readonly ElementDesignData[], tolerance = 5): ElementDesignData[][] {
  const sorted = [...elements].sort((a, b) => a.rect.y - b.rect.y);
  const bands: ElementDesignData[][] = [];
  for (const el of sorted) {
    const band = bands[bands.length - 1];
    if (band && Math.abs(el.rect.y - band[band.length - 1].rect.y) <= tolerance) band.push(el);
    else bands.push([el]);
  }
  return bands.map((b) => b.sort((a, c) => a.rect.x - c.rect.x));
}

/**
 * Horizontal gaps between consecutive items of a row, each measured from the
 * furthest right edge so far. An overlap is not a
 * gap (a 0 would pull the CV of a regular row down), so it is left out and
 * counted.
 */
function rowGaps(items: readonly ElementDesignData[]): { gaps: number[]; overlaps: number } {
  const gaps: number[] = [];
  let overlaps = 0;
  // From the furthest right edge so far: an item nested in (or overlapping)
  // an earlier one must not make the next gap read from its own short edge.
  let maxRight = items.length > 0 ? items[0].rect.x + items[0].rect.width : 0;
  for (let i = 1; i < items.length; i++) {
    const gap = items[i].rect.x - maxRight;
    if (gap < 0) overlaps++;
    else gaps.push(gap);
    maxRight = Math.max(maxRight, items[i].rect.x + items[i].rect.width);
  }
  return { gaps, overlaps };
}

/** The x and y extent of a row's items. */
function rowExtent(r: SiblingRow): { x1: number; x2: number; y1: number; y2: number } {
  return {
    x1: Math.min(...r.items.map((el) => el.rect.x)),
    x2: Math.max(...r.items.map((el) => el.rect.x + el.rect.width)),
    y1: Math.min(...r.items.map((el) => el.rect.y)),
    y2: Math.max(...r.items.map((el) => el.rect.y + el.rect.height)),
  };
}

/**
 * Sibling rows: by `structure.parentId` when every rendered element carries
 * structure, else by geometry — the y band's elements less any that contains
 * 2+ other members of the band (a wrapper sharing its row's band, e.g. a
 * zero-padding nav, is dropped; its items stay).
 */
function siblingRows(rendered: readonly ElementDesignData[], haveStructure: boolean): SiblingRow[] {
  if (haveStructure) {
    const byParent = new Map<string, ElementDesignData[]>();
    for (const el of rendered) {
      const p = el.structure?.parentId ?? '';
      const list = byParent.get(p);
      if (list) list.push(el);
      else byParent.set(p, [el]);
    }
    return [...byParent].flatMap(([parentId, children]) =>
      yBands(children).map((items) => ({ parentId, items }))
    );
  }
  return yBands(rendered).map((band) => ({
    parentId: '',
    items: band.filter(
      (el) => band.filter((other) => other !== el && contains(el.rect, other.rect)).length < 2
    ),
  }));
}

/**
 * Split candidate rows into vertical stacks: a row joins a stack when it lies
 * below every row in it (no y overlap) and overlaps the stack horizontally.
 * Rows side by side (cards in a row) are never one stack, so their absolute
 * left edges are never compared.
 */
function verticalStacks(rows: readonly SiblingRow[]): SiblingRow[][] {
  const stacks: Array<{ rows: SiblingRow[]; x1: number; x2: number; y2: number }> = [];
  const sorted = [...rows].sort((a, b) => rowExtent(a).y1 - rowExtent(b).y1);
  for (const r of sorted) {
    const e = rowExtent(r);
    const stack = stacks.find((s) => e.y1 >= s.y2 && e.x1 < s.x2 && e.x2 > s.x1);
    if (stack) {
      stack.rows.push(r);
      stack.x1 = Math.min(stack.x1, e.x1);
      stack.x2 = Math.max(stack.x2, e.x2);
      stack.y2 = Math.max(stack.y2, e.y2);
    } else stacks.push({ rows: [r], x1: e.x1, x2: e.x2, y2: e.y2 });
  }
  return stacks.map((s) => s.rows);
}

/**
 * Whether a vertical stack of equal-count rows is evidence enough of a grid:
 * three or more rows, or two rows whose every item sits in one functional
 * group (`structure.group.key`, e.g. one form). Two arbitrary rows (a header
 * over a hero) are too weak a sample to judge column alignment on.
 */
function isGridEvidence(stack: readonly SiblingRow[]): boolean {
  if (stack.length >= 3) return true;
  if (stack.length !== 2) return false;
  const keys = stack.flatMap((r) => r.items.map((el) => el.structure?.group?.key));
  return keys[0] !== undefined && keys.every((k) => k === keys[0]);
}

/**
 * Grids: vertically stacked rows of an equal item count (2+), with enough
 * evidence (`isGridEvidence`). By structure,
 * rows of one parent first, then rows whose parents share a parent; by
 * geometry, consecutive rows.
 */
function buildGrids(
  rows: readonly SiblingRow[],
  rendered: readonly ElementDesignData[],
  haveStructure: boolean
): Array<{ parentId: string; rows: SiblingRow[] }> {
  const grids: Array<{ parentId: string; rows: SiblingRow[] }> = [];
  const addStacks = (parentId: string, group: SiblingRow[], loose?: SiblingRow[]): void => {
    for (const stack of verticalStacks(group)) {
      if (isGridEvidence(stack)) grids.push({ parentId, rows: stack });
      else loose?.push(...stack);
    }
  };
  if (!haveStructure) {
    let run: SiblingRow[] = [];
    const flush = (): void => {
      if (run.length >= 2) addStacks('', run);
      run = [];
    };
    for (const r of rows) {
      if (r.items.length < 2) {
        flush();
        continue;
      }
      if (run.length > 0 && run[0].items.length !== r.items.length) flush();
      run.push(r);
    }
    flush();
    return grids;
  }

  const groupBy = (list: readonly SiblingRow[], key: (r: SiblingRow) => string) => {
    const out = new Map<string, SiblingRow[]>();
    for (const r of list) {
      const k = key(r);
      const group = out.get(k);
      if (group) group.push(r);
      else out.set(k, [r]);
    }
    return out;
  };
  const loose: SiblingRow[] = [];
  const multi = rows.filter((r) => r.items.length >= 2);
  for (const group of groupBy(multi, (r) => `${r.items.length}|${r.parentId}`).values())
    addStacks(group[0].parentId, group, loose);
  const parentOf = new Map(rendered.map((el) => [el.elementId, el.structure?.parentId ?? '']));
  for (const group of groupBy(
    loose,
    (r) => `${r.items.length}|${parentOf.get(r.parentId) ?? ''}`
  ).values()) {
    const grandparent = parentOf.get(group[0].parentId) ?? '';
    if (grandparent) addStacks(grandparent, group);
  }
  return grids;
}

/** The gap-count-weighted mean row score (100 − 100 × CV) over rows of 3+ siblings. */
function scoreRows(measuredRows: readonly SiblingRow[]): {
  score: number;
  gapCount: number;
  overlaps: number;
  gappedRows: number;
  unevenRowCount: number;
  unevenIds: string[];
} {
  let gappedRows = 0;
  let weighted = 0;
  let gapCount = 0;
  let overlaps = 0;
  let unevenRowCount = 0;
  const unevenIds: string[] = [];
  for (const r of measuredRows) {
    const g = rowGaps(r.items);
    overlaps += g.overlaps;
    if (g.gaps.length === 0) continue;
    gappedRows++;
    const rowScore = Math.max(0, 100 - coefficientOfVariation(g.gaps) * 100);
    weighted += rowScore * g.gaps.length;
    gapCount += g.gaps.length;
    if (rowScore < 60) {
      unevenRowCount++;
      unevenIds.push(...r.items.map((el) => el.elementId));
    }
  }
  return {
    gappedRows,
    score: gapCount > 0 ? weighted / gapCount : 100,
    gapCount,
    overlaps,
    unevenRowCount,
    unevenIds,
  };
}

const ALIGN_TOLERANCE = 2;

/** A column's left edges spread more than the alignment tolerance across rows. */
function columnSpread(rows: readonly SiblingRow[], c: number): number {
  const lefts = rows.map((r) => r.items[c].rect.x);
  return Math.max(...lefts) - Math.min(...lefts);
}

/**
 * A flow column: not aligned, but each row's item starts a constant gap after
 * the previous item's right edge (spread of left − previous right ≤ 2 px)
 * while that previous item's width varies (spread > 2 px), as an inline badge
 * after a name of varying width does. Equal neighbour widths with a constant
 * offset are a shifted row, judged as misaligned. It follows its
 * neighbour, not a column line, so it is not judged for alignment. Column 0
 * has no previous item and is never flow.
 */
function isFlowColumn(rows: readonly SiblingRow[], c: number): boolean {
  if (c === 0 || columnSpread(rows, c) <= ALIGN_TOLERANCE) return false;
  // With equal neighbour widths a constant offset means the whole row moved:
  // judge the column. Flow needs a neighbour whose width actually varies.
  const widths = rows.map((r) => r.items[c - 1].rect.width);
  if (Math.max(...widths) - Math.min(...widths) <= ALIGN_TOLERANCE) return false;
  const offsets = rows.map(
    (r) => r.items[c].rect.x - (r.items[c - 1].rect.x + r.items[c - 1].rect.width)
  );
  return Math.max(...offsets) - Math.min(...offsets) <= ALIGN_TOLERANCE;
}

/**
 * Whether a stack of rows is a grid worth judging: at least one column after
 * the first that is not a flow column. Rows whose only later columns flow
 * from their neighbours (a list of name + badge) are a list, not a grid.
 */
function hasJudgedColumn(g: { rows: SiblingRow[] }): boolean {
  const n = g.rows[0].items.length;
  for (let c = 1; c < n; c++) if (!isFlowColumn(g.rows, c)) return true;
  return false;
}

/**
 * Column alignment of each grid: a column whose left edges spread more than
 * 2 px is misaligned. Flow columns are skipped and counted (`flowColumns`),
 * and leave the denominator.
 */
function judgeGrids(grids: ReadonlyArray<{ parentId: string; rows: SiblingRow[] }>): {
  report: Array<{ parentId: string; columns: number; misaligned: number; flowColumns: number }>;
  columns: number;
  misaligned: number;
  misalignedIds: string[];
} {
  const report: Array<{
    parentId: string;
    columns: number;
    misaligned: number;
    flowColumns: number;
  }> = [];
  let columns = 0;
  let misaligned = 0;
  const misalignedIds: string[] = [];
  for (const g of grids) {
    const n = g.rows[0].items.length;
    let gridMisaligned = 0;
    let flowColumns = 0;
    for (let c = 0; c < n; c++) {
      if (isFlowColumn(g.rows, c)) {
        flowColumns++;
        continue;
      }
      if (columnSpread(g.rows, c) > ALIGN_TOLERANCE) {
        gridMisaligned++;
        misalignedIds.push(...g.rows.map((r) => r.items[c].elementId));
      }
    }
    report.push({ parentId: g.parentId, columns: n, misaligned: gridMisaligned, flowColumns });
    columns += n - flowColumns;
    misaligned += gridMisaligned;
  }
  return { report, columns, misaligned, misalignedIds };
}

/**
 * How evenly sibling elements are spaced. Siblings are elements of one
 * parent (`structure.parentId`; without collected structure, the elements of
 * one y band less any wrapper holding 2+ of them) in one 5 px y band. A row
 * of 3+ siblings not placed in a grid is scored by the CV of its gaps (a two-item row has one gap
 * and no variance of its own, e.g. a space-between header); an overlap is not
 * a gap, and is counted in `overlaps`. Vertically stacked rows of equal item
 * count (2+) under one parent, or under parents that share a parent, form a
 * grid, judged by column alignment: a column whose left edges spread more
 * than 2 px across rows is misaligned (its gaps vary by design: labels differ
 * in width). A flow column — not aligned, but a constant gap after a
 * neighbour of varying width, as an inline badge after a name — is not
 * judged and leaves the denominator (`grids[].flowColumns`); a stack whose
 * columns after the first are all flow is a list, not a grid. Rows side by
 * side (cards in a row) are not a grid. Row-to-row spacing is vertical, not
 * this metric's question.
 *
 * score = (gap-count-weighted mean of 100 − 100 × CV over the measured rows
 * outside grids, or 100 when only grids are measured) × (1 − misaligned
 * columns / judged grid columns, flow columns excluded).
 */
export const spacingConsistency: MetricFunction = (elements) => {
  const rendered = elements.filter(isRendered);
  const haveStructure = rendered.length > 0 && rendered.every((el) => el.structure !== undefined);
  const rows = siblingRows(rendered, haveStructure);
  const grids = buildGrids(rows, rendered, haveStructure).filter(hasJudgedColumn);
  // A row placed in a grid is judged by column alignment alone: its gaps vary
  // by design (a label, an input and a button), so its CV says nothing.
  const inGrid = new Set(grids.flatMap((g) => g.rows));
  const measuredRows = rows.filter((r) => r.items.length >= 3 && !inGrid.has(r));

  if (measuredRows.length === 0 && grids.length === 0)
    return makeResult('spacingConsistency', 'Spacing Consistency', 'spacing', null, [], {
      unmeasured: 'no row of 3+ siblings and no grid',
      groupBy: haveStructure ? 'parentId' : 'geometry',
    });

  const rowResult = scoreRows(measuredRows);
  // Rows of 3+ whose siblings all overlap (an avatar stack) give no gap: never
  // a 100 off zero gaps.
  if (rowResult.gapCount === 0 && grids.length === 0)
    return makeResult('spacingConsistency', 'Spacing Consistency', 'spacing', null, [], {
      unmeasured: 'no gap between siblings measured',
      groupBy: haveStructure ? 'parentId' : 'geometry',
      overlaps: rowResult.overlaps,
    });
  const gridResult = judgeGrids(grids);
  const { columns, misaligned } = gridResult;
  const score = rowResult.score * (columns > 0 ? 1 - misaligned / columns : 1);

  const findings: MetricFinding[] = [];
  if (rowResult.unevenRowCount > 0) {
    findings.push({
      severity: 'warning',
      message: `Uneven horizontal spacing between siblings in ${rowResult.unevenRowCount} of ${rowResult.gappedRows} row(s).`,
      recommendation: 'Use uniform gap values between sibling elements of the same row.',
      elementIds: rowResult.unevenIds.slice(0, 10),
    });
  }
  if (misaligned > 0) {
    findings.push({
      severity: 'warning',
      message: `${misaligned} of ${columns} grid column(s) are misaligned (left edges spread more than ${ALIGN_TOLERANCE}px across rows).`,
      recommendation: 'Align each column of a repeated row layout to one left edge.',
      elementIds: gridResult.misalignedIds.slice(0, 10),
    });
  }

  return makeResult('spacingConsistency', 'Spacing Consistency', 'spacing', score, findings, {
    groupBy: haveStructure ? 'parentId' : 'geometry',
    rows: measuredRows.length,
    grids: gridResult.report,
    gapCount: rowResult.gapCount,
    overlaps: rowResult.overlaps,
  });
};

export const lineHeightRatio: MetricFunction = (elements) => {
  const ratios: number[] = [];
  const badElements: string[] = [];

  for (const el of elements) {
    const fontSize = parsePx(el.styles.fontSize);
    const lh = parsePx(el.styles.lineHeight);
    if (fontSize > 0 && lh > 0) {
      const r = lh / fontSize;
      ratios.push(r);
      if (r < 1.2 || r > 1.8) badElements.push(el.elementId);
    }
  }

  if (ratios.length === 0)
    return makeResult('lineHeightRatio', 'Line Height Ratio', 'spacing', null, [], {
      unmeasured: 'no element with a px font size and line height',
    });

  const inRange = ratios.filter((r) => r >= 1.2 && r <= 1.8).length;
  const score = (inRange / ratios.length) * 100;
  const findings: MetricFinding[] = [];

  if (score < 80) {
    findings.push({
      severity: 'warning',
      message: `${ratios.length - inRange} text elements have line-height outside the 1.2-1.8x range.`,
      recommendation: 'Aim for line-height between 1.4-1.6x font-size for body text.',
      elementIds: badElements.slice(0, 10),
    });
  }

  return makeResult('lineHeightRatio', 'Line Height Ratio', 'spacing', score, findings, {
    total: ratios.length,
    inRange,
  });
};

export const interGroupSpacingRatio: MetricFunction = (elements) => {
  if (elements.length < 4)
    return makeResult('interGroupSpacingRatio', 'Inter-Group Spacing Ratio', 'spacing', null, [], {
      unmeasured: 'fewer than 4 elements',
    });

  // Compute all pairwise distances (center-to-center)
  const distances: number[] = [];
  for (let i = 0; i < elements.length; i++) {
    for (let j = i + 1; j < elements.length; j++) {
      const dx =
        elements[i].rect.x +
        elements[i].rect.width / 2 -
        (elements[j].rect.x + elements[j].rect.width / 2);
      const dy =
        elements[i].rect.y +
        elements[i].rect.height / 2 -
        (elements[j].rect.y + elements[j].rect.height / 2);
      distances.push(Math.sqrt(dx * dx + dy * dy));
    }
  }

  if (distances.length === 0)
    return makeResult('interGroupSpacingRatio', 'Inter-Group Spacing Ratio', 'spacing', null, [], {
      unmeasured: 'no pairwise distance',
    });

  distances.sort((a, b) => a - b);
  const median = distances[Math.floor(distances.length / 2)];
  const threshold = median * 1.5;

  const intraGroup = distances.filter((d) => d <= threshold);
  const interGroup = distances.filter((d) => d > threshold);

  // One cluster: the inter/intra ratio is undefined, so there is nothing to score.
  if (intraGroup.length === 0 || interGroup.length === 0)
    return makeResult('interGroupSpacingRatio', 'Inter-Group Spacing Ratio', 'spacing', null, [], {
      unmeasured: 'one spacing cluster',
    });

  const avgIntra = intraGroup.reduce((s, d) => s + d, 0) / intraGroup.length;
  const avgInter = interGroup.reduce((s, d) => s + d, 0) / interGroup.length;
  const ratio = avgIntra > 0 ? avgInter / avgIntra : 1;

  // Ideal: ratio >= 2.5
  const score = ratio >= 2.5 ? 100 : (ratio / 2.5) * 100;
  const findings: MetricFinding[] = [];

  if (score < 60) {
    findings.push({
      severity: 'warning',
      message: `Weak visual grouping: inter-group spacing is only ${ratio.toFixed(1)}x intra-group spacing.`,
      recommendation: 'Increase spacing between groups to at least 2.5x the spacing within groups.',
    });
  }

  return makeResult(
    'interGroupSpacingRatio',
    'Inter-Group Spacing Ratio',
    'spacing',
    score,
    findings,
    { ratio }
  );
};

// ============================================================================
// Color (4 metrics)
// ============================================================================

export const uniqueColorCount: MetricFunction = (elements) => {
  const colors: RGBA[] = [];

  for (const el of elements) {
    for (const prop of ['color', 'backgroundColor'] as const) {
      const parsed = parseColor(el.styles[prop]);
      if (isVisibleColor(parsed)) colors.push(parsed);
    }
  }

  if (colors.length === 0)
    return makeResult('uniqueColorCount', 'Unique Color Count', 'color', null, [], {
      unmeasured: 'no visible colour',
    });

  const clusters = clusterColors(colors, 25);
  const count = clusters.length;
  const findings: MetricFinding[] = [];

  // Ideal: 3-8 color clusters
  let score: number;
  if (count >= 3 && count <= 8) {
    score = 100;
  } else if (count < 3) {
    score = 60 + (count / 3) * 40;
    findings.push({
      severity: 'info',
      message: `Only ${count} distinct color(s). Palette may be too limited.`,
      recommendation: 'Consider adding accent colors for visual hierarchy.',
    });
  } else {
    score = Math.max(0, 100 - (count - 8) * 8);
    findings.push({
      severity: 'warning',
      message: `${count} distinct colors used. Palette may be too varied.`,
      recommendation: 'Consolidate similar colors and limit palette to 5-8 colors.',
    });
  }

  return makeResult('uniqueColorCount', 'Unique Color Count', 'color', score, findings, {
    count,
    totalSampled: colors.length,
  });
};

export const wcagContrastCompliance: MetricFunction = (elements) => {
  let passing = 0;
  let total = 0;
  let assumedWhiteBackdrop = 0;
  let unreadableBackground = 0;
  const failingElements: string[] = [];

  for (const el of elements) {
    const fg = parseColor(el.styles.color);
    const rawBgValue: unknown = el.styles.backgroundColor;
    const rawBg = typeof rawBgValue === 'string' ? rawBgValue.trim().toLowerCase() : '';
    let bg = parseColor(rawBg);

    // Skip elements with no readable foreground, or one that paints nothing
    // (alpha 0: a transparent colour, or gradient text clipped to its
    // background). Any other foreground is composited below, so faint text
    // measures as faint and fails.
    if (fg === null || fg.a === 0) continue;
    // A background that is present but outside the colour grammar (a computed
    // `color(display-p3 …)`, a system colour) is a real backdrop of unknown
    // colour: the element is not measured, rather than measured against a
    // white page it may not have.
    // `currentcolor` is such a backdrop too: opaque, in the text's own colour.
    if (bg === null && (!NON_COLOR_VALUES.has(rawBg) || rawBg === 'currentcolor')) {
      unreadableBackground++;
      continue;
    }

    // What is behind an element with no background, or a transparent or partly
    // transparent one, is not in its own styles. This metric ASSUMES a white page there (most text sits
    // on a transparent background, so refusing would leave nothing to
    // measure): a missing background is white, a partly transparent one is
    // composited over white, and the foreground over the result. The count of
    // such elements is reported in rawData so a caller on a dark page can
    // discount it. `contrastOfColors` / `computeContrastRatio` make no such
    // assumption and answer UNKNOWN instead.
    const white: RGBA = { r: 255, g: 255, b: 255, a: 1 };
    if (bg === null || bg.a < 1) assumedWhiteBackdrop++;
    if (bg === null) bg = white;
    else if (bg.a < 1) bg = compositeOver(bg, white);

    total++;
    const ratio = contrastRatio(compositeOver(fg, bg), bg);

    if (ratio >= 4.5) {
      passing++;
    } else {
      failingElements.push(el.elementId);
    }
  }

  if (total === 0) {
    // Nothing measured is not a perfect score: null, with the reason.
    return makeResult('wcagContrastCompliance', 'WCAG Contrast Compliance', 'color', null, [], {
      passing: 0,
      total: 0,
      assumedWhiteBackdrop: 0,
      unreadableBackground,
      unmeasured:
        unreadableBackground > 0
          ? `No contrast was measured: ${unreadableBackground} text element(s) sit over a background that could not be read, and no other had a readable, painted foreground colour.`
          : 'No text element had a readable, painted foreground colour, so no contrast was measured.',
    });
  }

  const score = (passing / total) * 100;
  const findings: MetricFinding[] = [];

  if (failingElements.length > 0) {
    findings.push({
      severity: 'error',
      message: `${failingElements.length} of ${total} text elements fail WCAG AA contrast (4.5:1 minimum).`,
      recommendation: 'Increase contrast between text color and background color.',
      elementIds: failingElements.slice(0, 10),
    });
  }

  return makeResult(
    'wcagContrastCompliance',
    'WCAG Contrast Compliance',
    'color',
    score,
    findings,
    // `assumedWhiteBackdrop`: how many of `total` were measured against an
    // assumed white page (no opaque background of their own).
    // `unreadableBackground`: elements NOT measured because their background
    // is present but unreadable (not counted in `total`).
    { passing, total, assumedWhiteBackdrop, unreadableBackground }
  );
};

export const colorHarmony: MetricFunction = (elements) => {
  const hues: number[] = [];

  for (const el of elements) {
    for (const prop of ['color', 'backgroundColor'] as const) {
      const parsed = parseColor(el.styles[prop]);
      if (isVisibleColor(parsed) && !isGrayscale(parsed)) {
        const hsl = rgbToHsl(parsed);
        hues.push(hsl.h);
      }
    }
  }

  if (hues.length === 0)
    return makeResult('colorHarmony', 'Color Harmony', 'color', null, [], {
      unmeasured: 'no non-grey colour',
    });

  // Cluster hues to find distinct hue groups. A single hue group is measured:
  // it is monochromatic.
  const uniqueHues = [...new Set(hues.map((h) => Math.round(h / 10) * 10))];
  if (uniqueHues.length < 2)
    return makeResult('colorHarmony', 'Color Harmony', 'color', 100, [], {
      bestPattern: 'monochromatic',
      distinctHues: uniqueHues.length,
    });

  // Test harmony patterns
  const patterns = [
    { name: 'monochromatic', test: () => checkMonochromatic(uniqueHues) },
    { name: 'complementary', test: () => checkComplementary(uniqueHues) },
    { name: 'analogous', test: () => checkAnalogous(uniqueHues) },
    { name: 'triadic', test: () => checkTriadic(uniqueHues) },
  ];

  let bestScore = 0;
  let bestPattern = 'none';

  for (const p of patterns) {
    const s = p.test();
    if (s > bestScore) {
      bestScore = s;
      bestPattern = p.name;
    }
  }

  const findings: MetricFinding[] = [];
  if (bestScore < 50) {
    findings.push({
      severity: 'warning',
      message: `Color palette does not follow a clear harmony pattern.`,
      recommendation:
        'Use complementary (opposite hues), analogous (adjacent hues), or triadic (evenly spaced hues) color schemes.',
    });
  }

  return makeResult('colorHarmony', 'Color Harmony', 'color', bestScore, findings, {
    bestPattern,
    distinctHues: uniqueHues.length,
  });
};

function checkMonochromatic(hues: number[]): number {
  if (hues.length <= 1) return 100;
  const base = hues[0];
  const maxDist = Math.max(...hues.map((h) => hueDistance(h, base)));
  return maxDist <= 15 ? 100 : maxDist <= 30 ? 70 : 30;
}

function checkComplementary(hues: number[]): number {
  // Find best pair with ~180° separation
  let bestFit = 0;
  for (let i = 0; i < hues.length; i++) {
    for (let j = i + 1; j < hues.length; j++) {
      const dist = hueDistance(hues[i], hues[j]);
      const fit = dist >= 165 && dist <= 195 ? 100 : Math.max(0, 100 - Math.abs(dist - 180) * 2);
      if (fit > bestFit) bestFit = fit;
    }
  }
  // Penalize if too many hue groups don't fit the pair
  return hues.length <= 3 ? bestFit : bestFit * 0.7;
}

function checkAnalogous(hues: number[]): number {
  const sorted = [...hues].sort((a, b) => a - b);
  let maxGap = 0;
  for (let i = 1; i < sorted.length; i++) {
    maxGap = Math.max(maxGap, sorted[i] - sorted[i - 1]);
  }
  // Wraparound gap
  if (sorted.length > 1) {
    maxGap = Math.max(maxGap, 360 - sorted[sorted.length - 1] + sorted[0]);
  }
  const span = 360 - maxGap;
  return span <= 60 ? 100 : span <= 90 ? 70 : span <= 120 ? 40 : 20;
}

function checkTriadic(hues: number[]): number {
  if (hues.length < 3) return 0;
  // Check if hues fit roughly 120° apart
  const sorted = [...hues].sort((a, b) => a - b);
  let bestScore = 0;

  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      for (let k = j + 1; k < sorted.length; k++) {
        const d1 = hueDistance(sorted[i], sorted[j]);
        const d2 = hueDistance(sorted[j], sorted[k]);
        const d3 = hueDistance(sorted[i], sorted[k]);
        const avgDeviation = (Math.abs(d1 - 120) + Math.abs(d2 - 120) + Math.abs(d3 - 120)) / 3;
        const s = Math.max(0, 100 - avgDeviation * 2);
        if (s > bestScore) bestScore = s;
      }
    }
  }

  return bestScore;
}

type ColourRole = 'text' | 'fill';

/**
 * A light background (OKLab lightness above `LIGHT_BACKGROUND_L`) with chroma
 * below `LIGHT_TINT_MAX_CHROMA` is a near-neutral surface or pale tint, not a
 * fill, so it is excluded (and counted) rather than compared. Lightness alone
 * does not make a colour neutral: bright fills sit above the lightness line
 * with brand-level chroma (Tailwind yellow-400 L 0.861 C 0.173, lime-300
 * L 0.897 C 0.179, cyan-300 L 0.865 C 0.115), while the -50/-100 pale tints stay below
 * the chroma bound (blue-100 C 0.032, amber-100 C 0.058, the bauhaus tints
 * 0.005-0.018; Tailwind v3 values). An absolute bound depends on hue: the
 * sRGB gamut at high lightness is wider for yellow and green, so some -200
 * shades (green-200 C 0.081, amber-200 0.115) are compared as fills while
 * others (orange-200 0.073, sky-200 0.055) stay excluded.
 */
const LIGHT_BACKGROUND_L = 0.85;
const LIGHT_TINT_MAX_CHROMA = 0.08;

/**
 * OKLCH chroma below which a colour is a neutral. HSL saturation calls cool
 * greys chromatic (slate rgb(31, 41, 51) is HSL s 24%) and is ill-conditioned
 * near white and black; OKLCH chroma is perceptual. Measured: those slate
 * greys are C 0.023 and 0.027 (rgb(82, 96, 109)), Tailwind slate-500 0.041,
 * pale tints 0.005-0.018, while a muted earth tone such as rgb(140, 115, 90)
 * is 0.048 and brand colours 0.09-0.22. 0.045 sits just above the greys.
 */
const NEUTRAL_CHROMA = 0.045;

/** sRGB channel (0-255) to linear light. */
function srgbToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

/** OKLab (Ottosson) from an opaque sRGB colour. */
function oklab(c: RGBA): { L: number; a: number; b: number } {
  const r = srgbToLinear(c.r);
  const g = srgbToLinear(c.g);
  const b = srgbToLinear(c.b);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

/** OKLCH lightness, chroma and hue (radians). */
function oklch(c: RGBA): { l: number; c: number; h: number } {
  const lab = oklab(c);
  return { l: lab.L, c: Math.hypot(lab.a, lab.b), h: Math.atan2(lab.b, lab.a) };
}

/** Whether an OKLab colour lies inside the sRGB gamut. */
function inSrgbGamut(L: number, a: number, b: number): boolean {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return rgb.every((v) => v >= -1e-6 && v <= 1 + 1e-6);
}

/**
 * Chroma relative to the gamut edge at the colour's OKLCH lightness and hue: a
 * perceptual saturation. The bisection finds a gamut crossing along chroma at
 * that hue and lightness (not necessarily the first where membership is
 * non-monotone, e.g. near pure blue); the min(1, …) clamp keeps colours at the
 * edge at 1. Unlike
 * absolute chroma it does not penalise a ramp of one hue (brand-500 and
 * brand-700 differ in lightness, so in absolute chroma, but not in how
 * saturated they read).
 */
function relativeChroma(lch: { l: number; c: number; h: number }): number {
  let lo = 0;
  let hi = 0.5;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (inSrgbGamut(lch.l, mid * Math.cos(lch.h), mid * Math.sin(lch.h))) lo = mid;
    else hi = mid;
  }
  return lo > 0 ? Math.min(1, lch.c / lo) : 0;
}

const WHITE: RGBA = { r: 255, g: 255, b: 255, a: 1 };

/**
 * How consistent the palette's saturation is, compared within a colour role:
 * `text` (`color`) and `fill` (`backgroundColor`), over rendered elements
 * only. A translucent colour is first composited over white (its alpha stays
 * in its dedup key). A background lighter than OKLab L 0.85 with OKLCH chroma
 * below `LIGHT_TINT_MAX_CHROMA` is a near-neutral surface or pale tint: excluded, and its distinct colours counted in `excludedLightBackgrounds`. Neutrals —
 * OKLCH chroma below `NEUTRAL_CHROMA` — are excluded. Each role with 2+
 * DISTINCT chromatic colours is scored 100 - 100 x CV of their relative
 * chroma (`relativeChroma`); the score is the mean of those, weighted by
 * distinct-colour count. Text and fill colours are never compared.
 */
export const saturationConsistency: MetricFunction = (elements) => {
  const colours: Record<ColourRole, Map<string, number>> = {
    text: new Map(),
    fill: new Map(),
  };
  const lightBackgrounds = new Set<string>();

  for (const el of elements.filter(isRendered)) {
    for (const prop of ['color', 'backgroundColor'] as const) {
      const parsed = parseColor(el.styles[prop]);
      if (!isVisibleColor(parsed)) continue;
      // A translucent colour is read as it renders: composited over white (the
      // backdrop wcagContrastCompliance assumes).
      const shown = parsed.a < 1 ? compositeOver(parsed, WHITE) : parsed;
      const lch = oklch(shown);
      const rgb = `${Math.round(parsed.r)}, ${Math.round(parsed.g)}, ${Math.round(parsed.b)}`;
      const key =
        parsed.a < 1 ? `rgba(${rgb}, ${Math.round(parsed.a * 100) / 100})` : `rgb(${rgb})`;
      if (
        prop === 'backgroundColor' &&
        lch.l > LIGHT_BACKGROUND_L &&
        lch.c < LIGHT_TINT_MAX_CHROMA
      ) {
        lightBackgrounds.add(key);
        continue;
      }
      if (lch.c < NEUTRAL_CHROMA) continue;
      const role: ColourRole = prop === 'color' ? 'text' : 'fill';
      colours[role].set(key, relativeChroma(lch));
    }
  }

  const roles: Record<ColourRole, { colors: string[]; cv: number | null; score: number | null }> = {
    text: { colors: [], cv: null, score: null },
    fill: { colors: [], cv: null, score: null },
  };
  let weighted = 0;
  let weight = 0;
  const inconsistent: string[] = [];
  for (const role of ['text', 'fill'] as const) {
    const map = colours[role];
    roles[role].colors = [...map.keys()];
    if (map.size < 2) continue;
    const cv = coefficientOfVariation([...map.values()]);
    const roleScore = Math.max(0, 100 - cv * 100);
    roles[role].cv = cv;
    roles[role].score = Math.round(roleScore);
    weighted += roleScore * map.size;
    weight += map.size;
    if (roleScore < 60) inconsistent.push(`${role} (CV=${cv.toFixed(2)})`);
  }

  if (weight === 0)
    return makeResult('saturationConsistency', 'Saturation Consistency', 'color', null, [], {
      unmeasured: 'no colour role has 2+ distinct chromatic colours',
      roles,
      excludedLightBackgrounds: lightBackgrounds.size,
    });

  const score = weighted / weight;
  const findings: MetricFinding[] = [];
  if (inconsistent.length > 0) {
    findings.push({
      severity: 'info',
      message: `Inconsistent saturation within a colour role: ${inconsistent.join(', ')}.`,
      recommendation: 'Use one saturation level for the colours of each role (text, fills).',
    });
  }

  return makeResult('saturationConsistency', 'Saturation Consistency', 'color', score, findings, {
    roles,
    excludedLightBackgrounds: lightBackgrounds.size,
  });
};

// ============================================================================
// Typography (4 metrics)
// ============================================================================

export const typeScaleAdherence: MetricFunction = (elements) => {
  const fontSizes = new Set<number>();

  for (const el of elements) {
    const size = parsePx(el.styles.fontSize);
    if (size > 0) fontSizes.add(Math.round(size * 10) / 10);
  }

  const sizes = [...fontSizes].sort((a, b) => a - b);
  if (sizes.length === 0)
    return makeResult('typeScaleAdherence', 'Type Scale Adherence', 'typography', null, [], {
      unmeasured: 'no font size',
    });
  // A single size is measured: trivially on any scale.
  if (sizes.length === 1)
    return makeResult('typeScaleAdherence', 'Type Scale Adherence', 'typography', 100, [], {
      bestScale: 'none',
      distinctSizes: 1,
      sizes,
    });

  // Common type scales
  const scales = [
    { name: 'minor-second', ratio: 1.067 },
    { name: 'major-second', ratio: 1.125 },
    { name: 'minor-third', ratio: 1.2 },
    { name: 'major-third', ratio: 1.25 },
    { name: 'perfect-fourth', ratio: 1.333 },
    { name: 'augmented-fourth', ratio: 1.414 },
    { name: 'perfect-fifth', ratio: 1.5 },
  ];

  let bestScore = 0;
  let bestScale = 'none';

  for (const scale of scales) {
    // For each base size, check how many sizes fit the scale
    for (const base of sizes) {
      let onScale = 0;
      for (const size of sizes) {
        // Check if size = base * ratio^n for some integer n
        if (size <= 0 || base <= 0) continue;
        const n = Math.log(size / base) / Math.log(scale.ratio);
        if (Math.abs(n - Math.round(n)) < 0.15) onScale++;
      }
      const fit = (onScale / sizes.length) * 100;
      if (fit > bestScore) {
        bestScore = fit;
        bestScale = scale.name;
      }
    }
  }

  const findings: MetricFinding[] = [];
  if (bestScore < 60) {
    findings.push({
      severity: 'warning',
      message: `Font sizes (${sizes.join(', ')}px) don't follow a consistent type scale.`,
      recommendation:
        'Adopt a standard type scale (e.g., Major Third 1.25x or Perfect Fourth 1.333x).',
    });
  }

  return makeResult(
    'typeScaleAdherence',
    'Type Scale Adherence',
    'typography',
    bestScore,
    findings,
    {
      bestScale,
      distinctSizes: sizes.length,
      sizes,
    }
  );
};

export const fontWeightConsistency: MetricFunction = (elements) => {
  const weights = new Set<string>();

  for (const el of elements) {
    if (el.styles.fontWeight) weights.add(el.styles.fontWeight);
  }

  const count = weights.size;
  const findings: MetricFinding[] = [];

  let score: number;
  if (count >= 2 && count <= 3) {
    score = 100;
  } else if (count === 1) {
    score = 70;
    findings.push({
      severity: 'info',
      message: 'Only one font weight used. Consider adding a bold weight for hierarchy.',
      recommendation: 'Use 2-3 font weights (e.g., 400 regular, 600 semi-bold, 700 bold).',
    });
  } else if (count === 4) {
    score = 80;
  } else {
    score = Math.max(0, 100 - (count - 3) * 20);
    findings.push({
      severity: 'warning',
      message: `${count} different font weights used. Too many weights reduce visual consistency.`,
      recommendation: 'Limit to 2-3 font weights for a cleaner hierarchy.',
    });
  }

  return makeResult(
    'fontWeightConsistency',
    'Font Weight Consistency',
    'typography',
    score,
    findings,
    {
      count,
      weights: [...weights],
    }
  );
};

/**
 * A heading's level (1-6), or 0 when none can be read. Sources, in order: the
 * collected `aria-level` (browsers expose an author's `aria-level` over an
 * h1-h6's implicit level, so it wins over the tag), the collected tag name
 * (`h1`-`h6`), an auto-discovered content id (`heading-2-...`), ARIA's default
 * level 2 for a `role="heading"` element with no level, then the legacy `type` /
 * `elementId` forms (`h2`, `section-h3`). The id forms are read only on a
 * heading-typed or heading-role element, or on wire data that carries no
 * collected structure. Real SDK-registered headings carry `type: 'heading'`, so
 * the tag name and the `heading-N` id are what normally answer.
 *
 * An element whose computed role is a recognised ARIA role other than
 * `heading` (compared case-insensitively) is no heading at all: that role
 * suppresses every source above, the id and type forms included. An
 * unrecognised token is treated as no explicit role.
 *
 * Note: content discovery's `generateContentId` ranks `data-content-level`
 * over the tag when it builds the `heading-N-` id; this scorer follows what
 * assistive technology exposes (aria-level, then the tag) instead, so an h2
 * with `data-content-level="3"` is registered as `heading-3-...` and scored 2
 * when its structure was collected. Without collected structure there is no
 * tag to read, so the `heading-3-` id answers and it scores 3.
 */
export function headingLevelOf(el: ElementDesignData): number {
  const valid = (n: number): number => (Number.isInteger(n) && n >= 1 && n <= 6 ? n : 0);
  const role = el.structure?.role?.trim().toLowerCase();
  const headingRole = role === 'heading';
  // An element whose computed role is a RECOGNISED ARIA role other than
  // heading is exposed as that role, whatever its tag, type or id say (an
  // <h2 role="tab">). An unrecognised token (role="x-custom") is treated
  // as no explicit role.
  if (role !== undefined && !headingRole && ARIA_ROLES.has(role)) return 0;
  const aria = valid(el.structure?.ariaLevel ?? 0);
  if (aria) return aria;
  const tag = el.structure?.tagName?.toLowerCase().match(/^h([1-6])$/);
  if (tag) return parseInt(tag[1], 10);
  const type = el.type.toLowerCase();
  const mayReadId = type === 'heading' || headingRole || el.structure === undefined;
  if (mayReadId) {
    const contentId = el.elementId?.match(/(?:^|[^a-z0-9])heading-([1-6])-/i);
    if (contentId) return parseInt(contentId[1], 10);
  }
  if (headingRole) return 2;
  if (type === 'heading' || type.startsWith('h')) {
    const match = type.match(/h(\d)/);
    if (match) return valid(parseInt(match[1], 10));
  }
  if (!mayReadId) return 0;
  const byId = el.elementId?.match(/h(\d)/i);
  return byId ? valid(parseInt(byId[1], 10)) : 0;
}

export const headingHierarchy: MetricFunction = (elements) => {
  // Find heading elements
  const headings: Array<{ level: number; fontSize: number; elementId: string }> = [];

  for (const el of elements) {
    const level = headingLevelOf(el);
    if (level >= 1 && level <= 6) {
      headings.push({ level, fontSize: parsePx(el.styles.fontSize), elementId: el.elementId });
    }
  }

  if (headings.length < 2)
    return makeResult('headingHierarchy', 'Heading Hierarchy', 'typography', null, [], {
      unmeasured: 'fewer than 2 headings',
    });

  // Sort by level
  const sorted = [...headings].sort((a, b) => a.level - b.level);
  let checks = 0;
  let passing = 0;
  const issues: string[] = [];

  // Check: higher level = larger font
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].level > sorted[i - 1].level) {
      checks++;
      if (sorted[i].fontSize < sorted[i - 1].fontSize) {
        passing++;
      } else {
        issues.push(
          `h${sorted[i].level} (${sorted[i].fontSize}px) is not smaller than h${sorted[i - 1].level} (${sorted[i - 1].fontSize}px)`
        );
      }
    }
  }

  // Check: no skipped levels
  const levels = [...new Set(headings.map((h) => h.level))].sort();
  for (let i = 1; i < levels.length; i++) {
    checks++;
    if (levels[i] - levels[i - 1] === 1) {
      passing++;
    } else {
      issues.push(`Skipped heading level: h${levels[i - 1]} to h${levels[i]}`);
    }
  }

  // Headings all of one level: no hierarchy to judge.
  if (checks === 0)
    return makeResult('headingHierarchy', 'Heading Hierarchy', 'typography', null, [], {
      unmeasured: 'every heading has the same level',
      headingCount: headings.length,
      levels,
    });
  const score = (passing / checks) * 100;
  const findings: MetricFinding[] = [];

  if (issues.length > 0) {
    findings.push({
      severity: 'warning',
      message: `Heading hierarchy issues: ${issues.join('; ')}.`,
      recommendation: 'Ensure heading sizes decrease with level and no levels are skipped.',
    });
  }

  return makeResult('headingHierarchy', 'Heading Hierarchy', 'typography', score, findings, {
    headingCount: headings.length,
    levels,
  });
};

export const fontFamilyCount: MetricFunction = (elements) => {
  const families = new Set<string>();

  for (const el of elements) {
    if (el.styles.fontFamily) {
      // Normalize: take first family in stack, strip quotes
      const first = el.styles.fontFamily.split(',')[0].trim().replace(/["']/g, '').toLowerCase();
      if (first) families.add(first);
    }
  }

  const count = families.size;
  const findings: MetricFinding[] = [];

  let score: number;
  if (count >= 1 && count <= 2) {
    score = 100;
  } else if (count === 3) {
    score = 75;
    findings.push({
      severity: 'info',
      message: `3 font families used (${[...families].join(', ')}). Consider reducing to 2.`,
      recommendation: 'Use one font for body text and optionally one for headings.',
    });
  } else if (count === 0) {
    score = 80;
  } else {
    score = Math.max(0, 100 - (count - 2) * 25);
    findings.push({
      severity: 'warning',
      message: `${count} font families used. Too many fonts reduce visual coherence.`,
      recommendation: 'Limit to 1-2 font families.',
    });
  }

  return makeResult('fontFamilyCount', 'Font Family Count', 'typography', score, findings, {
    count,
    families: [...families],
  });
};

// ============================================================================
// Consistency (4 metrics)
// ============================================================================

/** The average CV of each property measured (> 0) on 2+ elements; null when none is. */
function computeConsistencyScore(
  elements: ElementDesignData[],
  getValues: (el: ElementDesignData) => number[]
): { score: number; cv: number } | null {
  if (elements.length < 2) return null;

  const allValues = elements.map(getValues);
  const numProps = allValues[0]?.length ?? 0;
  if (numProps === 0) return null;

  const cvs: number[] = [];
  for (let p = 0; p < numProps; p++) {
    const vals = allValues.map((v) => v[p]).filter((v) => v > 0);
    if (vals.length >= 2) cvs.push(coefficientOfVariation(vals));
  }

  if (cvs.length === 0) return null;

  const avgCv = cvs.reduce((s, v) => s + v, 0) / cvs.length;
  return { score: Math.max(0, 100 - avgCv * 200), cv: avgCv };
}

/**
 * Why a target is left out of the touch-target and button populations: the
 * rendered verdict's reasons (`exclusionReason`), `occluded` for an element
 * another element paints over entirely (it cannot be tapped), and, for
 * `buttonConsistency`, `composite` for a card or disclosure styled as a
 * button. Local to this file: `geometry.ts`'s `ExclusionReason` is shared.
 */
export type TargetExclusionReason = ExclusionReason | 'occluded' | 'composite';

export interface ExcludedTarget {
  elementId: string;
  reason: TargetExclusionReason;
}

/**
 * The targets a person can reach: rendered (`isRendered`) and not fully
 * occluded (`structure.occludedPct` 100; without collected structure there is
 * no occlusion reading, so the element is kept). Every element left out is
 * named, with its reason.
 */
function targetPopulation(elements: readonly ElementDesignData[]): {
  included: ElementDesignData[];
  excluded: ExcludedTarget[];
} {
  const included: ElementDesignData[] = [];
  const excluded: ExcludedTarget[] = [];
  for (const el of elements) {
    const hidden = exclusionReason(el);
    if (hidden) excluded.push({ elementId: el.elementId, reason: hidden });
    else if ((el.structure?.occludedPct ?? 0) >= 100)
      excluded.push({ elementId: el.elementId, reason: 'occluded' });
    else included.push(el);
  }
  return { included, excluded };
}

/** The ids of every element that has a rendered registered descendant (by the `parentId` chain). */
function idsWithRenderedDescendant(elements: readonly ElementDesignData[]): Set<string> {
  const parentOf = new Map(elements.map((el) => [el.elementId, el.structure?.parentId]));
  const out = new Set<string>();
  for (const el of elements) {
    if (!isRendered(el)) continue;
    let parent = parentOf.get(el.elementId);
    const seen = new Set<string>();
    while (parent && !seen.has(parent)) {
      seen.add(parent);
      out.add(parent);
      parent = parentOf.get(parent) ?? undefined;
    }
  }
  return out;
}

/**
 * The styling consistency of the page's buttons. Reads rendered, reachable
 * buttons only (`targetPopulation`), and leaves out a composite — a button
 * that holds a rendered registered descendant: a card or disclosure styled as
 * a button, such as the account card-button holding a registered roles span.
 * A button holding a registered icon or label span counts too: the collector
 * reads no text for a span, so an icon and a label beside other text cannot be
 * told apart, and the live card-button is exactly such a span. It is not a
 * member of the button family. Height is the rendered `rect.height`; a
 * computed `height` can be `auto` (inline elements, display:none, native
 * collection).
 */
export const buttonConsistency: MetricFunction = (elements) => {
  const candidates = elements.filter((el) => {
    const t = el.type.toLowerCase();
    return t === 'button' || t === 'pressable';
  });
  const { included, excluded } = targetPopulation(candidates);
  const parents = idsWithRenderedDescendant(elements);
  const buttons = included.filter((el) => {
    const composite = parents.has(el.elementId);
    if (composite) excluded.push({ elementId: el.elementId, reason: 'composite' });
    return !composite;
  });

  if (buttons.length < 2)
    return makeResult('buttonConsistency', 'Button Consistency', 'consistency', null, [], {
      unmeasured: 'fewer than 2 rendered buttons',
      buttonCount: buttons.length,
      excluded,
    });

  const measured = computeConsistencyScore(buttons, (el) => [
    el.rect.height,
    parsePx(el.styles.paddingTop) + parsePx(el.styles.paddingBottom),
    parsePx(el.styles.paddingLeft) + parsePx(el.styles.paddingRight),
    parsePx(el.styles.borderRadius),
    parsePx(el.styles.fontSize),
  ]);
  if (!measured)
    return makeResult('buttonConsistency', 'Button Consistency', 'consistency', null, [], {
      unmeasured: 'no property measured on 2+ elements',
      buttonCount: buttons.length,
      excluded,
    });
  const { score, cv } = measured;

  const findings: MetricFinding[] = [];
  if (score < 70) {
    findings.push({
      severity: 'warning',
      message: `Buttons have inconsistent styling (CV=${cv.toFixed(2)}).`,
      recommendation: 'Standardize button height, padding, border-radius, and font-size.',
      elementIds: buttons.map((el) => el.elementId).slice(0, 10),
    });
  }

  return makeResult('buttonConsistency', 'Button Consistency', 'consistency', score, findings, {
    buttonCount: buttons.length,
    cv,
    excluded,
  });
};

export const cardConsistency: MetricFunction = (elements) => {
  // Heuristic: a rendered surface (background, border or shadow) with a
  // border radius, padding and an area of at least 100 x 80.
  const cardShape = (el: ElementDesignData): boolean =>
    isRendered(el) &&
    parsePx(el.styles.borderRadius) > 0 &&
    (parsePx(el.styles.paddingTop) > 0 || parsePx(el.styles.paddingLeft) > 0) &&
    isLargeEnoughBox(el);
  const cards = elements.filter((el) => cardShape(el) && isSurface(el));
  const cardBorderUnreadable = elements.filter(
    (el) => cardShape(el) && borderUnreadable(el)
  ).length;
  const cardShadowUnreadable = elements.filter(
    (el) => cardShape(el) && shadowUnreadable(el)
  ).length;

  if (cards.length < 2)
    return makeResult('cardConsistency', 'Card Consistency', 'consistency', null, [], {
      unmeasured:
        cards.length === 0 ? 'no surface element detected' : 'fewer than 2 cards detected',
      cardCount: cards.length,
      borderUnreadable: cardBorderUnreadable,
      shadowUnreadable: cardShadowUnreadable,
    });

  const measured = computeConsistencyScore(cards, (el) => [
    parsePx(el.styles.borderRadius),
    parsePx(el.styles.paddingTop),
    parsePx(el.styles.paddingLeft),
    el.rect.width,
  ]);
  if (!measured)
    return makeResult('cardConsistency', 'Card Consistency', 'consistency', null, [], {
      unmeasured: 'no property measured on 2+ elements',
      cardCount: cards.length,
      borderUnreadable: cardBorderUnreadable,
      shadowUnreadable: cardShadowUnreadable,
    });
  const { score, cv } = measured;

  const findings: MetricFinding[] = [];
  if (score < 70) {
    findings.push({
      severity: 'warning',
      message: `Card-like elements have inconsistent styling (CV=${cv.toFixed(2)}).`,
      recommendation: 'Standardize border-radius, padding, and width for card components.',
      elementIds: cards.map((el) => el.elementId).slice(0, 10),
    });
  }

  return makeResult('cardConsistency', 'Card Consistency', 'consistency', score, findings, {
    cardCount: cards.length,
    cv,
    borderUnreadable: cardBorderUnreadable,
    shadowUnreadable: cardShadowUnreadable,
  });
};

/**
 * The styling consistency of the page's text inputs and selects, over
 * rendered, reachable ones only (`targetPopulation`, whose leftovers are
 * reported in `excluded`). Height is the rendered `rect.height`.
 */
export const inputConsistency: MetricFunction = (elements) => {
  const candidates = elements.filter((el) => {
    const t = el.type.toLowerCase();
    return answersToNamedType(t, 'input') || t === 'textarea' || answersToNamedType(t, 'select');
  });
  const { included: inputs, excluded } = targetPopulation(candidates);

  if (inputs.length < 2)
    return makeResult('inputConsistency', 'Input Consistency', 'consistency', null, [], {
      unmeasured: 'fewer than 2 rendered inputs',
      inputCount: inputs.length,
      excluded,
    });

  const measured = computeConsistencyScore(inputs, (el) => [
    el.rect.height,
    parsePx(el.styles.paddingTop) + parsePx(el.styles.paddingBottom),
    parsePx(el.styles.paddingLeft) + parsePx(el.styles.paddingRight),
    parsePx(el.styles.borderRadius),
    parsePx(el.styles.fontSize),
  ]);
  if (!measured)
    return makeResult('inputConsistency', 'Input Consistency', 'consistency', null, [], {
      unmeasured: 'no property measured on 2+ elements',
      inputCount: inputs.length,
      excluded,
    });
  const { score, cv } = measured;

  const findings: MetricFinding[] = [];
  if (score < 70) {
    findings.push({
      severity: 'warning',
      message: `Input fields have inconsistent styling (CV=${cv.toFixed(2)}).`,
      recommendation: 'Standardize input height, padding, border-radius, and font-size.',
      elementIds: inputs.map((el) => el.elementId).slice(0, 10),
    });
  }

  return makeResult('inputConsistency', 'Input Consistency', 'consistency', score, findings, {
    inputCount: inputs.length,
    cv,
    excluded,
  });
};

/**
 * The collector's `structure.text` cap in code points (`STRUCTURE_TEXT_MAX`,
 * `ai/design-structure.ts`). Mirrored rather than imported: that module is
 * DOM-side, and this one is loaded by the relay server and ui-bridge-native
 * through the evaluator. Keep the two equal.
 */
const STRUCTURE_TEXT_MAX = 300;

/** The mirrored cap, exported so a test can hold it equal to the collector's. */
export const STRUCTURE_TEXT_CAP_MIRROR = STRUCTURE_TEXT_MAX;

/**
 * The shortest `structure.text` (in code points, after trimming) that may be a
 * truncation. The collector normalises whitespace, then `truncateKeepingSentinel`
 * either cuts at the cap (300 code points) or, when a sentinel straddles the
 * cut, drops it whole — it then starts past code point 290, so at least 291
 * code points remain. The metric trims, which removes at most one trailing
 * space: a truncated text is at least 300 − 10 = 290 code points. A shorter
 * text is whole.
 */
const POSSIBLY_TRUNCATED_AT = STRUCTURE_TEXT_MAX - REDACTED_VALUE.length;

/** A text with every redaction sentinel removed and whitespace normalised. */
function withoutSentinel(text: string): string {
  return text.split(REDACTED_VALUE).join(' ').replace(/\s+/g, ' ').trim();
}

/** WCAG 2.2 SC 2.5.8 Target Size (Minimum), level AA: the pass bar. */
const TARGET_AA = { level: 'WCAG 2.2 SC 2.5.8 (AA)', minPx: 24 } as const;
/** WCAG SC 2.5.5 Target Size (Enhanced), level AAA: reported beside the score. */
const TARGET_AAA = { criterion: 'SC 2.5.5 (AAA)', minPx: 44 } as const;

/** Distance from a point to the nearest point of a rect (0 inside it). */
function distanceToRect(px: number, py: number, r: Rect): number {
  const dx = Math.max(r.x - px, 0, px - (r.x + r.width));
  const dy = Math.max(r.y - py, 0, py - (r.y + r.height));
  return Math.hypot(dx, dy);
}

function centreOf(r: Rect): { x: number; y: number } {
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

/** Below the SC 2.5.8 (AA) size on either axis. */
function isUndersized(el: ElementDesignData): boolean {
  return el.rect.width < TARGET_AA.minPx || el.rect.height < TARGET_AA.minPx;
}

/**
 * The SC 2.5.8 spacing exception: a 24 px circle centred on the target's box
 * intersects no other target and no other undersized target's circle.
 */
function passesSpacingException(
  el: ElementDesignData,
  targets: readonly ElementDesignData[],
  undersized: readonly ElementDesignData[]
): boolean {
  const minPx = TARGET_AA.minPx;
  const c = centreOf(el.rect);
  for (const other of targets) {
    if (other !== el && distanceToRect(c.x, c.y, other.rect) < minPx / 2) return false;
  }
  for (const other of undersized) {
    if (other === el) continue;
    const o = centreOf(other.rect);
    if (Math.hypot(c.x - o.x, c.y - o.y) < minPx) return false;
  }
  return true;
}

/** A link, by registered type. */
function isLink(el: ElementDesignData): boolean {
  const t = el.type.toLowerCase();
  return t === 'link' || t === 'a';
}

/** Each parent's registered link children, by parent id. */
function linkChildrenByParent(
  elements: readonly ElementDesignData[]
): Map<string, ElementDesignData[]> {
  const out = new Map<string, ElementDesignData[]>();
  for (const el of elements) {
    const parentId = el.structure?.parentId;
    if (!parentId || !isLink(el)) continue;
    const list = out.get(parentId);
    if (list) list.push(el);
    else out.set(parentId, [el]);
  }
  return out;
}

/**
 * Share of the parent's box below which its links do not make it a
 * link container (a menu row, breadcrumb or footer line).
 */
const LINK_CONTAINER_COVERAGE = 0.9;

/**
 * Whether a parent with no collected text is a link container: the union of
 * its rendered link children's boxes covers >= 90% of its own. Parent text is
 * collected for text tags only (`ai/design-structure.ts` TEXT_TAGS), so an
 * `li` or `nav` parent carries none; its links filling it are the evidence
 * that it holds links, not a sentence.
 */
function isLinkContainer(parent: ElementDesignData, links: readonly ElementDesignData[]): boolean {
  const area = parent.rect.width * parent.rect.height;
  if (!(area > 0)) return false;
  const inside = links
    .filter(isRendered)
    .map((l) => clip(l.rect, parent.rect))
    .filter((r): r is Rect => r !== null);
  return unionArea(inside) / area >= LINK_CONTAINER_COVERAGE;
}

/**
 * The SC 2.5.8 inline exception for a link: true exempt, false not exempt,
 * null when it cannot be read. In order:
 * - a link with no collected structure, or a redacted own text, cannot be
 *   read (null); a link with no text of its own (an icon link) is not inline
 *   text, whatever its parent (false);
 * - a parent with no collected text is a link container when its links cover
 *   it (false: judged as any target), else unknown (null);
 * - a parent text that may have been truncated by the collector
 *   (`POSSIBLY_TRUNCATED_AT`) says nothing certain about its rest (null);
 * - every redaction sentinel is removed from the parent text and from each
 *   link child's text (so "Tel. [REDACTED]" still matches), then every link
 *   text (longest first) is removed from the parent text: a letter or digit left over means other
 *   text sits in the block (true). Nothing left is a links-only block (false),
 *   unless a sentinel was removed — then what it hid is unknown (null).
 */
function inlineException(
  el: ElementDesignData,
  byId: ReadonlyMap<string, ElementDesignData>,
  linkChildren: ReadonlyMap<string, readonly ElementDesignData[]>
): boolean | null {
  if (!el.structure) return null;
  const ownText = (el.structure.text ?? '').trim();
  if (ownText === REDACTED_VALUE) return null;
  if (ownText === '') return false;
  const parentId = el.structure.parentId;
  const parent = parentId ? byId.get(parentId) : undefined;
  if (!parent || !parentId) return null;
  const links = linkChildren.get(parentId) ?? [];
  const parentText = parent.structure?.text?.trim() ?? '';
  if (parentText === '') return isLinkContainer(parent, links) ? false : null;
  if ([...parentText].length >= POSSIBLY_TRUNCATED_AT) return null;
  const redacted = parentText.includes(REDACTED_VALUE);
  let rest = withoutSentinel(parentText);
  const texts = links
    .map((l) => withoutSentinel(l.structure?.text ?? ''))
    .filter((t) => t !== '')
    .sort((x, y) => y.length - x.length);
  for (const text of texts) rest = rest.replace(text, ' ');
  if (/[\p{L}\p{N}]/u.test(rest)) return true;
  return redacted ? null : false;
}

/**
 * One target's SC 2.5.8 (AA) verdict, in order: big enough (`size`), the
 * spacing exception, then for a link the inline exception; a link whose
 * inline exception cannot be read is `undetermined`, never failing.
 */
function judgeTarget(
  el: ElementDesignData,
  targets: readonly ElementDesignData[],
  undersized: readonly ElementDesignData[],
  byId: ReadonlyMap<string, ElementDesignData>,
  linkChildren: ReadonlyMap<string, readonly ElementDesignData[]>
): 'size' | 'spacing' | 'inline' | 'undetermined' | 'failing' {
  if (!isUndersized(el)) return 'size';
  if (passesSpacingException(el, targets, undersized)) return 'spacing';
  if (!isLink(el)) return 'failing';
  const exempt = inlineException(el, byId, linkChildren);
  if (exempt === null) return 'undetermined';
  return exempt ? 'inline' : 'failing';
}

/**
 * Judge every reachable target (`judgeTarget`) and assemble the result's
 * rawData: the AA level and bar, the determined total, compliant and failing
 * targets, the excluded and undetermined ones, how many passed by each
 * exception, and the AAA reading beside them.
 */
function tallyTargets(
  elements: readonly ElementDesignData[],
  included: readonly ElementDesignData[],
  excluded: readonly ExcludedTarget[]
) {
  const small = included.filter(isUndersized);
  const byId = new Map(elements.map((el) => [el.elementId, el]));
  const linkChildren = linkChildrenByParent(elements);
  let compliant = 0;
  let bySpacing = 0;
  let byInline = 0;
  const failing: string[] = [];
  const undetermined: string[] = [];
  for (const el of included) {
    const verdict = judgeTarget(el, included, small, byId, linkChildren);
    if (verdict === 'failing') failing.push(el.elementId);
    else if (verdict === 'undetermined') undetermined.push(el.elementId);
    else {
      compliant++;
      if (verdict === 'spacing') bySpacing++;
      if (verdict === 'inline') byInline++;
    }
  }
  const aaaCompliant = included.filter(
    (el) => el.rect.width >= TARGET_AAA.minPx && el.rect.height >= TARGET_AAA.minPx
  ).length;
  return {
    ...TARGET_AA,
    total: included.length - undetermined.length,
    compliant,
    failing,
    excluded,
    undetermined,
    exceptions: { spacing: bySpacing, inline: byInline },
    aaa: { ...TARGET_AAA, compliant: aaaCompliant, total: included.length },
  };
}

/**
 * Whether a target meets SC 2.5.8 (AA): 24 x 24 CSS px, or the spacing
 * exception — a 24 px circle centred on its box intersects no other target
 * and no other undersized target's circle — or, for a link, the inline
 * exception (the link sits in a sentence: its registered parent carries text
 * beyond its link children). A link the first two miss whose parent text
 * cannot be read is `undetermined`, never failing.
 */
export const touchTargetCompliance: MetricFunction = (elements) => {
  const { included, excluded } = targetPopulation(elements.filter(isInteractive));

  if (included.length === 0)
    return makeResult('touchTargetCompliance', 'Touch Target Compliance', 'consistency', null, [], {
      unmeasured: 'no rendered interactive element',
      ...TARGET_AA,
      excluded,
    });

  const rawData = tallyTargets(elements, included, excluded);
  const { total, compliant, failing } = rawData;
  const minPx = TARGET_AA.minPx;

  if (total === 0)
    return makeResult('touchTargetCompliance', 'Touch Target Compliance', 'consistency', null, [], {
      unmeasured: 'every undersized target has an exception that could not be read',
      ...rawData,
    });

  const score = (compliant / total) * 100;
  const findings: MetricFinding[] = [];

  if (failing.length > 0) {
    findings.push({
      severity: 'error',
      message: `${failing.length} interactive element(s) fail ${TARGET_AA.level}: smaller than ${minPx}x${minPx}px with no spacing or inline exception.`,
      recommendation: `Make each target at least ${minPx}x${minPx}px, or keep a ${minPx}px circle around it clear of other targets.`,
      elementIds: failing.slice(0, 10),
    });
  }
  // The AAA reading stays in rawData.aaa, never a finding: the evaluator's
  // threshold pass rewrites every finding's severity when the score is under
  // a context's bar, which would present an AAA miss as an AA failure.

  return makeResult(
    'touchTargetCompliance',
    'Touch Target Compliance',
    'consistency',
    score,
    findings,
    rawData
  );
};

// ============================================================================
// Custom Property Consistency
// ============================================================================

const COLOR_PROPERTIES = ['color', 'backgroundColor'] as const;

/**
 * Colour values that are not a colour choice: not resolved, a CSS-wide
 * keyword, or a reference to another colour (`currentcolor`). Compared
 * lower-cased.
 */
const NON_COLOR_VALUES = new Set([
  '',
  'none',
  'inherit',
  'initial',
  'unset',
  'revert',
  'revert-layer',
  'currentcolor',
]);

/**
 * Whether a colour value is no colour choice: not resolved, or a colour that
 * parses but is not shown (alpha below `VISIBLE_ALPHA`, the cut-off every
 * colour metric uses). A value the parser cannot read (`color(display-p3 …)`,
 * a system colour) is still a colour choice and stays counted.
 */
function isNonColorChoice(value: string): boolean {
  const v = value.trim().toLowerCase();
  if (NON_COLOR_VALUES.has(v)) return true;
  const parsed = parseColor(v);
  return parsed !== null && !isVisibleColor(parsed);
}

/** `customPropertyConsistency`'s `rawData`: every input of its score. */
export interface CustomPropertyConsistencyRawData {
  weights: typeof CUSTOM_PROPERTY_WEIGHTS;
  /** Each component as a percentage; score = Σ weight x component. */
  adoptionScore: number;
  consistencyScore: number;
  avoidanceScore: number;
  totalElements: number;
  /** Elements with at least one property derived from a var() they write themselves. */
  elementsUsingTokens: number;
  /**
   * Elements whose ONLY token use is inherited from an ancestor's var()
   * (`via: 'inherited'`); an element with own use is not counted here.
   * Adoption counts them at half weight.
   */
  elementsInheritingTokens: number;
  /** Custom properties the elements re-declare, and how many resolve to more than one value. */
  redeclaredVars: number;
  inconsistentVars: number;
  /** Colours chosen on the elements (weight 1 each), by outcome. */
  totalColorProps: number;
  tokenDerivedColors: number;
  valueMatchedColors: number;
  unverifiedColors: number;
  hardcodedColors: number;
  /**
   * Inherited colours, by origin (`TokenAttribution.inheritedFrom`): from an
   * ancestor's token (weight ½, token-backed), from an ancestor's literal
   * (weight ½, hardcoded), from a var() that could not be confirmed (weight ½,
   * half credit), or the user-agent default (not counted: no colour chosen).
   */
  inheritedTokenColors: number;
  inheritedHardcodedColors: number;
  inheritedUnknownColors: number;
  inheritedInitialColors: number;
  /** The avoidance denominator: chosen colours + ½ x counted inherited colours. */
  colorWeight: number;
  /** Whether the design data carried token attribution (`tokenMatches`). */
  tokenAttribution: boolean;
}

/** The weights of `customPropertyConsistency`'s three components (they sum to 1). */
export const CUSTOM_PROPERTY_WEIGHTS = { adoption: 0.5, consistency: 0.3, avoidance: 0.2 } as const;

/**
 * How consistently the page uses its design tokens (CSS custom properties).
 *
 * Read from `tokenMatches` when the design data carries it (every design
 * route's does; see `ai/design-tokens.ts`). A property in effect from a
 * `var()` the element writes itself (`derived`) is OWN token use; one in
 * effect from an ancestor's `var()` (`derived`, `via: 'inherited'`, e.g.
 * `html { color: var(--color-text) }`) is INHERITED token use: token-backed,
 * but the ancestor's choice. A value that merely equals a token (`matches`)
 * agrees with the token system without showing it is used.
 *
 * score = 100 x (0.5 x adoption + 0.3 x consistency + 0.2 x avoidance), each
 * component a plain share in [0, 1] with no saturation, all returned in
 * `rawData`, own and inherited kept apart:
 *
 * - **adoption** = (elements with an own `derived` property + ½ x elements
 *   whose only token use is inherited) / elements; font weight excluded.
 * - **consistency** = re-declared custom properties that resolve to one value
 *   across elements / re-declared custom properties (1 when none).
 * - **avoidance** = credit / weight over the colours (`color`,
 *   `backgroundColor`; transparent is not counted; 1 when none). A colour
 *   chosen on the element weighs 1, an inherited one ½ — symmetrically:
 *   inherited from a token it is token-backed, inherited from an ancestor's
 *   literal it is hardcoded, inherited from an unconfirmed var() it earns half;
 *   the user-agent default is not counted. Credit: derived 1, matches-only or
 *   unverified ½, hardcoded or `overridden` 0.
 *
 * A finding notes when inherited token use exceeds own use: the page's
 * tokens reach most elements through a few ancestors.
 *
 * Design data without `tokenMatches` (read without a stylesheet index) falls
 * back to the element's own custom properties.
 */
export const customPropertyConsistency: MetricFunction = (elements) => {
  const findings: MetricFinding[] = [];
  const attributed = elements.some((el) => el.tokenMatches !== undefined);

  const ownDerived = (a: TokenAttribution | undefined): boolean =>
    Boolean(a?.derived?.length) && a?.via !== 'inherited';
  const inheritedDerived = (a: TokenAttribution | undefined): boolean =>
    Boolean(a?.derived?.length) && a?.via === 'inherited';
  const attributions = (el: ElementDesignData): Array<TokenAttribution | undefined> =>
    Object.entries(el.tokenMatches ?? {})
      .filter(([prop]) => prop !== 'fontWeight')
      .map(([, a]) => a);
  const usesTokens = (el: ElementDesignData): boolean =>
    attributed
      ? attributions(el).some(ownDerived)
      : el.customProperties !== undefined && Object.keys(el.customProperties).length > 0;
  const elementsUsingTokens = elements.filter(usesTokens).length;
  // Elements whose only token use is inherited.
  const elementsInheritingTokens = elements.filter(
    (el) => !usesTokens(el) && attributions(el).some(inheritedDerived)
  ).length;

  // Adoption: own use at full weight, inherited-only use at half.
  const adoption =
    elements.length > 0
      ? (elementsUsingTokens + 0.5 * elementsInheritingTokens) / elements.length
      : 0;
  if (attributed && elementsInheritingTokens > elementsUsingTokens) {
    findings.push({
      severity: 'info',
      message:
        `Token use is mostly inherited: ${elementsInheritingTokens} element(s) get tokens only ` +
        `from an ancestor, ${elementsUsingTokens} apply their own`,
      recommendation:
        'Components that set their own colours, spacing and type through tokens theme more reliably',
    });
  }
  if (adoption < 0.1 && elements.length > 5) {
    findings.push({
      severity: 'info',
      message: `Only ${(adoption * 100).toFixed(0)}% of elements use CSS custom properties`,
      recommendation: 'Consider using CSS variables for consistent theming',
    });
  }

  // Consistency — a re-declared variable resolves to one value
  const varValues = new Map<string, Set<string>>();
  for (const el of elements) {
    for (const [prop, val] of Object.entries(el.customProperties ?? {})) {
      if (!varValues.has(prop)) varValues.set(prop, new Set());
      varValues.get(prop)!.add(val);
    }
  }
  const redeclaredVars = varValues.size;
  const inconsistentVars = [...varValues.entries()].filter(([, vals]) => vals.size > 1);
  const consistency = redeclaredVars > 0 ? 1 - inconsistentVars.length / redeclaredVars : 1;
  if (inconsistentVars.length > 0) {
    const varNames = inconsistentVars.slice(0, 3).map(([name]) => name);
    findings.push({
      severity: 'warning',
      message: `${inconsistentVars.length} CSS variable(s) resolve to different values: ${varNames.join(', ')}`,
      recommendation: 'Ensure CSS variables resolve consistently across components',
    });
  }

  // Hardcoded colour avoidance
  let totalColorProps = 0;
  let tokenDerivedColors = 0;
  let inheritedTokenColors = 0;
  let valueMatchedColors = 0;
  let unverifiedColors = 0;
  let hardcodedColors = 0;
  let inheritedHardcodedColors = 0;
  let inheritedUnknownColors = 0;
  let inheritedInitialColors = 0;
  for (const el of elements) {
    const customVals = new Set(Object.values(el.customProperties ?? {}));
    for (const prop of COLOR_PROPERTIES) {
      const val = el.styles[prop] ?? '';
      const attribution = el.tokenMatches?.[prop];
      if (attribution?.inherited) {
        if (attribution.inheritedFrom === 'literal') {
          // From an ancestor's literal colour: hardcoded, at half weight.
          inheritedHardcodedColors++;
        } else if (attribution.inheritedFrom === 'initial') {
          // The user-agent default: no colour was chosen anywhere.
          inheritedInitialColors++;
        } else {
          // An ancestor's var() that could not be confirmed: half credit.
          inheritedUnknownColors++;
        }
        continue;
      }
      if (inheritedDerived(attribution)) {
        // Inherited from an ancestor's token: token-backed, at half weight.
        inheritedTokenColors++;
        continue;
      }
      const derived = attributed ? ownDerived(attribution) : customVals.has(val);
      // A declared var() counts even when the engine left the value unresolved.
      if (isNonColorChoice(val) && !derived) continue;
      totalColorProps++;
      if (derived) tokenDerivedColors++;
      else if (attribution?.matches?.length) valueMatchedColors++;
      else if (attribution?.unverified?.length) unverifiedColors++;
      else hardcodedColors++;
    }
  }
  const colorWeight =
    totalColorProps +
    0.5 * (inheritedTokenColors + inheritedHardcodedColors + inheritedUnknownColors);
  const colorCredit =
    tokenDerivedColors +
    0.5 * (valueMatchedColors + unverifiedColors) +
    0.5 * (inheritedTokenColors + 0.5 * inheritedUnknownColors);
  const avoidance = colorWeight > 0 ? colorCredit / colorWeight : 1;
  if (hardcodedColors > 5) {
    findings.push({
      severity: 'info',
      message: `${hardcodedColors} color properties appear hardcoded without CSS variable backing`,
      recommendation: 'Use CSS custom properties for color values to support theming',
    });
  }

  const weights = CUSTOM_PROPERTY_WEIGHTS;
  const adoptionScore = adoption * 100;
  const consistencyScore = consistency * 100;
  const avoidanceScore = avoidance * 100;
  const score =
    adoptionScore * weights.adoption +
    consistencyScore * weights.consistency +
    avoidanceScore * weights.avoidance;

  const round1 = (n: number): number => Math.round(n * 10) / 10;
  const rawData: CustomPropertyConsistencyRawData = {
    weights,
    adoptionScore: round1(adoptionScore),
    consistencyScore: round1(consistencyScore),
    avoidanceScore: round1(avoidanceScore),
    totalElements: elements.length,
    elementsUsingTokens,
    elementsInheritingTokens,
    redeclaredVars,
    inconsistentVars: inconsistentVars.length,
    totalColorProps,
    tokenDerivedColors,
    inheritedTokenColors,
    valueMatchedColors,
    unverifiedColors,
    hardcodedColors,
    inheritedHardcodedColors,
    inheritedUnknownColors,
    inheritedInitialColors,
    colorWeight,
    tokenAttribution: attributed,
  };
  return makeResult(
    'customPropertyConsistency',
    'Custom Property Consistency',
    'consistency',
    score,
    findings,
    { ...rawData }
  );
};

// ============================================================================
// Metric Registry
// ============================================================================

export const METRIC_FUNCTIONS: Record<QualityMetricId, MetricFunction> = {
  // UX
  contentOverflow,
  aboveFoldRatio,
  informationDensity,
  containerEfficiency,
  viewportUtilization,
  // Density
  elementDensity,
  whitespaceRatio,
  localDensityBalance,
  horizontalBalance,
  verticalBalance,
  alignmentConsistency,
  // Spacing
  spacingScaleAdherence,
  spacingConsistency,
  lineHeightRatio,
  interGroupSpacingRatio,
  // Color
  uniqueColorCount,
  wcagContrastCompliance,
  colorHarmony,
  saturationConsistency,
  // Typography
  typeScaleAdherence,
  fontWeightConsistency,
  headingHierarchy,
  fontFamilyCount,
  // Consistency
  buttonConsistency,
  cardConsistency,
  inputConsistency,
  touchTargetCompliance,
  customPropertyConsistency,
};

/**
 * The metrics whose value reads `ElementDesignData.customProperties`. Reading
 * custom properties walks the page's stylesheets, so an evaluation whose
 * context enables none of these metrics skips that walk
 * (`specs/quality-request.ts`). `quality-metrics.custom-properties.test.ts`
 * fails when a metric reads custom properties without being listed here.
 */
export const CUSTOM_PROPERTY_METRICS: readonly QualityMetricId[] = ['customPropertyConsistency'];
