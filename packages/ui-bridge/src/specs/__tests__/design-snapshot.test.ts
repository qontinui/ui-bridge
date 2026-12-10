/**
 * The comparable snapshot envelope: projection, normalisation, refusal of
 * unknown shapes, and the payload measurement `MAX_COMPARE_ELEMENTS` is
 * derived from (plan
 * 2026-11-13-ui-bridge-compares-a-page-to-a-reference-and-fingerprints-its-style,
 * D2 and D9).
 */

import { describe, expect, it } from 'vitest';
import type { ElementDesignData } from '../../core/types';
import { makeExtendedComputedStyles } from '../__fixtures__/extended-computed-styles';
import { compareDesignSnapshots } from '../design-compare';
import {
  COMPARE_BODY_BUDGET_BYTES,
  COMPARE_ELEMENT_BYTES_MEASURED,
  COMPARE_ENVELOPE_OVERHEAD_BYTES,
  COMPARE_LABEL_MAX,
  COMPARE_READ_SET,
  DESIGN_SNAPSHOT_SCHEMA,
  DesignCompareInputError,
  MAX_COMPARE_ELEMENTS,
  designCompareFailureCode,
  normalizeCompareSnapshot,
  toCompareSnapshot,
  type CompareElement,
  type DesignCompareSnapshot,
} from '../design-snapshot';
import { MAX_BODY_BYTES } from '../../server/request-body';
import {
  TOKENS_A,
  TOKENS_B,
  asBareDesignData,
  layoutOne,
  layoutTwo,
} from './design-compare-fixtures';

const bytes = (v: unknown): number => new TextEncoder().encode(JSON.stringify(v)).length;

/**
 * The heaviest element a live capture produces in practice: Chrome's full
 * system font stack, a four-layer Tailwind shadow, a 3-track grid, every
 * spacing side set, an 80-character label, a document-scope id, and a
 * backdrop carrying its full opacity map (228 bytes at most, per
 * `ElementBackdrop`).
 */
function heaviestElement(i: number): CompareElement {
  return {
    elementId: `document:${100000 + i}`,
    type: 'figcaption',
    role: 'navigation',
    label: 'L'.repeat(COMPARE_LABEL_MAX),
    parentId: `document:${200000 + i}`,
    rect: { x: 1234.5625, y: 98765.4375, width: 389.3333435058594, height: 47.99999237060547 },
    backdrop: {
      kind: 'color',
      color: 'rgb(255, 255, 255)',
      from: 'ancestor',
      groupOpacity: 0.123456,
      map: {
        m: [0.123456, 0, 0, 0, 0, 0.123456, 0, 0, 0, 0, 0.123456, 0, 0, 0, 0, 0.123456],
        c: [223.518721, 223.518721, 223.518721, 0.876544],
      },
    },
    styles: {
      display: 'inline-flex',
      position: 'relative',
      visibility: 'visible',
      opacity: '0.95',
      width: '389.333px',
      height: '47.9999px',
      marginTop: '12.5px',
      marginRight: '12.5px',
      marginBottom: '12.5px',
      marginLeft: '12.5px',
      paddingTop: '10.6667px',
      paddingRight: '21.3333px',
      paddingBottom: '10.6667px',
      paddingLeft: '21.3333px',
      gap: '10.6667px 21.3333px',
      flexDirection: 'column-reverse',
      gridTemplateColumns: '389.333px 389.333px 389.333px',
      fontFamily:
        '"Inter var", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji"',
      fontSize: '14.6667px',
      fontWeight: '600',
      lineHeight: '21.3333px',
      letterSpacing: '-0.366667px',
      textTransform: 'uppercase',
      color: 'rgba(17, 24, 39, 0.87)',
      backgroundColor: 'rgba(243, 244, 246, 0.95)',
      backgroundImage: 'linear-gradient(rgba(255, 255, 255, 0.1), rgba(0, 0, 0, 0.1))',
      border: '1px solid rgba(229, 231, 235, 0.5)',
      borderRadius: '10.6667px 10.6667px 0px 0px',
      boxShadow:
        'rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0.1) 0px 10px 15px -3px, rgba(0, 0, 0, 0.1) 0px 4px 6px -4px',
      outline: 'rgba(59, 130, 246, 0.5) solid 2px',
    },
  };
}

