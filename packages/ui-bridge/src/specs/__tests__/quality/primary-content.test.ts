/**
 * The primary content (the largest table), whether it reaches the first
 * screen, and what stands above it, classified role-free and counted as a
 * vertical union.
 */

import { describe, expect, it } from 'vitest';
import type { ElementDesignData } from '../../../core/types';
import type { QualityTextBlock, ViewportDimensions } from '../../quality-types';
import { isRendered } from '../../quality/geometry';
import { collectGroups } from '../../quality/functional-groups';
import {
  primaryBelowFoldPenalty,
  primaryContentReach,
  selectPrimaryContent,
} from '../../quality/primary-content';
import { el, type Group } from './fixtures';

const PHONE: ViewportDimensions = { width: 360, height: 740 };

const NAV: Group = { key: 'nav#1', kind: 'nav', rect: { x: 0, y: 0, width: 360, height: 64 } };
const SEARCH: Group = {
  key: 'search#1',
  kind: 'search',
  rect: { x: 16, y: 280, width: 328, height: 140 },
};
const FILTERS: Group = {
  key: 'filters',
  kind: 'form',
  rect: { x: 16, y: 420, width: 328, height: 280 },
};

function table(top: number, height = 400, key = 'list.table'): ElementDesignData[] {
  const group: Group = { key, kind: 'table', rect: { x: 16, y: top, width: 328, height } };
  return [
    el(key, 'generic', group.rect, { tagName: 'table', role: 'table', group }),
    el(
      `${key}.head`,
      'generic',
      { x: 16, y: top, width: 328, height: Math.min(40, height) },
      {
        tagName: 'th',
        role: 'columnheader',
        parentId: key,
        group,
        text: 'Name',
      }
    ),
  ];
}

/**
 * Shell nav 0-64; h1 + subtitle + intro 80-260; a search (280-420) and a
 * filter form (420-700) whose leaves tile 280-700; the table at `tableTop`.
 */
function page(tableTop: number, tableHeight = 400): ElementDesignData[] {
  return [
    el('shell.nav', 'generic', NAV.rect, { tagName: 'nav', role: 'navigation', group: NAV }),
    el(
      'view.heading',
      'heading',
      { x: 16, y: 80, width: 328, height: 50 },
      { tagName: 'h1', text: 'Projekte' }
    ),
    el(
      'view.subtitle',
      'paragraph',
      { x: 16, y: 130, width: 328, height: 30 },
      { tagName: 'p', text: 'Alle Projekte' }
    ),
    el(
      'view.intro',
      'paragraph',
      { x: 16, y: 160, width: 328, height: 100 },
      { tagName: 'p', text: 'Einleitung' }
    ),
    el(
      'list.search-label',
      'label',
      { x: 16, y: 280, width: 200, height: 20 },
      { tagName: 'label', group: SEARCH, text: 'Suche' }
    ),
    el(
      'list.search',
      'input',
      { x: 16, y: 300, width: 328, height: 50 },
      { tagName: 'input', controlType: 'search', group: SEARCH }
    ),
    el(
      'list.search-submit',
      'button',
      { x: 16, y: 350, width: 120, height: 70 },
      { tagName: 'button', controlType: 'submit', group: SEARCH, text: 'Suchen' }
    ),
    el(
      'list.status',
      'select',
      { x: 16, y: 420, width: 328, height: 60 },
      { tagName: 'select', group: FILTERS }
    ),
    el(
      'list.sort',
      'select',
      { x: 16, y: 480, width: 328, height: 80 },
      { tagName: 'select', group: FILTERS }
    ),
    el(
      'list.toggle',
      'checkbox',
      { x: 16, y: 560, width: 328, height: 60 },
      { tagName: 'input', controlType: 'checkbox', group: FILTERS }
    ),
    el(
      'list.apply',
      'button',
      { x: 16, y: 620, width: 120, height: 80 },
      { tagName: 'button', controlType: 'submit', group: FILTERS, text: 'Anwenden' }
    ),
    ...table(tableTop, tableHeight),
  ];
}

function reach(elements: ElementDesignData[], viewport = PHONE, textBlocks?: QualityTextBlock[]) {
  const groups = collectGroups(elements.filter(isRendered));
  return primaryContentReach(elements, groups, viewport, textBlocks);
}

