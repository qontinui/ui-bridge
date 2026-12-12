/**
 * `/design/compare` pure core: per-dimension differences between two pages,
 * element matching in both modes, band segmentation, and the rule that no
 * output carries an aggregate. Plan:
 * 2026-11-13-ui-bridge-compares-a-page-to-a-reference-and-fingerprints-its-style
 * (§ Tests).
 */

import { describe, expect, it } from 'vitest';
import { segmentBands } from '../design-bands';
import {
  COMPARE_DIMENSIONS,
  compareDesignSnapshots,
  matchElements,
  type ComparedPair,
  type DesignComparison,
  type ElementMatching,
} from '../design-compare';
import {
  DESIGN_SNAPSHOT_SCHEMA,
  DesignCompareInputError,
  type CompareElement,
  type DesignCompareSnapshot,
} from '../design-snapshot';
import {
  FINGERPRINT_TEST_TOLERANCES,
  computeStyleFingerprint,
  fingerprintDistance,
} from '../style-fingerprint';
import {
  TOKENS_A,
  TOKENS_B,
  VIEWPORT,
  asBareDesignData,
  chromeStyles,
  clone,
  disjointLabels,
  layoutOne,
  layoutTwo,
} from './design-compare-fixtures';

function onlyPair(result: DesignComparison): ComparedPair {
  expect(result.pairs).toHaveLength(1);
  return result.pairs[0];
}

function matchingOf(pair: ComparedPair): ElementMatching {
  expect(pair.matching).not.toBeNull();
  return pair.matching as ElementMatching;
}

/** Every numeric leaf under `value`, with its dotted path. */
function numericLeaves(value: unknown, path = ''): Array<{ path: string; key: string; n: number }> {
  if (typeof value === 'number') return [{ path, key: path.split('.').pop() ?? '', n: value }];
  if (Array.isArray(value)) return value.flatMap((v) => numericLeaves(v, `${path}[]`));
  if (value && typeof value === 'object')
    return Object.entries(value).flatMap(([k, v]) => numericLeaves(v, path ? `${path}.${k}` : k));
  return [];
}

/** Every key anywhere in `value`. */
function allKeys(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((v) => allKeys(v, out));
  else if (value && typeof value === 'object')
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      allKeys(v, out);
    }
  return out;
}

describe('Identical page → zero differences', () => {
  const page = layoutOne(TOKENS_A);
  const result = compareDesignSnapshots(page, clone(page));
  const pair = onlyPair(result);

  it('measures every dimension', () => {
    expect(result.status).toBe('compared');
    for (const d of COMPARE_DIMENSIONS) expect(pair.dimensions[d].status, d).toBe('measured');
  });

  it('reports every difference as exactly 0 (ratios exactly 1), nothing added or removed', () => {
    let checked = 0;
    for (const d of COMPARE_DIMENSIONS) {
      const dim = pair.dimensions[d];
      if (dim.status !== 'measured') throw new Error(d);
      for (const leaf of numericLeaves(dim.differences)) {
        if (['reference', 'target', 'nearestTarget'].includes(leaf.key)) continue;
        if (/^(offsetY|blur|spread|alpha)$/.test(leaf.key)) continue; // shadow layer values
        checked++;
        if (/Ratio$/.test(leaf.key)) expect(leaf.n, `${d}.${leaf.path}`).toBe(1);
        else expect(leaf.n, `${d}.${leaf.path}`).toBe(0);
      }
      for (const [k, v] of Object.entries(dim.differences)) {
        if (/(Added|Removed)$/.test(k) || k === 'editScript') expect(v, `${d}.${k}`).toEqual([]);
      }
    }
    expect(checked).toBeGreaterThan(50);
    const spacing = pair.dimensions.spacing;
    if (spacing.status !== 'measured') throw new Error('spacing');
    expect(spacing.differences.baseUnitEqual).toBe(true);
    const palette = pair.dimensions.palette;
    if (palette.status !== 'measured') throw new Error('palette');
    expect(palette.differences.unassigned).toEqual({ reference: [], target: [] });
  });

  it('matches every labelled element by pass 1, the rest by pass 3, and leaves none unmatched', () => {
    const m = matchingOf(pair);
    const labelled = new Set(page.elements.filter((e) => e.label).map((e) => e.elementId));
    for (const p of m.pairs) {
      expect(p.reference).toBe(p.target);
      expect(p.pass, p.reference).toBe(labelled.has(p.reference) ? 'text' : 'structure');
    }
    expect(m.pairs).toHaveLength(page.elements.length);
    expect(m.unmatched).toEqual({ reference: [], target: [] });
    expect(m.matchedBy).toEqual({
      text: labelled.size,
      textLoose: 0,
      structure: page.elements.length - labelled.size,
    });
  });

  it('gives a fingerprint distance of 0 in every component', () => {
    const d = fingerprintDistance(
      computeStyleFingerprint(page),
      computeStyleFingerprint(clone(page))
    );
    for (const c of d.components) {
      expect(c.status, c.id).toBe('measured');
      if (c.deltaUnit === 'equality') expect(c.equal, c.id).toBe(true);
      else expect(c.delta, c.id).toBe(0);
    }
  });
});

