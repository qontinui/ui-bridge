/**
 * `wcagContrastCompliance` — the share of text elements whose foreground
 * meets WCAG AA (4.5:1) against the backdrop the page actually paints.
 *
 * Each rendered element (`isRendered`; not faded to `groupOpacity` 0) with a
 * readable, painted foreground is MEASURED when its
 * effective backdrop resolves to an opaque colour: its own opaque background
 * (`backdropFrom.own`; when its group is faded, `groupOpacity < 1`, over a
 * resolved backdrop, that fill is composited over the backdrop instead), else its own translucent background — or none —
 * composited over `structure.backdrop`, the backdrop read in the page at
 * collection time (`ai/design-backdrop.ts`; `backdropFrom.ancestor | canvas |
 * canvasDefault`). `structure.backdrop.groupOpacity` is applied to the
 * foreground and the own background first. Otherwise the element is
 * UNMEASURED with one reason (`unmeasuredBy`):
 *
 *  - `ownBackground` — its own background is present but unreadable (a
 *    `color(display-p3 …)`, a system colour, `currentcolor`);
 *  - `image` — it, or a layer the backdrop walk reached, has a
 *    `background-image` (painted above that layer's colour);
 *  - `unparseable` — a layer's colour, or the page's, is outside the grammar;
 *  - `escapes` — it, or an out-of-flow ancestor, is outside the resolved
 *    layer's box: what paints under it may not be an ancestor;
 *  - `notRead` — no `structure.backdrop` (hand-built design data, a route that
 *    reads no structure, `ui-bridge-native`). Never replaced by white.
 *
 * The score is over measured elements only. It is `null` with
 * `rawData.unmeasured` when nothing was measured, or when unmeasured elements
 * are more than `CONTRAST_UNMEASURED_MAX_SHARE` of all judged ones: a score
 * over a minority sample would not describe the page. Otherwise an `info`
 * finding states the unmeasured count when it is not zero.
 */

import type { ElementDesignData } from '../../core/types';
import type { MetricFinding, MetricFunction } from '../quality-types';
import { makeResult } from './metric-result';
import { isRendered } from './geometry';
import { hasBackgroundImage } from '../../core/page-canvas';
import {
  NON_COLOR_VALUES,
  compositeOver,
  contrastRatio,
  parseColor,
  type RGBA,
} from '../color-utils';

/** Above this share of unmeasured elements the score is `null`. */
export const CONTRAST_UNMEASURED_MAX_SHARE = 0.5;

/** WCAG AA for body text. */
const AA_RATIO = 4.5;

export type ContrastUnmeasuredReason =
  | 'ownBackground'
  | 'image'
  | 'unparseable'
  | 'escapes'
  | 'notRead';
export type ContrastBackdropFrom = 'own' | 'ancestor' | 'canvas' | 'canvasDefault';

/** One element's contrast reading. */
export type ElementContrast =
  | { kind: 'skipped' }
  | { kind: 'unmeasured'; reason: ContrastUnmeasuredReason }
  | {
      kind: 'measured';
      ratio: number;
      /** The foreground as it renders (composited), and the colour under it. */
      text: RGBA;
      under: RGBA;
      from: ContrastBackdropFrom;
    };

function faded(c: RGBA, opacity: number): RGBA {
  return { ...c, a: c.a * opacity };
}

/**
 * Read one element's contrast. `skipped`: not rendered (`isRendered`), no
 * readable foreground, or one that paints nothing (alpha 0: a transparent colour, or gradient text clipped to
 * its background). Any other foreground is composited, so faint text measures
 * as faint.
 */
export function measureElementContrast(el: ElementDesignData): ElementContrast {
  if (!isRendered(el)) return { kind: 'skipped' };
  const fg = parseColor(el.styles.color);
  if (fg === null || fg.a === 0) return { kind: 'skipped' };
  // A group faded to nothing (an `opacity: 0` ancestor) paints nothing either.
  const backdrop = el.structure?.backdrop;
  if (backdrop?.kind === 'color' && backdrop.groupOpacity === 0) return { kind: 'skipped' };
  const rawValue: unknown = el.styles.backgroundColor;
  const raw = typeof rawValue === 'string' ? rawValue.trim().toLowerCase() : '';
  const own = parseColor(raw);
  // A background present but outside the grammar is a real backdrop of unknown
  // colour; `currentcolor` is one too (opaque, in the text's own colour).
  if (own === null && (!NON_COLOR_VALUES.has(raw) || raw === 'currentcolor')) {
    return { kind: 'unmeasured', reason: 'ownBackground' };
  }
  // An own image paints above the own colour, whatever that colour is.
  if (hasBackgroundImage(el.styles.backgroundImage)) {
    return { kind: 'unmeasured', reason: 'image' };
  }
  // An own opaque fill decides alone unless its group is faded over a resolved
  // backdrop. `groupOpacity` is only known from a resolved backdrop, so with
  // the backdrop not read or unmeasured the own-fill reading stands (any fade
  // is unknown there; the pair read is still the element's own text on fill).
  // Faded over a resolved backdrop, the fill is composited like a translucent
  // one and `backdropFrom` names the backdrop.
  const fadedOverBackdrop =
    backdrop?.kind === 'color' &&
    Number.isFinite(backdrop.groupOpacity) &&
    backdrop.groupOpacity < 1;
  if (own !== null && own.a >= 1 && !fadedOverBackdrop) {
    return {
      kind: 'measured',
      ratio: contrastRatio(compositeOver(fg, own), own),
      text: compositeOver(fg, own),
      under: own,
      from: 'own',
    };
  }
  if (!backdrop) return { kind: 'unmeasured', reason: 'notRead' };
  if (backdrop.kind === 'unmeasured') return { kind: 'unmeasured', reason: backdrop.reason };
  const base = parseColor(backdrop.color);
  if (base === null || base.a < 1) return { kind: 'unmeasured', reason: 'unparseable' };
  const g = Number.isFinite(backdrop.groupOpacity) ? backdrop.groupOpacity : 1;
  const under = own !== null && own.a > 0 ? compositeOver(faded(own, g), base) : base;
  const text = compositeOver(faded(fg, g), under);
  return { kind: 'measured', ratio: contrastRatio(text, under), text, under, from: backdrop.from };
}

