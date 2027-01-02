/**
 * The area metrics count what the page paints, with or without an entry
 * (`QualityPageData.paintBoxes`). A score must not move because a text gained
 * or lost its entry, and a page that is really empty must still read so. What
 * the page reports is tested in a browser (`ai/design-row-space.smoke.test.ts`).
 */

import { describe, expect, it } from 'vitest';
import type { ElementDesignData } from '../../../core/types';
import type { MetricFunction, QualityPageData } from '../../quality-types';
import {
  containerEfficiency,
  elementDensity,
  horizontalBalance,
  localDensityBalance,
  verticalBalance,
  viewportUtilization,
  whitespaceRatio,
} from '../../quality-metrics';
import { DESKTOP, el, type Rect } from './fixtures';

const AREA_METRICS: Record<string, MetricFunction> = {
  elementDensity,
  whitespaceRatio,
  viewportUtilization,
  containerEfficiency,
  localDensityBalance,
  horizontalBalance,
  verticalBalance,
};

/** A card with five texts and a picture beside it. */
const TEXTS: Record<string, Rect> = {
  title: { x: 60, y: 60, width: 500, height: 40 },
  intro: { x: 60, y: 110, width: 700, height: 60 },
  price: { x: 60, y: 200, width: 200, height: 40 },
  stock: { x: 300, y: 200, width: 200, height: 40 },
  note: { x: 60, y: 300, width: 650, height: 90 },
};
const PICTURE: Rect = { x: 820, y: 60, width: 400, height: 500 };

const CARD: Rect = { x: 40, y: 40, width: 740, height: 400 };
const SURFACE = { backgroundColor: '#ffffff', paddingTop: '20px' };

/** The page with entries for the card, the picture and the named texts; the rest is only painted. */
function page(registered: readonly string[]): [ElementDesignData[], QualityPageData] {
  return [
    [
      el('card', 'generic', CARD, {}, SURFACE),
      el('picture', 'generic', PICTURE, { tagName: 'img' }),
      ...registered.map((id) => el(id, 'paragraph', TEXTS[id], { tagName: 'p', parentId: 'card' })),
    ],
    {
      paintBoxes: [
        ...Object.entries(TEXTS).map(([id, rect]) => ({
          ...(registered.includes(id) ? { elementId: id } : {}),
          rect,
          parentId: 'card',
        })),
        { elementId: 'picture', rect: PICTURE },
      ],
    },
  ];
}

const scores = ([elements, data]: ReturnType<typeof page>) =>
  Object.fromEntries(
    Object.entries(AREA_METRICS).map(([id, metric]) => [id, metric(elements, DESKTOP, data).score])
  );