describe('Same style, different layout', () => {
  const one = layoutOne(TOKENS_A);
  const two = layoutTwo(TOKENS_A);

  it('keeps every token component within FINGERPRINT_TEST_TOLERANCES; composition components are measured', () => {
    const d = fingerprintDistance(computeStyleFingerprint(one), computeStyleFingerprint(two));
    let tokenChecked = 0;
    for (const c of d.components) {
      expect(c.status, c.id).toBe('measured');
      if (c.group === 'composition') continue;
      const tol = FINGERPRINT_TEST_TOLERANCES[c.id];
      expect(tol, `${c.id} has a tolerance`).toBeDefined();
      tokenChecked++;
      if (tol?.measure === 'equal') expect(c.equal, c.id).toBe(true);
      else if (tol?.measure === 'log-ratio')
        expect(c.delta as number, c.id).toBeLessThanOrEqual(tol.max);
      else if (tol?.measure === 'absolute')
        expect(Math.abs((c.a as number) - (c.b as number)), c.id).toBeLessThanOrEqual(tol.max);
    }
    expect(tokenChecked).toBe(16);
  });

  it('reports a non-empty edit script, a band count change and unmatched elements', () => {
    const pair = onlyPair(compareDesignSnapshots(one, two));
    const layout = pair.dimensions.layout;
    if (layout.status !== 'measured') throw new Error('layout');
    expect(layout.differences.editScript.length).toBeGreaterThan(0);
    expect(layout.differences.bandCountDelta).not.toBe(0);
    const geometry = pair.dimensions.geometry;
    if (geometry.status !== 'measured') throw new Error('geometry');
    expect(geometry.reference.unmatched).toBeGreaterThan(0);
    expect(geometry.target.unmatched).toBeGreaterThan(0);
    // The call-to-action section exists only in layout one.
    expect(matchingOf(pair).unmatched.reference.map((u) => u.elementId)).toContain('cta');
  });
});

describe('Different style, same layout', () => {
  const a = layoutOne(TOKENS_A);
  const b = layoutOne(TOKENS_B);
  const pair = onlyPair(compareDesignSnapshots(a, b));

  it('keeps the layout: empty edit script, heightShare deltas 0', () => {
    const layout = pair.dimensions.layout;
    if (layout.status !== 'measured') throw new Error('layout');
    expect(layout.differences.editScript).toEqual([]);
    expect(layout.differences.alignedBands.length).toBe(layout.reference.bandCount);
    for (const band of layout.differences.alignedBands)
      expect(band.heightShareDelta).toBeCloseTo(0, 6);
  });

  it('matches every labelled element by pass 1 and leaves none unmatched', () => {
    const m = matchingOf(pair);
    const labelled = new Set(a.elements.filter((e) => e.label).map((e) => e.elementId));
    for (const p of m.pairs)
      if (labelled.has(p.reference)) expect(p.pass, p.reference).toBe('text');
    expect(m.matchedBy.text).toBe(labelled.size);
    expect(m.truncation.reference.distinct).toBe(0);
    expect(m.truncation.target.distinct).toBe(0);
  });

  it('puts the named token components over tolerance', () => {
    const d = fingerprintDistance(computeStyleFingerprint(a), computeStyleFingerprint(b));
    const byId = new Map(d.components.map((c) => [c.id, c]));
    for (const id of [
      'typeScaleRatio',
      'radiusFamily',
      'shadowSoftness',
      'headingToBody',
    ] as const) {
      const tol = FINGERPRINT_TEST_TOLERANCES[id];
      if (tol?.measure !== 'log-ratio') throw new Error(id);
      expect(byId.get(id)?.delta as number, id).toBeGreaterThan(tol.max);
    }
    const palette = byId.get('paletteSize');
    expect(Math.abs((palette?.a as number) - (palette?.b as number))).toBeGreaterThan(1);
  });

  it('reports ΔE2000 above 10 for every matched colour', () => {
    const palette = pair.dimensions.palette;
    if (palette.status !== 'measured') throw new Error('palette');
    expect(palette.differences.assignment.length).toBeGreaterThan(3);
    for (const a of palette.differences.assignment)
      expect(a.deltaE, `${a.role} ${a.reference}→${a.target}`).toBeGreaterThan(10);
  });
});

