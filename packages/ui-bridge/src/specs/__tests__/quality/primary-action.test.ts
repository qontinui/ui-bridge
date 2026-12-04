/**
 * `informationDensity` category 3 — a primary action below the fold.
 */

import { describe, expect, it } from 'vitest';
import { informationDensity } from '../../quality-metrics';
import type { PrimaryBelowFoldHit } from '../../quality/primary-action';
import type { ElementDesignData } from '../../../core/types';
import { CREATE, DESKTOP, category, el, orderListPage, type Group } from './fixtures';
import { shiftAll } from './table-shift';

const fold = (elements: ElementDesignData[]) =>
  category(informationDensity(elements, DESKTOP).rawData, 'primaryActionBelowFold');

/** A reported hit: the metric's own hit, with its ids split by `informationDensity`. */
type Hit = PrimaryBelowFoldHit & { regionIds: string[] };

/** Move every member of a group (and the group's rect) down by `dy`. */
function shiftGroup(page: ElementDesignData[], key: string, dy: number): ElementDesignData[] {
  return page.map((e) =>
    e.structure?.group?.key === key
      ? {
          ...e,
          rect: { ...e.rect, y: e.rect.y + dy },
          structure: {
            ...e.structure,
            group: {
              ...e.structure.group,
              rect: { ...e.structure.group.rect, y: e.structure.group.rect.y + dy },
            },
          },
        }
      : e
  );
}

describe('informationDensity: primary action below the fold', () => {
  it('a create form entirely below the first screen is flagged while other groups sit above it', () => {
    const c = fold(orderListPage());
    expect(c.hits).toHaveLength(1);
    const hit = c.hits[0] as Hit;
    expect(hit.kind).toBe('form');
    expect(hit.elementIds).toEqual([
      'editor.create-submit',
      'editor.create-name',
      'editor.create-reference',
    ]);
    expect(hit.regionIds).toEqual(['form#2']);
    // The first member starts at 1220 px: (1220 - 800) / 800 screens below.
    expect(hit.screensBelow).toBe(0.53);
    expect(c.score).toBe(60);
  });

  it('does not flag the form once one member reaches the first screen', () => {
    expect(fold(shiftGroup(orderListPage(), CREATE.key, -500)).hits).toHaveLength(0);
  });

  it('does not flag a filter form of choices below the fold', () => {
    const page = shiftGroup(
      orderListPage().filter((e) => e.structure?.group?.key !== CREATE.key),
      'list.controls',
      700
    );
    expect(fold(page).hits).toHaveLength(0);
  });

  it('flags a prominent button below the fold outside any form', () => {
    const region: Group = {
      key: 'region#9',
      kind: 'region',
      rect: { x: 0, y: 1200, width: 1280, height: 80 },
    };
    const page = [
      ...orderListPage().filter((e) => e.structure?.group?.key !== CREATE.key),
      el(
        'new-order',
        'button',
        { x: 40, y: 1220, width: 200, height: 40 },
        {
          tagName: 'button',
          controlType: 'button',
          group: region,
          text: 'Neu',
        },
        { backgroundColor: 'rgb(200, 30, 30)' }
      ),
    ];
    const hits = fold(page).hits as Hit[];
    expect(hits.map((h) => [h.kind, h.elementIds])).toEqual([['prominent-button', ['new-order']]]);
  });

  it("does not flag pagination buttons that share the page's common button style", () => {
    const region: Group = {
      key: 'pager',
      kind: 'region',
      rect: { x: 0, y: 1200, width: 1280, height: 40 },
    };
    const page = [
      ...orderListPage().filter((e) => e.structure?.group?.key !== CREATE.key),
      ...[0, 1].map((i) =>
        el(
          `page-${i}`,
          'button',
          { x: 40 + i * 60, y: 1200, width: 50, height: 40 },
          {
            tagName: 'button',
            controlType: 'button',
            group: region,
          },
          { backgroundColor: 'rgb(230, 230, 230)' }
        )
      ),
    ];
    expect(fold(page).hits).toHaveLength(0);
  });

  it('flags a primary action below the fold even when no other group is on the first screen', () => {
    const page = orderListPage().filter((e) => e.structure?.group?.key === CREATE.key);
    const c = fold(page);
    expect(c.hits).toHaveLength(1);
    const hit = c.hits[0] as Hit;
    expect(hit.kind).toBe('form');
    expect(hit.groupsAbove).toEqual([]);
    expect(hit.reason).toContain('no other group on the first screen');
    expect(c.score).toBe(60);
  });

  it('flags a prominent button below the fold when nothing else is on the first screen', () => {
    const region: Group = {
      key: 'region#9',
      kind: 'region',
      rect: { x: 0, y: 1200, width: 1280, height: 80 },
    };
    const page = [
      el(
        'new-order',
        'button',
        { x: 40, y: 1220, width: 200, height: 40 },
        {
          tagName: 'button',
          controlType: 'button',
          group: region,
          text: 'Neu',
        },
        { backgroundColor: 'rgb(200, 30, 30)' }
      ),
      el(
        'other',
        'button',
        { x: 300, y: 1220, width: 200, height: 40 },
        {
          tagName: 'button',
          controlType: 'button',
          group: region,
          text: 'Alt',
        },
        { backgroundColor: 'rgb(230, 230, 230)' }
      ),
      el(
        'other2',
        'button',
        { x: 520, y: 1220, width: 200, height: 40 },
        {
          tagName: 'button',
          controlType: 'button',
          group: region,
          text: 'Alt2',
        },
        { backgroundColor: 'rgb(230, 230, 230)' }
      ),
    ];
    const hits = fold(page).hits as Hit[];
    expect(hits.map((h) => [h.kind, h.elementIds, h.groupsAbove])).toEqual([
      ['prominent-button', ['new-order'], []],
    ]);
  });

  it('moving everything down never raises the score, and a hit stays once the first screen is empty', () => {
    // Start with the create form reaching the first screen: nothing to flag.
    const start = orderListPage().map((e) =>
      e.structure?.group?.key === CREATE.key
        ? {
            ...e,
            rect: { ...e.rect, y: e.rect.y - 700 },
            structure: {
              ...e.structure!,
              group: {
                ...e.structure!.group!,
                rect: { ...e.structure!.group!.rect, y: e.structure!.group!.rect.y - 700 },
              },
            },
          }
        : e
    );
    const scores: number[] = [];
    const hits: number[] = [];
    for (let shift = 0; shift <= 2400; shift += 100) {
      const c = fold(shiftAll(start, shift));
      scores.push(c.score!);
      hits.push(c.hits.length);
    }
    expect(scores[0]).toBe(100);
    for (let i = 1; i < scores.length; i++) {
      expect(scores[i], `primaryActionBelowFold at shift ${i * 100}`).toBeLessThanOrEqual(
        scores[i - 1]
      );
      expect(hits[i], `hits at shift ${i * 100}`).toBeGreaterThanOrEqual(hits[i - 1]);
    }
    // Everything is below the fold at the end, and the form is still flagged.
    expect(hits[hits.length - 1]).toBe(1);
    expect(scores[scores.length - 1]).toBe(60);
  });
});
