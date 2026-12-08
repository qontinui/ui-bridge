/**
 * Style fingerprint: the area components reuse the quality geometry
 * (`renderedLeaves`, `clip`, `unionArea`) and agree with
 * `measureViewportCoverage` where the two measure the same thing; the leaf
 * set follows `parentId` when the snapshot carries it; area components are
 * unknown without a page. Plan:
 * 2026-11-13-ui-bridge-compares-a-page-to-a-reference-and-fingerprints-its-style
 * (§ Tests "Reuse does not move scores", "Unknown is first-class").
 */

import { describe, expect, it } from 'vitest';
import type { ElementDesignData, ExtendedComputedStyles } from '../../core/types';
import {
  DESIGN_SNAPSHOT_SCHEMA,
  type CompareElement,
  type DesignCompareSnapshot,
} from '../design-snapshot';
import { measureViewportCoverage } from '../quality/coverage';
import {
  FINGERPRINT_COMPONENTS,
  STYLE_FINGERPRINT_VERSION,
  computeStyleFingerprint,
  type FingerprintComponent,
  type StyleFingerprint,
} from '../style-fingerprint';
import { TOKENS_A, chromeStyles, layoutOne } from './design-compare-fixtures';

function component(fp: StyleFingerprint, id: FingerprintComponent['id']): FingerprintComponent {
  const c = fp.components.find((x) => x.id === id);
  if (!c) throw new Error(`no component ${id}`);
  return c;
}

const box = (
  id: string,
  rect: { x: number; y: number; width: number; height: number },
  parentId?: string
): CompareElement => ({
  elementId: id,
  type: 'div',
  ...(parentId ? { parentId } : {}),
  rect,
  styles: chromeStyles(TOKENS_A, { backgroundColor: 'rgb(37, 99, 235)' }),
});

function documentSnapshot(
  elements: CompareElement[],
  page: { width: number; height: number },
  viewportHeight = page.height
): DesignCompareSnapshot {
  return {
    schema: DESIGN_SNAPSHOT_SCHEMA,
    viewport: {
      width: page.width,
      height: viewportHeight,
      devicePixelRatio: 1,
      colorScheme: 'light',
    },
    page: { scrollWidth: page.width, scrollHeight: page.height },
    coordinateSpace: 'document',
    scope: 'registered',
    elementCapReached: false,
    rootFontSizePx: 16,
    elements,
  };
}

function asDesign(elements: CompareElement[]): ElementDesignData[] {
  return elements.map((el) => ({
    elementId: el.elementId,
    type: el.type,
    rect: el.rect,
    styles: el.styles as ExtendedComputedStyles,
  }));
}