describe('Unknown is first-class', () => {
  it('two empty snapshots: every dimension unknown / no-elements, never zero', () => {
    const empty: DesignCompareSnapshot = { ...layoutOne(TOKENS_A), elements: [] };
    const pair = onlyPair(compareDesignSnapshots(empty, clone(empty)));
    for (const d of COMPARE_DIMENSIONS)
      expect(pair.dimensions[d], d).toEqual({ status: 'unknown', reason: 'no-elements' });
    const fp = computeStyleFingerprint(empty);
    for (const c of fp.components) {
      expect(c.status).toBe('unknown');
      expect(c.value).toBeNull();
    }
  });

  it('bare ElementDesignData[] without viewport: geometry and layout unknown, palette and typeScale measured', () => {
    const bare = asBareDesignData(layoutOne(TOKENS_A));
    const pair = onlyPair(compareDesignSnapshots(bare, asBareDesignData(layoutOne(TOKENS_B))));
    expect(pair.dimensions.layout).toEqual({ status: 'unknown', reason: 'viewport-unknown' });
    expect(pair.dimensions.geometry).toEqual({ status: 'unknown', reason: 'viewport-unknown' });
    expect(pair.dimensions.palette.status).toBe('measured');
    expect(pair.dimensions.typeScale.status).toBe('measured');
    expect(matchingOf(pair).skipped).toEqual({ structure: 'viewport-unknown' });
  });

  it('widths 1280 vs 1440: not-comparable / viewport-mismatch, every dimension unknown', () => {
    const wide = layoutOne(TOKENS_A);
    wide.viewport = { ...VIEWPORT, width: 1440 };
    const result = compareDesignSnapshots(layoutOne(TOKENS_A), wide);
    expect(result.status).toBe('not-comparable');
    expect(result.reason).toBe('viewport-mismatch');
    expect(result.viewport.reference[0]?.width).toBe(1280);
    expect(result.viewport.target[0]?.width).toBe(1440);
    const pair = onlyPair(result);
    for (const d of COMPARE_DIMENSIONS)
      expect(pair.dimensions[d], d).toEqual({ status: 'unknown', reason: 'viewport-mismatch' });
  });

  it('light vs dark: palette unknown / color-scheme-mismatch, the rest measured', () => {
    const dark = layoutOne(TOKENS_A);
    dark.viewport = { ...VIEWPORT, colorScheme: 'dark' };
    const pair = onlyPair(compareDesignSnapshots(layoutOne(TOKENS_A), dark));
    expect(pair.dimensions.palette).toEqual({ status: 'unknown', reason: 'color-scheme-mismatch' });
    expect(pair.dimensions.typeScale.status).toBe('measured');
    expect(pair.dimensions.layout.status).toBe('measured');
  });

  it('an unknown schema string is refused, never read best-effort', () => {
    const bad = { ...layoutOne(TOKENS_A), schema: 'ui-bridge/design-snapshot@2' };
    expect(() => compareDesignSnapshots(bad, layoutOne(TOKENS_A))).toThrow(DesignCompareInputError);
    try {
      compareDesignSnapshots(bad, layoutOne(TOKENS_A));
    } catch (err) {
      expect((err as DesignCompareInputError).code).toBe('INVALID_REQUEST');
    }
  });

  it('mismatched fingerprint versions are refused', () => {
    const a = computeStyleFingerprint(layoutOne(TOKENS_A));
    const b = {
      ...computeStyleFingerprint(layoutOne(TOKENS_A)),
      version: 'ui-bridge/style-fingerprint@0',
    };
    expect(() => fingerprintDistance(a, b as typeof a)).toThrow(DesignCompareInputError);
  });

  it('a dimension with no values is unknown / no-values, not an empty difference', () => {
    const plain = (id: string, y: number): CompareElement => ({
      elementId: id,
      type: 'div',
      rect: { x: 0, y, width: 100, height: 50 },
      styles: { display: 'block', backgroundColor: 'rgb(255, 0, 0)' },
    });
    const snap: DesignCompareSnapshot = {
      ...layoutOne(TOKENS_A),
      page: { scrollWidth: 1280, scrollHeight: 800 },
      elements: [plain('a', 0), plain('b', 100)],
    };
    const pair = onlyPair(compareDesignSnapshots(snap, clone(snap)));
    expect(pair.dimensions.typeScale).toEqual({ status: 'unknown', reason: 'no-values' });
    expect(pair.dimensions.spacing).toEqual({ status: 'unknown', reason: 'no-values' });
    expect(pair.dimensions.surface).toEqual({ status: 'unknown', reason: 'no-values' });
  });
});