const REASONS: readonly ContrastUnmeasuredReason[] = [
  'ownBackground',
  'image',
  'unparseable',
  'escapes',
  'notRead',
];

export const wcagContrastCompliance: MetricFunction = (elements) => {
  let passing = 0;
  let total = 0;
  const unmeasuredBy: Record<ContrastUnmeasuredReason, number> = {
    ownBackground: 0,
    image: 0,
    unparseable: 0,
    escapes: 0,
    notRead: 0,
  };
  const backdropFrom: Record<ContrastBackdropFrom, number> = {
    own: 0,
    ancestor: 0,
    canvas: 0,
    canvasDefault: 0,
  };
  const failingElements: string[] = [];

  for (const el of elements) {
    const reading = measureElementContrast(el);
    if (reading.kind === 'skipped') continue;
    if (reading.kind === 'unmeasured') {
      unmeasuredBy[reading.reason]++;
      continue;
    }
    total++;
    backdropFrom[reading.from]++;
    if (reading.ratio >= AA_RATIO) passing++;
    else failingElements.push(el.elementId);
  }

  const unmeasuredCount = REASONS.reduce((n, r) => n + unmeasuredBy[r], 0);
  const rawData = {
    passing,
    total,
    unmeasuredCount,
    unmeasuredBy,
    backdropFrom,
    // Kept beside `unmeasuredBy.ownBackground` (equal to it): the shipped
    // nothing-measured claim and its tests read this name.
    unreadableBackground: unmeasuredBy.ownBackground,
  };
  const reasonList = REASONS.filter((r) => unmeasuredBy[r] > 0)
    .sort((a, b) => unmeasuredBy[b] - unmeasuredBy[a])
    .map((r) => `${r} ${unmeasuredBy[r]}`)
    .join(', ');

  if (total === 0) {
    // Nothing measured is not a perfect score: null, with the reason.
    return makeResult('wcagContrastCompliance', 'WCAG Contrast Compliance', 'color', null, [], {
      ...rawData,
      unmeasured:
        unmeasuredCount > 0
          ? `No contrast was measured: ${unmeasuredCount} text element(s) sit over a background that could not be read (${reasonList}), and no other had a readable, painted foreground colour.`
          : 'No text element had a readable, painted foreground colour, so no contrast was measured.',
    });
  }

  const share = unmeasuredCount / (total + unmeasuredCount);
  if (share > CONTRAST_UNMEASURED_MAX_SHARE) {
    return makeResult('wcagContrastCompliance', 'WCAG Contrast Compliance', 'color', null, [], {
      ...rawData,
      unmeasured: `${unmeasuredCount} of ${total + unmeasuredCount} text elements (${Math.round(share * 100)}%) sit over a backdrop that could not be read (${reasonList}); a score over the ${total} measured would not describe the page.`,
    });
  }

  const findings: MetricFinding[] = [];
  if (failingElements.length > 0) {
    findings.push({
      severity: 'error',
      message: `${failingElements.length} of ${total} text elements fail WCAG AA contrast (4.5:1 minimum).`,
      recommendation: 'Increase contrast between text color and background color.',
      elementIds: failingElements.slice(0, 10),
    });
  }
  if (unmeasuredCount > 0) {
    findings.push({
      severity: 'info',
      message: `${unmeasuredCount} text element(s) were not measured: their backdrop could not be read (${reasonList}).`,
      recommendation:
        'The score covers the measured elements only; check the unmeasured ones by eye or with contrast_meets_wcag.',
    });
  }

  return makeResult(
    'wcagContrastCompliance',
    'WCAG Contrast Compliance',
    'color',
    (passing / total) * 100,
    findings,
    rawData
  );
};
