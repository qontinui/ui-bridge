/**
 * `informationDensity` category 2 — disproportionate space on the first
 * screen: control groups out of proportion to their fields, and primary
 * content that misses the first screen.
 */

import { describe, expect, it } from 'vitest';
import { informationDensity } from '../../quality-metrics';
import type { ElementDesignData } from '../../../core/types';
import type { ViewportDimensions } from '../../quality-types';
import {
  DESKTOP,
  category,
  categoryField,
  disproportionHits,
  el,
  orderListPage,
  type Group,
} from './fixtures';
import { shiftTable } from './table-shift';
import { DISPROPORTION_PENALTIES } from '../../quality/disproportionate-space';
import type { DisproportionHit } from '../../quality/disproportionate-space';
import { PRIMARY_BELOW_FOLD_BASE } from '../../quality/primary-content';

/** A hit as `informationDensity` reports it (ids split into elementIds and regionIds). */
type ReportedHit = DisproportionHit & { regionIds: string[] };
type PrimaryHit = Extract<ReportedHit, { kind: 'primary-below-fold' }>;

/** The category from a result's rawData; rawData is untyped, so the hits are shape-checked. */
const spaceOf = (rawData: Record<string, unknown> | undefined) => {
  const c = category(rawData, 'disproportionateSpace');
  const hits: ReportedHit[] = disproportionHits(rawData);
  return { score: c.score, hits };
};
const space = (elements: ElementDesignData[], viewport: ViewportDimensions = DESKTOP) =>
  spaceOf(informationDensity(elements, viewport).rawData);
/** `disproportionateSpace.primaryContent` from rawData (untyped, read as `unknown`). */
const primaryContentOf = (elements: ElementDesignData[], viewport: ViewportDimensions = DESKTOP) =>
  categoryField(
    informationDensity(elements, viewport).rawData,
    'disproportionateSpace',
    'primaryContent'
  );
const primaryHit = (hits: ReportedHit[]) =>
  hits.find((h): h is PrimaryHit => h.kind === 'primary-below-fold');

const PHONE_360: ViewportDimensions = { width: 360, height: 740 };
const PHONE_320: ViewportDimensions = { width: 320, height: 568 };

/**
 * At 1280x800: a form (x 0-640) and a search (x 640-1280) side by side at
 * y 100-700, each 37.5% of the first screen and each its own cluster, and a
 * full-width table at `tableTop`. While the table reaches, both clusters are
 * out of proportion to it.
 */
function twoCrowdingClusters(tableTop: number): ElementDesignData[] {
  const form: Group = {
    key: 'filters',
    kind: 'form',
    rect: { x: 0, y: 100, width: 640, height: 600 },
  };
  const search: Group = {
    key: 'search#1',
    kind: 'search',
    rect: { x: 640, y: 100, width: 640, height: 600 },
  };
  const table: Group = {
    key: 'table#1',
    kind: 'table',
    rect: { x: 0, y: tableTop, width: 1280, height: 400 },
  };
  return [
    el(
      'f.a',
      'input',
      { x: 0, y: 120, width: 640, height: 44 },
      { tagName: 'input', controlType: 'text', group: form }
    ),
    el(
      'f.b',
      'input',
      { x: 0, y: 400, width: 640, height: 44 },
      { tagName: 'input', controlType: 'text', group: form }
    ),
    el(
      's.q',
      'input',
      { x: 640, y: 120, width: 640, height: 44 },
      { tagName: 'input', controlType: 'search', group: search }
    ),
    el(
      's.go',
      'button',
      { x: 640, y: 400, width: 640, height: 44 },
      { tagName: 'button', controlType: 'submit', group: search }
    ),
    el('t', 'generic', table.rect, { tagName: 'table', group: table }),
    el(
      't.row',
      'generic',
      { x: 0, y: tableTop, width: 1280, height: 40 },
      { tagName: 'tr', group: table }
    ),
  ];
}

/** A table group `table#1` (not a registered id) at `top`, 400 px tall. */
function tableAt(top: number, x: number, width: number): ElementDesignData[] {
  const table: Group = { key: 'table#1', kind: 'table', rect: { x, y: top, width, height: 400 } };
  return [
    el('list.grid', 'generic', table.rect, { tagName: 'table', group: table }),
    ...[0, 1].map((i) =>
      el(
        `list.row-${i}`,
        'generic',
        { x, y: top + i * 40, width, height: 40 },
        { tagName: 'tr', group: table }
      )
    ),
  ];
}

/**
 * The measured shape, synthetic: at 360x740 a search (field + button) and a
 * filter form (two selects, then a button) fill their rows at 280-630, table
 * at 760; at 320x568 the same controls wrap at 475-822 (one pair of rows would
 * fit side by side), table at 840.
 */
