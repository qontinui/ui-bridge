/**
 * A list as the primary content: a `ul`, `ol`, `role=list` or `role=feed`
 * group is the page's answer when the page has no table, once it holds at
 * least `PRIMARY_LIST_MIN_ITEMS` items. A table outranks any list; among lists
 * the one with more items wins, then the one with more members.
 */

import { describe, expect, it } from 'vitest';
import type { ElementDesignData } from '../../../core/types';
import type { ViewportDimensions } from '../../quality-types';
import { informationDensity } from '../../quality-metrics';
import { collectGroups } from '../../quality/functional-groups';
import { isRendered } from '../../quality/geometry';
import { PRIMARY_LIST_MIN_ITEMS, selectPrimaryContent } from '../../quality/primary-content';
import type { DisproportionHit } from '../../quality/disproportionate-space';
import { category, el, type Group } from './fixtures';

const PHONE: ViewportDimensions = { width: 360, height: 740 };

const HEADING = el(
  'view.heading',
  'heading',
  { x: 16, y: 20, width: 328, height: 40 },
  { tagName: 'h1', text: 'Ergebnisse' }
);

/** A list group of `items` cards, each card `perCard` elements, starting at `top`. */
function list(
  key: string,
  top: number,
  items: number,
  opts: {
    kind?: Group['kind'];
    perCard?: number;
    itemCount?: number | null;
    nestedInList?: boolean;
    pageChrome?: boolean;
    rect?: Group['rect'];
  } = {}
): ElementDesignData[] {
  const perCard = opts.perCard ?? 2;
  const group: Group = {
    key,
    kind: opts.kind ?? 'list',
    rect: opts.rect ?? { x: 16, y: top, width: 328, height: items * 100 },
    ...(opts.itemCount === null ? {} : { itemCount: opts.itemCount ?? items }),
    ...(opts.nestedInList ? { nestedInList: true } : {}),
    ...(opts.pageChrome ? { pageChrome: true } : {}),
  };
  const members: ElementDesignData[] = [];
  for (let i = 0; i < items; i++) {
    for (let k = 0; k < perCard; k++) {
      members.push(
        el(
          `${key}.card${i}.${k}`,
          'generic',
          { x: 16, y: top + i * 100 + k * 40, width: 328, height: 30 },
          { tagName: k === 0 ? 'article' : 'span', group, text: k === 0 ? `Karte ${i}` : undefined }
        )
      );
    }
  }
  return members;
}

function table(key: string, top: number, rows: number): ElementDesignData[] {
  const group: Group = {
    key,
    kind: 'table',
    rect: { x: 16, y: top, width: 328, height: rows * 40 },
  };
  return [
    el(key, 'generic', group.rect, { tagName: 'table', role: 'table', group }),
    ...Array.from({ length: rows }, (_, i) =>
      el(
        `${key}.row${i}`,
        'generic',
        { x: 16, y: top + i * 40, width: 328, height: 40 },
        {
          tagName: 'td',
          parentId: key,
          group,
          text: `Zeile ${i}`,
        }
      )
    ),
  ];
}

const primaryKey = (elements: ElementDesignData[]) =>
  selectPrimaryContent(collectGroups(elements.filter(isRendered)))?.key;

const spaceHits = (elements: ElementDesignData[], viewport = PHONE) =>
  category(informationDensity(elements, viewport).rawData, 'disproportionateSpace')
    .hits as unknown as Array<DisproportionHit & { regionIds: string[] }>;

