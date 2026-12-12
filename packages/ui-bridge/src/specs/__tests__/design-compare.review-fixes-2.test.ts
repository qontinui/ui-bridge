/**
 * Second review round on the compare / fingerprint core and request layer.
 * Each test failed before its fix. Plan:
 * 2026-11-13-ui-bridge-compares-a-page-to-a-reference-and-fingerprints-its-style.
 */

import { describe, expect, it } from 'vitest';
import type { ElementDesignData } from '../../core/types';
import { makeExtendedComputedStyles } from '../__fixtures__/extended-computed-styles';
import { answerDesignCompare, answerStyleFingerprint } from '../design-compare-body';
import { normalizeCompareSide } from '../design-compare';
import {
  DESIGN_SNAPSHOT_SCHEMA,
  DesignCompareInputError,
  MAX_COMPARE_ELEMENTS,
  MAX_COMPARE_VIEWPORTS,
  normalizeCompareSnapshot,
  toCompareSnapshot,
} from '../design-snapshot';
import { clone, layoutOne, TOKENS_A } from './design-compare-fixtures';

const noLive = (): never => {
  throw new Error('no live side in this test');
};

function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  return undefined;
}

describe('1. a caller-supplied fingerprint is validated component by component', () => {
  const page = layoutOne(TOKENS_A);
  const valid = answerStyleFingerprint({ side: { snapshot: page } }, noLive).fingerprint;

  it.each([
    ['a null component', [null]],
    ['a component that is not an object', ['headingToBody']],
    ['a non-string id', [{ id: 5, status: 'measured', value: 1 }]],
    ['an unknown status', [{ id: 'headingToBody', status: 'guessed', value: 1 }]],
    ['an object value', [{ id: 'headingToBody', status: 'measured', value: { score: 99 } }]],
    ['a non-finite value', [{ id: 'headingToBody', status: 'measured', value: 'Infinity' }]],
    ['a boolean value', [{ id: 'headingToBody', status: 'measured', value: true }]],
  ])('%s is a DesignCompareInputError', (_name, components) => {
    const err = thrown(() =>
      answerStyleFingerprint(
        { side: { snapshot: page }, against: { version: valid.version, components } },
        noLive
      )
    );
    expect(err).toBeInstanceOf(DesignCompareInputError);
  });

  it('drops unknown ids and compares the rest', () => {
    const res = answerStyleFingerprint(
      {
        side: { snapshot: page },
        against: {
          ...valid,
          components: [...valid.components, { id: 'overallScore', status: 'measured', value: 9 }],
        },
      },
      noLive
    );
    expect(res.distance!.components.map((c) => c.id)).not.toContain('overallScore');
    for (const c of res.distance!.components)
      if (c.status === 'measured' && c.delta !== null) expect(c.delta, c.id).toBe(0);
  });
});

