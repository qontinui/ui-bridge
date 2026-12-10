/**
 * `informationDensity` category 1 — redundant text, read through the metric
 * the evaluator runs.
 */

import { describe, expect, it } from 'vitest';
import { informationDensity } from '../../quality-metrics';
import { DESKTOP, category, categoryField, el, orderListPage } from './fixtures';
import { shiftAll } from './table-shift';
import {
  REDUNDANCY_MIN_SHARED,
  REDUNDANCY_PAIR_MIN,
  redundantPairs,
} from '../../quality/redundant-text';
import { candidatePartners, sharedStems, termStems } from '../../quality/text-terms';

const redundant = (
  elements: Parameters<typeof informationDensity>[0],
  page?: Parameters<typeof informationDensity>[2]
) => category(informationDensity(elements, DESKTOP, page).rawData, 'redundantText');

describe('informationDensity: redundant text', () => {
  it('a subtitle, an intro and table headers that restate each other form one cluster', () => {
    const c = redundant(orderListPage());
    expect(c.hits).toHaveLength(1);
    expect(c.hits[0].elementIds).toEqual([
      'view.subtitle',
      'view.intro',
      'list.column-0',
      'list.column-1',
      'list.column-2',
      'list.column-3',
      'list.column-4',
    ]);
    expect(c.hits[0].sharedTerms).toEqual([
      'aufträg',
      'liefer',
      'summ',
      'versandadress',
      'bestellnumm',
      'auftrag',
    ]);
  });

  it('never treats row headers (data cells) as labels', () => {
    const ids = redundant(orderListPage()).hits.flatMap((h) => h.elementIds);
    expect(ids.some((id) => id.startsWith('list.name-'))).toBe(false);
  });

  it('works on English text with the same rule', () => {
    const page = [
      el(
        'h',
        'heading',
        { x: 0, y: 0, width: 400, height: 40 },
        { tagName: 'h1', text: 'Shipments' }
      ),
      el(
        'sub',
        'paragraph',
        { x: 0, y: 50, width: 800, height: 24 },
        { tagName: 'p', text: 'Your shipments with tracking numbers and delivery dates.' }
      ),
      el(
        'intro',
        'paragraph',
        { x: 0, y: 80, width: 800, height: 24 },
        {
          tagName: 'p',
          text: 'All shipments: tracking numbers, carriers and the delivery dates of each parcel.',
        }
      ),
    ];
    const c = redundant(page);
    expect(c.hits).toHaveLength(1);
    expect(c.hits[0].elementIds).toEqual(['sub', 'intro']);
  });

  it('flags at an overlap of one half and not at one shared term', () => {
    const pair = (a: string, b: string) => [
      el('a', 'paragraph', { x: 0, y: 0, width: 800, height: 24 }, { tagName: 'p', text: a }),
      el('b', 'paragraph', { x: 0, y: 30, width: 800, height: 24 }, { tagName: 'p', text: b }),
    ];
    // 2 shared of 4: exactly the 0.5 boundary.
    expect(
      redundant(pair('Lager Summen Freigabe Kunden', 'Lager Summen Wetter Himmel')).hits
    ).toHaveLength(1);
    // 2 shared of 5: below it.
    expect(
      redundant(pair('Lager Summen Freigabe Kunden Wolken', 'Lager Summen Wetter Himmel Sonne'))
        .hits
    ).toHaveLength(0);
    // 1 shared of 1: below the two-term minimum.
    expect(redundant(pair('Aufträge', 'Alle Aufträge der Woche')).hits).toHaveLength(0);
  });

  it('compares text below the first screen exactly as text on it', () => {
    const at = (y: number) => [
      el(
        'a',
        'paragraph',
        { x: 0, y, width: 800, height: 24 },
        { tagName: 'p', text: 'Lager Summen Freigabe' }
      ),
      el(
        'b',
        'paragraph',
        { x: 0, y: y + 30, width: 800, height: 24 },
        { tagName: 'p', text: 'Lager Summen Freigabe' }
      ),
    ];
    const above = redundant(at(0));
    const below = redundant(at(900));
    expect(below.hits).toHaveLength(1);
    expect(below.hits[0].elementIds).toEqual(['a', 'b']);
    expect(below.score).toBe(above.score);
    // A pair straddling the fold is the same cluster too.
    expect(redundant(at(780)).hits).toHaveLength(1);
  });

  it('moving the text down never raises the score: it is the same at every position', () => {
    const scores: Array<number | null> = [];
    const hitCounts: number[] = [];
    for (let shift = 0; shift <= 2400; shift += 100) {
      const c = redundant(shiftAll(orderListPage(), shift));
      scores.push(c.score);
      hitCounts.push(c.hits.length);
    }
    // 118 redundant of 295 characters (every unit, the create heading below the fold included), x2.
    expect(scores[0]).toBe(20);
    for (let i = 1; i < scores.length; i++) {
      expect(scores[i], `redundantText at shift ${i * 100}`).toBeLessThanOrEqual(scores[i - 1]!);
    }
    // Position-invariant by construction: charged, not dropped, below the fold.
    expect(new Set(scores).size).toBe(1);
    expect(hitCounts.every((n) => n === 1)).toBe(true);
  });

  it('a restating pair pushed from the first screen to far below it is still charged', () => {
    const intro = (y: number) =>
      el(
        'intro',
        'paragraph',
        { x: 0, y, width: 800, height: 24 },
        {
          tagName: 'p',
          text: 'Ihre Aufträge und Lager: die Lieferungen und die Summen je Auftrag.',
        }
      );
    const block = (y: number) => ({
      id: 'dom:span.page-context#1',
      tagName: 'span',
      text: 'Ihre Aufträge mit Lieferungen, Rechnungen und Summen.',
      rect: { x: 0, y, width: 800, height: 24 },
    });
    const near = redundant([intro(80)], { textBlocks: [block(50)] });
    const far = redundant([intro(3080)], { textBlocks: [block(3050)] });
    expect(far.hits).toHaveLength(1);
    expect(far.score).toBe(near.score);
  });

  it('never reads redacted text', () => {
    const page = [
      el(
        'a',
        'paragraph',
        { x: 0, y: 0, width: 800, height: 24 },
        { tagName: 'p', text: '[REDACTED]' }
      ),
      el(
        'b',
        'paragraph',
        { x: 0, y: 30, width: 800, height: 24 },
        { tagName: 'p', text: '[REDACTED]' }
      ),
    ];
    expect(redundant(page).hits).toHaveLength(0);
  });

  it('reads unregistered text blocks the page collected', () => {
    const page = [
      el(
        'intro',
        'paragraph',
        { x: 0, y: 80, width: 800, height: 24 },
        {
          tagName: 'p',
          text: 'Ihre Aufträge und Lager: die Lieferungen und die Summen je Auftrag.',
        }
      ),
    ];
    const c = redundant(page, {
      textBlocks: [
        {
          id: 'dom:span.page-context#1',
          tagName: 'span',
          text: 'Ihre Aufträge mit Lieferungen, Rechnungen und Summen.',
          rect: { x: 0, y: 50, width: 800, height: 24 },
        },
      ],
    });
    expect(c.hits).toHaveLength(1);
    expect(c.hits[0].elementIds).toEqual(['intro']);
    expect(c.hits[0].regionIds).toEqual(['dom:span.page-context#1']);
  });

  it('is null when no element carries text, and the metric is null when nothing was measured', () => {
    const result = informationDensity(
      [el('a', 'heading', { x: 0, y: 0, width: 10, height: 10 })],
      DESKTOP
    );
    expect(result.score).toBeNull();
    expect(category(result.rawData, 'redundantText').score).toBeNull();
  });

  describe('every unit is compared, through an index that finds exactly the all-pairs matches', () => {
    // Seeded random eight-letter words: no two units share a term in practice, and the
    // words' edges are as spread as real text's (a generator whose words all end alike
    // would send every pair through the exact check and time the all-pairs loop).
    let seed = 20261128;
    const nextInt = (n: number) => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return Math.floor((seed / 4294967296) * n);
    };
    const word = () =>
      Array.from({ length: 8 }, () => String.fromCharCode(97 + nextInt(26))).join('');
    const unit = (i: number, y: number, pad = '') =>
      el(
        `u${i}`,
        'paragraph',
        { x: 0, y, width: 800, height: 24 },
        {
          tagName: 'p',
          text: `${word()} ${word()} ${word()}${pad}`,
        }
      );
    const raw = (p: ReturnType<typeof unit>[]) => {
      const { rawData } = informationDensity(p, DESKTOP);
      return {
        ...category(rawData, 'redundantText'),
        unitsCompared: categoryField(rawData, 'redundantText', 'unitsCompared'),
      };
    };

    it('compares all 3000 units, the index tests far fewer than n^2/2 pairs, and a restating pair of the SHORTEST units is still charged', () => {
      const restating = [
        el(
          'r1',
          'paragraph',
          { x: 0, y: 0, width: 800, height: 24 },
          { tagName: 'p', text: 'Lager Summen Freigabe' }
        ),
        el(
          'r2',
          'paragraph',
          { x: 0, y: 30, width: 800, height: 24 },
          { tagName: 'p', text: 'Lager Summen Freigabe' }
        ),
      ];
      const page = [
        ...restating,
        ...Array.from({ length: 3000 }, (_, i) => unit(i, 100 + i * 30, ' x'.repeat(i % 5))),
      ];
      const c = raw(page);
      expect(c.unitsCompared).toBe(3002);
      expect(c.hits.map((h) => h.elementIds)).toEqual([['r1', 'r2']]);
      // Cost, counted rather than timed, on the real path: how many pairs redundantPairs
      // hands to the exact sharedStems check (the all-pairs loop would make 3002*3001/2).
      const lists = page.map((e) => termStems(e.structure!.text!));
      const stats = { exactChecks: 0 };
      const pairs = redundantPairs(lists, stats);
      expect(pairs.map((p) => [p.i, p.j])).toEqual([[0, 1]]);
      expect(stats.exactChecks).toBeLessThan(50);
      expect(candidatePartners(lists, REDUNDANCY_MIN_SHARED).flat().length).toBe(stats.exactChecks);
    });

    it('finds exactly the pairs the all-pairs loop finds, on random stems with shared prefixes, suffixes and compounds', () => {
      let seed = 987654321;
      const rnd = (n: number) => {
        seed = (seed * 1664525 + 1013904223) % 4294967296;
        return Math.floor((seed / 4294967296) * n);
      };
      // Roots, with compounds built from them, so prefix/suffix matches are common.
      const roots = [
        'liefer',
        'adress',
        'auftrag',
        'summe',
        'projekt',
        'bestell',
        'nummer',
        'konto',
        'rechnung',
        'kunde',
      ];
      const piece = () =>
        rnd(3) === 0
          ? roots[rnd(roots.length)]
          : Array.from({ length: 4 + rnd(4) }, () => String.fromCharCode(97 + rnd(6))).join('');
      const stemList = () =>
        Array.from(
          new Set(
            Array.from({ length: 1 + rnd(7) }, () => (rnd(2) === 0 ? piece() + piece() : piece()))
          )
        );
      for (let round = 0; round < 40; round++) {
        const lists = Array.from({ length: 5 + rnd(60) }, stemList);
        const expected: Array<[number, number, string[]]> = [];
        for (let i = 0; i < lists.length; i++) {
          for (let j = i + 1; j < lists.length; j++) {
            const shared = sharedStems(lists[i], lists[j]);
            const smaller = Math.min(lists[i].length, lists[j].length);
            if (
              shared.length >= REDUNDANCY_MIN_SHARED &&
              shared.length / smaller >= REDUNDANCY_PAIR_MIN
            )
              expected.push([i, j, shared]);
          }
        }
        expect(redundantPairs(lists).map((p) => [p.i, p.j, p.shared])).toEqual(expected);
      }
    });
  });
});
