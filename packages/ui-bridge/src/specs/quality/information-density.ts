/**
 * `informationDensity` — how much of what a page puts on its first screen is
 * information, read as three general categories of low yield. Each category is
 * a component score (0-100, 100 = no hit; `null` when its input was not
 * measured) with hits that name the elements involved and give a reason, so a
 * reader can map a finding to a region of a frame:
 *
 *  1. `redundantText` — the same terms stated again by headings, intro copy and
 *     structural labels (`redundant-text.ts`);
 *  2. `disproportionateSpace` — first-screen space spent out of proportion:
 *     a control group too large for its fields, or the primary content (the
 *     largest table) pushed off the first screen by what stands above it,
 *     with a penalty that grows with distance (`disproportionate-space.ts`,
 *     `primary-content.ts`). As the primary content and the controls above
 *     it move further down, crossing the reach boundary never lowers this
 *     component's charge, and once the content is off the first screen the
 *     component never rises; while the content still reaches, a control
 *     cluster running past the fold beside it is judged by its clipped
 *     share and can lose that charge (see the module's header). The primary
 *     content is the largest table, else the longest list;
 *  3. `primaryActionBelowFold` — a primary function entirely below the first
 *     screen (`primary-action.ts`), whether or not other groups sit on it.
 *
 * Categories 1 and 3 are position-monotone: `redundantText` is position-
 * invariant (it compares every text unit, wherever it sits) and a primary
 * function below the fold stays a hit when the last other group leaves the
 * first screen. So moving the primary content and the controls above it down
 * never raises the combined score beyond what category 2 allows above. The
 * residual is the collector's: unregistered text blocks are read only within
 * `TEXT_BLOCK_SCREENS` (2) viewport heights and `TEXT_BLOCK_CAP` (200) blocks
 * (`ai/design-structure.ts`), so copy pushed past that window is UNKNOWN to
 * category 1 — neither charged nor clean — and on a live page category 1 is
 * NOT position-monotone for it (the unmeasured list says so, as
 * `textBeyondCollectorWindow`, present unless the collector explicitly reported
 * that it cut nothing).
 *
 * The score is the weighted mean of the components that were measured
 * (`INFORMATION_DENSITY_WEIGHTS`, renormalised over them), and `null` when none
 * was. Every threshold is an exported constant in its category's module.
 *
 * The checks are deterministic and role-free: they read geometry, structure
 * and scrubbed text, never an audience. Which content a given role comes for,
 * and how far away it is, is the density tool's question (`src/density/`,
 * `ui-bridge-density`; plan
 * 2026-11-23-ui-bridge-measures-information-density-as-reach-per-role-and-plans-the-change).
 * The id `informationDensity` is kept as part of the evaluator's report
 * contract; renaming it is recorded as plan-library follow-up edge
 * 1df890f7-d2b3-4566-86f6-339198475f7b on that plan.
 *
 * It reads `ElementDesignData.structure`, which `/design/evaluate` collects;
 * design data without it is reported as not measured.
 */

import type { MetricFinding, MetricFunction } from '../quality-types';
import { isRendered } from './geometry';
import { makeResult } from './metric-result';
import { collectGroups } from './functional-groups';
import { redundantText } from './redundant-text';
import { disproportionateSpace } from './disproportionate-space';
import { primaryActionBelowFold } from './primary-action';

/** Tunable: each component's weight in the combined score (renormalised over measured components). */
export const INFORMATION_DENSITY_WEIGHTS = {
  redundantText: 0.4,
  disproportionateSpace: 0.35,
  primaryActionBelowFold: 0.25,
} as const;

type Component = keyof typeof INFORMATION_DENSITY_WEIGHTS;

/** The weighted mean of the non-null components, or null when every component is null. */
export function combineComponents(scores: Record<Component, number | null>): number | null {
  let weight = 0;
  let sum = 0;
  for (const key of Object.keys(INFORMATION_DENSITY_WEIGHTS) as Component[]) {
    const s = scores[key];
    if (s === null) continue;
    weight += INFORMATION_DENSITY_WEIGHTS[key];
    sum += INFORMATION_DENSITY_WEIGHTS[key] * s;
  }
  return weight > 0 ? sum / weight : null;
}

