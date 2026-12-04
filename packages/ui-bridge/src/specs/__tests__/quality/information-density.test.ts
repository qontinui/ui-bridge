/**
 * `informationDensity` combines its three category components as a weighted
 * mean over the components that were measured.
 */

import { describe, expect, it } from 'vitest';
import { informationDensity } from '../../quality-metrics';
import { combineComponents } from '../../quality/information-density';
import { DESKTOP, category, el, orderListPage } from './fixtures';
import { shiftAll, shiftTable } from './table-shift';
import type { ElementDesignData } from '../../../core/types';
import type { DisproportionHit } from '../../quality/disproportionate-space';

describe('informationDensity: the combined score', () => {
  it('is 100 when every component is clean', () => {
    expect(
      combineComponents({
        redundantText: 100,
        disproportionateSpace: 100,
        primaryActionBelowFold: 100,
      })
    ).toBe(100);
  });

  it('weights the components 0.4 / 0.35 / 0.25', () => {
    expect(
      combineComponents({
        redundantText: 50,
        disproportionateSpace: 40,
        primaryActionBelowFold: 60,
      })
    ).toBe(49);
  });

  it('renormalises over the measured components', () => {
    // 0.35 * 40 + 0.25 * 60 = 29, over a weight of 0.6.
    expect(
      combineComponents({
        redundantText: null,
        disproportionateSpace: 40,
        primaryActionBelowFold: 60,
      })
    ).toBeCloseTo(48.333, 3);
  });

  it('is null when no component was measured', () => {
    expect(
      combineComponents({
        redundantText: null,
        disproportionateSpace: null,
        primaryActionBelowFold: null,
      })
    ).toBeNull();
  });

  it('reports every category with findings that carry the same element ids', () => {
    const result = informationDensity(orderListPage(), DESKTOP);
    const raw = result.rawData;
    const ids = ['redundantText', 'disproportionateSpace', 'primaryActionBelowFold'].flatMap(
      (name) => category(raw, name).hits.map((h) => h.elementIds)
    );
    expect(result.findings.map((f) => f.elementIds)).toEqual(ids);
    expect(result.findings).toHaveLength(4);
    // Redundant text: 118 redundant of 295 page characters (the 21 of the create
    // heading below the fold are compared too, where they used to be dropped), x2 -> 19.97;
    // disproportionate space 40; below the fold 60. 0.4*19.97 + 0.35*40 + 0.25*60 = 36.99.
    expect(category(raw, 'redundantText').score).toBe(20);
    expect(result.score).toBe(37);
  });

  it('reports primary content below the fold as a finding with the same ids as its rawData hit', () => {
    // The order list with its table moved to 980 on the 800 px first screen.
    const page = shiftTable(orderListPage(), 980);
    const result = informationDensity(page, DESKTOP);
    // rawData is untyped: the one cast is at this boundary; the union narrows the rest.
    const hits = category(result.rawData, 'disproportionateSpace').hits as unknown as Array<
      DisproportionHit & { regionIds: string[] }
    >;
    const hit = hits.find(
      (h): h is Extract<(typeof hits)[number], { kind: 'primary-below-fold' }> =>
        h.kind === 'primary-below-fold'
    );
    expect(hit).toBeDefined();
    expect(hit!.topPx).toBe(980);
    expect(hit!.above).toBeDefined();
    const finding = result.findings.find(
      (f) => f.message === `Disproportionate space: ${hit!.reason}`
    );
    expect(finding).toBeDefined();
    expect(finding!.elementIds).toEqual(hit!.elementIds);
    expect(finding!.regionIds).toEqual(hit!.regionIds);
    expect(finding!.elementIds).toContain('list.table');
    expect(finding!.recommendation).toBe(
      'Bring the primary content onto the first screen: shorten or collapse what stands above it (intro copy, stacked controls, chrome).'
    );
  });

  it('reports not measured (null), never 100, for design data without structure', () => {
    const result = informationDensity(
      [el('a', 'heading', { x: 0, y: 0, width: 400, height: 50 })],
      DESKTOP
    );
    expect(result.score).toBeNull();
    expect((result.rawData?.unmeasured as Array<{ input: string }>).map((u) => u.input)).toContain(
      'redundantText'
    );
  });
});

