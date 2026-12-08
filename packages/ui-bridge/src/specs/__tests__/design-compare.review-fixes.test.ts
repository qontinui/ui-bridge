/**
 * Review findings on the compare / fingerprint pure core (Phase 1). Each test
 * failed before its fix. Plan:
 * 2026-11-13-ui-bridge-compares-a-page-to-a-reference-and-fingerprints-its-style.
 */

import { describe, expect, it } from 'vitest';
import { compareDesignSnapshots, type ComparedPair } from '../design-compare';
import {
  DESIGN_SNAPSHOT_SCHEMA,
  DesignCompareInputError,
  normalizeCompareSnapshot,
  toCompareSnapshot,
  type CompareElement,
  type DesignCompareSnapshot,
} from '../design-snapshot';
import {
  computeStyleFingerprint,
  fingerprintDistance,
  type StyleFingerprint,
} from '../style-fingerprint';
import { chromeStyles, clone, layoutOne, TOKENS_A, VIEWPORT } from './design-compare-fixtures';

function envelope(
  elements: CompareElement[],
  width = 1000,
  height = 600,
  viewport: DesignCompareSnapshot['viewport'] = { ...VIEWPORT, width, height }
): DesignCompareSnapshot {
  return {
    schema: DESIGN_SNAPSHOT_SCHEMA,
    viewport,
    page: viewport ? { scrollWidth: width, scrollHeight: height } : null,
    coordinateSpace: viewport ? 'document' : 'viewport-unknown-scroll',
    scope: 'registered',
    elementCapReached: false,
    rootFontSizePx: 16,
    elements,
  };
}

function el(
  elementId: string,
  type: string,
  rect: [number, number, number, number],
  styles: CompareElement['styles'] = chromeStyles(TOKENS_A),
  extra: Partial<CompareElement> = {}
): CompareElement {
  const [x, y, width, height] = rect;
  return { elementId, type, rect: { x, y, width, height }, styles, ...extra };
}

function component(fp: StyleFingerprint, id: string) {
  return fp.components.find((c) => c.id === id)!;
}

function onlyPair(r: ReturnType<typeof compareDesignSnapshots>): ComparedPair {
  expect(r.pairs).toHaveLength(1);
  return r.pairs[0];
}

describe('1. a log-ratio of zero is unknown, never Infinity or NaN under measured', () => {
  it('a 0px line height gives no line-height ratio', () => {
    const page = layoutOne(TOKENS_A);
    for (const e of page.elements) e.styles.lineHeight = '0px';
    const c = component(computeStyleFingerprint(page), 'lineHeightRatio');
    expect(c).toMatchObject({ status: 'unknown', reason: 'no-values', value: null });
  });

  it('fingerprintDistance guards every log-ratio component against a value <= 0 or non-finite', () => {
    const a = computeStyleFingerprint(layoutOne(TOKENS_A));
    const b = clone(a);
    const ids = ['lineHeightRatio', 'headingToBody', 'typeScaleRatio', 'shadowSoftness'];
    for (const id of ids) {
      const c = b.components.find((x) => x.id === id)!;
      expect(c.status, id).toBe('measured');
      c.value = 0;
    }
    const zero = fingerprintDistance(a, b);
    const back = fingerprintDistance(b, a);
    for (const id of ids) {
      expect(
        zero.components.find((c) => c.id === id),
        id
      ).toMatchObject({
        status: 'unknown',
        delta: null,
        reason: 'not-comparable-on-b',
      });
      expect(back.components.find((c) => c.id === id)!.reason, id).toBe('not-comparable-on-a');
    }
    const json = JSON.stringify([zero, back]);
    expect(json).not.toMatch(/Infinity|NaN|null,"deltaUnit":"log-ratio","status":"measured"/);
    for (const c of [...zero.components, ...back.components])
      if (c.delta !== null) expect(Number.isFinite(c.delta), c.id).toBe(true);
  });
});

describe('2. an unreadable border or absent shadow is not "none"', () => {
  /** React Native shaped: no border shorthand, no boxShadow. */
  function native(): DesignCompareSnapshot {
    const styles = (): CompareElement['styles'] => {
      const s = chromeStyles(TOKENS_A);
      s.border = '';
      delete s.boxShadow;
      return s;
    };
    return envelope([
      el('screen', 'view', [0, 0, 1000, 600], styles()),
      el('title', 'text', [20, 20, 300, 40], styles(), { label: 'Settings' }),
      el('row', 'text', [20, 100, 300, 40], styles(), { label: 'Row' }),
    ]);
  }

  it('the fingerprint answers unknown, not a measured 0', () => {
    const fp = computeStyleFingerprint(native());
    expect(component(fp, 'borderShare')).toMatchObject({ status: 'unknown', reason: 'no-values' });
    expect(component(fp, 'shadowShare')).toMatchObject({ status: 'unknown', reason: 'no-values' });
  });

  it('the share divides by readable elements only', () => {
    const page = native();
    page.elements[1].styles.border = '1px solid rgb(0, 0, 0)';
    page.elements[2].styles.border = '0px none rgb(0, 0, 0)';
    page.elements[1].styles.boxShadow = 'rgba(0, 0, 0, 0.2) 0px 2px 4px 0px';
    const fp = computeStyleFingerprint(page);
    expect(component(fp, 'borderShare').value).toBe(0.5);
    expect(component(fp, 'shadowShare').value).toBe(1);
  });

  it('compare reports a null borderShare and the unreadable count beside it', () => {
    const page = native();
    const surface = onlyPair(compareDesignSnapshots(page, clone(page))).dimensions.surface;
    // Nothing else on these pages carries surface values, so with no readable
    // border the dimension has nothing to compare.
    expect(surface).toMatchObject({ status: 'unknown', reason: 'no-values' });
    const withRadius = native();
    withRadius.elements[1].styles.borderRadius = '8px';
    const measured = onlyPair(compareDesignSnapshots(withRadius, clone(withRadius))).dimensions
      .surface;
    if (measured.status !== 'measured') throw new Error('surface');
    expect(measured.reference.borderShare).toBeNull();
    expect(measured.reference.borderUnreadable).toBe(3);
    expect(measured.differences.borderShareDelta).toBeNull();
  });
});