describe('Matching', () => {
  /** A minimal page: unknown geometry keeps the costs at 0, so only roles, labels and order decide. */
  function page(elements: CompareElement[]): DesignCompareSnapshot {
    return {
      schema: DESIGN_SNAPSHOT_SCHEMA,
      viewport: null,
      page: null,
      coordinateSpace: 'viewport-unknown-scroll',
      scope: 'registered',
      elementCapReached: false,
      rootFontSizePx: 16,
      elements,
    };
  }
  const node = (
    id: string,
    type: string,
    label?: string,
    parentId?: string,
    y = 0
  ): CompareElement => ({
    elementId: id,
    type,
    ...(label ? { label } : {}),
    ...(parentId ? { parentId } : {}),
    rect: { x: 0, y, width: 100, height: 20 },
    styles: chromeStyles(TOKENS_A),
  });

  it('never pairs across roles', () => {
    const m = matchElements(
      page([node('r', 'button', 'Get started')]),
      page([node('t', 'link', 'Get started')])
    );
    expect(m.pairs).toEqual([]);
    expect(m.unmatched.reference.map((u) => u.elementId)).toEqual(['r']);
    expect(m.unmatched.target.map((u) => u.elementId)).toEqual(['t']);
  });

  it('equal text with a different structure matches in pass 2, not pass 1', () => {
    const ref = page([node('root', 'main'), node('p', 'p', 'Hello there', 'root')]);
    const tgt = page([
      node('root', 'main'),
      node('wrap', 'div', undefined, 'root'),
      node('p', 'p', 'Hello there', 'wrap'),
    ]);
    const m = matchElements(ref, tgt);
    const p = m.pairs.find((x) => x.reference === 'p');
    expect(p).toEqual({ reference: 'p', target: 'p', role: 'p', pass: 'textLoose' });
    expect(m.matchedBy.text).toBe(0);
    expect(m.matchedBy.textLoose).toBe(1);
  });

  it('a removed element appears in unmatched.reference', () => {
    const full = layoutOne(TOKENS_A);
    const less = clone(full);
    less.elements = less.elements.filter((e) => e.elementId !== 'nav-2');
    const m = matchElements(full, less);
    expect(m.unmatched.reference).toContainEqual({ elementId: 'nav-2', role: 'link', band: 0 });
    expect(m.pairs.some((p) => p.reference === 'nav-2')).toBe(false);
    // Its siblings still match; only its parent's structure signature changed with it.
    expect(m.pairs.filter((p) => p.reference.startsWith('nav-')).map((p) => p.target)).toEqual([
      'nav-0',
      'nav-1',
    ]);
    expect(m.unmatched.reference.map((u) => u.elementId).sort()).toEqual(['header', 'nav-2']);
    expect(m.unmatched.target.map((u) => u.elementId)).toEqual(['header']);
  });

  it('truncation reports the exact number dropped', () => {
    const ref = page(['a', 'b', 'c', 'd', 'e'].map((id) => node(id, 'button', `only ${id}`)));
    const m = matchElements(ref, page([]), { maxListed: 2 });
    expect(m.unmatched.reference.map((u) => u.elementId)).toEqual(['a', 'b']);
    expect(m.truncation.reference).toEqual({ distinct: 5, listed: 2, dropped: 3 });
    expect(m.truncation.target).toEqual({ distinct: 0, listed: 0, dropped: 0 });
  });

  it('breaks ties deterministically by document order, run after run', () => {
    const ref = page([node('r1', 'button', 'More'), node('r2', 'button', 'More')]);
    const tgt = page([node('t1', 'button', 'More'), node('t2', 'button', 'More')]);
    const first = matchElements(ref, tgt);
    expect(first.pairs.map((p) => [p.reference, p.target])).toEqual([
      ['r1', 't1'],
      ['r2', 't2'],
    ]);
    // Reversing the target's document order reverses which target each takes.
    const reversed = page([node('t2', 'button', 'More'), node('t1', 'button', 'More')]);
    expect(matchElements(ref, reversed).pairs.map((p) => [p.reference, p.target])).toEqual([
      ['r1', 't2'],
      ['r2', 't1'],
    ]);
    expect(matchElements(ref, tgt)).toEqual(first);
  });

  it('refuses a matching mode that is not one of the two', () => {
    expect(() =>
      matchElements(layoutOne(TOKENS_A), layoutOne(TOKENS_A), {
        // type-boundary: the subject is a matching mode the declared union forbids.
        matching: 'text-only' as never,
      })
    ).toThrow(DesignCompareInputError);
  });
});