/** The order list with its table replaced by a list of six cards (a list primary). */
function listPrimaryPage(): ElementDesignData[] {
  const group = {
    key: 'list.results',
    kind: 'list' as const,
    rect: { x: 40, y: 580, width: 1200, height: 540 },
    itemCount: 6,
  };
  return [
    ...orderListPage().filter((e) => e.structure?.group?.key !== 'list.table'),
    el('list.results', 'generic', group.rect, {
      tagName: 'ul',
      role: 'list',
      parentId: 'view.root',
      group,
    }),
    ...[0, 1, 2, 3, 4, 5].map((i) =>
      el(
        `list.card-${i}`,
        'generic',
        { x: 40, y: 590 + i * 90, width: 1200, height: 80 },
        {
          tagName: 'article',
          parentId: 'list.results',
          group,
          text: `Karte ${i}`,
        }
      )
    ),
  ];
}

describe('informationDensity: position-monotone as a whole', () => {
  for (const [name, build] of [
    ['a table primary', orderListPage],
    ['a list primary', listPrimaryPage],
  ] as const) {
    it(`${name}: shifting the whole page down (every element and group together) never raises a category or the score; shifting only the primary content and the controls above it is disproportionate-space's test, and the reach-time clipped-share residual is not asserted here`, () => {
      const names = ['redundantText', 'disproportionateSpace', 'primaryActionBelowFold'] as const;
      let previous: { total: number; parts: Array<number | null> } | undefined;
      let first: Array<number | null> | undefined;
      for (let shift = 0; shift <= 2400; shift += 100) {
        const result = informationDensity(shiftAll(build(), shift), DESKTOP);
        const parts = names.map((n) => category(result.rawData, n).score);
        const total = result.score!;
        if (previous) {
          expect(total, `informationDensity at shift ${shift}`).toBeLessThanOrEqual(previous.total);
          names.forEach((n, i) =>
            expect(parts[i]!, `${n} at shift ${shift}`).toBeLessThanOrEqual(previous!.parts[i]!)
          );
        }
        first ??= parts;
        previous = { total, parts };
      }
      // Everything is below the fold at the end, and every penalty still stands:
      // the redundant text is charged as at shift 0, the create form is still flagged.
      expect(previous!.parts[0]).toBe(first![0]);
      expect(previous!.parts[2]).toBe(60);
    });
  }

  it('a list primary below the fold is charged by the primary-below-fold hit', () => {
    const hits = category(
      informationDensity(shiftAll(listPrimaryPage(), 400), DESKTOP).rawData,
      'disproportionateSpace'
    ).hits;
    expect(hits.some((h) => h.kind === 'primary-below-fold')).toBe(true);
  });
});

describe('informationDensity: what the collector window leaves unknown', () => {
  const page = [
    el('h', 'heading', { x: 0, y: 0, width: 400, height: 40 }, { tagName: 'h1', text: 'Aufträge' }),
  ];
  const unmeasured = (data: Parameters<typeof informationDensity>[2]) =>
    (
      informationDensity(page, DESKTOP, data).rawData?.unmeasured as Array<{
        input: string;
        reason: string;
      }>
    ).filter((u) => u.input === 'textBeyondCollectorWindow');

  it('names copy beyond the collector window as UNKNOWN when the collector cut blocks', () => {
    const entries = unmeasured({ textBlocks: [], textBlocksTruncated: true });
    expect(entries).toHaveLength(1);
    expect(entries[0].reason).toMatch(/UNKNOWN/);
    expect(entries[0].reason).toMatch(/not position-monotone/);
  });

  it('says nothing about the window when the collector explicitly reports that it cut nothing, or did not run', () => {
    expect(unmeasured({ textBlocks: [], textBlocksTruncated: false })).toEqual([]);
    expect(unmeasured(undefined)).toEqual([]);
  });

  it('text blocks supplied without a truncation flag are UNKNOWN, not complete', () => {
    const entries = unmeasured({ textBlocks: [] });
    expect(entries).toHaveLength(1);
    expect(entries[0].reason).toMatch(/not reported/);
    expect(entries[0].reason).toMatch(/UNKNOWN/);
  });
});
