/**
 * The balance and consistency metrics read what renders, compare like with
 * like, and score "nothing measured" as null with `rawData.unmeasured` —
 * never as a 100 they did not earn.
 */

import { describe, expect, it } from 'vitest';
import {
  aboveFoldRatio,
  alignmentConsistency,
  buttonConsistency,
  cardConsistency,
  colorHarmony,
  containerEfficiency,
  headingHierarchy,
  horizontalBalance,
  inputConsistency,
  interGroupSpacingRatio,
  lineHeightRatio,
  localDensityBalance,
  saturationConsistency,
  spacingConsistency,
  spacingScaleAdherence,
  touchTargetCompliance,
  typeScaleAdherence,
  uniqueColorCount,
  verticalBalance,
  viewportUtilization,
  wcagContrastCompliance,
} from '../../quality-metrics';
import type { MetricResult } from '../../quality-types';
import type { MetricFunction } from '../../quality-types';
import { DESKTOP, el } from './fixtures';

/** A null score that says what was absent. */
function expectUnmeasured(result: MetricResult): void {
  expect(result.score).toBeNull();
  expect(typeof result.rawData?.unmeasured).toBe('string');
  expect((result.rawData?.unmeasured as string).length).toBeGreaterThan(0);
}

// ============================================================================
// Phase 2: nothing measured is null
// ============================================================================

describe('a metric with nothing to measure scores null with rawData.unmeasured', () => {
  const empty: Array<[string, MetricFunction]> = [
    ['aboveFoldRatio', aboveFoldRatio],
    ['containerEfficiency', containerEfficiency],
    ['viewportUtilization', viewportUtilization],
    ['localDensityBalance', localDensityBalance],
    ['horizontalBalance', horizontalBalance],
    ['verticalBalance', verticalBalance],
    ['alignmentConsistency', alignmentConsistency],
    ['spacingScaleAdherence', spacingScaleAdherence],
    ['spacingConsistency', spacingConsistency],
    ['lineHeightRatio', lineHeightRatio],
    ['interGroupSpacingRatio', interGroupSpacingRatio],
    ['uniqueColorCount', uniqueColorCount],
    ['wcagContrastCompliance', wcagContrastCompliance],
    ['colorHarmony', colorHarmony],
    ['saturationConsistency', saturationConsistency],
    ['typeScaleAdherence', typeScaleAdherence],
    ['headingHierarchy', headingHierarchy],
    ['buttonConsistency', buttonConsistency],
    ['cardConsistency', cardConsistency],
    ['inputConsistency', inputConsistency],
    ['touchTargetCompliance', touchTargetCompliance],
  ];
  for (const [name, metric] of empty) {
    it(`${name}([]) is null, not 100`, () => {
      expectUnmeasured(metric([], DESKTOP));
    });
  }

  it('containerEfficiency: a container with no rendered child is unmeasured', () => {
    const box = el(
      'box',
      'generic',
      { x: 0, y: 0, width: 400, height: 300 },
      { tagName: 'div' },
      {
        backgroundColor: 'rgb(245, 245, 245)',
        paddingTop: '16px',
      }
    );
    expectUnmeasured(containerEfficiency([box], DESKTOP));
  });

  it('localDensityBalance: three leaves are too few to measure', () => {
    const leaves = [0, 1, 2].map((i) =>
      el(`p${i}`, 'paragraph', { x: 0, y: i * 100, width: 400, height: 50 }, { tagName: 'p' })
    );
    expectUnmeasured(localDensityBalance(leaves, DESKTOP));
  });

  it('balance: leaves wholly below the first screen leave nothing to weigh', () => {
    const below = el(
      'below',
      'paragraph',
      { x: 0, y: 900, width: 400, height: 50 },
      { tagName: 'p' }
    );
    expectUnmeasured(horizontalBalance([below], DESKTOP));
    expectUnmeasured(verticalBalance([below], DESKTOP));
  });

  it('interGroupSpacingRatio: evenly spaced elements form one cluster, an undefined ratio', () => {
    const row = [0, 1, 2, 3].map((i) =>
      el(`b${i}`, 'button', { x: i * 100, y: 0, width: 50, height: 40 })
    );
    const result = interGroupSpacingRatio(row, DESKTOP);
    expectUnmeasured(result);
    expect(result.rawData?.unmeasured).toBe('one spacing cluster');
  });

  it('wcagContrastCompliance: no measurable text is null, keeps unreadableBackground, and adds no finding', () => {
    const p3 = el('p3', 'paragraph', { x: 0, y: 0, width: 200, height: 20 }, undefined, {
      color: '#ffffff',
      backgroundColor: 'color(display-p3 0.1 0.1 0.1)',
    });
    const result = wcagContrastCompliance([p3], DESKTOP);
    expectUnmeasured(result);
    expect(result.rawData).toMatchObject({ total: 0, unreadableBackground: 1 });
    expect(result.findings).toEqual([]);
  });

  it('colorHarmony: one hue is measured (monochromatic), no hue is not', () => {
    const blue = el('a', 'generic', { x: 0, y: 0, width: 10, height: 10 }, undefined, {
      color: 'rgb(0, 0, 255)',
    });
    const one = colorHarmony([blue], DESKTOP);
    expect(one.score).toBe(100);
    expect(one.rawData).toMatchObject({ bestPattern: 'monochromatic', distinctHues: 1 });
    const grey = el('g', 'generic', { x: 0, y: 0, width: 10, height: 10 }, undefined, {
      color: 'rgb(80, 80, 80)',
    });
    expectUnmeasured(colorHarmony([grey], DESKTOP));
  });

  it('typeScaleAdherence: one size is measured (trivially on scale), no size is not', () => {
    const p = el('p', 'paragraph', { x: 0, y: 0, width: 10, height: 10 });
    const one = typeScaleAdherence([p], DESKTOP);
    expect(one.score).toBe(100);
    expect(one.rawData).toMatchObject({ distinctSizes: 1 });
    const none = el('n', 'paragraph', { x: 0, y: 0, width: 10, height: 10 }, undefined, {
      fontSize: '',
    });
    expectUnmeasured(typeScaleAdherence([none], DESKTOP));
  });

  it('headingHierarchy: one heading has no hierarchy to judge', () => {
    const h = el('h1', 'heading', { x: 0, y: 0, width: 10, height: 10 }, undefined, {
      fontSize: '32px',
    });
    expectUnmeasured(headingHierarchy([h], DESKTOP));
  });

  it('the consistency metrics: two elements with no positive property value are unmeasured', () => {
    const zero = { height: '0px', fontSize: '0px' };
    const inputs = [0, 1].map((i) =>
      el(`i${i}`, 'input', { x: 0, y: i * 60, width: 300, height: 40 }, undefined, zero)
    );
    const result = inputConsistency(inputs, DESKTOP);
    expectUnmeasured(result);
    expect(result.rawData?.unmeasured).toBe('no property measured on 2+ elements');
  });
});