function envelopeOf(elements: CompareElement[]): DesignCompareSnapshot {
  return {
    schema: DESIGN_SNAPSHOT_SCHEMA,
    viewport: { width: 1280, height: 800, devicePixelRatio: 2, colorScheme: 'light' },
    page: { scrollWidth: 1280, scrollHeight: 120000 },
    coordinateSpace: 'document',
    scope: 'document',
    elementCapReached: true,
    rootFontSizePx: 16,
    elements,
  };
}

describe('D9 payload measurement', () => {
  it('measures the heaviest fixture element and derives MAX_COMPARE_ELEMENTS from it', () => {
    // Bytes per element, measured as the element sits inside an envelope (with its comma).
    const ten = bytes(envelopeOf(Array.from({ length: 10 }, (_, i) => heaviestElement(i))));
    const eleven = bytes(envelopeOf(Array.from({ length: 11 }, (_, i) => heaviestElement(i))));
    const perElement = eleven - ten;
    expect(perElement).toBe(COMPARE_ELEMENT_BYTES_MEASURED);
    const derived = Math.floor(
      (COMPARE_BODY_BUDGET_BYTES - COMPARE_ENVELOPE_OVERHEAD_BYTES) / (2 * perElement)
    );
    expect(MAX_COMPARE_ELEMENTS).toBe(derived);
  });

  it('two capped sides of the heaviest element fit under 4 MiB, well inside MAX_BODY_BYTES', () => {
    const side = envelopeOf(
      Array.from({ length: MAX_COMPARE_ELEMENTS }, (_, i) => heaviestElement(i))
    );
    const body = {
      reference: { snapshot: side },
      target: { snapshot: side },
      options: { matching: 'structure-only', maxListed: 50, returnSnapshots: true },
    };
    const size = bytes(body);
    expect(size).toBeLessThanOrEqual(COMPARE_BODY_BUDGET_BYTES);
    expect(size).toBeLessThan(MAX_BODY_BYTES);
  });

  it('the fixture pages are lighter per element than the heaviest element', () => {
    for (const page of [layoutOne(TOKENS_A), layoutTwo(TOKENS_B)]) {
      const empty = bytes({ ...page, elements: [] });
      const perElement = (bytes(page) - empty) / page.elements.length;
      expect(perElement).toBeGreaterThan(300);
      expect(perElement).toBeLessThan(COMPARE_ELEMENT_BYTES_MEASURED);
    }
  });
});

describe('normalizeCompareSnapshot', () => {
  it('passes an envelope through unchanged', () => {
    const page = layoutOne(TOKENS_A);
    expect(normalizeCompareSnapshot(page)).toEqual(page);
  });

  it('refuses an unknown schema string, naming the expected one', () => {
    expect(() => normalizeCompareSnapshot({ ...layoutOne(TOKENS_A), schema: 'other@1' })).toThrow(
      /ui-bridge\/design-snapshot@1/
    );
    try {
      normalizeCompareSnapshot({ schema: 42, elements: [] });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(DesignCompareInputError);
      expect(designCompareFailureCode(err, 'COMPARE_FAILED')).toBe('INVALID_REQUEST');
    }
    expect(designCompareFailureCode(new Error('x'), 'COMPARE_FAILED')).toBe('COMPARE_FAILED');
  });

  it('refuses over-cap input naming the cap, never truncating', () => {
    const over = envelopeOf(
      Array.from({ length: MAX_COMPARE_ELEMENTS + 1 }, (_, i) => heaviestElement(i))
    );
    expect(() => normalizeCompareSnapshot(over)).toThrow(
      `MAX_COMPARE_ELEMENTS = ${MAX_COMPARE_ELEMENTS}`
    );
    const half = Math.ceil((MAX_COMPARE_ELEMENTS + 1) / 2);
    const a = envelopeOf(Array.from({ length: half }, (_, i) => heaviestElement(i)));
    const b = { ...a, viewport: { ...(a.viewport as NonNullable<typeof a.viewport>), width: 390 } };
    // Each envelope is under the cap; the side's total is over it.
    expect(() => compareDesignSnapshots([a, b], layoutOne(TOKENS_A))).toThrow(
      DesignCompareInputError
    );
  });

  it('refuses more than four viewports per side', () => {
    const page = layoutOne(TOKENS_A);
    const five = [320, 390, 768, 1024, 1280].map((w) => ({
      ...page,
      viewport: { ...(page.viewport as NonNullable<typeof page.viewport>), width: w },
    }));
    expect(() => compareDesignSnapshots(five, page)).toThrow(/at most 4/);
  });

  it('reads a bare ElementDesignData[] as having no viewport', () => {
    const s = normalizeCompareSnapshot(asBareDesignData(layoutOne(TOKENS_A)));
    expect(s.viewport).toBeNull();
    expect(s.page).toBeNull();
    expect(s.coordinateSpace).toBe('viewport-unknown-scroll');
  });

  it('reads { elements, viewport } with scroll and extent into document coordinates', () => {
    const elements = asBareDesignData(layoutOne(TOKENS_A)).slice(0, 2);
    const s = normalizeCompareSnapshot({
      elements,
      viewport: {
        width: 1280,
        height: 800,
        scrollX: 0,
        scrollY: 500,
        documentWidth: 1280,
        documentHeight: 3000,
      },
    });
    expect(s.coordinateSpace).toBe('document');
    expect(s.page).toEqual({ scrollWidth: 1280, scrollHeight: 3000 });
    expect(s.elements[1].rect.y).toBe(elements[1].rect.y + 500);
    const noScroll = normalizeCompareSnapshot({ elements, viewport: { width: 1280, height: 800 } });
    expect(noScroll.coordinateSpace).toBe('viewport-unknown-scroll');
    expect(noScroll.page).toBeNull();
  });
});