describe('primary content: reach and what stands above it', () => {
  it('a table that starts below the first screen does not reach it, and what stands above it is counted by class', () => {
    const r = reach(page(760));
    expect(r).not.toBeNull();
    expect(r!.primary.key).toBe('list.table');
    expect(r!.topPx).toBe(760);
    expect(r!.firstScreenPx).toBe(0);
    expect(r!.reaches).toBe(false);
    // (760 - 740) / 740 = 0.027 -> 0.03
    expect(r!.screensBelow).toBe(0.03);
    expect(r!.above.chromePx).toBe(64);
    expect(r!.above.prosePx).toBe(180);
    expect(r!.above.controlsPx).toBe(420);
    expect(r!.above.otherPx).toBe(0);
    // Gaps 64-80, 260-280 and 700-760.
    expect(r!.above.blankPx).toBe(96);
    expect(r!.above.elementIds).toEqual([
      'shell.nav',
      'view.heading',
      'view.subtitle',
      'view.intro',
      'list.search-label',
      'list.search',
      'list.search-submit',
      'list.status',
      'list.sort',
      'list.toggle',
      'list.apply',
    ]);
    expect(r!.above.regionIds).toEqual(['nav#1', 'search#1', 'filters']);
    // The table's own members are not "above" it.
    expect(r!.above.elementIds).not.toContain('list.table.head');
  });

  it('the same table at 700 reaches the first screen (40 px on it)', () => {
    const r = reach(page(700));
    expect(r!.firstScreenPx).toBe(40);
    expect(r!.reaches).toBe(true);
    expect(r!.screensBelow).toBe(0);
  });

  it('a 20 px sliver of the table on the first screen does not reach it', () => {
    const r = reach(page(720));
    expect(r!.firstScreenPx).toBe(20);
    expect(r!.reaches).toBe(false);
  });

  it('a non-reaching table whose top is still on the first screen is zero screens below it, at the base penalty', () => {
    const r = reach(page(730));
    expect(r!.reaches).toBe(false);
    expect(r!.screensBelow).toBe(0);
    expect(primaryBelowFoldPenalty(r!.screensBelow)).toBe(35);
  });

  it('the penalty grows 30 points per screen below the fold', () => {
    expect(primaryBelowFoldPenalty(0.48)).toBe(49);
    expect(primaryBelowFoldPenalty(1)).toBe(65);
  });

  it('a whole 32 px table on the first screen reaches it', () => {
    const r = reach([
      el(
        'view.heading',
        'heading',
        { x: 16, y: 20, width: 328, height: 40 },
        { tagName: 'h1', text: 'Projekte' }
      ),
      ...table(100, 32),
    ]);
    expect(r!.firstScreenPx).toBe(32);
    expect(r!.reaches).toBe(true);
  });

  it('a full-height page root does not swallow the interval: the classes and the blank partition it', () => {
    const elements = [
      el('view.root', 'generic', { x: 0, y: 0, width: 360, height: 1550 }, { tagName: 'main' }),
      ...page(760).map((e) =>
        e.structure?.parentId ? e : { ...e, structure: { ...e.structure!, parentId: 'view.root' } }
      ),
    ];
    const r = reach(elements)!;
    const a = r.above;
    expect(a.chromePx + a.controlsPx + a.prosePx + a.otherPx + a.blankPx).toBe(r.topPx);
    expect(a.otherPx).toBe(0);
    expect(a.blankPx).toBe(96);
    expect(a.elementIds).not.toContain('view.root');
  });

  it('overlapping prose boxes count once', () => {
    const elements = [
      el(
        'view.intro',
        'paragraph',
        { x: 16, y: 160, width: 328, height: 100 },
        { tagName: 'p', text: 'Einleitung' }
      ),
      // A text box drawn inside the intro, registered without a parent link.
      el(
        'view.note',
        'generic',
        { x: 30, y: 180, width: 200, height: 40 },
        { tagName: 'span', text: 'Hinweis' }
      ),
      ...table(760),
    ];
    const r = reach(elements)!;
    expect(r.above.prosePx).toBe(100);
    expect(r.above.blankPx).toBe(660);
  });

  it('an unregistered text block above the table counts as prose, with its id in regionIds', () => {
    const blocks: QualityTextBlock[] = [
      {
        id: 'dom:div.intro#1',
        tagName: 'div',
        text: 'Einleitung',
        rect: { x: 16, y: 300, width: 328, height: 60 },
      },
    ];
    const r = reach([...table(760)], PHONE, blocks)!;
    expect(r.above.prosePx).toBe(60);
    expect(r.above.regionIds).toEqual(['dom:div.intro#1']);
  });

  it('text and links inside a registered header are chrome, not prose or other', () => {
    const elements = [
      el(
        'shell.header',
        'generic',
        { x: 0, y: 0, width: 360, height: 80 },
        { tagName: 'header', role: 'banner' }
      ),
      el(
        'shell.title',
        'generic',
        { x: 16, y: 10, width: 200, height: 30 },
        { tagName: 'span', parentId: 'shell.header', text: 'Shop' }
      ),
      el(
        'shell.home',
        'link',
        { x: 16, y: 40, width: 120, height: 30 },
        { tagName: 'a', role: 'link', parentId: 'shell.header', text: 'Start' }
      ),
      ...table(760),
    ];
    const a = reach(elements)!.above;
    expect(a.chromePx).toBe(60);
    expect(a.prosePx).toBe(0);
    expect(a.otherPx).toBe(0);
    expect(a.elementIds).toEqual(['shell.title', 'shell.home']);
  });

  it('an unregistered text block inside a registered header is chrome', () => {
    const elements = [
      el(
        'shell.header',
        'generic',
        { x: 0, y: 0, width: 360, height: 80 },
        { tagName: 'header', role: 'banner' }
      ),
      ...table(760),
    ];
    const blocks: QualityTextBlock[] = [
      {
        id: 'dom:span.brand#1',
        tagName: 'span',
        text: 'Shop',
        parentId: 'shell.header',
        rect: { x: 16, y: 10, width: 200, height: 30 },
      },
    ];
    const a = reach(elements, PHONE, blocks)!.above;
    expect(a.chromePx).toBe(80);
    expect(a.prosePx).toBe(0);
  });

  it('a region that wraps the table is not listed as standing above it; a region above it is', () => {
    const page: Group = {
      key: 'view.region',
      kind: 'region',
      rect: { x: 0, y: 0, width: 360, height: 1550 },
    };
    const intro: Group = {
      key: 'intro',
      kind: 'region',
      rect: { x: 0, y: 80, width: 360, height: 180 },
    };
    const elements = [
      el(
        'view.heading',
        'heading',
        { x: 16, y: 20, width: 328, height: 40 },
        { tagName: 'h1', group: page, text: 'Projekte' }
      ),
      el(
        'view.intro',
        'paragraph',
        { x: 16, y: 80, width: 328, height: 180 },
        { tagName: 'p', group: intro, text: 'Einleitung' }
      ),
      ...table(760),
    ];
    const a = reach(elements)!.above;
    expect(a.regionIds).toEqual(['intro']);
    expect(a.prosePx).toBe(220);
  });

  it('a side nav beside the table is not above it: only what overlaps its columns counts', () => {
    const DESK: ViewportDimensions = { width: 1280, height: 800 };
    const nav: Group = { key: 'side', kind: 'nav', rect: { x: 0, y: 0, width: 200, height: 1600 } };
    const group: Group = {
      key: 'list.table',
      kind: 'table',
      rect: { x: 220, y: 900, width: 1040, height: 400 },
    };
    const elements = [
      el('side.nav', 'generic', nav.rect, { tagName: 'nav', group: nav }),
      el(
        'view.heading',
        'heading',
        { x: 220, y: 100, width: 600, height: 40 },
        { tagName: 'h1', text: 'Projekte' }
      ),
      el('list.table', 'generic', group.rect, { tagName: 'table', group }),
      el(
        'list.row',
        'generic',
        { x: 220, y: 900, width: 1040, height: 40 },
        { tagName: 'tr', group }
      ),
    ];
    const r = reach(elements, DESK)!;
    const a = r.above;
    expect(a.chromePx).toBe(0);
    expect(a.prosePx).toBe(40);
    expect(a.blankPx).toBe(860);
    expect(a.chromePx + a.controlsPx + a.prosePx + a.otherPx + a.blankPx).toBe(r.topPx);
    expect(a.elementIds).toEqual(['view.heading']);
    expect(a.regionIds).toEqual([]);
  });

  it('a zero-height table on the first screen reaches it; below the fold it does not', () => {
    const zero = (top: number) => {
      const group: Group = {
        key: 'list.table',
        kind: 'table',
        rect: { x: 16, y: top, width: 328, height: 0 },
      };
      return [
        el(
          'list.table',
          'generic',
          { x: 16, y: top, width: 328, height: 1 },
          { tagName: 'table', group }
        ),
        el(
          'list.row',
          'generic',
          { x: 16, y: top, width: 328, height: 1 },
          { tagName: 'tr', parentId: 'list.table', group }
        ),
      ];
    };
    expect(reach(zero(100))!.reaches).toBe(true);
    expect(reach(zero(900))!.reaches).toBe(false);
  });

  it('any group wrapping the table is not listed as standing above it, though its leaves still count', () => {
    const wrapper: Group = {
      key: 'page-form',
      kind: 'form',
      rect: { x: 0, y: 0, width: 360, height: 1550 },
    };
    const elements = [
      el(
        'filter.q',
        'input',
        { x: 16, y: 300, width: 328, height: 44 },
        { tagName: 'input', controlType: 'search', group: wrapper }
      ),
      ...table(760),
    ];
    const a = reach(elements)!.above;
    expect(a.regionIds).toEqual([]);
    expect(a.elementIds).toEqual(['filter.q']);
    expect(a.controlsPx).toBe(44);
  });

  it('a parentId cycle above a leaf ends the chrome walk', () => {
    const elements = [
      el(
        'a',
        'generic',
        { x: 0, y: 0, width: 360, height: 200 },
        { tagName: 'div', parentId: 'b' }
      ),
      el(
        'b',
        'generic',
        { x: 0, y: 0, width: 360, height: 200 },
        { tagName: 'div', parentId: 'a' }
      ),
      el(
        'leaf',
        'paragraph',
        { x: 16, y: 100, width: 328, height: 40 },
        { tagName: 'p', parentId: 'a', text: 'Text' }
      ),
      ...table(760),
    ];
    const a = reach(elements)!.above;
    expect(a.prosePx).toBe(40);
    expect(a.chromePx).toBe(0);
  });

  it('a parentId naming no evaluated element ends the walk at the leaf', () => {
    const elements = [
      el(
        'leaf',
        'paragraph',
        { x: 16, y: 100, width: 328, height: 40 },
        { tagName: 'p', parentId: 'gone', text: 'Text' }
      ),
      ...table(760),
    ];
    expect(reach(elements)!.above.prosePx).toBe(40);
  });

  it('the chrome walk passes through a hidden ancestor to a rendered header', () => {
    const elements = [
      el('shell.header', 'generic', { x: 0, y: 0, width: 360, height: 80 }, { tagName: 'header' }),
      el(
        'shell.wrap',
        'generic',
        { x: 0, y: 0, width: 360, height: 80 },
        {
          tagName: 'div',
          parentId: 'shell.header',
          visible: false,
          hiddenReason: 'no-layout',
        }
      ),
      el(
        'shell.title',
        'generic',
        { x: 16, y: 10, width: 200, height: 30 },
        { tagName: 'span', parentId: 'shell.wrap', text: 'Shop' }
      ),
      ...table(760),
    ];
    const a = reach(elements)!.above;
    // The header is a container (through the hidden wrapper), so only the title is a leaf.
    expect(a.elementIds).toEqual(['shell.title']);
    expect(a.chromePx).toBe(30);
    expect(a.prosePx).toBe(0);
  });

  it('two tables with as many members: the first collected is the primary content', () => {
    const elements = [...table(100, 40, 'first'), ...table(300, 400, 'second')];
    expect(selectPrimaryContent(collectGroups(elements))?.key).toBe('first');
  });

  it('is null without a table', () => {
    expect(reach(page(760).filter((e) => e.structure?.group?.kind !== 'table'))).toBeNull();
  });

  it('reads document coordinates: the same page scrolled by 300 px gives the same answer', () => {
    const scrolled = page(760).map((e) => ({
      ...e,
      rect: { ...e.rect, y: e.rect.y - 300 },
      structure: e.structure?.group
        ? {
            ...e.structure,
            group: {
              ...e.structure.group,
              rect: { ...e.structure.group.rect, y: e.structure.group.rect.y - 300 },
            },
          }
        : e.structure,
    }));
    const r = reach(scrolled, { ...PHONE, scrollY: 300 })!;
    expect(r.topPx).toBe(760);
    expect(r.reaches).toBe(false);
    expect(r.screensBelow).toBe(0.03);
    expect(r.above.chromePx).toBe(64);
    expect(r.above.prosePx).toBe(180);
    expect(r.above.controlsPx).toBe(420);
    expect(r.above.blankPx).toBe(96);
  });

  it('selects the table with the most members as the primary content', () => {
    const elements = [
      ...table(100, 40, 'small'),
      ...table(300, 400, 'big'),
      el(
        'big.row',
        'generic',
        { x: 16, y: 340, width: 328, height: 40 },
        {
          tagName: 'tr',
          group: { key: 'big', kind: 'table', rect: { x: 16, y: 300, width: 328, height: 400 } },
        }
      ),
    ];
    expect(selectPrimaryContent(collectGroups(elements))?.key).toBe('big');
  });
});