describe('Reuse does not move scores', () => {
  it('page rect = viewport, nothing occluded: whitespaceShare = 1 − measureViewportCoverage().coverage', () => {
    const elements = [
      box('container', { x: 0, y: 0, width: 600, height: 400 }),
      box('a', { x: 20, y: 20, width: 200, height: 100 }),
      box('b', { x: 100, y: 60, width: 200, height: 100 }),
      box('c', { x: 700, y: 500, width: 300, height: 200 }),
    ];
    const fp = computeStyleFingerprint(documentSnapshot(elements, { width: 1280, height: 800 }));
    const coverage = measureViewportCoverage(asDesign(elements), { width: 1280, height: 800 });
    const ws = component(fp, 'whitespaceShare');
    expect(ws.status).toBe('measured');
    expect(ws.leafBy).toBe(coverage.leafBy);
    expect(ws.value).toBeCloseTo(1 - coverage.coverage, 4);
    // Not trivially 0 or 1: the union is a real fraction of the page.
    expect(ws.value as number).toBeGreaterThan(0.5);
    expect(ws.value as number).toBeLessThan(0.95);
  });

  it('a page taller than the viewport: whitespaceShare is 1 − unionArea/pageArea by hand, not viewport coverage', () => {
    // Container (not a leaf) holding two overlapping leaves, plus one leaf below the fold.
    const elements = [
      box('container', { x: 0, y: 0, width: 1000, height: 1000 }),
      box('a', { x: 0, y: 0, width: 500, height: 500 }),
      box('b', { x: 250, y: 250, width: 500, height: 500 }),
      box('c', { x: 0, y: 1500, width: 1000, height: 100 }),
    ];
    const fp = computeStyleFingerprint(
      documentSnapshot(elements, { width: 1000, height: 2000 }, 800)
    );
    // a ∪ b = 2 × 250 000 − 250 × 250 = 437 500; plus c = 100 000; page = 2 000 000.
    const byHand = 1 - (437_500 + 100_000) / 2_000_000;
    expect(byHand).toBe(0.73125);
    expect(component(fp, 'whitespaceShare').value).toBe(0.7313);
    const viewportOnly = measureViewportCoverage(asDesign(elements), { width: 1000, height: 800 });
    expect(1 - viewportOnly.coverage).not.toBeCloseTo(byHand, 2);
    // Density: three leaves on 2 000 000 px² = 0.15 per 100 000 px².
    expect(component(fp, 'density').value).toBe(0.15);
  });

  it('the parentId leaf set and the geometric one are each reported through leafBy, and differ when they disagree', () => {
    // A portal: the DOM hangs `item` off `popover`, but `item` sits inside `menu`'s box.
    const portal = [
      box('root', { x: 0, y: 0, width: 1000, height: 1000 }),
      box('menu', { x: 0, y: 0, width: 200, height: 100 }, 'root'),
      box('popover', { x: 400, y: 0, width: 200, height: 100 }, 'root'),
      box('item', { x: 0, y: 0, width: 200, height: 50 }, 'popover'),
    ];
    const page = { width: 1000, height: 1000 };
    const dom = computeStyleFingerprint(documentSnapshot(portal, page));
    const geo = computeStyleFingerprint(
      documentSnapshot(
        portal.map(({ parentId: _parentId, ...rest }) => rest),
        page
      )
    );
    expect(dom.capture.structureSource).toBe('dom');
    expect(geo.capture.structureSource).toBe('geometric');
    // parentId: root and popover are containers; leaves menu ∪ item = 20 000 px².
    expect(component(dom, 'whitespaceShare')).toMatchObject({ leafBy: 'parentId', value: 0.98 });
    expect(component(dom, 'density')).toMatchObject({ leafBy: 'parentId', value: 0.2 });
    // Geometry: root and menu are containers; leaves item + popover = 30 000 px².
    expect(component(geo, 'whitespaceShare')).toMatchObject({ leafBy: 'geometry', value: 0.97 });
    expect(component(geo, 'density')).toMatchObject({ leafBy: 'geometry', value: 0.2 });
  });
});

describe('Fingerprint unknowns', () => {
  it('area components are unknown / page-area-unknown without a page; token components still measure', () => {
    const noPage = layoutOne(TOKENS_A);
    noPage.page = null;
    noPage.coordinateSpace = 'viewport-unknown-scroll';
    const fp = computeStyleFingerprint(noPage);
    for (const id of ['whitespaceShare', 'density', 'accentShare', 'imageShare'] as const) {
      const c = component(fp, id);
      expect(c.group, id).toBe('composition');
      expect(c.status, id).toBe('unknown');
      expect(c.reason, id).toBe('page-area-unknown');
      expect(c.value, id).toBeNull();
    }
    for (const c of fp.components.filter((x) => x.group === 'token'))
      expect(c.status, c.id).toBe('measured');
  });

  it('a single font size is unknown / single-value for typeScaleRatio, never a perfect score', () => {
    const one = documentSnapshot(
      [
        {
          elementId: 'p',
          type: 'p',
          label: 'Only text',
          rect: { x: 0, y: 0, width: 100, height: 20 },
          styles: chromeStyles(TOKENS_A),
        },
      ],
      { width: 1000, height: 1000 }
    );
    const fp = computeStyleFingerprint(one);
    expect(component(fp, 'typeScaleRatio')).toMatchObject({
      status: 'unknown',
      reason: 'single-value',
      value: null,
    });
    expect(component(fp, 'typeStepCount')).toMatchObject({ status: 'measured', value: 1 });
  });

  it('carries every component, in order, under the fingerprint version', () => {
    const fp = computeStyleFingerprint(layoutOne(TOKENS_A));
    expect(fp.version).toBe(STYLE_FINGERPRINT_VERSION);
    expect(fp.components.map((c) => c.id)).toEqual([...FINGERPRINT_COMPONENTS]);
    const groups = Object.fromEntries(fp.components.map((c) => [c.id, c.group]));
    expect(groups.whitespaceShare).toBe('composition');
    expect(groups.typeScaleRatio).toBe('token');
  });
});