describe('toCompareSnapshot', () => {
  const full = (id: string, extra: Partial<ElementDesignData> = {}): ElementDesignData => ({
    elementId: id,
    type: 'p',
    rect: { x: 0, y: 10, width: 100, height: 20 },
    styles: makeExtendedComputedStyles({ color: 'rgb(0, 0, 0)', cursor: 'pointer' }),
    ...extra,
  });

  it('keeps only the read set', () => {
    const s = toCompareSnapshot([full('a')]);
    // Complete: every read-set property the input carries is kept, empty
    // strings included.
    const input = full('a').styles;
    expect(Object.keys(s.elements[0].styles).sort()).toEqual(
      COMPARE_READ_SET.filter((k) => k in input).sort()
    );
    // Kept, by a hand-written list independent of COMPARE_READ_SET's contents.
    expect(s.elements[0].styles).toMatchObject({
      display: 'block',
      color: 'rgb(0, 0, 0)',
      fontSize: '16px',
      paddingTop: '0px',
    });
    for (const k of Object.keys(s.elements[0].styles)) expect(COMPARE_READ_SET).toContain(k);
    // Properties outside the read set are dropped, whatever the input carried.
    for (const k of ['transform', 'cursor', 'zIndex', 'transition'])
      expect(s.elements[0].styles).not.toHaveProperty(k);
  });

  it('takes role, parentId, visibility and backdrop from the collected structure', () => {
    const structure = {
      tagName: 'p',
      visible: false,
      hiddenReason: 'clipped' as const,
      role: 'paragraph',
      parentId: 'root',
      backdrop: { kind: 'unmeasured' as const, reason: 'image' as const },
      scrollWidth: 0,
      clientWidth: 0,
      scrollHeight: 0,
      clientHeight: 0,
    };
    const [el] = toCompareSnapshot([full('a', { structure })]).elements;
    expect(el).toMatchObject({
      role: 'paragraph',
      parentId: 'root',
      hiddenReason: 'clipped',
      backdrop: { kind: 'unmeasured', reason: 'image' },
    });
  });

  it("prefers the registry label, else a leaf's scrubbed text, cut to 80 characters", () => {
    const base = {
      tagName: 'p',
      visible: true,
      scrollWidth: 0,
      clientWidth: 0,
      scrollHeight: 0,
      clientHeight: 0,
    };
    const s = toCompareSnapshot([
      full('registered', { label: 'Registry label', structure: { ...base, text: 'Visible text' } }),
      full('leaf', { structure: { ...base, text: 'x'.repeat(120), parentId: 'container' } }),
      full('container', { structure: { ...base, text: 'Container text' } }),
    ]);
    expect(s.elements[0].label).toBe('Registry label');
    expect(s.elements[1].label).toBe('x'.repeat(80));
    expect(s.elements[2].label).toBeUndefined();
  });
});
