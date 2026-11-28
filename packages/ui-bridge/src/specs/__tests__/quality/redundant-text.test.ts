/**
 * `informationDensity` category 1 — redundant text, read through the metric
 * the evaluator runs.
 */

import { describe, expect, it } from 'vitest';
import { informationDensity } from '../../quality-metrics';
import { DESKTOP, category, el, orderListPage } from './fixtures';
import { shiftAll } from './table-shift';
import { REDUNDANCY_COMPARE_MAX_UNITS } from '../../quality/redundant-text';

const redundant = (elements: Parameters<typeof informationDensity>[0], page?: Parameters<typeof informationDensity>[2]) =>
  category(informationDensity(elements, DESKTOP, page).rawData, 'redundantText');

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
    expect(c.hits[0].sharedTerms).toEqual(['aufträg', 'liefer', 'summ', 'versandadress', 'bestellnumm', 'auftrag']);
  });

  it('never treats row headers (data cells) as labels', () => {
    const ids = redundant(orderListPage()).hits.flatMap((h) => h.elementIds);
    expect(ids.some((id) => id.startsWith('list.name-'))).toBe(false);
  });

  it('works on English text with the same rule', () => {
    const page = [
      el('h', 'heading', { x: 0, y: 0, width: 400, height: 40 }, { tagName: 'h1', text: 'Shipments' }),
      el('sub', 'paragraph', { x: 0, y: 50, width: 800, height: 24 }, { tagName: 'p', text: 'Your shipments with tracking numbers and delivery dates.' }),
      el('intro', 'paragraph', { x: 0, y: 80, width: 800, height: 24 }, { tagName: 'p', text: 'All shipments: tracking numbers, carriers and the delivery dates of each parcel.' }),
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
    expect(redundant(pair('Lager Summen Freigabe Kunden', 'Lager Summen Wetter Himmel')).hits).toHaveLength(1);
    // 2 shared of 5: below it.
    expect(redundant(pair('Lager Summen Freigabe Kunden Wolken', 'Lager Summen Wetter Himmel Sonne')).hits).toHaveLength(0);
    // 1 shared of 1: below the two-term minimum.
    expect(redundant(pair('Aufträge', 'Alle Aufträge der Woche')).hits).toHaveLength(0);
  });

  it('compares text below the first screen exactly as text on it', () => {
    const at = (y: number) => [
      el('a', 'paragraph', { x: 0, y, width: 800, height: 24 }, { tagName: 'p', text: 'Lager Summen Freigabe' }),
      el('b', 'paragraph', { x: 0, y: y + 30, width: 800, height: 24 }, { tagName: 'p', text: 'Lager Summen Freigabe' }),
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
      el('intro', 'paragraph', { x: 0, y, width: 800, height: 24 }, {
        tagName: 'p', text: 'Ihre Aufträge und Lager: die Lieferungen und die Summen je Auftrag.',
      });
    const block = (y: number) => ({
      id: 'dom:span.page-context#1', tagName: 'span',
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
      el('a', 'paragraph', { x: 0, y: 0, width: 800, height: 24 }, { tagName: 'p', text: '[REDACTED]' }),
      el('b', 'paragraph', { x: 0, y: 30, width: 800, height: 24 }, { tagName: 'p', text: '[REDACTED]' }),
    ];
    expect(redundant(page).hits).toHaveLength(0);
  });

  it('reads unregistered text blocks the page collected', () => {
    const page = [
      el('intro', 'paragraph', { x: 0, y: 80, width: 800, height: 24 }, {
        tagName: 'p', text: 'Ihre Aufträge und Lager: die Lieferungen und die Summen je Auftrag.',
      }),
    ];
    const c = redundant(page, {
      textBlocks: [
        { id: 'dom:span.page-context#1', tagName: 'span', text: 'Ihre Aufträge mit Lieferungen, Rechnungen und Summen.', rect: { x: 0, y: 50, width: 800, height: 24 } },
      ],
    });
    expect(c.hits).toHaveLength(1);
    expect(c.hits[0].elementIds).toEqual(['intro']);
    expect(c.hits[0].regionIds).toEqual(['dom:span.page-context#1']);
  });

  it('is null when no element carries text, and the metric is null when nothing was measured', () => {
    const result = informationDensity([el('a', 'heading', { x: 0, y: 0, width: 10, height: 10 })], DESKTOP);
    expect(result.score).toBeNull();
    expect(category(result.rawData, 'redundantText').score).toBeNull();
  });

  describe('bounded comparison', () => {
    /** Eight-letter words, distinct per index, none a prefix or suffix of another. */
    const word = (n: number) => {
      let w = '';
      let v = n;
      for (let i = 0; i < 8; i++) {
        w += String.fromCharCode(97 + (v % 26));
        v = Math.floor(v / 26);
      }
      return w;
    };
    const unit = (i: number, y: number, pad = '') =>
      el(`u${i}`, 'paragraph', { x: 0, y, width: 800, height: 24 }, {
        tagName: 'p',
        text: `${word(i * 3 + 1000)} ${word(i * 3 + 1001)} ${word(i * 3 + 1002)}${pad}`,
      });
    type Raw = {
      score: number;
      hits: Array<{ elementIds: string[] }>;
      unitsCompared: number;
      unitsSkipped: number;
    };
    const raw = (p: ReturnType<typeof unit>[]) =>
      category(informationDensity(p, DESKTOP).rawData, 'redundantText') as unknown as Raw;

    it('compares at most REDUNDANCY_COMPARE_MAX_UNITS units, and 3000 units take well under a second', () => {
      expect(REDUNDANCY_COMPARE_MAX_UNITS).toBe(300);
      const page = Array.from({ length: 3000 }, (_, i) => unit(i, i * 30));
      const started = performance.now();
      const c = raw(page);
      const elapsed = performance.now() - started;
      expect(c.unitsCompared).toBe(300);
      expect(c.unitsSkipped).toBe(2700);
      expect(c.score).toBe(100);
      expect(elapsed).toBeLessThan(1000);
    });

    it('which units are compared depends on neither position nor input order; skipped units are UNKNOWN, not charged', () => {
      // 400 units, the longer the higher the index; the restating pair is the two SHORTEST.
      const base = Array.from({ length: 400 }, (_, i) => unit(i, 100 + i * 30, ' ' + 'x'.repeat(i)));
      const restating = [
        el('r1', 'paragraph', { x: 0, y: 0, width: 800, height: 24 }, { tagName: 'p', text: 'Lager Summen Freigabe' }),
        el('r2', 'paragraph', { x: 0, y: 30, width: 800, height: 24 }, { tagName: 'p', text: 'Lager Summen Freigabe' }),
      ];
      const page = [...restating, ...base];
      const a = raw(page);
      expect(a.unitsCompared).toBe(300);
      expect(a.unitsSkipped).toBe(102);
      expect(a.hits).toHaveLength(0);
      // Position-invariant, and the same whatever the input order.
      expect(raw(shiftAll(page, 7000))).toEqual(a);
      expect(raw([...page].reverse())).toEqual(a);
      // The same pair among the longest units IS compared and charged.
      const long = restating.map((e) => ({ ...e, structure: { ...e.structure!, text: e.structure!.text + ' ' + 'y'.repeat(900) } }));
      expect(raw([...long, ...base]).hits).toHaveLength(1);
    });
  });
});