describe('the area metrics count painted content with or without an entry', () => {
  const all = scores(page(Object.keys(TEXTS)));

  it('every metric measures the page', () => {
    expect(Object.values(all)).not.toContain(null);
  });

  it.each(Object.keys(TEXTS))('no score moves when `%s` has no entry', (id) => {
    expect(scores(page(Object.keys(TEXTS).filter((t) => t !== id)))).toEqual(all);
  });

  it('a registered box counts by its content, not as one block, when none of it has an entry', () => {
    // `containerEfficiency` judges containers with a registered child only.
    const { containerEfficiency: unjudged, ...rest } = scores(page([]));
    expect(unjudged).toBeNull();
    expect(all).toMatchObject(rest);
  });

  it('each metric says how many boxes without an entry it counted', () => {
    const [elements, data] = page(['title', 'intro', 'price']);
    for (const [id, metric] of Object.entries(AREA_METRICS))
      expect([id, metric(elements, DESKTOP, data).rawData?.paintedWithoutEntry]).toEqual([id, 2]);
  });

  it('a page of 200,000 texts is measured', () => {
    const rect = { x: 0, y: 0, width: DESKTOP.width, height: DESKTOP.height };
    const paintBoxes = Array<{ rect: Rect }>(200_000).fill({ rect });
    expect(viewportUtilization([], DESKTOP, { paintBoxes }).score).toBe(100);
  });

  it('content counts as far as the window shows it', () => {
    const rect = { x: -90, y: -90, width: DESKTOP.width + 180, height: DESKTOP.height + 180 };
    const { rawData } = viewportUtilization([], DESKTOP, { paintBoxes: [{ rect }] });
    expect(rawData).toMatchObject({ widthRatio: 1, heightRatio: 1 });
  });

  it('a list in a scroller counts as far as the scroller shows it, with or without entries', () => {
    // Twenty rows of 40 px in a pane that shows three of them and a half.
    const pane: Rect = { x: 40, y: 40, width: 600, height: 140 };
    const rows = Array.from({ length: 20 }, (_, i) => {
      const rect = { ...pane, y: 40 + 40 * i, height: 30 };
      const shown = Math.min(30, pane.y + pane.height - rect.y);
      const inView = shown === 30 ? undefined : shown > 0 ? { ...rect, height: shown } : null;
      return { id: `row-${i}`, rect, inView };
    });
    const elements = rows.map(({ id, rect }) => el(id, 'paragraph', rect, { tagName: 'p' }));
    const registered = scores([
      elements,
      { paintBoxes: rows.map(({ id, rect, inView }) => ({ elementId: id, rect, inView })) },
    ]);
    const painted = scores([
      [],
      { paintBoxes: rows.map(({ rect, inView }) => ({ rect, inView })) },
    ]);
    // A request that names the rows gets no boxes, only what shows of each.
    const named = scores([
      elements,
      { inView: new Map(rows.flatMap((r) => (r.inView === undefined ? [] : [[r.id, r.inView]]))) },
    ]);
    expect(named).toEqual(registered);
    expect(registered).toEqual(painted);
    const visible = rows.slice(0, 4).map(({ rect, inView }) => ({ rect: inView ?? rect }));
    expect(painted).toEqual(scores([[], { paintBoxes: visible }]));
  });

  it('a row that a scroller hides is a leaf outside the window', () => {
    const rect = { x: 40, y: 40, width: 600, height: 30 };
    const rows = ['a', 'b', 'c'].map((id) => el(id, 'paragraph', rect, { tagName: 'p' }));
    const paintBoxes = [
      { elementId: 'a', rect },
      { elementId: 'b', rect },
      { elementId: 'c', rect, inView: null },
    ];
    for (const data of [{ paintBoxes }, { inView: new Map([['c', null]]) }])
      expect(elementDensity(rows, DESKTOP, data).rawData).toMatchObject({
        leafCount: 2,
        excludedOffViewport: 1,
        containerCount: 0,
      });
  });

  it('a link in a text is a part of the text', () => {
    const [elements, data] = page(Object.keys(TEXTS));
    const link = { x: 60, y: 300, width: 90, height: 20 };
    const withLink = [...elements, el('link', 'link', link, { tagName: 'a', parentId: 'note' })];
    expect(scores([withLink, data])).toEqual(all);
    expect(elementDensity(withLink, DESKTOP, data).rawData).toMatchObject({
      leafCount: 6,
      containerCount: 2,
    });
  });

  it('a text on a surface of its own is no oversized container of the link in it', () => {
    const elements = [
      el('note', 'paragraph', CARD, { tagName: 'p' }, SURFACE),
      el('link', 'link', { ...CARD, height: 20 }, { tagName: 'a', parentId: 'note' }),
    ];
    const asContainer = containerEfficiency(elements, DESKTOP, { paintBoxes: [] });
    expect(asContainer.findings[0].elementIds).toEqual(['note']);
    const asText = { paintBoxes: [{ elementId: 'note', rect: CARD }] };
    expect(containerEfficiency(elements, DESKTOP, asText).score).toBeNull();
  });

  it('a card that is a link is judged by all it holds, as any other card', () => {
    const title: Rect = { ...CARD, height: 20 };
    const text: Rect = { ...CARD, y: 200, height: 20 };
    const judge = (tagName: string, paintBoxes: QualityPageData['paintBoxes']) =>
      containerEfficiency(
        [
          el('card', tagName === 'a' ? 'link' : 'generic', CARD, { tagName }, SURFACE),
          el('title', 'heading', title, { tagName: 'h3', parentId: 'card' }),
        ],
        DESKTOP,
        { paintBoxes }
      );
    const inside = [
      { elementId: 'title', parentId: 'card', rect: title },
      { parentId: 'card', rect: text },
    ];
    const asLink = judge('a', [{ elementId: 'card', rect: CARD, holds: inside }]);
    expect(asLink.rawData).toMatchObject({ avgEfficiency: 0.1, paintedWithoutEntry: 1 });
    expect(asLink.findings[0].elementIds).toEqual(['card']);
    expect(asLink).toEqual(judge('div', inside));
  });

  it('content that is painted over covers nothing', () => {
    const rect = { x: 0, y: 0, width: 640, height: 800 };
    const coverage = (elements: ElementDesignData[], page?: QualityPageData) =>
      elementDensity(elements, DESKTOP, page).rawData?.coverage;
    for (const [occludedPct, expected] of [
      [89, 0.5],
      [90, 0],
    ]) {
      const element = el('a', 'paragraph', rect, { tagName: 'p', occludedPct });
      expect(coverage([], { paintBoxes: [{ rect, occludedPct }] })).toBe(expected);
      expect(coverage([element], { paintBoxes: [{ elementId: 'a', rect, occludedPct }] })).toBe(
        expected
      );
      // Without boxes of the page, by the structure of the element.
      expect(coverage([element])).toBe(expected);
    }
  });
});