describe('Structure-only matching: disjoint text, known answer', () => {
  const R = layoutOne(TOKENS_A);
  const T = disjointLabels(R);

  it('fixture T shares no label with R, and keeps every label length', () => {
    const rLabels = new Set(R.elements.map((e) => e.label).filter(Boolean));
    T.elements.forEach((e, i) => {
      if (!e.label) return;
      expect(rLabels.has(e.label)).toBe(false);
      expect(e.label.length).toBe(R.elements[i].label?.length);
    });
  });

  const structureOnly = { matching: 'structure-only' as const };
  const rt = compareDesignSnapshots(R, T, structureOnly);
  const rr = compareDesignSnapshots(R, clone(R), structureOnly);

  it('(a) pairs every element with its counterpart by pass 3, none unmatched; dimensions read as for (R, R)', () => {
    const pair = onlyPair(rt);
    const m = matchingOf(pair);
    expect(m.mode).toBe('structure-only');
    expect(m.matchedBy).toEqual({ structure: R.elements.length });
    expect('text' in m.matchedBy).toBe(false);
    expect('textLoose' in m.matchedBy).toBe(false);
    for (const p of m.pairs) {
      expect(p.target).toBe(p.reference);
      expect(p.pass).toBe('structure');
    }
    expect(m.unmatched).toEqual({ reference: [], target: [] });
    expect(pair.dimensions).toEqual(onlyPair(rr).dimensions);
  });

  it('(b) the (R, T) result equals the (R, R) result: labels do not move it', () => {
    expect(rt).toEqual(rr);
  });

  it('(c) a shared label in another band is a false text pair by default, and changes nothing structure-only', () => {
    const Tp = clone(T);
    const footerNote = Tp.elements.find((e) => e.elementId === 'footer-note') as CompareElement;
    const heroLead = R.elements.find((e) => e.elementId === 'hero-lead') as CompareElement;
    footerNote.label = heroLead.label;
    const byDefault = matchingOf(onlyPair(compareDesignSnapshots(R, Tp)));
    const falsePair = byDefault.pairs.find((p) => p.reference === 'hero-lead');
    expect(falsePair?.target).toBe('footer-note');
    expect(['text', 'textLoose']).toContain(falsePair?.pass);
    const so = matchingOf(onlyPair(compareDesignSnapshots(R, Tp, structureOnly)));
    expect(so.pairs).toEqual(matchingOf(onlyPair(rt)).pairs);
  });

  it('(d) the default mode on (R, T) matches nothing by text and recovers every pair through pass 3', () => {
    const m = matchingOf(onlyPair(compareDesignSnapshots(R, T)));
    expect(m.mode).toBe('text-and-structure');
    expect(m.matchedBy).toEqual({ text: 0, textLoose: 0, structure: R.elements.length });
    for (const p of m.pairs) expect(p.target).toBe(p.reference);
  });
});