function narrowedPage(width: 360 | 320): ElementDesignData[] {
  const heading = el(
    'view.heading',
    'heading',
    { x: 16, y: 80, width: width - 32, height: 40 },
    {
      tagName: 'h1',
      text: 'Projekte',
    }
  );
  if (width === 360) {
    const search: Group = {
      key: 'search#1',
      kind: 'search',
      rect: { x: 16, y: 280, width: 328, height: 120 },
    };
    const filters: Group = {
      key: 'filters',
      kind: 'form',
      rect: { x: 16, y: 410, width: 328, height: 220 },
    };
    return [
      heading,
      el(
        'q',
        'input',
        { x: 16, y: 300, width: 230, height: 44 },
        { tagName: 'input', controlType: 'search', group: search }
      ),
      el(
        'q-go',
        'button',
        { x: 255, y: 300, width: 89, height: 44 },
        { tagName: 'button', controlType: 'submit', group: search }
      ),
      el(
        'status',
        'select',
        { x: 16, y: 430, width: 158, height: 44 },
        { tagName: 'select', group: filters }
      ),
      el(
        'sort',
        'select',
        { x: 186, y: 430, width: 158, height: 44 },
        { tagName: 'select', group: filters }
      ),
      el(
        'apply',
        'button',
        { x: 16, y: 500, width: 113, height: 44 },
        { tagName: 'button', controlType: 'submit', group: filters }
      ),
      ...tableAt(760, 16, 328),
    ];
  }
  const search: Group = {
    key: 'search#1',
    kind: 'search',
    rect: { x: 16, y: 475, width: 288, height: 125 },
  };
  const filters: Group = {
    key: 'filters',
    kind: 'form',
    rect: { x: 16, y: 610, width: 288, height: 212 },
  };
  return [
    heading,
    el(
      'q',
      'input',
      { x: 16, y: 509, width: 288, height: 44 },
      { tagName: 'input', controlType: 'search', group: search }
    ),
    el(
      'q-go',
      'button',
      { x: 16, y: 557, width: 89, height: 40 },
      { tagName: 'button', controlType: 'submit', group: search }
    ),
    el(
      'status',
      'select',
      { x: 16, y: 640, width: 150, height: 44 },
      { tagName: 'select', group: filters }
    ),
    el(
      'sort',
      'select',
      { x: 16, y: 700, width: 288, height: 44 },
      { tagName: 'select', group: filters }
    ),
    el(
      'apply',
      'button',
      { x: 16, y: 760, width: 113, height: 44 },
      { tagName: 'button', controlType: 'submit', group: filters }
    ),
    ...tableAt(840, 16, 288),
  ];
}

/**
 * At 360x740: a fixed nav and heading; a search and a filter form at 300-520
 * whose rows would merge; the table at 580. Everything but the nav and the
 * heading moves down by `shift`. No restating copy, no create form, no
 * prominent button: redundantText and primaryActionBelowFold stay constant.
 */
function shiftedBlock(shift: number): ElementDesignData[] {
  const nav: Group = { key: 'nav#1', kind: 'nav', rect: { x: 0, y: 0, width: 360, height: 56 } };
  const search: Group = {
    key: 'search#1',
    kind: 'search',
    rect: { x: 16, y: 300 + shift, width: 328, height: 60 },
  };
  const filters: Group = {
    key: 'filters',
    kind: 'form',
    rect: { x: 16, y: 370 + shift, width: 328, height: 150 },
  };
  return [
    el('shell.nav', 'generic', nav.rect, { tagName: 'nav', group: nav }),
    el(
      'view.heading',
      'heading',
      { x: 16, y: 80, width: 328, height: 40 },
      { tagName: 'h1', text: 'Projekte' }
    ),
    el(
      'q',
      'input',
      { x: 16, y: 310 + shift, width: 140, height: 44 },
      { tagName: 'input', controlType: 'search', group: search }
    ),
    el(
      'q-go',
      'button',
      { x: 168, y: 310 + shift, width: 60, height: 44 },
      { tagName: 'button', controlType: 'submit', group: search }
    ),
    el(
      'status',
      'select',
      { x: 16, y: 390 + shift, width: 100, height: 44 },
      { tagName: 'select', group: filters }
    ),
    el(
      'apply',
      'button',
      { x: 16, y: 450 + shift, width: 80, height: 44 },
      { tagName: 'button', controlType: 'submit', group: filters }
    ),
    ...tableAt(580 + shift, 16, 328),
  ];
}