describe('a real fault is still found', () => {
  const small: Rect = { x: 40, y: 40, width: 200, height: 24 };

  it('a nearly empty page', () => {
    const density = elementDensity([], DESKTOP, { paintBoxes: [{ rect: small }] });
    expect(density.score).toBeLessThan(5);
    expect(density.findings[0].message).toBe(
      'Rendered content covers 0.5% of the viewport. Page may feel empty.'
    );
  });

  it.each<[number | undefined, string]>([
    [1, ' 1 thing as large as the main pane counts only by what it holds.'],
    [2, ' 2 things as large as the main pane count only by what they hold.'],
    [0, ''],
    [undefined, ''],
  ])('an almost empty page says what it left out for its size: %s', (panes, note) => {
    const data = { paintBoxes: [{ rect: { x: 0, y: 0, width: 60, height: 20 } }], panes };
    for (const metric of [elementDensity, whitespaceRatio, viewportUtilization]) {
      const { findings, rawData } = metric([], DESKTOP, data);
      expect(rawData?.panes).toBe(panes ?? null);
      expect(findings[0].message.endsWith(`.${note}`)).toBe(true);
      expect(findings[0].message.includes('main pane')).toBe(note !== '');
    }
  });

  it('a page with everything below the window', () => {
    const paintBoxes = [{ rect: { ...small, y: 2000 } }];
    const { score, rawData } = viewportUtilization([], DESKTOP, { paintBoxes });
    expect(score).toBeGreaterThanOrEqual(0);
    expect(rawData?.heightRatio).toBe(0);
  });

  it('a page with everything on the left', () => {
    const boxes = [0, 1, 2, 3, 4].map((i) => ({ rect: { ...small, y: 40 + i * 150 } }));
    const balance = horizontalBalance([], DESKTOP, { paintBoxes: boxes });
    expect(balance.score).toBe(0);
    expect(balance.findings[0].message).toBe(
      'Horizontal imbalance: left side is heavier (ratio=0.00).'
    );
  });
});

describe('data that knows registered content only', () => {
  it('scores as before, counts no boxes, and says what it did not read', () => {
    const [elements] = page(['title', 'price']);
    for (const [id, metric] of Object.entries(AREA_METRICS)) {
      const { rawData, findings } = metric(elements, DESKTOP);
      expect([id, rawData?.paintedWithoutEntry]).toEqual([id, null]);
      for (const { message } of findings)
        expect(message).toMatch(/ Content without an entry was not read\.$/);
    }
    expect(elementDensity([], DESKTOP).findings[0].message).toContain('Registered content covers');
  });
});