describe('Bands', () => {
  const t = TOKENS_A;
  const section = (id: string, y: number, bg: string, parentId = 'shell'): CompareElement[] => [
    {
      elementId: id,
      type: 'section',
      parentId,
      rect: { x: 0, y, width: 1280, height: 200 },
      styles: chromeStyles(t, { backgroundColor: bg }),
    },
    {
      elementId: `${id}-p`,
      type: 'p',
      label: `Text of ${id}`,
      parentId: id,
      rect: { x: 40, y: y + 40, width: 400, height: 24 },
      styles: chromeStyles(t),
    },
  ];
  const snapshot = (elements: CompareElement[], height = 400): DesignCompareSnapshot => ({
    schema: DESIGN_SNAPSHOT_SCHEMA,
    viewport: { ...VIEWPORT },
    page: { scrollWidth: 1280, scrollHeight: height },
    coordinateSpace: 'document',
    scope: 'registered',
    elementCapReached: false,
    rootFontSizePx: 16,
    elements: [
      {
        elementId: 'shell',
        type: 'div',
        rect: { x: 0, y: 0, width: 1280, height },
        styles: chromeStyles(t, { backgroundColor: t.page }),
      },
      ...elements,
    ],
  });

  it('unwraps the app-shell wrapper', () => {
    const b = segmentBands(layoutOne(TOKENS_A));
    if (b.status !== 'measured') throw new Error(b.reason);
    expect(b.unwrapped).toEqual(['shell']);
    expect(b.bands.map((band) => band.memberIds)).toEqual([
      ['header'],
      ['hero'],
      ['features'],
      ['cta'],
      ['footer'],
    ]);
    expect(b.bands[2].columns).toBe(3);
  });

  it('splits touching sections on an effective-background change, not on a transparent child', () => {
    const changed = segmentBands(
      snapshot([
        ...section('one', 0, 'rgba(0, 0, 0, 0)'),
        ...section('two', 200, 'rgb(17, 24, 39)'),
      ])
    );
    if (changed.status !== 'measured') throw new Error(changed.reason);
    expect(changed.bands).toHaveLength(2);
    expect(changed.bands.map((b) => b.background)).toEqual(['#ffffff', '#111827']);
    expect(changed.bands[0].backgroundSource).toBe('containment-fallback');

    const transparent = segmentBands(
      snapshot([
        ...section('one', 0, 'rgba(0, 0, 0, 0)'),
        ...section('two', 200, 'rgba(0, 0, 0, 0)'),
      ])
    );
    if (transparent.status !== 'measured') throw new Error(transparent.reason);
    expect(transparent.bands).toHaveLength(1);
    expect(transparent.bands[0].memberIds).toEqual(['one', 'two']);
  });

  it('reads the collected backdrop where the capture carried one', () => {
    const els = [
      ...section('one', 0, 'rgba(0, 0, 0, 0)'),
      ...section('two', 200, 'rgba(0, 0, 0, 0)'),
    ];
    els[2].backdrop = { kind: 'color', color: 'rgb(0, 0, 0)', from: 'ancestor', groupOpacity: 1 };
    els[0].backdrop = {
      kind: 'color',
      color: 'rgb(255, 255, 255)',
      from: 'canvas',
      groupOpacity: 1,
    };
    const b = segmentBands(snapshot(els));
    if (b.status !== 'measured') throw new Error(b.reason);
    expect(b.bands).toHaveLength(2);
    expect(b.bands.map((x) => [x.background, x.backgroundSource])).toEqual([
      ['#ffffff', 'backdrop'],
      ['#000000', 'backdrop'],
    ]);
  });

  it('viewport-relative rects scrolled out of the first screen, with no scroll record, are coordinates-not-document-relative', () => {
    const scrolled = layoutOne(TOKENS_A);
    scrolled.coordinateSpace = 'viewport-unknown-scroll';
    scrolled.page = null;
    for (const el of scrolled.elements) el.rect = { ...el.rect, y: el.rect.y - 300 };
    expect(segmentBands(scrolled)).toEqual({
      status: 'unknown',
      reason: 'coordinates-not-document-relative',
    });
    const pair = onlyPair(compareDesignSnapshots(scrolled, clone(scrolled)));
    expect(pair.dimensions.layout).toEqual({
      status: 'unknown',
      reason: 'coordinates-not-document-relative',
    });
  });
});

