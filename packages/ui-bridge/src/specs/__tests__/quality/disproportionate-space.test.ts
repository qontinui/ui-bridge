/**
 * `informationDensity` category 2 — disproportionate space on the first
 * screen: control groups out of proportion to their fields, and primary
 * content that misses the first screen.
 */

import { describe, expect, it } from 'vitest';
import { informationDensity } from '../../quality-metrics';
import type { ElementDesignData } from '../../../core/types';
import type { ViewportDimensions } from '../../quality-types';
import { DESKTOP, category, el, orderListPage, type Group } from './fixtures';

const space = (elements: ElementDesignData[], viewport: ViewportDimensions = DESKTOP) =>
  category(informationDensity(elements, viewport).rawData, 'disproportionateSpace');

const PHONE_360: ViewportDimensions = { width: 360, height: 740 };
const PHONE_320: ViewportDimensions = { width: 320, height: 568 };

type PrimaryHit = ReturnType<typeof space>['hits'][number] & {
  penalty: number;
  topPx: number;
  screensBelow: number;
  above: { chromePx: number; controlsPx: number; prosePx: number; otherPx: number; blankPx: number };
};

/** Move every member of the `list.table` group down so the group starts at `top`. */
function shiftTable(page: ElementDesignData[], top: number): ElementDesignData[] {
  return page.map((e) => {
    const g = e.structure?.group;
    if (!e.structure || g?.key !== 'list.table') return e;
    const dy = top - g.rect.y;
    return {
      ...e,
      rect: { ...e.rect, y: e.rect.y + dy },
      structure: { ...e.structure, group: { ...g, rect: { ...g.rect, y: top } } },
    };
  });
}