/**
 * At 1280x800: a sidebar form (x 0-640, 1600 px tall, one field and a button)
 * starting at `top`, and a 320 px wide table beside it starting 50 px lower.
 * The sidebar runs past the fold beside the table.
 */
function sidebarBlock(top: number): ElementDesignData[] {
  const form: Group = {
    key: 'sidebar',
    kind: 'form',
    rect: { x: 0, y: top, width: 640, height: 1600 },
  };
  const table: Group = {
    key: 'table#1',
    kind: 'table',
    rect: { x: 700, y: top + 50, width: 320, height: 400 },
  };
  return [
    el(
      'side.q',
      'input',
      { x: 0, y: top + 20, width: 640, height: 44 },
      { tagName: 'input', controlType: 'text', group: form }
    ),
    el(
      'side.go',
      'button',
      { x: 0, y: top + 80, width: 120, height: 44 },
      { tagName: 'button', controlType: 'submit', group: form }
    ),
    el('t', 'generic', table.rect, { tagName: 'table', group: table }),
    el(
      't.row',
      'generic',
      { x: 700, y: top + 50, width: 320, height: 40 },
      { tagName: 'tr', group: table }
    ),
  ];
}

/** A search row (field + button) above a filter row (two selects + button), in a 1000 px column, table below. */
function compactControls(): ElementDesignData[] {
  const search: Group = {
    key: 'search#1',
    kind: 'search',
    rect: { x: 264, y: 300, width: 1000, height: 80 },
  };
  const filters: Group = {
    key: 'filters',
    kind: 'form',
    rect: { x: 264, y: 394, width: 1000, height: 72 },
  };
  const table: Group = {
    key: 't',
    kind: 'table',
    rect: { x: 264, y: 482, width: 1000, height: 600 },
  };
  return [
    el(
      'q',
      'input',
      { x: 264, y: 334, width: 294, height: 44 },
      { tagName: 'input', controlType: 'search', group: search }
    ),
    el(
      'q-go',
      'button',
      { x: 570, y: 334, width: 89, height: 44 },
      { tagName: 'button', controlType: 'submit', group: search }
    ),
    el(
      'status',
      'select',
      { x: 264, y: 422, width: 151, height: 44 },
      { tagName: 'select', group: filters }
    ),
    el(
      'sort',
      'select',
      { x: 427, y: 422, width: 150, height: 44 },
      { tagName: 'select', group: filters }
    ),
    el(
      'apply',
      'button',
      { x: 589, y: 422, width: 113, height: 44 },
      { tagName: 'button', controlType: 'submit', group: filters }
    ),
    el('t', 'generic', table.rect, { tagName: 'table', group: table }),
    ...[0, 1, 2].map((i) =>
      el(
        `row-${i}`,
        'generic',
        { x: 264, y: 520 + i * 40, width: 1000, height: 40 },
        { tagName: 'tr', group: table }
      )
    ),
  ];
}