describe('a list as the primary content', () => {
  it('a ul of 8 cards starting at 900 on a 740 px first screen is a primary-below-fold hit naming the list', () => {
    const hits = spaceHits([HEADING, ...list('results', 900, 8)]);
    const hit = hits.find((h) => h.kind === 'primary-below-fold');
    expect(hit).toBeDefined();
    expect(hit!.groupKeys).toEqual(['results']);
    expect(hit!.regionIds).toContain('results');
    expect(hit!.reason).toContain('list results');
    expect(hit!.topPx).toBe(900);
  });

  it('the same list reaching the first screen is not a hit', () => {
    expect(spaceHits([HEADING, ...list('results', 100, 8)]).map((h) => h.kind)).not.toContain(
      'primary-below-fold'
    );
  });

  it('a page with a table and a longer list keeps the table as primary', () => {
    const page = [HEADING, ...list('results', 100, 12, { perCard: 4 }), ...table('grid', 900, 2)];
    expect(primaryKey(page)).toBe('grid');
    const hits = spaceHits(page);
    expect(hits.find((h) => h.kind === 'primary-below-fold')?.groupKeys).toEqual(['grid']);
  });

  it('a 2-item list never becomes primary, however many members its items have', () => {
    expect(PRIMARY_LIST_MIN_ITEMS).toBe(3);
    const two = [HEADING, ...list('sidebar', 900, 2, { perCard: 6 })];
    expect(primaryKey(two)).toBeUndefined();
    expect(spaceHits(two).map((h) => h.kind)).not.toContain('primary-below-fold');
    expect(primaryKey([HEADING, ...list('three', 900, 3, { perCard: 1 })])).toBe('three');
  });

  it('a list with no item count is not primary: its items were not read', () => {
    expect(primaryKey([HEADING, ...list('results', 900, 8, { itemCount: null })])).toBeUndefined();
  });

  it('among lists, the one with more items wins, then the one with more members', () => {
    // 4 items of 5 members (20) against 6 items of 1 member (6): items decide.
    const byItems = [
      ...list('wide', 100, 4, { perCard: 5 }),
      ...list('long', 600, 6, { perCard: 1 }),
    ];
    expect(primaryKey(byItems)).toBe('long');
    // Equal items: members decide.
    const byMembers = [
      ...list('thin', 100, 4, { perCard: 1 }),
      ...list('thick', 600, 4, { perCard: 3 }),
    ];
    expect(primaryKey(byMembers)).toBe('thick');
  });

  it('a table with fewer members still outranks a list with more', () => {
    expect(
      primaryKey([...list('results', 100, 10, { perCard: 5 }), ...table('grid', 800, 1)])
    ).toBe('grid');
  });

  it('a list group of any kind but list is not ranked as one', () => {
    // A region with an item count is not a list.
    expect(primaryKey([HEADING, ...list('box', 900, 8, { kind: 'region' })])).toBeUndefined();
  });

  it('a 6-item tag list inside each card of a 5-card results list is not the primary: the results list is', () => {
    const results = list('results', 100, 5, { perCard: 1 });
    const tags = [0, 1, 2, 3, 4].flatMap((i) =>
      list(`tags${i}`, 110 + i * 100, 6, {
        perCard: 1,
        nestedInList: true,
        rect: { x: 16, y: 110 + i * 100, width: 328, height: 60 },
      })
    );
    expect(primaryKey([HEADING, ...results, ...tags])).toBe('results');
    // The nested lists alone are no answer either.
    expect(primaryKey([HEADING, ...tags])).toBeUndefined();
  });

  it('a 20-link footer list never outranks a 10-card results list, and is no primary on its own', () => {
    const results = list('results', 100, 10, { perCard: 1 });
    const footer = list('footer-links', 1400, 20, { perCard: 1, pageChrome: true });
    expect(primaryKey([HEADING, ...results, ...footer])).toBe('results');
    expect(primaryKey([HEADING, ...footer])).toBeUndefined();
  });

  it('a list in the page chrome is excluded even when only a small list sits in the main content', () => {
    const footer = list('footer-links', 1400, 20, { perCard: 1, pageChrome: true });
    expect(primaryKey([HEADING, ...list('few', 100, 3, { perCard: 1 }), ...footer])).toBe('few');
  });

  it('residual: a footer list no landmark marks (a plain div) is ranked by item count like any top-level list', () => {
    const footer = list('footer-links', 1400, 20, { perCard: 1 });
    expect(primaryKey([HEADING, ...list('results', 100, 10, { perCard: 1 }), ...footer])).toBe(
      'footer-links'
    );
  });
});

describe('a list primary content: the position rules are the same as a table', () => {
  const rawSpace = (elements: ElementDesignData[]) =>
    category(informationDensity(elements, PHONE).rawData, 'disproportionateSpace') as unknown as {
      primaryContent: { key: string; positionKnown: boolean } | null;
      hits: DisproportionHit[];
    };

  it('a list placed entirely above document 0 has no known position: no primary-below-fold', () => {
    const raw = rawSpace([HEADING, ...list('results', -2000, 8)]);
    expect(raw.primaryContent).toMatchObject({ key: 'results', positionKnown: false });
    expect(raw.hits.map((h) => h.kind)).not.toContain('primary-below-fold');
  });

  it('a list just past the fold never reads as 0px below it', () => {
    const hit = spaceHits([HEADING, ...list('results', 740.3, 8)]).find(
      (h) => h.kind === 'primary-below-fold'
    );
    expect(hit).toBeDefined();
    expect(hit!.reason).toContain('starts at 741px, 1px below the end of the 740px first screen');
    expect(hit!.reason).not.toMatch(/\b0px/);
  });
});