/** A table group `table#1` (not a registered id) at `top`, 400 px tall. */
function tableAt(top: number, x: number, width: number): ElementDesignData[] {
  const table: Group = { key: 'table#1', kind: 'table', rect: { x, y: top, width, height: 400 } };
  return [
    el('list.grid', 'generic', table.rect, { tagName: 'table', group: table }),
    ...[0, 1].map((i) =>
      el(`list.row-${i}`, 'generic', { x, y: top + i * 40, width, height: 40 }, { tagName: 'tr', group: table })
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
  const heading = el('view.heading', 'heading', { x: 16, y: 80, width: width - 32, height: 40 }, {
    tagName: 'h1', text: 'Projekte',
  });
  if (width === 360) {
    const search: Group = { key: 'search#1', kind: 'search', rect: { x: 16, y: 280, width: 328, height: 120 } };
    const filters: Group = { key: 'filters', kind: 'form', rect: { x: 16, y: 410, width: 328, height: 220 } };
    return [
      heading,
      el('q', 'input', { x: 16, y: 300, width: 230, height: 44 }, { tagName: 'input', controlType: 'search', group: search }),
      el('q-go', 'button', { x: 255, y: 300, width: 89, height: 44 }, { tagName: 'button', controlType: 'submit', group: search }),
      el('status', 'select', { x: 16, y: 430, width: 158, height: 44 }, { tagName: 'select', group: filters }),
      el('sort', 'select', { x: 186, y: 430, width: 158, height: 44 }, { tagName: 'select', group: filters }),
      el('apply', 'button', { x: 16, y: 500, width: 113, height: 44 }, { tagName: 'button', controlType: 'submit', group: filters }),
      ...tableAt(760, 16, 328),
    ];
  }
  const search: Group = { key: 'search#1', kind: 'search', rect: { x: 16, y: 475, width: 288, height: 125 } };
  const filters: Group = { key: 'filters', kind: 'form', rect: { x: 16, y: 610, width: 288, height: 212 } };
  return [
    heading,
    el('q', 'input', { x: 16, y: 509, width: 288, height: 44 }, { tagName: 'input', controlType: 'search', group: search }),
    el('q-go', 'button', { x: 16, y: 557, width: 89, height: 40 }, { tagName: 'button', controlType: 'submit', group: search }),
    el('status', 'select', { x: 16, y: 640, width: 150, height: 44 }, { tagName: 'select', group: filters }),
    el('sort', 'select', { x: 16, y: 700, width: 288, height: 44 }, { tagName: 'select', group: filters }),
    el('apply', 'button', { x: 16, y: 760, width: 113, height: 44 }, { tagName: 'button', controlType: 'submit', group: filters }),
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
  const search: Group = { key: 'search#1', kind: 'search', rect: { x: 16, y: 300 + shift, width: 328, height: 60 } };
  const filters: Group = { key: 'filters', kind: 'form', rect: { x: 16, y: 370 + shift, width: 328, height: 150 } };
  return [
    el('shell.nav', 'generic', nav.rect, { tagName: 'nav', group: nav }),
    el('view.heading', 'heading', { x: 16, y: 80, width: 328, height: 40 }, { tagName: 'h1', text: 'Projekte' }),
    el('q', 'input', { x: 16, y: 310 + shift, width: 140, height: 44 }, { tagName: 'input', controlType: 'search', group: search }),
    el('q-go', 'button', { x: 168, y: 310 + shift, width: 60, height: 44 }, { tagName: 'button', controlType: 'submit', group: search }),
    el('status', 'select', { x: 16, y: 390 + shift, width: 100, height: 44 }, { tagName: 'select', group: filters }),
    el('apply', 'button', { x: 16, y: 450 + shift, width: 80, height: 44 }, { tagName: 'button', controlType: 'submit', group: filters }),
    ...tableAt(580 + shift, 16, 328),
  ];
}

/** A search row (field + button) above a filter row (two selects + button), in a 1000 px column, table below. */
function compactControls(): ElementDesignData[] {
  const search: Group = { key: 'search#1', kind: 'search', rect: { x: 264, y: 300, width: 1000, height: 80 } };
  const filters: Group = { key: 'filters', kind: 'form', rect: { x: 264, y: 394, width: 1000, height: 72 } };
  const table: Group = { key: 't', kind: 'table', rect: { x: 264, y: 482, width: 1000, height: 600 } };
  return [
    el('q', 'input', { x: 264, y: 334, width: 294, height: 44 }, { tagName: 'input', controlType: 'search', group: search }),
    el('q-go', 'button', { x: 570, y: 334, width: 89, height: 44 }, { tagName: 'button', controlType: 'submit', group: search }),
    el('status', 'select', { x: 264, y: 422, width: 151, height: 44 }, { tagName: 'select', group: filters }),
    el('sort', 'select', { x: 427, y: 422, width: 150, height: 44 }, { tagName: 'select', group: filters }),
    el('apply', 'button', { x: 589, y: 422, width: 113, height: 44 }, { tagName: 'button', controlType: 'submit', group: filters }),
    el('t', 'generic', table.rect, { tagName: 'table', group: table }),
    ...[0, 1, 2].map((i) => el(`row-${i}`, 'generic', { x: 264, y: 520 + i * 40, width: 1000, height: 40 }, { tagName: 'tr', group: table })),
  ];
}

describe('informationDensity: disproportionate space on the first screen', () => {
  it('three filters stacked one per full-width row above the table are flagged', () => {
    const c = space(orderListPage());
    expect(c.hits.map((h) => h.kind)).toEqual(['stacked-singletons', 'out-of-proportion']);
    for (const h of c.hits) {
      // Registered controls in elementIds; the groups (no registered element) in regionIds.
      expect(h.elementIds).toEqual([
        'list.search', 'list.filter-status', 'list.sort', 'list.search-submit', 'list.controls-apply',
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
    const search: Group = { key: 'search#1', kind: 'search', rect: { x: 16, y: 300, width: 328, height: 80 } };
    const filters: Group = { key: 'filters', kind: 'form', rect: { x: 16, y: 394, width: 328, height: 120 } };
    const page = [
      el('q', 'input', { x: 16, y: 334, width: 230, height: 44 }, { tagName: 'input', controlType: 'search', group: search }),
      el('q-go', 'button', { x: 255, y: 334, width: 89, height: 44 }, { tagName: 'button', controlType: 'submit', group: search }),
      el('status', 'select', { x: 16, y: 422, width: 158, height: 44 }, { tagName: 'select', group: filters }),
      el('sort', 'select', { x: 186, y: 422, width: 158, height: 44 }, { tagName: 'select', group: filters }),
      el('apply', 'button', { x: 16, y: 470, width: 113, height: 44 }, { tagName: 'button', controlType: 'submit', group: filters }),
    ];
    expect(space(page, { width: 360, height: 740 }).hits.map((h) => h.kind)).not.toContain('mergeable-rows');
  });

  it('needs three stacked fields, not two', () => {
    const page = orderListPage().filter((e) => e.elementId !== 'list.sort');
    expect(space(page).hits.map((h) => h.kind)).not.toContain('stacked-singletons');
  });

  it('reports primary-below-fold, not out-of-proportion, when the table does not reach the first screen', () => {
    const c = space(shiftTable(orderListPage(), 980));
    expect(c.hits.map((h) => h.kind)).toEqual(['stacked-singletons', 'primary-below-fold']);
    expect(c.hits.map((h) => h.kind)).not.toContain('out-of-proportion');
    const hit = c.hits.find((h) => h.kind === 'primary-below-fold') as PrimaryHit;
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
    const c = space(orderListPage());
    expect(c.hits.map((h) => h.kind)).toEqual(['stacked-singletons', 'out-of-proportion']);
    expect(c.hits.find((h) => h.kind === 'out-of-proportion')?.reason).toContain('gets');
    expect(c.score).toBe(40);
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
    const hit = narrow.hits.find((h) => h.kind === 'primary-below-fold') as PrimaryHit;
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
      const c = category(result.rawData, 'disproportionateSpace');
      scores.push(c.score!);
      totals.push(result.score!);
      steady.push([
        category(result.rawData, 'redundantText').score,
        category(result.rawData, 'primaryActionBelowFold').score,
      ]);
      const hit = c.hits.find((h) => h.kind === 'primary-below-fold') as PrimaryHit | undefined;
      if (hit && !firstUnreached) firstUnreached = hit;
    }
    // Reaching at shift 0 (mergeable rows only); the table crosses H - 40 at shift 140.
    expect(scores[0]).toBe(80);
    expect(firstUnreached?.topPx).toBe(720);
    expect(firstUnreached?.penalty).toBe(35);
    for (let i = 1; i < scores.length; i++) {
      expect(scores[i], `disproportionateSpace at shift ${i * 20}`).toBeLessThanOrEqual(scores[i - 1]);
      expect(totals[i], `informationDensity at shift ${i * 20}`).toBeLessThanOrEqual(totals[i - 1]);
      expect(steady[i]).toEqual(steady[0]);
    }
    // At shift 480 every control is below the fold and the cluster is still
    // judged: 100 - 20 - (35 + round(30 * 0.43)).
    expect(scores[scores.length - 1]).toBe(32);
  });

  it('does not judge a control group whose controls are all below the first screen', () => {
    // The create form's fields sit on rows that would merge, but none is on the first screen.
    const form: Group = { key: 'create', kind: 'form', rect: { x: 264, y: 780, width: 1000, height: 200 } };
    const page = [
      el('name', 'input', { x: 264, y: 837, width: 241, height: 44 }, { tagName: 'input', controlType: 'text', group: form }),
      el('ref', 'input', { x: 517, y: 837, width: 241, height: 44 }, { tagName: 'input', controlType: 'text', group: form }),
      el('go', 'button', { x: 264, y: 897, width: 150, height: 44 }, { tagName: 'button', controlType: 'submit', group: form }),
    ];
    expect(space(page).hits).toHaveLength(0);
  });

  it('is null without structure', () => {
    expect(space([el('a', 'input', { x: 0, y: 0, width: 100, height: 40 })]).score).toBeNull();
  });
});
