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