export const informationDensity: MetricFunction = (elements, viewport, page) => {
  const rendered = elements.filter(isRendered);
  const haveStructure = rendered.length > 0 && rendered.every((el) => el.structure);
  const registered = new Set(elements.map((el) => el.elementId));
  /** Split a hit's ids into registered element ids and synthetic region ids. */
  const split = <T extends { elementIds: string[] }>(hit: T) => ({
    ...hit,
    elementIds: hit.elementIds.filter((id) => registered.has(id)),
    regionIds: hit.elementIds.filter((id) => !registered.has(id)),
  });
  const groups = collectGroups(rendered);
  const redundantRaw = redundantText(elements, viewport, page?.textBlocks);
  const spaceRaw = disproportionateSpace(
    groups,
    viewport,
    haveStructure,
    elements,
    page?.textBlocks
  );
  const foldRaw = primaryActionBelowFold(rendered, groups, viewport, haveStructure);
  const redundant = { ...redundantRaw, hits: redundantRaw.hits.map(split) };
  const space = { ...spaceRaw, hits: spaceRaw.hits.map(split) };
  const fold = { ...foldRaw, hits: foldRaw.hits.map(split) };

  const unmeasured: Array<{ input: string; reason: string }> = [];
  if (redundant.score === null)
    unmeasured.push({
      input: 'redundantText',
      reason: 'no candidate text element carries structure.text',
    });
  if (!haveStructure) {
    unmeasured.push({
      input: 'disproportionateSpace',
      reason: 'no element carries structure (functional groups)',
    });
    unmeasured.push({
      input: 'primaryActionBelowFold',
      reason: 'no element carries structure (functional groups)',
    });
  }
  if (page?.textBlocks === undefined)
    unmeasured.push({
      input: 'unregisteredTextBlocks',
      reason: 'page text blocks were not collected',
    });
  else if (page.textBlocksTruncated !== false)
    // Only an explicit `false` says the collector cut nothing; absent is UNKNOWN too.
    unmeasured.push({
      input: 'textBeyondCollectorWindow',
      reason:
        page.textBlocksTruncated === true
          ? 'the collector cut unregistered text blocks (past its TEXT_BLOCK_SCREENS viewport heights or its TEXT_BLOCK_CAP): copy beyond that window is UNKNOWN to redundantText (neither redundant nor clean), so on a live page that category is not position-monotone for it'
          : 'whether the collector cut unregistered text blocks (past its TEXT_BLOCK_SCREENS viewport heights or its TEXT_BLOCK_CAP) was not reported: copy beyond that window is UNKNOWN to redundantText (neither redundant nor clean), so on a live page that category is not position-monotone for it',
    });

  const score = combineComponents({
    redundantText: redundant.score,
    disproportionateSpace: space.score,
    primaryActionBelowFold: fold.score,
  });

  const findings: MetricFinding[] = [];
  for (const h of redundant.hits) {
    findings.push({
      severity: 'warning',
      message: `Redundant text: ${h.reason}`,
      recommendation:
        'Say it once: drop or merge the copy that restates the heading and the labels.',
      elementIds: h.elementIds,
      regionIds: h.regionIds,
    });
  }
  for (const h of space.hits) {
    findings.push({
      severity: 'warning',
      message: `Disproportionate space: ${h.reason}`,
      recommendation:
        h.kind === 'primary-below-fold'
          ? 'Bring the primary content onto the first screen: shorten or collapse what stands above it (intro copy, stacked controls, chrome).'
          : h.kind === 'out-of-proportion'
            ? 'Compact the controls (one row, a toolbar, a disclosure) so the primary content reaches the first screen.'
            : 'Put the controls side by side, or move a sort into the table headers.',
      elementIds: h.elementIds,
      regionIds: h.regionIds,
    });
  }
  for (const h of fold.hits) {
    findings.push({
      severity: 'warning',
      message: `Primary action below the fold: ${h.reason}`,
      recommendation:
        'Bring the action onto the first screen (a header button that opens the form, or the form above the list).',
      elementIds: h.elementIds,
      regionIds: h.regionIds,
    });
  }

  const round = (n: number | null) => (n === null ? null : Math.round(n));
  return makeResult('informationDensity', 'Information Density', 'ux', score, findings, {
    categories: {
      redundantText: {
        score: round(redundant.score),
        weight: INFORMATION_DENSITY_WEIGHTS.redundantText,
        unitsCompared: redundant.unitsCompared,
        textChars: redundant.textChars,
        hits: redundant.hits,
      },
      disproportionateSpace: {
        score: round(space.score),
        weight: INFORMATION_DENSITY_WEIGHTS.disproportionateSpace,
        primaryContent: space.primaryContent,
        groups: space.groups,
        hits: space.hits,
      },
      primaryActionBelowFold: {
        score: round(fold.score),
        weight: INFORMATION_DENSITY_WEIGHTS.primaryActionBelowFold,
        candidates: fold.candidates,
        hits: fold.hits,
      },
    },
    unmeasured,
    firstViewport: {
      width: viewport.width,
      height: viewport.height,
      scrollY: viewport.scrollY ?? null,
    },
  });
};