describe('3. geometric leaves exclude hidden elements', () => {
  it('a clipped leaf does not count toward density or whitespace', () => {
    const base = envelope([el('a', 'div', [0, 0, 400, 300]), el('b', 'div', [500, 0, 400, 300])]);
    const withHidden = clone(base);
    withHidden.elements.push(
      el('hidden', 'div', [0, 350, 1000, 200], chromeStyles(TOKENS_A), { hiddenReason: 'clipped' })
    );
    const a = computeStyleFingerprint(base);
    const b = computeStyleFingerprint(withHidden);
    expect(component(a, 'density').leafBy).toBe('geometry');
    expect(component(b, 'density').value).toBe(component(a, 'density').value);
    expect(component(b, 'whitespaceShare').value).toBe(component(a, 'whitespaceShare').value);
  });
});

describe('4. a zero page extent is not a measured page', () => {
  it('an envelope with page height 0 is refused', () => {
    const page = layoutOne(TOKENS_A);
    expect(() =>
      normalizeCompareSnapshot({ ...page, page: { scrollWidth: 1280, scrollHeight: 0 } })
    ).toThrow(DesignCompareInputError);
  });

  it('a capture whose document extent is 0 has no page', () => {
    const s = toCompareSnapshot([], {
      viewport: {
        width: 1280,
        height: 800,
        scrollX: 0,
        scrollY: 0,
        documentWidth: 1280,
        documentHeight: 0,
      },
    });
    expect(s.page).toBeNull();
    expect(s.coordinateSpace).toBe('viewport-unknown-scroll');
  });
});

describe('5. an unpaired envelope of unknown width is reported', () => {
  it('counts it per side under unpairedViewports.unknownWidth', () => {
    const known = layoutOne(TOKENS_A);
    const unknownWidth = { ...clone(known), viewport: null, page: null };
    const r = compareDesignSnapshots([known, unknownWidth], [clone(known)]);
    expect(r.pairs).toHaveLength(1);
    expect(r.unpairedViewports).toEqual({
      reference: [],
      target: [],
      unknownWidth: { reference: 1, target: 0 },
    });
  });
});

describe('6. geometry dx is band-relative', () => {
  function page(sectionX: number): DesignCompareSnapshot {
    return envelope([
      el('shell', 'div', [0, 0, 1000, 600]),
      el('header', 'header', [0, 0, 1000, 100]),
      el('home', 'button', [20, 20, 100, 40], undefined, { label: 'Home' }),
      el('section', 'section', [sectionX, 150, 600, 200]),
      el('cta', 'button', [sectionX + 20, 170, 100, 40], undefined, { label: 'Start' }),
    ]);
  }

  it('a band moved right as a whole shifts none of its elements', () => {
    const pair = onlyPair(compareDesignSnapshots(page(100), page(200)));
    const geometry = pair.dimensions.geometry;
    if (geometry.status !== 'measured') throw new Error(`geometry ${geometry.status}`);
    const cta = geometry.differences.pairs.find((p) => p.reference === 'cta')!;
    expect(cta).toBeDefined();
    expect(cta.dx).toBe(0);
    expect(geometry.differences.pairs.find((p) => p.reference === 'section')!.dx).toBe(0);
  });
});

describe('7. shadow order is a total order, so element order cannot change the output', () => {
  function page(order: 'ab' | 'ba'): DesignCompareSnapshot {
    const a = el('a', 'div', [0, 0, 200, 100], {
      ...chromeStyles(TOKENS_A),
      boxShadow: 'rgba(0, 0, 0, 0.2) 0px 2px 4px 0px',
    });
    const b = el('b', 'div', [300, 0, 200, 100], {
      ...chromeStyles(TOKENS_A),
      boxShadow: 'rgba(0, 0, 0, 0.2) 0px 2px 4px 6px',
    });
    return envelope(order === 'ab' ? [a, b] : [b, a]);
  }

  it('the same layers in another element order answer identically', () => {
    const target = envelope([
      el('t', 'div', [0, 0, 200, 100], {
        ...chromeStyles(TOKENS_A),
        boxShadow: 'rgba(0, 0, 0, 0.5) 0px 2px 4px 3px',
      }),
    ]);
    const ab = onlyPair(compareDesignSnapshots(page('ab'), target)).dimensions.surface;
    const ba = onlyPair(compareDesignSnapshots(page('ba'), target)).dimensions.surface;
    if (ab.status !== 'measured' || ba.status !== 'measured') throw new Error('surface');
    expect(ab.reference.shadows.map((s) => s.spread)).toEqual([0, 6]);
    expect(ba.reference.shadows).toEqual(ab.reference.shadows);
    expect(ba.differences).toEqual(ab.differences);
    // Nearest with equal blur: the tie goes to the lower full key both ways.
    const rev = onlyPair(compareDesignSnapshots(target, page('ba'))).dimensions.surface;
    const fwd = onlyPair(compareDesignSnapshots(target, page('ab'))).dimensions.surface;
    if (rev.status !== 'measured' || fwd.status !== 'measured') throw new Error('surface');
    expect(rev.differences.shadowNearest[0].nearestTarget.spread).toBe(0);
    expect(fwd.differences.shadowNearest).toEqual(rev.differences.shadowNearest);
  });
});
