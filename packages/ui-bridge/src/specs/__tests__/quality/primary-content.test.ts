/**
 * The primary content (the largest table), whether it reaches the first
 * screen, and what stands above it, classified role-free and counted as a
 * vertical union.
 */

import { describe, expect, it } from 'vitest';
import type { ElementDesignData } from '../../../core/types';
import type { QualityTextBlock, ViewportDimensions } from '../../quality-types';
import { isRendered, renderedLeaves } from '../../quality/geometry';
import { collectGroups } from '../../quality/functional-groups';
import {
  primaryBelowFoldPenalty,
  primaryContentReach,
  selectPrimaryContent,
} from '../../quality/primary-content';
import { evaluateRegisteredQuality } from '../../quality-request';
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
    // As collected: the header's descendants carry its banner landmark.
    const elements = [
      el(
        'shell.header',
        'generic',
        { x: 0, y: 0, width: 360, height: 80 },
        { tagName: 'header', role: 'banner', landmark: 'banner' }
      ),
      el(
        'shell.title',
        'generic',
        { x: 16, y: 10, width: 200, height: 30 },
        { tagName: 'span', parentId: 'shell.header', text: 'Shop', landmark: 'banner' }
      ),
      el(
        'shell.home',
        'link',
        { x: 16, y: 40, width: 120, height: 30 },
        {
          tagName: 'a',
          role: 'link',
          parentId: 'shell.header',
          text: 'Start',
          landmark: 'banner',
        }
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
        landmark: 'banner',
        rect: { x: 16, y: 10, width: 200, height: 30 },
      },
    ];
    const a = reach(elements, PHONE, blocks)!.above;
    expect(a.chromePx).toBe(80);
    expect(a.prosePx).toBe(0);
  });

  it('leaves and a text block whose only chrome evidence is the banner landmark are chrome', () => {
    // No registered header at all: the shell header is an unregistered
    // <header>, known only through each leaf's collected landmark.
    const elements = [
      el(
        'shell.title',
        'generic',
        { x: 16, y: 10, width: 200, height: 30 },
        { tagName: 'span', text: 'Shop', landmark: 'banner' }
      ),
      el(
        'shell.home',
        'link',
        { x: 16, y: 40, width: 120, height: 30 },
        { tagName: 'a', role: 'link', text: 'Start', landmark: 'banner' }
      ),
      el(
        'view.intro',
        'paragraph',
        { x: 16, y: 120, width: 328, height: 40 },
        { tagName: 'p', text: 'Einleitung', landmark: 'main' }
      ),
      ...table(760),
    ];
    const blocks: QualityTextBlock[] = [
      {
        id: 'dom:div.tagline#1',
        tagName: 'div',
        text: 'Ihr Shop',
        landmark: 'banner',
        rect: { x: 16, y: 70, width: 200, height: 20 },
      },
    ];
    const a = reach(elements, PHONE, blocks)!.above;
    // 10-70 (the two leaves) + 70-90 (the block).
    expect(a.chromePx).toBe(80);
    // The intro sits in the main landmark: prose, not chrome.
    expect(a.prosePx).toBe(40);
    expect(a.otherPx).toBe(0);
    expect(a.elementIds).toEqual(['shell.title', 'shell.home', 'view.intro']);
  });

  it('a main, contentinfo or complementary landmark is not chrome', () => {
    const elements = [
      el(
        'view.note',
        'generic',
        { x: 16, y: 100, width: 328, height: 40 },
        { tagName: 'span', text: 'Hinweis', landmark: 'main' }
      ),
      el(
        'view.aside',
        'generic',
        { x: 16, y: 200, width: 328, height: 40 },
        { tagName: 'span', text: 'Seitenleiste', landmark: 'complementary' }
      ),
      ...table(760),
    ];
    const blocks: QualityTextBlock[] = [
      {
        id: 'dom:div.legal#1',
        tagName: 'div',
        text: 'Impressum',
        landmark: 'contentinfo',
        rect: { x: 16, y: 300, width: 328, height: 40 },
      },
      {
        id: 'dom:div.intro#1',
        tagName: 'div',
        text: 'Einleitung',
        landmark: 'main',
        rect: { x: 16, y: 400, width: 328, height: 40 },
      },
    ];
    const a = reach(elements, PHONE, blocks)!.above;
    expect(a.chromePx).toBe(0);
    expect(a.prosePx).toBe(160);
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

  it('a zero-height table at document 0 has a known position; at -10 it does not', () => {
    const zero = (top: number) => {
      const group: Group = {
        key: 'list.table',
        kind: 'table',
        rect: { x: 16, y: top, width: 328, height: 0 },
      };
      return [el('list.table', 'generic', group.rect, { tagName: 'table', group })];
    };
    const atZero = reach(zero(0))!;
    expect(atZero.positionKnown).toBe(true);
    expect(atZero.reaches).toBe(true);
    expect(reach(zero(-10))!.positionKnown).toBe(false);
  });

  it('a leaf <header> whose collected landmark is null (inside an article) is not chrome', () => {
    const elements = [
      el(
        'card.header',
        'generic',
        { x: 16, y: 100, width: 328, height: 40 },
        { tagName: 'header', text: 'Bestellung 42', landmark: null }
      ),
      ...table(760),
    ];
    const a = reach(elements)!.above;
    expect(a.chromePx).toBe(0);
    expect(a.prosePx).toBe(40);
    // Hand-built data with no landmark keeps the own-tag fallback.
    const handBuilt = [
      el(
        'card.header',
        'generic',
        { x: 16, y: 100, width: 328, height: 40 },
        { tagName: 'header', text: 'Bestellung 42' }
      ),
      ...table(760),
    ];
    expect(reach(handBuilt)!.above.chromePx).toBe(40);
  });

  /**
   * Through collection to the metric (jsdom): a `<nav>` holding two
   * registered paragraphs at 10-40 and 50-80, above a table at 900 on an
   * 800x600 screen, with `navAttrs` on the nav. Returns the
   * primary-below-fold hit's `above` partition.
   */
  function collectedNavAbove(navAttrs: string): { chromePx: number; prosePx: number } {
    const page = document.createElement('div');
    page.innerHTML = `
      <nav id="pc-nav" ${navAttrs}>
        <p id="pc-a">Seite 1 von 3</p>
        <p id="pc-b">Weiter zur nächsten Seite</p>
      </nav>
      <table id="pc-table"><tr><th id="pc-col">Auftragsname</th></tr></table>`;
    document.body.appendChild(page);
    try {
      const at = (id: string, y: number, w: number, h: number) => {
        (document.getElementById(id) as HTMLElement).getBoundingClientRect = () =>
          new DOMRect(0, y, w, h);
      };
      at('pc-nav', 0, 600, 100);
      at('pc-a', 10, 300, 30);
      at('pc-b', 50, 300, 30);
      at('pc-table', 900, 600, 400);
      at('pc-col', 900, 600, 40);
      const byId = (id: string) => document.getElementById(id) as HTMLElement;
      const report = evaluateRegisteredQuality(
        [
          { id: 'reg.a', element: byId('pc-a'), type: 'paragraph' },
          { id: 'reg.b', element: byId('pc-b'), type: 'paragraph' },
          { id: 'reg.table', element: byId('pc-table'), type: 'generic' },
          { id: 'reg.col', element: byId('pc-col'), type: 'generic' },
        ],
        { viewport: { width: 800, height: 600 } },
        null
      );
      const density = report.metrics.find((m) => m.metricId === 'informationDensity');
      const raw = density?.rawData as {
        categories: { disproportionateSpace: { hits: Array<Record<string, unknown>> } };
      };
      const hit = raw.categories.disproportionateSpace.hits.find(
        (h) => h.kind === 'primary-below-fold'
      ) as { above: { chromePx: number; prosePx: number } } | undefined;
      expect(hit).toBeDefined();
      return hit!.above;
    } finally {
      page.remove();
    }
  }

  it('collected: the leaves of a <nav role="none"> or role="presentation" are not chrome', () => {
    expect(collectedNavAbove('role="none"')).toMatchObject({ chromePx: 0, prosePx: 60 });
    expect(collectedNavAbove('role="presentation"')).toMatchObject({ chromePx: 0, prosePx: 60 });
    // role="generic" overrides it too: neither a navigation landmark nor a nav group.
    expect(collectedNavAbove('role="generic"')).toMatchObject({ chromePx: 0, prosePx: 60 });
    // Another landmark role overrides the nav's navigation as well.
    expect(collectedNavAbove('role="complementary"')).toMatchObject({ chromePx: 0, prosePx: 60 });
  });

  it('collected: the leaves of a plain <nav> (or role="navigation") are chrome', () => {
    expect(collectedNavAbove('')).toMatchObject({ chromePx: 60, prosePx: 0 });
    expect(collectedNavAbove('role="navigation"')).toMatchObject({ chromePx: 60, prosePx: 0 });
  });

  it('hand-built data with no landmark keeps the own-tag fallback: a leaf <nav> is chrome', () => {
    const handBuilt = [
      el(
        'card.nav',
        'none',
        { x: 16, y: 100, width: 328, height: 40 },
        { tagName: 'nav', role: 'none', text: 'Seite 1 von 3' }
      ),
      ...table(760),
    ];
    expect(reach(handBuilt)!.above.chromePx).toBe(40);
  });

  it('a parentId cycle ends the leaf walk: both elements of the cycle are containers', () => {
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
    ];
    expect(renderedLeaves(elements).map((e) => e.elementId)).toEqual(['leaf']);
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

  it('a leaf under a hidden wrapper inside a rendered header is chrome by its landmark', () => {
    const elements = [
      el(
        'shell.header',
        'generic',
        { x: 0, y: 0, width: 360, height: 80 },
        { tagName: 'header', landmark: 'banner' }
      ),
      el(
        'shell.wrap',
        'generic',
        { x: 0, y: 0, width: 360, height: 80 },
        {
          tagName: 'div',
          parentId: 'shell.header',
          visible: false,
          hiddenReason: 'no-layout',
          landmark: 'banner',
        }
      ),
      el(
        'shell.title',
        'generic',
        { x: 16, y: 10, width: 200, height: 30 },
        { tagName: 'span', parentId: 'shell.wrap', text: 'Shop', landmark: 'banner' }
      ),
      ...table(760),
    ];
    const a = reach(elements)!.above;
    // The header is a container (through the hidden wrapper), so only the title is a leaf.
    expect(a.elementIds).toEqual(['shell.title']);
    expect(a.chromePx).toBe(30);
    expect(a.prosePx).toBe(0);
  });

  it('overlapping boxes of different classes: the higher class keeps the overlap', () => {
    const elements = [
      // A control at 100-220 and a paragraph at 180-300: 40 px of overlap.
      el(
        'list.search',
        'input',
        { x: 16, y: 100, width: 328, height: 120 },
        { tagName: 'input', controlType: 'search', group: SEARCH }
      ),
      el(
        'view.intro',
        'paragraph',
        { x: 16, y: 180, width: 328, height: 120 },
        { tagName: 'p', text: 'Einleitung' }
      ),
      ...table(760),
    ];
    const r = reach(elements)!;
    expect(r.above.controlsPx).toBe(120);
    expect(r.above.prosePx).toBe(80);
    expect(r.above.chromePx).toBe(0);
    expect(r.above.otherPx).toBe(0);
    expect(r.above.blankPx).toBe(560);
    expect(r.topPx).toBe(760);
  });

  it('fractional edges: the parts are rounded cumulatively and sum to the rounded top exactly', () => {
    const elements = [
      el(
        'shell.nav',
        'generic',
        { x: 0, y: 0, width: 360, height: 63.6 },
        {
          tagName: 'nav',
          role: 'navigation',
          group: { ...NAV, rect: { x: 0, y: 0, width: 360, height: 63.6 } },
        }
      ),
      el(
        'view.intro',
        'paragraph',
        { x: 16, y: 63.6, width: 328, height: 76.6 },
        { tagName: 'p', text: 'Einleitung' }
      ),
      ...table(300.4),
    ];
    const r = reach(elements)!;
    const a = r.above;
    expect(r.topPx).toBe(300);
    // prose round(76.6) = 77; prose + chrome round(140.2) = 140, so chrome 63.
    expect(a.prosePx).toBe(77);
    expect(a.chromePx).toBe(63);
    expect(a.blankPx).toBe(160);
    expect(Number.isInteger(a.blankPx)).toBe(true);
    expect(a.blankPx).toBeGreaterThanOrEqual(0);
    expect(a.chromePx + a.controlsPx + a.prosePx + a.otherPx + a.blankPx).toBe(300);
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