describe('No aggregate', () => {
  const FORBIDDEN = /score|total|overall|grade|similarity|sum|weighted|aggregate/i;
  const one = layoutOne(TOKENS_A);
  const two = layoutTwo(TOKENS_B);
  const comparison = compareDesignSnapshots(one, two);
  const fpA = computeStyleFingerprint(one);
  const fpB = computeStyleFingerprint(two);
  const distance = fingerprintDistance(fpA, fpB);

  it('(a) no key in either response type names a score, total, grade, similarity or aggregate', () => {
    for (const value of [comparison, fpA, distance]) {
      const keys = allKeys(value);
      expect(keys.length).toBeGreaterThan(20);
      expect(keys.filter((k) => FORBIDDEN.test(k))).toEqual([]);
    }
  });

  /** The declared numeric paths of a comparison: the one allow-list (b) and its meta-test use. */
  const COMPARE_ALLOWED: readonly RegExp[] = [
    /^viewport\.(reference|target)\[\]\.(width|height|devicePixelRatio)$/,
    /^pairs\[\]\.width$/,
    /^pairs\[\]\.matching\.(matchedBy|truncation)\./,
    /^pairs\[\]\.matching\.unmatched\.(reference|target)\[\]\.band$/,
    new RegExp(`^pairs\\[\\]\\.dimensions\\.(${COMPARE_DIMENSIONS.join('|')})\\.`),
    /^unpairedViewports\./,
    /^excluded\.(reference|target)\./,
  ];
  /** The numeric leaves of `value` that no declared path admits. */
  const undeclared = (value: unknown): string[] =>
    numericLeaves(value)
      .map((l) => l.path)
      .filter((path) => !COMPARE_ALLOWED.some((re) => re.test(path)));

  it('(b) every numeric leaf sits under a declared dimension or component path', () => {
    const leaves = numericLeaves(comparison);
    expect(leaves.length).toBeGreaterThan(100);
    expect(undeclared(comparison)).toEqual([]);
    const fingerprintAllowed = [/^components\[\]\.value$/, /^capture\./];
    for (const l of numericLeaves(fpA))
      expect(
        fingerprintAllowed.some((re) => re.test(l.path)),
        l.path
      ).toBe(true);
    for (const l of numericLeaves(distance))
      expect(/^components\[\]\.(a|b|delta)$/.test(l.path), l.path).toBe(true);
  });

  it('(b) fails on a planted top-level number (the same allow-list catches it)', () => {
    const planted = { ...comparison, overall: 0.8 } as unknown;
    expect(undeclared(planted)).toEqual(['overall']);
    // And a number planted inside a declared object but off every declared path.
    const nested = clone(comparison);
    // An undeclared field, written untyped as a drifted producer would emit it.
    Reflect.set(nested.pairs[0], 'similarity', 0.9);
    expect(undeclared(nested)).toEqual(['pairs[].similarity']);
  });

  it('(c) distance is an array of per-component entries, one per fingerprint component', () => {
    expect(Array.isArray(distance.components)).toBe(true);
    expect(Object.keys(distance).sort()).toEqual(['components', 'version']);
    expect(distance.components.map((c) => c.id)).toEqual(fpA.components.map((c) => c.id));
    for (const c of distance.components) expect(typeof c.id).toBe('string');
  });
});