// ============================================================================
// Phase 3: balance splits each leaf's area at the midline
// ============================================================================

describe('horizontalBalance splits area at the midline', () => {
  const PHONE = { width: 320, height: 568 };

  it('a single full-width column (nine leaves at x 16, width 288 in 320) is balanced', () => {
    const column = Array.from({ length: 9 }, (_, i) =>
      el(
        `row${i}`,
        'paragraph',
        { x: 16, y: 16 + i * 56, width: 288, height: 40 },
        { tagName: 'p' }
      )
    );
    const result = horizontalBalance(column, PHONE);
    expect(result.score).toBe(100);
    expect(result.rawData?.ratio).toBe(1);
  });

  it('a 300 px column at x 0 in 1280 is still left-heavy', () => {
    const column = [
      el('col', 'paragraph', { x: 0, y: 0, width: 300, height: 800 }, { tagName: 'p' }),
    ];
    const result = horizontalBalance(column, DESKTOP);
    expect(result.score).toBeLessThan(50);
    expect(result.findings[0].message).toMatch(/left side is heavier/);
  });

  it('a leaf straddling the midline 2:1 weighs 2/3 on the left', () => {
    // 1280 wide: midline 640. x 240..840 is 400 px left of it, 200 px right.
    const leaf = [
      el('wide', 'paragraph', { x: 240, y: 0, width: 600, height: 100 }, { tagName: 'p' }),
    ];
    const result = horizontalBalance(leaf, DESKTOP);
    expect(result.rawData).toMatchObject({ leftArea: 40000, rightArea: 20000, ratio: 0.5 });
  });
});

describe('verticalBalance splits area at the midline', () => {
  it('leaves spanning the viewport height symmetrically are balanced', () => {
    const columns = Array.from({ length: 9 }, (_, i) =>
      el(
        `col${i}`,
        'paragraph',
        { x: 16 + i * 140, y: 16, width: 120, height: 768 },
        { tagName: 'p' }
      )
    );
    const result = verticalBalance(columns, DESKTOP);
    expect(result.score).toBe(100);
    expect(result.rawData?.ratio).toBe(1);
  });

  it('a 300 px band at the top of an 800 px viewport is still top-heavy', () => {
    const band = [
      el('band', 'paragraph', { x: 0, y: 0, width: 1280, height: 300 }, { tagName: 'p' }),
    ];
    const result = verticalBalance(band, DESKTOP);
    expect(result.score).toBeLessThan(50);
    expect(result.findings[0].message).toMatch(/top half is heavier/);
  });

  it('a leaf straddling the midline 2:1 weighs 2/3 on the top', () => {
    // 800 high: midline 400. y 200..500 is 200 px above it, 100 px below.
    const leaf = [
      el('tall', 'paragraph', { x: 0, y: 200, width: 100, height: 300 }, { tagName: 'p' }),
    ];
    const result = verticalBalance(leaf, DESKTOP);
    expect(result.rawData).toMatchObject({ topArea: 20000, bottomArea: 10000, ratio: 0.5 });
  });
});