describe('informationDensity: disproportionate space on the first screen', () => {
  it('three filters stacked one per full-width row above the table are flagged', () => {
    const c = space(orderListPage());
    expect(c.hits.map((h) => h.kind)).toEqual(['stacked-singletons', 'out-of-proportion']);
    for (const h of c.hits) {
      // Registered controls in elementIds; the groups (no registered element) in regionIds.
      expect(h.elementIds).toEqual([
        'list.search',
        'list.filter-status',
        'list.sort',
        'list.search-submit',
        'list.controls-apply',
      ]);
      expect(h.regionIds).toEqual(['search#1', 'list.controls']);
    }
    expect(c.score).toBe(40);
  });

  it('flags rows that would fit side by side, and nothing else, on a compact layout', () => {
    const c = space(compactControls());
    expect(c.hits.map((h) => h.kind)).toEqual(['mergeable-rows']);
    expect(c.hits[0].elementIds).toEqual(['q', 'q-go', 'status', 'sort', 'apply']);
    expect(c.hits[0].regionIds).toEqual(['search#1', 'filters']);
    expect(c.score).toBe(80);
  });

  it('does not flag the same rows on a viewport too narrow to merge them', () => {
    // The same controls at 360 px: each row already fills the 328 px column.
    const search: Group = {
      key: 'search#1',
      kind: 'search',
      rect: { x: 16, y: 300, width: 328, height: 80 },
    };
    const filters: Group = {
      key: 'filters',
      kind: 'form',
      rect: { x: 16, y: 394, width: 328, height: 120 },
    };
    const page = [
      el(
        'q',
        'input',
        { x: 16, y: 334, width: 230, height: 44 },
        { tagName: 'input', controlType: 'search', group: search }
      ),
      el(
        'q-go',
        'button',
        { x: 255, y: 334, width: 89, height: 44 },
        { tagName: 'button', controlType: 'submit', group: search }
      ),
      el(
        'status',
        'select',
        { x: 16, y: 422, width: 158, height: 44 },
        { tagName: 'select', group: filters }
      ),
      el(
        'sort',
        'select',
        { x: 186, y: 422, width: 158, height: 44 },
        { tagName: 'select', group: filters }
      ),
      el(
        'apply',
        'button',
        { x: 16, y: 470, width: 113, height: 44 },
        { tagName: 'button', controlType: 'submit', group: filters }
      ),
    ];
    expect(space(page, { width: 360, height: 740 }).hits.map((h) => h.kind)).not.toContain(
      'mergeable-rows'
    );
  });

  it('needs three stacked fields, not two', () => {
    const page = orderListPage().filter((e) => e.elementId !== 'list.sort');
    expect(space(page).hits.map((h) => h.kind)).not.toContain('stacked-singletons');
  });

  it('reports primary-below-fold, not out-of-proportion, when the table does not reach the first screen', () => {
    const c = space(shiftTable(orderListPage(), 980));
    expect(c.hits.map((h) => h.kind)).toEqual(['stacked-singletons', 'primary-below-fold']);
    expect(c.hits.map((h) => h.kind)).not.toContain('out-of-proportion');
    const hit = primaryHit(c.hits)!;
    // The table's group key is a registered element id here, so the split puts it in elementIds.
    expect(hit.elementIds).toContain('list.table');
    expect(hit.regionIds).toContain('search#1');
    expect(hit.topPx).toBe(980);
    expect(hit.reason).toContain('starts at 980px');
    expect(hit.reason).toContain('800px first screen');
    // 35 + round(30 * 0.23); the category is 100 - 25 (stacked) - 42.
    expect(hit.penalty).toBe(42);
    expect(c.score).toBe(33);
  });

  it('the table on the first screen: no primary-below-fold, out-of-proportion still judged by its clipped share', () => {
    // The sidebar at 100-1700 beside a table at 150: unclipped it would be the
    // whole screen (640 x 1600 / 1280 x 800 = 1.0); clipped it is 640 x 700.
    const c = space(sidebarBlock(100));
    expect(c.hits.map((h) => h.kind)).toEqual(['out-of-proportion']);
    const hit = c.hits[0];
    expect(hit.firstScreenShare).toBe(0.438);
    expect(hit.reason).toContain('covers 44% of the first screen');
    expect(c.score).toBe(65);
  });

  it('a sidebar beside the table: crossing the reach boundary never lowers the charge, and past it moving down never does', () => {
    const steps: Array<{ top: number; score: number; reaches: boolean }> = [];
    for (let top = 0; top <= 1000; top += 20) {
      const c = space(sidebarBlock(top));
      steps.push({
        top,
        score: c.score!,
        reaches: !c.hits.some((h) => h.kind === 'primary-below-fold'),
      });
    }
    const lastReached = steps.filter((s) => s.reaches).pop()!;
    const unreached = steps.filter((s) => !s.reaches);
    // The table (top + 50) stops reaching once fewer than 40 px are on screen: sidebar top 720.
    expect(lastReached.top).toBe(700);
    expect(unreached[0].top).toBe(720);
    // (1) Crossing the boundary never lowers the charge.
    expect(unreached[0].score).toBeLessThanOrEqual(lastReached.score);
    // (2) Once unreached, moving further down never raises the score.
    for (let i = 1; i < unreached.length; i++) {
      expect(unreached[i].score, `sidebar at ${unreached[i].top}`).toBeLessThanOrEqual(
        unreached[i - 1].score
      );
    }
    // The documented residual, pinned rather than hidden: while the table
    // reaches, out-of-proportion keeps the CLIPPED share, so the sidebar running
    // past the fold stops being charged as it moves down (65 up to 240, then
    // 100). Scores while reaching are deliberately not compared.
    const reached = steps.filter((s) => s.reaches);
    expect(reached.find((s) => s.top === 240)?.score).toBe(65);
    expect(reached.find((s) => s.top === 260)?.score).toBe(100);
  });

  it('a cluster stands above the table by its earliest control, not by its group rect', () => {
    /** A form group at `groupTop` (height `groupHeight`), three full-width fields from `fieldTop`, a table at `tableTop`. */
    const shape = (groupTop: number, groupHeight: number, fieldTop: number, tableTop: number) => {
      const form: Group = {
        key: 'f',
        kind: 'form',
        rect: { x: 0, y: groupTop, width: 1280, height: groupHeight },
      };
      const table: Group = {
        key: 'table#1',
        kind: 'table',
        rect: { x: 0, y: tableTop, width: 1280, height: 400 },
      };
      return [
        ...[0, 1, 2].map((i) =>
          el(
            `f.${i}`,
            'input',
            { x: 0, y: fieldTop + i * 80, width: 1280, height: 44 },
            { tagName: 'input', controlType: 'text', group: form }
          )
        ),
        el('t', 'generic', table.rect, { tagName: 'table', group: table }),
        el(
          't.row',
          'generic',
          { x: 0, y: tableTop, width: 1280, height: 40 },
          { tagName: 'tr', group: table }
        ),
      ];
    };
    // A form wrapping the page (0-2000) whose controls all sit below the
    // reaching table (300) and the fold: not on the first screen, not above.
    expect(space(shape(0, 2000, 1200, 300)).score).toBe(100);
    // Controls below the fold but above an unreached table (1500) are judged:
    // 100 - 25 (stacked) - (35 + round(30 * 0.88)).
    const above = space(shape(500, 900, 900, 1500));
    expect(above.hits.map((h) => h.kind)).toEqual(['stacked-singletons', 'primary-below-fold']);
    expect(above.score).toBe(14);
  });

  it('the reason never overstates what is on screen, and branches on the unrounded top', () => {
    const reason = (top: number) =>
      space(twoCrowdingClusters(top)).hits.find((h) => h.kind === 'primary-below-fold')!.reason;
    // 39.6 px on screen does not reach, and reads as 39, not 40.
    expect(reason(760.4)).toContain(
      'starts at 761px, with only 39px of it on the 800px first screen'
    );
    // 799.6 rounds to 800, but the table is still (barely) on the first screen:
    // under 1px of it, which is said as such rather than overstated as 1px.
    expect(reason(799.6)).toContain('starts less than 1px above the end of the 800px first screen');
    expect(reason(799.6)).not.toContain('1px of it on');
    expect(reason(799.6)).not.toContain('only 0px');
  });

  it('the base penalty of primary-below-fold is at least the out-of-proportion charge it replaces', () => {
    expect(PRIMARY_BELOW_FOLD_BASE).toBeGreaterThanOrEqual(
      DISPROPORTION_PENALTIES['out-of-proportion']
    );
  });

  it('the same page narrowed so its controls fall below the fold scores no better', () => {
    const wide = space(narrowedPage(360), PHONE_360);
    expect(wide.hits.map((h) => h.kind)).toEqual(['primary-below-fold']);
    // 100 - (35 + round(30 * 0.03)).
    expect(wide.score).toBe(64);
    const narrow = space(narrowedPage(320), PHONE_320);
    expect(narrow.hits.map((h) => h.kind)).toEqual(['mergeable-rows', 'primary-below-fold']);
    // 100 - 20 - (35 + round(30 * 0.48)).
    expect(narrow.score).toBe(31);
    const hit = primaryHit(narrow.hits)!;
    expect(hit.regionIds).toContain('table#1');
    expect(hit.screensBelow).toBe(0.48);
    expect(hit.above.controlsPx).toBeGreaterThan(0);
    expect(informationDensity(narrowedPage(320), PHONE_320).score!).toBeLessThanOrEqual(
      informationDensity(narrowedPage(360), PHONE_360).score!
    );
  });

  it('moving the primary content and the controls above it down never raises the score', () => {
    const scores: number[] = [];
    const totals: number[] = [];
    const steady: Array<[number | null, number | null]> = [];
    let firstUnreached: PrimaryHit | undefined;
    for (let shift = 0; shift <= 480; shift += 20) {
      const result = informationDensity(shiftedBlock(shift), PHONE_360);
      const c = spaceOf(result.rawData);
      scores.push(c.score!);
      totals.push(result.score!);
      steady.push([
        category(result.rawData, 'redundantText').score,
        category(result.rawData, 'primaryActionBelowFold').score,
      ]);
      const hit = primaryHit(c.hits);
      if (hit && !firstUnreached) firstUnreached = hit;
    }
    // Reaching at shift 0 (mergeable rows only); the table crosses H - 40 at shift 140.
    expect(scores[0]).toBe(80);
    expect(firstUnreached?.topPx).toBe(720);
    expect(firstUnreached?.penalty).toBe(35);
    for (let i = 1; i < scores.length; i++) {
      expect(scores[i], `disproportionateSpace at shift ${i * 20}`).toBeLessThanOrEqual(
        scores[i - 1]
      );
      expect(totals[i], `informationDensity at shift ${i * 20}`).toBeLessThanOrEqual(totals[i - 1]);
      expect(steady[i]).toEqual(steady[0]);
    }
    // At shift 480 every control is below the fold and the cluster is still
    // judged: 100 - 20 - (35 + round(30 * 0.43)).
    expect(scores[scores.length - 1]).toBe(32);
  });

  it('crossing the reach boundary never lowers the charge when two clusters crowd the table', () => {
    const scores: number[] = [];
    for (let top = 720; top <= 860; top += 5) scores.push(space(twoCrowdingClusters(top)).score!);
    for (let i = 1; i < scores.length; i++) {
      expect(
        scores[i],
        `disproportionateSpace with the table at ${720 + i * 5}`
      ).toBeLessThanOrEqual(scores[i - 1]);
    }
    // Reached (760: 40 px on screen): one out-of-proportion charge for the page, naming both clusters.
    const reached = space(twoCrowdingClusters(760));
    expect(reached.hits.map((h) => h.kind)).toEqual(['out-of-proportion']);
    expect(reached.hits[0].regionIds).toEqual(['filters', 'search#1']);
    expect(reached.score).toBe(65);
    // Unreached (770): primary-below-fold at the base penalty, no out-of-proportion.
    const unreached = space(twoCrowdingClusters(770));
    expect(unreached.hits.map((h) => h.kind)).toEqual(['primary-below-fold']);
    expect(unreached.score).toBe(65);
  });

  it('a table just past the fold is described by its px offset, not "0 screens"', () => {
    const hit = primaryHit(space(twoCrowdingClusters(805)).hits)!;
    expect(hit.screensBelow).toBe(0.01);
    const atFold = primaryHit(space(twoCrowdingClusters(802)).hits)!;
    expect(atFold.screensBelow).toBe(0);
    expect(atFold.reason).toContain('starts at 802px, 2px below the end of the 800px first screen');
    // Under half a px past the fold is still 1px below it, never 0, and the
    // printed top agrees with the offset (801 - 800 = 1), never "800px, 1px below".
    const justPast = primaryHit(space(twoCrowdingClusters(800.3)).hits)!;
    expect(justPast.reason).toContain(
      'starts at 801px, 1px below the end of the 800px first screen'
    );
    expect(justPast.reason).not.toContain('0px below');
    expect(justPast.reason).not.toContain('starts at 800px');
    // A fractional offset rounds once, for both numbers.
    const fractional = primaryHit(space(twoCrowdingClusters(802.4)).hits)!;
    expect(fractional.reason).toContain(
      'starts at 802px, 2px below the end of the 800px first screen'
    );
    // Just above the fold: the table starts on the first screen, so it is
    // never "0px of it on" it, and the printed top agrees with the on-screen px.
    const justAbove = primaryHit(space(twoCrowdingClusters(799.7)).hits)!;
    expect(justAbove.reason).toContain(
      'starts less than 1px above the end of the 800px first screen'
    );
    expect(justAbove.reason).not.toContain('only 0px');
    expect(justAbove.reason).not.toContain('starts at 800px');
    const aboveByMore = primaryHit(space(twoCrowdingClusters(799.4)).hits)!;
    expect(aboveByMore.reason).toContain(
      'starts less than 1px above the end of the 800px first screen'
    );
    // 1px or more on screen is a whole-px count: 798.9 has 1.1px on it.
    expect(primaryHit(space(twoCrowdingClusters(798.9)).hits)!.reason).toContain(
      'starts at 799px, with only 1px of it on the 800px first screen'
    );
    expect(aboveByMore.reason).not.toContain('only 0px');
    // Above document 0 with under 1px on screen (top -399.6, height 400: 0.4px
    // on): known, unreached, and never "0px of it on".
    const aboveZero = primaryHit(space(twoCrowdingClusters(-399.6)).hits)!;
    expect(aboveZero.reason).toContain(
      'starts above the page, with less than 1px of it on the 800px first screen'
    );
    expect(aboveZero.reason).not.toContain('only 0px');
    // Above document 0 with 20px on screen (top -380): no false "starts at 0px".
    const aboveZeroVisible = primaryHit(space(twoCrowdingClusters(-380)).hits)!;
    expect(aboveZeroVisible.reason).toContain(
      'starts above the page, with only 20px of it on the 800px first screen'
    );
    expect(aboveZeroVisible.reason).not.toContain('starts at 0px');
    // A fractional top above document 0 floors its on-screen px (19.5 is 19),
    // and exactly 1px on screen is said as such.
    expect(primaryHit(space(twoCrowdingClusters(-380.5)).hits)!.reason).toContain(
      'starts above the page, with only 19px of it on the 800px first screen'
    );
    expect(primaryHit(space(twoCrowdingClusters(-399)).hits)!.reason).toContain(
      'starts above the page, with only 1px of it on the 800px first screen'
    );
    // Exactly at the fold: no px offset at all.
    const exact = primaryHit(space(twoCrowdingClusters(800)).hits)!;
    expect(exact.reason).toContain('starts at the end of the 800px first screen');
    expect(exact.reason).not.toContain('px below');
    // The wording moves no points.
    expect(justPast.penalty).toBe(35);
    expect(exact.penalty).toBe(35);
    expect(atFold.reason).not.toMatch(/\b0(\.0+)? screens/);
  });

  it('screens below: one screen is singular, and the printed top agrees with the offset on a short first screen', () => {
    const one = primaryHit(space(twoCrowdingClusters(1600)).hits)!;
    expect(one.screensBelow).toBe(1);
    expect(one.reason).toContain('starts at 1600px, 1 screen below the 800px first screen');
    expect(one.reason).not.toContain('1 screens');
    const two = primaryHit(space(twoCrowdingClusters(2400)).hits)!;
    expect(two.reason).toContain('2 screens below');
    // A 50px first screen: 50.3 is 0.01 screens past it, and prints 51px, never
    // the rounded 50px that would read as on the fold.
    const short = primaryHit(space(twoCrowdingClusters(50.3), { width: 1280, height: 50 }).hits)!;
    expect(short.screensBelow).toBe(0.01);
    expect(short.topPx).toBe(50);
    expect(short.reason).toContain('starts at 51px, 0.01 screens below the 50px first screen');
  });

  it('a table entirely above document 0 is an unmeasured position: out-of-proportion is judged as with no table', () => {
    // Two clusters crowd the first screen; the table at y -900 (height 400)
    // with no scrollY: top + height = -500 <= 0.
    const unknown = space(twoCrowdingClusters(-900));
    // The same page with no table at all.
    const noTable = space(
      twoCrowdingClusters(-900).filter((e) => e.structure?.group?.kind !== 'table')
    );
    expect(noTable.hits.map((h) => h.kind)).toEqual(['out-of-proportion']);
    expect(noTable.score).toBe(65);
    // Unmeasured is never more lenient than no table: the same one charge.
    expect(unknown.hits.map((h) => h.kind)).toEqual(['out-of-proportion']);
    expect(unknown.score).toBe(65);
    expect(unknown.score).toBe(noTable.score);
    const strip = ({ reason: _reason, ...rest }: ReportedHit) => rest;
    expect(unknown.hits.map(strip)).toEqual(noTable.hits.map(strip));
    expect(unknown.hits[0].penalty).toBe(DISPROPORTION_PENALTIES['out-of-proportion']);
    expect(unknown.hits[0].reason).toMatch(/has no measured position\.$/);
    expect(noTable.hits[0].reason).toMatch(/there is no primary content\.$/);
    expect(primaryContentOf(twoCrowdingClusters(-900))).toEqual({
      key: 'table#1',
      firstScreenShare: 0,
      positionKnown: false,
    });

    // A table at y -300 (height 400): 100 px of it is on screen, measured as before.
    const known = space(twoCrowdingClusters(-300));
    expect(known.hits.map((h) => h.kind)).toEqual(['out-of-proportion']);
    expect(known.score).toBe(65);
    expect(primaryContentOf(twoCrowdingClusters(-300))).toEqual({
      key: 'table#1',
      firstScreenShare: 0.125,
      positionKnown: true,
    });
  });

  it('an unmeasured table position judges no cluster for standing above it', () => {
    // Three stacked full-width fields at y -1500..-1296, none on the first
    // screen; the table at y -900. Measured, they would stand above it.
    const form: Group = {
      key: 'f',
      kind: 'form',
      rect: { x: 0, y: -1500, width: 1280, height: 300 },
    };
    const fields = [0, 1, 2].map((i) =>
      el(
        `f.${i}`,
        'input',
        { x: 0, y: -1500 + i * 80, width: 1280, height: 44 },
        { tagName: 'input', controlType: 'text', group: form }
      )
    );
    const c = space([...fields, ...tableAt(-900, 0, 1280)]);
    expect(c.hits.map((h) => h.kind)).toEqual([]);
    expect(c.score).toBe(100);
  });

  it('a sidebar beside an unreached table is judged, and is not counted above it', () => {
    // A sidebar form (x 0-640) with two 300 px fields on consecutive rows that
    // would share one row; the table (x 700-1020) starts at 950, unreached.
    const form: Group = {
      key: 'sidebar',
      kind: 'form',
      rect: { x: 0, y: 900, width: 640, height: 1600 },
    };
    const table: Group = {
      key: 'table#1',
      kind: 'table',
      rect: { x: 700, y: 950, width: 320, height: 400 },
    };
    const page = [
      el(
        'side.a',
        'input',
        { x: 0, y: 920, width: 300, height: 44 },
        { tagName: 'input', controlType: 'text', group: form }
      ),
      el(
        'side.b',
        'input',
        { x: 0, y: 980, width: 300, height: 44 },
        { tagName: 'input', controlType: 'text', group: form }
      ),
      el('t', 'generic', table.rect, { tagName: 'table', group: table }),
      el(
        't.row',
        'generic',
        { x: 700, y: 950, width: 320, height: 40 },
        { tagName: 'tr', group: table }
      ),
    ];
    const c = space(page);
    expect(c.hits.map((h) => h.kind)).toEqual(['mergeable-rows', 'primary-below-fold']);
    const merge = c.hits.find((h) => h.kind === 'mergeable-rows')!;
    expect(merge.elementIds).toEqual(['side.a', 'side.b']);
    expect(merge.regionIds).toEqual(['sidebar']);
    const hit = primaryHit(c.hits)!;
    expect(hit.above.elementIds).not.toContain('side.a');
    expect(hit.above.elementIds).not.toContain('side.b');
    expect(hit.above.elementIds).toEqual([]);
    expect(hit.above.controlsPx).toBe(0);
    expect(hit.above.blankPx).toBe(950);
    // 100 - 20 (mergeable) - (35 + round(30 * 0.19)).
    expect(c.score).toBe(39);
  });

  it('names each id once, and at most 30 ids in all', () => {
    // A registered nav that is its own group: its id is both a leaf id and a group key.
    const nav: Group = {
      key: 'shell.nav',
      kind: 'nav',
      rect: { x: 0, y: 0, width: 1280, height: 60 },
    };
    const prose = Array.from({ length: 40 }, (_, i) =>
      el(
        `p-${i}`,
        'paragraph',
        { x: 40, y: 80 + i * 20, width: 600, height: 18 },
        { tagName: 'p', text: `Absatz ${i}` }
      )
    );
    const page = [
      el('shell.nav', 'generic', nav.rect, { tagName: 'nav', group: nav }),
      ...prose,
      ...twoCrowdingClusters(1000).slice(4),
    ];
    const hit = space(page).hits.find((h) => h.kind === 'primary-below-fold')!;
    const ids = [...hit.elementIds, ...hit.regionIds];
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(30);
    expect(hit.elementIds).toContain('shell.nav');
  });

  it('caps the ids after the table and the registered elements, before the regions', () => {
    // 40 registered paragraphs above the table, each in a section of its own.
    const prose = Array.from({ length: 40 }, (_, i) => {
      const section: Group = {
        key: `sec-${i}`,
        kind: 'region',
        rect: { x: 0, y: 80 + i * 20, width: 1280, height: 20 },
      };
      return el(
        `p-${i}`,
        'paragraph',
        { x: 40, y: 80 + i * 20, width: 600, height: 18 },
        { tagName: 'p', group: section, text: `Absatz ${i}` }
      );
    });
    const hit = space([...prose, ...twoCrowdingClusters(1000).slice(4)]).hits.find(
      (h) => h.kind === 'primary-below-fold'
    )!;
    // The table's key (unregistered) is first, then 29 registered paragraphs; no section fits.
    expect(hit.regionIds).toEqual(['table#1']);
    expect(hit.elementIds).toHaveLength(29);
    expect(hit.elementIds[0]).toBe('p-0');
  });

  it('does not judge a control group whose controls are all below the first screen', () => {
    // The create form's fields sit on rows that would merge, but none is on the first screen.
    const form: Group = {
      key: 'create',
      kind: 'form',
      rect: { x: 264, y: 780, width: 1000, height: 200 },
    };
    const page = [
      el(
        'name',
        'input',
        { x: 264, y: 837, width: 241, height: 44 },
        { tagName: 'input', controlType: 'text', group: form }
      ),
      el(
        'ref',
        'input',
        { x: 517, y: 837, width: 241, height: 44 },
        { tagName: 'input', controlType: 'text', group: form }
      ),
      el(
        'go',
        'button',
        { x: 264, y: 897, width: 150, height: 44 },
        { tagName: 'button', controlType: 'submit', group: form }
      ),
    ];
    expect(space(page).hits).toHaveLength(0);
  });

  it('is null without structure', () => {
    expect(space([el('a', 'input', { x: 0, y: 0, width: 100, height: 40 })]).score).toBeNull();
  });
});