describe('2. structure fields of the wrong shape never reach the envelope', () => {
  // type-boundary: the subject is a structure field of the wrong runtime shape (an object where the type says string)
  const wrongShape = (v: object): string => v as unknown as string;
  // A backdrop carrying a field the type does not declare: a non-fresh object
  // is structurally assignable, so no assertion is needed to carry it.
  const injectedBackdrop = {
    kind: 'color' as const,
    color: 'rgb(255, 255, 255)',
    from: 'canvas' as const,
    groupOpacity: 1,
    injected: 'page text',
  };
  const data: ElementDesignData = {
    elementId: 'a',
    type: 'div',
    rect: { x: 0, y: 0, width: 100, height: 50 },
    styles: makeExtendedComputedStyles(),
    structure: {
      tagName: 'div',
      visible: true,
      role: wrongShape({ a: 1 }),
      parentId: wrongShape({ b: 2 }),
      backdrop: injectedBackdrop,
      scrollWidth: 100,
      clientWidth: 100,
      scrollHeight: 50,
      clientHeight: 50,
    },
  };

  it('a backdrop whose map is present but malformed is unmeasured (unparseable), not a clean colour', () => {
    const corrupt: ElementDesignData = {
      ...data,
      structure: {
        ...data.structure!,
        backdrop: {
          kind: 'color',
          color: 'rgb(255, 255, 255)',
          from: 'canvas',
          groupOpacity: 0.5,
          map: { m: [1, 2], c: [0, 0, 0, 0] },
        },
      },
    };
    expect(toCompareSnapshot([corrupt]).elements[0].backdrop).toEqual({
      kind: 'unmeasured',
      reason: 'unparseable',
    });
  });

  it('toCompareSnapshot keeps role / parentId only as non-empty strings and rebuilds backdrop', () => {
    const el = toCompareSnapshot([data]).elements[0];
    expect('role' in el).toBe(false);
    expect('parentId' in el).toBe(false);
    expect(el.backdrop).toEqual({
      kind: 'color',
      color: 'rgb(255, 255, 255)',
      from: 'canvas',
      groupOpacity: 1,
    });
  });

  it('a backdrop of no known kind is dropped, on projection and on normalisation', () => {
    const bad = clone(data);
    // type-boundary: the subject is a backdrop kind the declared union forbids.
    bad.structure!.backdrop = { kind: 'gradient' } as never;
    expect('backdrop' in toCompareSnapshot([bad]).elements[0]).toBe(false);
    const env = normalizeCompareSnapshot({
      schema: DESIGN_SNAPSHOT_SCHEMA,
      viewport: null,
      elements: [{ ...toCompareSnapshot([data]).elements[0], backdrop: { kind: 'x', y: 1 } }],
    });
    expect('backdrop' in env.elements[0]).toBe(false);
  });

  it('a live side is echoed exactly as it was compared (one normalisation)', () => {
    const page = layoutOne(TOKENS_A);
    const raw = clone(page);
    // A capturer that hands back an envelope a normaliser would change: the
    // fields are written untyped, as a foreign capturer would produce them.
    const first = raw.elements[0];
    Reflect.set(first, 'role', { a: 1 });
    Reflect.set(first, 'backdrop', {
      kind: 'color',
      color: 'rgb(1, 2, 3)',
      from: 'canvas',
      groupOpacity: 1,
      x: 1,
    });
    const res = answerDesignCompare(
      { reference: { live: {} }, target: { snapshot: page }, options: { returnSnapshots: true } },
      () => ({
        snapshot: raw,
        capture: {
          scope: 'registered',
          elementsAvailable: 0,
          elementsSampled: 0,
          elementsSkipped: 0,
          elementCapReached: false,
          rootFontSizePx: 16,
          notes: [],
        },
      })
    );
    const echoed = res.snapshots!.reference[0];
    expect('role' in echoed.elements[0]).toBe(false);
    expect(echoed.elements[0].backdrop).toEqual({
      kind: 'color',
      color: 'rgb(1, 2, 3)',
      from: 'canvas',
      groupOpacity: 1,
    });
    // A fixed point: normalising the echo changes nothing.
    expect(normalizeCompareSnapshot(echoed)).toEqual(echoed);
  });
});

describe('3. side caps are checked before any element is parsed', () => {
  // `normalizeCompareSide` takes `unknown`: an envelope of null elements needs no cast.
  const garbage = (n: number) => ({
    schema: DESIGN_SNAPSHOT_SCHEMA,
    viewport: null,
    elements: Array.from({ length: n }, () => null),
  });

  it('too many viewports is refused by count, not by the first bad element', () => {
    const err = thrown(() =>
      normalizeCompareSide(
        Array.from({ length: MAX_COMPARE_VIEWPORTS + 1 }, () => garbage(1)),
        'reference'
      )
    ) as Error;
    expect(err).toBeInstanceOf(DesignCompareInputError);
    expect(err.message).toMatch(/viewports per side/);
  });

  it('too many elements across envelopes is refused by count, not by the first bad element', () => {
    const half = Math.ceil(MAX_COMPARE_ELEMENTS / 2) + 1;
    const err = thrown(() =>
      normalizeCompareSide([garbage(half), garbage(half)], 'target')
    ) as Error;
    expect(err).toBeInstanceOf(DesignCompareInputError);
    expect(err.message).toMatch(/MAX_COMPARE_ELEMENTS/);
  });
});
