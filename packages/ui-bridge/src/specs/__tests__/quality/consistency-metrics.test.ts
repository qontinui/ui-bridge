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
  headingLevelOf,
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
  STRUCTURE_TEXT_CAP_MIRROR,
} from '../../quality-metrics';
import { STRUCTURE_TEXT_MAX } from '../../../ai/design-structure';
import type { MetricResult } from '../../quality-types';
import type { ElementDesignData } from '../../../core/types';
import type { MetricFunction } from '../../quality-types';
import { evaluateQuality } from '../../quality-evaluator';
import { DESKTOP, el } from './fixtures';
import { rowsAsPainted } from './painted-rows';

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
    // Two inputs with no box are not rendered: fewer than 2 rendered inputs.
    const zero = { fontSize: '0px' };
    const inputs = [0, 1].map((i) =>
      el(`i${i}`, 'input', { x: 0, y: i * 60, width: 300, height: 0 }, undefined, zero)
    );
    const result = inputConsistency(inputs, DESKTOP);
    expectUnmeasured(result);
    expect(result.rawData?.unmeasured).toBe('fewer than 2 rendered inputs');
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

// ============================================================================
// Phase 4: touch targets and buttons read rendered, reachable, non-composite elements
// ============================================================================

type Excluded = Array<{ elementId: string; reason: string }>;

describe('touchTargetCompliance judges rendered targets at SC 2.5.8 (AA)', () => {
  it('names the level and its 24 px bar', () => {
    const ok = el('ok', 'button', { x: 0, y: 0, width: 48, height: 48 }, { tagName: 'button' });
    const result = touchTargetCompliance([ok], DESKTOP);
    expect(result.rawData).toMatchObject({ level: 'WCAG 2.2 SC 2.5.8 (AA)', minPx: 24 });
  });

  it('excludes 0x0, clipped and fully occluded elements, with reasons; a partly occluded one is judged', () => {
    const page = [
      el('ok', 'button', { x: 0, y: 0, width: 48, height: 48 }, { tagName: 'button' }),
      el(
        'menu-link',
        'link',
        { x: 0, y: 0, width: 0, height: 0 },
        { tagName: 'a', visible: false, hiddenReason: 'no-layout' }
      ),
      el(
        'sr-only',
        'link',
        { x: 0, y: 0, width: 1, height: 1 },
        { tagName: 'a', visible: false, hiddenReason: 'clipped' }
      ),
      el('skip', 'link', { x: 8, y: 8, width: 33, height: 17 }, { tagName: 'a', occludedPct: 100 }),
      el(
        'half',
        'button',
        { x: 400, y: 400, width: 33, height: 17 },
        { tagName: 'button', occludedPct: 40 }
      ),
      el('near', 'button', { x: 400, y: 419, width: 48, height: 48 }, { tagName: 'button' }),
    ];
    const result = touchTargetCompliance(page, DESKTOP);
    expect(result.rawData?.excluded as Excluded).toEqual([
      { elementId: 'menu-link', reason: 'no-layout' },
      { elementId: 'sr-only', reason: 'clipped' },
      { elementId: 'skip', reason: 'occluded' },
    ]);
    // The partly occluded button is judged: 17 px high with a target 2 px below it.
    expect(result.rawData?.total).toBe(3);
    expect(result.rawData?.failing).toEqual(['half']);
  });

  it('a design-data element with no box is excluded without structure too', () => {
    const page = [
      el('ok', 'button', { x: 0, y: 0, width: 48, height: 48 }),
      el('zero', 'button', { x: 0, y: 0, width: 0, height: 0 }),
    ];
    const result = touchTargetCompliance(page, DESKTOP);
    expect(result.score).toBe(100);
    expect(result.rawData?.excluded).toEqual([{ elementId: 'zero', reason: 'no-layout' }]);
  });

  it('a 30x30 target passes AA and counts as an AAA miss', () => {
    const t = el('t', 'button', { x: 0, y: 0, width: 30, height: 30 }, { tagName: 'button' });
    const result = touchTargetCompliance([t], DESKTOP);
    expect(result.score).toBe(100);
    expect(result.rawData?.aaa).toEqual({
      criterion: 'SC 2.5.5 (AAA)',
      minPx: 44,
      compliant: 0,
      total: 1,
    });
    // The AAA reading is rawData only: a finding would be escalated by the
    // evaluator's threshold pass as if AA had failed.
    expect(result.findings).toEqual([]);
  });

  it('a 20x20 target with no neighbour within 24 px passes by spacing', () => {
    const page = [
      el('small', 'button', { x: 100, y: 100, width: 20, height: 20 }, { tagName: 'button' }),
      el('far', 'button', { x: 300, y: 100, width: 48, height: 48 }, { tagName: 'button' }),
    ];
    const result = touchTargetCompliance(page, DESKTOP);
    expect(result.score).toBe(100);
    expect(result.rawData?.failing).toEqual([]);
  });

  it('two 20x20 targets 2 px apart both fail: their 24 px circles intersect', () => {
    // Centres 22 px apart: the two 24 px circles overlap.
    const page = [
      el('a', 'button', { x: 100, y: 100, width: 20, height: 20 }, { tagName: 'button' }),
      el('b', 'button', { x: 122, y: 100, width: 20, height: 20 }, { tagName: 'button' }),
    ];
    const result = touchTargetCompliance(page, DESKTOP);
    expect(result.score).toBe(0);
    expect(result.rawData?.failing).toEqual(['a', 'b']);
    expect(result.findings[0].message).toContain('SC 2.5.8 (AA)');
  });

  it('two 20x20 targets 10 px apart both pass: centres 30 px apart leave the circles clear', () => {
    const page = [
      el('a', 'button', { x: 100, y: 100, width: 20, height: 20 }, { tagName: 'button' }),
      el('b', 'button', { x: 130, y: 100, width: 20, height: 20 }, { tagName: 'button' }),
    ];
    expect(touchTargetCompliance(page, DESKTOP).score).toBe(100);
  });

  it('an inline link whose parent carries more text than the link is exempt', () => {
    // Two small links on consecutive lines of one sentence, 2 px apart:
    // spacing fails, the inline exception holds.
    const page = [
      el(
        'para',
        'paragraph',
        { x: 0, y: 0, width: 300, height: 40 },
        {
          tagName: 'p',
          text: 'Read the terms and the privacy notice before ordering.',
        }
      ),
      el(
        'terms',
        'link',
        { x: 60, y: 2, width: 40, height: 16 },
        { tagName: 'a', parentId: 'para', text: 'terms' }
      ),
      el(
        'privacy',
        'link',
        { x: 60, y: 20, width: 90, height: 16 },
        {
          tagName: 'a',
          parentId: 'para',
          text: 'privacy notice',
        }
      ),
    ];
    const result = touchTargetCompliance(page, DESKTOP);
    expect(result.score).toBe(100);
    expect(result.rawData?.failing).toEqual([]);
    expect(result.rawData?.undetermined).toEqual([]);
  });

  it('a link filling a text-less list-item (a link container) is judged, and fails undersized', () => {
    // Parent text is collected for text tags only, so an `li` carries none; its
    // link child covering it is the evidence it is a menu row, not a sentence.
    const page = [
      el('li1', 'list-item', { x: 0, y: 0, width: 60, height: 18 }, { tagName: 'li' }),
      el(
        'home',
        'link',
        { x: 0, y: 0, width: 60, height: 18 },
        { tagName: 'a', parentId: 'li1', text: 'Home' }
      ),
      el('li2', 'list-item', { x: 0, y: 20, width: 60, height: 18 }, { tagName: 'li' }),
      el(
        'shop',
        'link',
        { x: 0, y: 20, width: 60, height: 18 },
        { tagName: 'a', parentId: 'li2', text: 'Shop' }
      ),
    ];
    const result = touchTargetCompliance(page, DESKTOP);
    expect(result.rawData?.failing).toEqual(['home', 'shop']);
    expect(result.score).toBe(0);
  });

  it('a link in a text-less parent its links do not cover is undetermined', () => {
    const page = [
      el('box1', 'generic', { x: 0, y: 0, width: 300, height: 18 }, { tagName: 'div' }),
      el(
        'home',
        'link',
        { x: 0, y: 0, width: 60, height: 18 },
        { tagName: 'a', parentId: 'box1', text: 'Home' }
      ),
      el('box2', 'generic', { x: 0, y: 20, width: 300, height: 18 }, { tagName: 'div' }),
      el(
        'shop',
        'link',
        { x: 0, y: 20, width: 60, height: 18 },
        { tagName: 'a', parentId: 'box2', text: 'Shop' }
      ),
    ];
    const result = touchTargetCompliance(page, DESKTOP);
    expect(result.rawData?.undetermined).toEqual(['home', 'shop']);
    expect(result.rawData?.failing).toEqual([]);
  });

  it('a small link without structure is undetermined, not failing', () => {
    const page = [
      el('link', 'link', { x: 0, y: 0, width: 40, height: 16 }),
      el('btn', 'button', { x: 0, y: 18, width: 48, height: 48 }),
    ];
    const result = touchTargetCompliance(page, DESKTOP);
    expect(result.rawData?.undetermined).toEqual(['link']);
    expect(result.rawData?.failing).toEqual([]);
    // Scored over the determined targets only.
    expect(result.rawData?.total).toBe(1);
    expect(result.score).toBe(100);
    expect(result.findings.some((f) => f.severity === 'error')).toBe(false);
  });
});

describe('buttonConsistency reads rendered, non-composite buttons', () => {
  const PAGE_BUTTON = {
    paddingTop: '8px',
    paddingBottom: '8px',
    paddingLeft: '16px',
    paddingRight: '16px',
    borderRadius: '4px',
    fontSize: '16px',
    height: 'auto',
  };

  it('three identical 44 px buttons plus a 0x0 button and a 224x60 card-button holding a registered span score 100, both excluded', () => {
    const page = [
      ...[0, 1, 2].map((i) =>
        el(
          `b${i}`,
          'button',
          { x: i * 150, y: 0, width: 120, height: 44 },
          { tagName: 'button' },
          PAGE_BUTTON
        )
      ),
      el(
        'menu',
        'button',
        { x: 0, y: 0, width: 0, height: 0 },
        { tagName: 'button', visible: false, hiddenReason: 'no-layout' },
        PAGE_BUTTON
      ),
      el(
        'account',
        'button',
        { x: 1000, y: 0, width: 224, height: 60 },
        { tagName: 'button', text: 'Mein Konto Musterfirma GmbH' },
        {
          ...PAGE_BUTTON,
          paddingTop: '1px',
          paddingBottom: '1px',
          border: '1px solid rgb(209, 213, 219)',
          fontSize: '14px',
        }
      ),
      // The live card-button holds a registered roles span: composite by rule (a).
      el(
        'account-roles',
        'generic',
        { x: 1010, y: 34, width: 120, height: 20 },
        {
          tagName: 'span',
          parentId: 'account',
        }
      ),
    ];
    const result = buttonConsistency(page, DESKTOP);
    expect(result.score).toBe(100);
    expect(result.rawData?.buttonCount).toBe(3);
    expect(result.rawData?.excluded).toEqual([
      { elementId: 'menu', reason: 'no-layout' },
      { elementId: 'account', reason: 'composite' },
    ]);
  });

  it('differently styled shell buttons are measured; the card-button holding a registered span is composite', () => {
    // Source: plan 2026-11-28-ui-bridge-balance-and-consistency-metrics-read-what-renders-and-score-nothing-measured-as-null,
    // Phase 1 reading (bauhaus /projekte at 320 px): the shell menu and account
    // buttons are 44 px high with `padding: 1px 12px` and 14 px type.
    const SHELL_BUTTON = {
      ...PAGE_BUTTON,
      paddingTop: '1px',
      paddingBottom: '1px',
      paddingLeft: '12px',
      paddingRight: '12px',
      fontSize: '14px',
    };
    const page = [
      ...[0, 1, 2].map((i) =>
        el(
          `b${i}`,
          'button',
          { x: i * 150, y: 0, width: 120, height: 44 },
          { tagName: 'button' },
          PAGE_BUTTON
        )
      ),
      el(
        'shell-menu',
        'button',
        { x: 0, y: 100, width: 62, height: 44 },
        { tagName: 'button' },
        SHELL_BUTTON
      ),
      el(
        'shell-account',
        'button',
        { x: 100, y: 100, width: 76, height: 44 },
        { tagName: 'button' },
        SHELL_BUTTON
      ),
      // The 1280 card-button holds a registered span: composite by rule (a).
      el(
        'shell-card',
        'button',
        { x: 300, y: 100, width: 224, height: 60 },
        { tagName: 'button', text: 'Mein Konto Musterfirma GmbH' },
        SHELL_BUTTON
      ),
      el(
        'shell-card-roles',
        'generic',
        { x: 310, y: 134, width: 120, height: 20 },
        {
          tagName: 'span',
          parentId: 'shell-card',
        }
      ),
    ];
    const result = buttonConsistency(page, DESKTOP);
    expect(result.rawData?.buttonCount).toBe(5);
    expect(result.rawData?.excluded).toEqual([{ elementId: 'shell-card', reason: 'composite' }]);
    // The shell buttons really are styled differently (14 px type, 1/12 padding).
    // By hand over the five buttons: CV of vertical padding [16,16,16,2,2] is
    // 0.6595, of horizontal padding [32,32,32,24,24] 0.1361, of font size
    // [16,16,16,14,14] 0.0645; height and radius 0. Mean CV 0.1720:
    // 100 - 200 x 0.1720 = 65.6, rounded 66.
    expect(result.score).toBe(66);
  });

  it('a button holding a rendered registered element is composite', () => {
    const page = [
      ...[0, 1].map((i) =>
        el(
          `b${i}`,
          'button',
          { x: i * 150, y: 0, width: 120, height: 44 },
          { tagName: 'button' },
          PAGE_BUTTON
        )
      ),
      el(
        'card',
        'button',
        { x: 400, y: 0, width: 120, height: 44 },
        { tagName: 'button' },
        {
          ...PAGE_BUTTON,
          borderRadius: '16px',
        }
      ),
      el(
        'card-title',
        'heading',
        { x: 410, y: 10, width: 100, height: 24 },
        { tagName: 'span', parentId: 'card' }
      ),
    ];
    const result = buttonConsistency(page, DESKTOP);
    expect(result.score).toBe(100);
    expect(result.rawData?.excluded).toEqual([{ elementId: 'card', reason: 'composite' }]);
  });

  it('three buttons of heights 32 / 40 / 48 and radii 2 / 8 / 16 score below 70 (rendered height, not `auto`)', () => {
    const page = [32, 40, 48].map((h, i) =>
      el(
        `b${i}`,
        'button',
        { x: i * 150, y: 0, width: 120, height: h },
        { tagName: 'button' },
        {
          ...PAGE_BUTTON,
          borderRadius: ['2px', '8px', '16px'][i],
        }
      )
    );
    const result = buttonConsistency(page, DESKTOP);
    expect(result.score).toBeLessThan(70);
    expect(result.rawData?.buttonCount).toBe(3);
  });

  it('fewer than 2 rendered buttons is unmeasured', () => {
    const page = [
      el(
        'b0',
        'button',
        { x: 0, y: 0, width: 120, height: 44 },
        { tagName: 'button' },
        PAGE_BUTTON
      ),
      el(
        'menu',
        'button',
        { x: 0, y: 0, width: 0, height: 0 },
        { tagName: 'button', visible: false, hiddenReason: 'no-layout' },
        PAGE_BUTTON
      ),
    ];
    const result = buttonConsistency(page, DESKTOP);
    expect(result.score).toBeNull();
    expect(result.rawData?.unmeasured).toBe('fewer than 2 rendered buttons');
    expect(result.rawData?.excluded).toEqual([{ elementId: 'menu', reason: 'no-layout' }]);
  });
});

// ============================================================================
// Phase 5: spacing compares siblings and judges grids by column alignment
// ============================================================================

type Grid = { parentId: string; columns: number; misaligned: number };

/** A card list: five label/value rows; label widths vary, values share x 200. */
function cardList(valueShift: (i: number) => number = () => 0) {
  const labelWidths = [40, 90, 120, 60, 150];
  return [
    el('list', 'generic', { x: 16, y: 100, width: 400, height: 250 }, { tagName: 'dl' }),
    ...labelWidths.flatMap((w, i) => [
      el(
        `row${i}`,
        'generic',
        { x: 16, y: 100 + i * 50, width: 400, height: 40 },
        { tagName: 'div', parentId: 'list' }
      ),
      el(
        `label${i}`,
        'label',
        { x: 16, y: 110 + i * 50, width: w, height: 20 },
        { tagName: 'dt', parentId: `row${i}` }
      ),
      el(
        `value${i}`,
        'paragraph',
        { x: 200 + valueShift(i), y: 110 + i * 50, width: 100, height: 20 },
        {
          tagName: 'dd',
          parentId: `row${i}`,
        }
      ),
    ]),
  ];
}

/** Siblings of one parent in a row at the given x positions (each 60 wide). */
function row(parentId: string, xs: number[], y = 20) {
  return [
    el(parentId, 'generic', { x: 0, y: y - 4, width: 1280, height: 48 }, { tagName: 'div' }),
    ...xs.map((x, i) =>
      el(
        `${parentId}-${i}`,
        'button',
        { x, y, width: 60, height: 40 },
        { tagName: 'button', parentId }
      )
    ),
  ];
}

describe('spacingConsistency compares siblings and judges grids by alignment', () => {
  it('a card list of five label/value rows (values share x) scores 100, its grid aligned', () => {
    const result = spacingConsistency(cardList(), DESKTOP, rowsAsPainted(cardList()));
    expect(result.score).toBe(100);
    expect(result.rawData?.groupBy).toBe('parentId');
    expect(result.rawData?.grids as Grid[]).toEqual([
      { parentId: 'list', columns: 2, misaligned: 0, flowColumns: 0 },
    ]);
  });

  it('the same list with one value shifted 12 px reports that column misaligned and scores below 100', () => {
    const page = cardList((i) => (i === 3 ? 12 : 0));
    const result = spacingConsistency(page, DESKTOP, rowsAsPainted(page));
    expect(result.rawData?.grids as Grid[]).toEqual([
      { parentId: 'list', columns: 2, misaligned: 1, flowColumns: 0 },
    ]);
    expect(result.score).toBeLessThan(100);
  });

  it('a two-item header row with a 150 px gap contributes nothing', () => {
    // Header: two items, 150 px apart. Toolbar: four items, 16 px gaps.
    const page = [...row('header', [16, 226]), ...row('toolbar', [16, 92, 168, 244], 100)];
    const result = spacingConsistency(page, DESKTOP, rowsAsPainted(page));
    expect(result.score).toBe(100);
    expect(result.rawData?.gapCount).toBe(3);
  });

  it('a toolbar of siblings with gaps 8 / 24 / 40 scores below 60', () => {
    // x: 16, +60+8 = 84, +60+24 = 168, +60+40 = 268.
    const page = row('toolbar', [16, 84, 168, 268]);
    const result = spacingConsistency(page, DESKTOP, rowsAsPainted(page));
    expect(result.score).toBeLessThan(60);
  });

  it('elements of one y band under different parents are never compared', () => {
    // Three evenly spaced siblings of `a`, and a far-off sibling of `b` in the same band.
    const page = [
      ...row('a', [16, 92, 168]),
      el('b', 'generic', { x: 900, y: 16, width: 300, height: 48 }, { tagName: 'div' }),
      el(
        'b-0',
        'button',
        { x: 1100, y: 20, width: 60, height: 40 },
        { tagName: 'button', parentId: 'b' }
      ),
    ];
    const result = spacingConsistency(page, DESKTOP, rowsAsPainted(page));
    expect(result.score).toBe(100);
    expect(result.rawData?.gapCount).toBe(2);
  });

  it('an aligned grid with uneven row spacing is not this metric’s finding (row spacing is vertical)', () => {
    const uneven = cardList().map((e) =>
      e.elementId.endsWith('4') ? { ...e, rect: { ...e.rect, y: e.rect.y + 37 } } : e
    );
    expect(spacingConsistency(uneven, DESKTOP).score).toBe(100);
  });

  it('without structure, siblings come from geometry, labelled so', () => {
    const page = [16, 92, 168, 244].map((x, i) =>
      el(`t${i}`, 'button', { x, y: 20, width: 60, height: 40 })
    );
    const result = spacingConsistency(page, DESKTOP, rowsAsPainted(page));
    expect(result.rawData?.groupBy).toBe('geometry');
    expect(result.score).toBe(100);
    expect(result.rawData?.gapCount).toBe(3);
  });

  it('no row of 3+ siblings and no grid is unmeasured', () => {
    const page = row('header', [16, 226]);
    const result = spacingConsistency(page, DESKTOP, rowsAsPainted(page));
    expect(result.score).toBeNull();
    expect(result.rawData?.unmeasured).toBe('no row of 3+ siblings and no grid');
  });

  it('unrendered siblings are not counted', () => {
    const page = [
      ...row('toolbar', [16, 92, 168]),
      el(
        'toolbar-hidden',
        'button',
        { x: 400, y: 20, width: 60, height: 40 },
        {
          tagName: 'button',
          parentId: 'toolbar',
          visible: false,
          hiddenReason: 'hidden',
        }
      ),
    ];
    const result = spacingConsistency(page, DESKTOP, rowsAsPainted(page));
    expect(result.score).toBe(100);
    expect(result.rawData?.gapCount).toBe(2);
  });
});

// ============================================================================
// Phase 6: a surface is a background, a border or a shadow; saturation per colour role
// ============================================================================

const TRANSPARENT = 'rgba(0, 0, 0, 0)';

function box(id: string, x: number, y: number, extra: Record<string, string>) {
  return el(
    id,
    'generic',
    { x, y, width: 300, height: 200 },
    { tagName: 'div' },
    {
      backgroundColor: TRANSPARENT,
      borderRadius: '8px',
      paddingTop: '16px',
      paddingLeft: '16px',
      border: '0px none rgb(0, 0, 0)',
      boxShadow: 'none',
      ...extra,
    }
  );
}

describe('surfaces: a background, a border or a shadow', () => {
  it('four 1 px-bordered transparent cards are detected', () => {
    const cards = [0, 1, 2, 3].map((i) =>
      box(`card${i}`, 16, 16 + i * 220, { border: '1px solid rgb(229, 231, 235)' })
    );
    const result = cardConsistency(cards, DESKTOP);
    expect(result.rawData?.cardCount).toBe(4);
    expect(result.score).toBe(100);
  });

  it('a shadow alone makes a surface', () => {
    const cards = [0, 1].map((i) =>
      box(`card${i}`, 16, 16 + i * 220, { boxShadow: 'rgba(0, 0, 0, 0.1) 0px 1px 3px 0px' })
    );
    expect(cardConsistency(cards, DESKTOP).rawData?.cardCount).toBe(2);
  });

  it('a transparent, borderless, shadowless box is not a card; with no other candidate the score is null', () => {
    const result = cardConsistency([box('plain', 16, 16, {})], DESKTOP);
    expect(result.score).toBeNull();
    expect(typeof result.rawData?.unmeasured).toBe('string');
    expect(result.rawData?.cardCount).toBe(0);
  });

  it('an unreadable (empty) border shorthand is not a border, and is counted', () => {
    const cards = [
      box('uneven', 16, 16, { border: '' }),
      box('ok', 16, 240, { border: '1px solid rgb(0, 0, 0)' }),
    ];
    const result = cardConsistency(cards, DESKTOP);
    expect(result.rawData?.cardCount).toBe(1);
    expect(result.rawData?.borderUnreadable).toBe(1);
  });

  it('a border whose colour token cannot be parsed is unreadable, not "no border", and is counted', () => {
    const cards = [
      box('mixed', 16, 16, { border: '1px solid color-mix(in srgb, red 50%, blue)' }),
      box('ok', 16, 240, { border: '1px solid rgb(0, 0, 0)' }),
    ];
    const result = cardConsistency(cards, DESKTOP);
    expect(result.rawData?.cardCount).toBe(1);
    expect(result.rawData?.borderUnreadable).toBe(1);
  });

  it('real border colour tokens (named, transparent, hex with alpha, currentcolor) are never counted unreadable', () => {
    const cards = [
      box('named', 16, 16, { border: '1px solid red' }),
      box('clear', 16, 240, { border: '1px solid transparent' }),
      box('alpha', 16, 464, { border: '1px solid #0000001a' }),
      box('current', 16, 688, { border: '1px solid currentColor' }),
    ];
    const result = cardConsistency(cards, DESKTOP);
    expect(result.rawData?.borderUnreadable).toBe(0);
    // named, alpha and currentColor (drawn in the fixture's #111111 text colour)
    // are borders; transparent is no border.
    expect(result.rawData?.cardCount).toBe(3);
  });

  it('a currentColor border or shadow over an unreadable text colour is unreadable, not "none"', () => {
    const cards = [
      box('b', 16, 16, { color: 'var(--fg)', border: '1px solid currentColor' }),
      box('s', 16, 240, { color: 'var(--fg)', boxShadow: '0px 1px 3px currentColor' }),
      box('t', 16, 464, { color: 'transparent', border: '1px solid currentColor' }),
    ];
    const result = cardConsistency(cards, DESKTOP);
    expect(result.rawData?.borderUnreadable).toBe(1);
    expect(result.rawData?.shadowUnreadable).toBe(1);
    // A transparent text colour is read, and draws nothing: no surface, not unreadable.
    expect(result.rawData?.cardCount).toBe(0);
  });

  it('a currentColor box-shadow is drawn in the text colour, not counted unreadable', () => {
    const cards = [
      box('s1', 16, 16, { boxShadow: '0px 1px 3px currentColor' }),
      box('s2', 16, 240, { boxShadow: '0px 1px 3px currentColor' }),
    ];
    const result = cardConsistency(cards, DESKTOP);
    expect(result.rawData?.shadowUnreadable).toBe(0);
    expect(result.rawData?.cardCount).toBe(2);
  });

  it('a hidden bordered box is not a card', () => {
    const cards = [0, 1].map((i) =>
      el(
        `card${i}`,
        'generic',
        { x: 16, y: 16 + i * 220, width: 300, height: 200 },
        {
          tagName: 'div',
          visible: i === 0,
          ...(i === 1 ? { hiddenReason: 'hidden' as const } : {}),
        },
        {
          backgroundColor: TRANSPARENT,
          borderRadius: '8px',
          paddingTop: '16px',
          border: '1px solid rgb(0, 0, 0)',
        }
      )
    );
    expect(cardConsistency(cards, DESKTOP).rawData?.cardCount).toBe(1);
  });

  it('containerEfficiency measures a bordered container', () => {
    const container = box('panel', 0, 0, { border: '1px solid rgb(229, 231, 235)' });
    const child = el(
      'child',
      'paragraph',
      { x: 16, y: 16, width: 268, height: 168 },
      { tagName: 'p', parentId: 'panel' }
    );
    const result = containerEfficiency([container, child], DESKTOP);
    expect(result.score).toBe(100);
    expect(result.rawData?.containerCount).toBe(1);
  });
});

describe('saturationConsistency keeps a bright chromatic fill even above the light-background line', () => {
  it('a yellow-400 fill (OKLab L 0.861, C 0.173) is a fill, not an excluded light background', () => {
    const page = [
      el('f1', 'button', { x: 0, y: 0, width: 10, height: 10 }, undefined, {
        color: 'rgb(17, 17, 17)',
        backgroundColor: 'rgb(250, 204, 21)',
      }),
      el('f2', 'button', { x: 0, y: 0, width: 10, height: 10 }, undefined, {
        color: 'rgb(17, 17, 17)',
        backgroundColor: 'rgb(37, 99, 235)',
      }),
      el('surface', 'generic', { x: 0, y: 0, width: 10, height: 10 }, undefined, {
        color: 'rgb(17, 17, 17)',
        backgroundColor: 'rgb(239, 246, 255)',
      }),
    ];
    const result = saturationConsistency(page, DESKTOP);
    const roles = result.rawData?.roles as Record<string, { colors: string[] }>;
    expect(roles.fill.colors).toEqual(['rgb(250, 204, 21)', 'rgb(37, 99, 235)']);
    // blue-50 (C about 0.015) is still a pale surface: excluded and counted.
    expect(result.rawData?.excludedLightBackgrounds).toBe(1);
  });

  it('an amber-100 background (L 0.962, C 0.058, between the neutral cut and the tint bound) is an excluded pale tint', () => {
    const page = [
      el('f1', 'button', { x: 0, y: 0, width: 10, height: 10 }, undefined, {
        color: 'rgb(17, 17, 17)',
        backgroundColor: 'rgb(254, 243, 199)',
      }),
    ];
    const result = saturationConsistency(page, DESKTOP);
    const roles = result.rawData?.roles as Record<string, { colors: string[] }>;
    expect(roles.fill.colors).toEqual([]);
    expect(result.rawData?.excludedLightBackgrounds).toBe(1);
  });
});

describe('saturationConsistency compares distinct colours within a role', () => {
  type Roles = Record<string, { colors: string[]; cv: number; score: number | null }>;

  it('a palette whose text colours and fills are each consistent scores 98, whatever the light background', () => {
    // Relative chroma (C / max C at that lightness and hue) of the unrounded
    // hsl() channels: text 0.649 / 0.620 (role 97.8), fills 0.946 / 0.984
    // (role 98.0); mean weighted by 2 + 2 = 97.9, rounded 98.
    // The pale background (OKLab L 0.958) is a near-neutral surface: excluded and counted.
    const page = [
      el('t1', 'paragraph', { x: 0, y: 0, width: 10, height: 10 }, undefined, {
        color: 'hsl(220, 60%, 40%)',
      }),
      el('t2', 'paragraph', { x: 0, y: 0, width: 10, height: 10 }, undefined, {
        color: 'hsl(220, 60%, 30%)',
      }),
      el('f1', 'button', { x: 0, y: 0, width: 10, height: 10 }, undefined, {
        color: 'rgb(255, 255, 255)',
        backgroundColor: 'hsl(220, 90%, 50%)',
      }),
      el('f2', 'button', { x: 0, y: 0, width: 10, height: 10 }, undefined, {
        color: 'rgb(255, 255, 255)',
        backgroundColor: 'hsl(200, 90%, 45%)',
      }),
      el('tint', 'generic', { x: 0, y: 0, width: 10, height: 10 }, undefined, {
        color: 'hsl(220, 60%, 40%)',
        backgroundColor: 'hsl(220, 30%, 95%)',
      }),
    ];
    const result = saturationConsistency(page, DESKTOP);
    expect(result.score).toBe(98);
    const roles = result.rawData?.roles as Roles;
    expect(roles.text.colors).toHaveLength(2);
    expect(roles.fill.colors).toHaveLength(2);
    expect(result.rawData?.excludedLightBackgrounds).toBe(1);
  });

  it('one blue text colour, one blue fill and one pale-blue background: no role has two colours, so null', () => {
    const page = [
      el('t', 'paragraph', { x: 0, y: 0, width: 10, height: 10 }, undefined, {
        color: 'hsl(220, 60%, 40%)',
        backgroundColor: 'hsl(220, 90%, 50%)',
      }),
      el('tint', 'generic', { x: 0, y: 0, width: 10, height: 10 }, undefined, {
        color: 'hsl(220, 60%, 40%)',
        backgroundColor: 'hsl(220, 30%, 95%)',
      }),
    ];
    const result = saturationConsistency(page, DESKTOP);
    expect(result.score).toBeNull();
    expect(typeof result.rawData?.unmeasured).toBe('string');
    expect(Object.keys(result.rawData?.roles as Roles).sort()).toEqual(['fill', 'text']);
  });

  it('three action fills at HSL saturation 0.9 / 0.5 / 0.25 score below 60', () => {
    // Relative chroma 0.945 / 0.550 / 0.292. (At 0.1 the third is a neutral, OKLCH C 0.028.)
    const page = [90, 50, 25].map((s, i) =>
      el(`f${i}`, 'button', { x: 0, y: 0, width: 10, height: 10 }, undefined, {
        color: 'rgb(255, 255, 255)',
        backgroundColor: `hsl(220, ${s}%, 50%)`,
      })
    );
    const result = saturationConsistency(page, DESKTOP);
    expect(result.score).toBeLessThan(60);
    expect(result.findings[0].message).toContain('fill');
  });
});

// ============================================================================
// Arming: the population reaches these metrics through evaluateQuality (the
// /design/evaluate path ui-bridge-inject and the runner relay call), so this
// test enters there rather than calling each metric function.
// ============================================================================

describe('evaluateQuality on a 320 px single-column page (bauhaus /projekte shape)', () => {
  const PHONE = { width: 320, height: 568 };
  const BUTTON = {
    paddingTop: '8px',
    paddingBottom: '8px',
    paddingLeft: '16px',
    paddingRight: '16px',
    borderRadius: '4px',
    fontSize: '16px',
    lineHeight: '24px',
    height: 'auto',
  };
  const page = () => [
    ...[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) =>
      el(`row${i}`, 'text', { x: 16, y: 40 + i * 50, width: 288, height: 40 }, { tagName: 'p' })
    ),
    ...[0, 1, 2].map((i) =>
      el(
        `b${i}`,
        'button',
        { x: 16, y: 500 + i * 60, width: 120, height: 44 },
        { tagName: 'button' },
        BUTTON
      )
    ),
    el(
      'menu',
      'button',
      { x: 0, y: 0, width: 0, height: 0 },
      { tagName: 'button', visible: false, hiddenReason: 'no-layout' },
      BUTTON
    ),
    el(
      'nav-link',
      'link',
      { x: 0, y: 0, width: 0, height: 0 },
      { tagName: 'a', visible: false, hiddenReason: 'no-layout' }
    ),
    el(
      'skip',
      'link',
      { x: 8, y: 8, width: 33, height: 17 },
      { tagName: 'a', visible: true, occludedPct: 100 }
    ),
  ];

  it('scores the centred column balanced, fails no unrendered target, and reads unmeasured cards as null', () => {
    const report = evaluateQuality(page(), PHONE, 'general');
    const metric = (id: string) => report.metrics.find((m) => m.metricId === id);
    expect(metric('horizontalBalance')?.score).toBeGreaterThanOrEqual(80);
    const touch = metric('touchTargetCompliance');
    const failing = (touch?.rawData?.failing ?? []) as string[];
    expect(failing).not.toContain('menu');
    expect(failing).not.toContain('nav-link');
    expect(failing).not.toContain('skip');
    expect(touch?.rawData?.level).toBe('WCAG 2.2 SC 2.5.8 (AA)');
    expect(metric('buttonConsistency')?.score).toBe(100);
    expect(metric('cardConsistency')?.score).toBeNull();
    expect(metric('containerEfficiency')?.score).toBeNull();
  });
});

// ============================================================================
// Spacing evidence, the inline exception, and composite buttons
// ============================================================================

describe('spacingConsistency reads stacked grids, innermost row items and real gaps', () => {
  it('three cards side by side, each holding a title + price line, form no grid and score 100', () => {
    const page = [
      el('cards', 'generic', { x: 0, y: 96, width: 1280, height: 128 }, { tagName: 'div' }),
      ...[16, 316, 616].flatMap((x, i) => [
        el(
          `card${i}`,
          'generic',
          { x, y: 100, width: 280, height: 120 },
          { tagName: 'article', parentId: 'cards' }
        ),
        el(
          `title${i}`,
          'heading',
          { x: x + 16, y: 116, width: 120, height: 24 },
          {
            tagName: 'h3',
            parentId: `card${i}`,
          }
        ),
        el(
          `price${i}`,
          'paragraph',
          { x: x + 200, y: 116, width: 60, height: 24 },
          {
            tagName: 'p',
            parentId: `card${i}`,
          }
        ),
      ]),
    ];
    const result = spacingConsistency(page, DESKTOP, rowsAsPainted(page));
    expect(result.rawData?.grids).toEqual([]);
    expect(result.score).toBe(100);
  });

  it('without structure, a wrapper sharing its row band does not delete the row', () => {
    // A zero-padding nav at y 20 holding four evenly spaced buttons at y 20.
    const page = [
      el('nav', 'generic', { x: 0, y: 20, width: 1280, height: 40 }),
      ...[16, 92, 168, 244].map((x, i) =>
        el(`t${i}`, 'button', { x, y: 20, width: 60, height: 40 })
      ),
    ];
    const result = spacingConsistency(page, DESKTOP, rowsAsPainted(page));
    expect(result.rawData?.groupBy).toBe('geometry');
    expect(result.score).toBe(100);
    expect(result.rawData?.gapCount).toBe(3);
  });

  it('an overlap between siblings is not a 0 px gap; it is counted apart', () => {
    // x 16 (to 76), 60 (overlaps the first), then gaps of 16 and 16.
    const page = row('toolbar', [16, 60, 136, 212]);
    const result = spacingConsistency(page, DESKTOP, rowsAsPainted(page));
    expect(result.score).toBe(100);
    expect(result.rawData?.gapCount).toBe(2);
    expect(result.rawData?.overlaps).toBe(1);
  });
});

describe('touchTargetCompliance inline exception and the AAA reading', () => {
  it('links in a redacted paragraph are undetermined, not failing', () => {
    const page = [
      el(
        'para',
        'paragraph',
        { x: 0, y: 0, width: 300, height: 40 },
        { tagName: 'p', text: '[REDACTED]' }
      ),
      el(
        'a1',
        'link',
        { x: 60, y: 2, width: 40, height: 16 },
        { tagName: 'a', parentId: 'para', text: '[REDACTED]' }
      ),
      el(
        'a2',
        'link',
        { x: 60, y: 20, width: 40, height: 16 },
        { tagName: 'a', parentId: 'para', text: '[REDACTED]' }
      ),
      el('ok', 'button', { x: 600, y: 0, width: 48, height: 48 }, { tagName: 'button' }),
    ];
    const result = touchTargetCompliance(page, DESKTOP);
    expect(result.rawData?.undetermined).toEqual(['a1', 'a2']);
    expect(result.rawData?.failing).toEqual([]);
  });

  it('an icon link with no text of its own is not exempted by its parent’s text', () => {
    const page = [
      el(
        'para',
        'paragraph',
        { x: 0, y: 0, width: 300, height: 40 },
        { tagName: 'p', text: 'Contact us' }
      ),
      el(
        'mail',
        'link',
        { x: 60, y: 2, width: 16, height: 16 },
        { tagName: 'a', parentId: 'para', text: '' }
      ),
      el(
        'phone',
        'link',
        { x: 60, y: 20, width: 16, height: 16 },
        { tagName: 'a', parentId: 'para' }
      ),
    ];
    const result = touchTargetCompliance(page, DESKTOP);
    expect(result.rawData?.failing).toEqual(['mail', 'phone']);
    expect(result.score).toBe(0);
  });

  it('through evaluateQuality (mobile), no finding names the AAA size when AA passes', () => {
    const page = [
      el(
        't1',
        'button',
        { x: 16, y: 16, width: 30, height: 30 },
        { tagName: 'button', text: 'One' }
      ),
      el(
        't2',
        'button',
        { x: 100, y: 16, width: 30, height: 30 },
        { tagName: 'button', text: 'Two' }
      ),
    ];
    const report = evaluateQuality(page, { width: 360, height: 740 }, 'mobile');
    const touch = report.metrics.find((m) => m.metricId === 'touchTargetCompliance');
    expect(touch?.score).toBe(100);
    expect(touch?.rawData?.aaa).toMatchObject({ compliant: 0, total: 2 });
    const all = [...report.metrics.flatMap((m) => m.findings), ...report.topIssues];
    for (const f of all) {
      expect(f.message).not.toContain('SC 2.5.5');
      expect(f.message).not.toContain('44x44');
    }
  });
});

describe('the inline exception needs own text and non-link parent text', () => {
  it('an icon link with no own text under an untexted parent fails, it is not undetermined', () => {
    const page = [
      el('toolbar', 'generic', { x: 0, y: 0, width: 300, height: 40 }, { tagName: 'div' }),
      el(
        'i1',
        'link',
        { x: 0, y: 0, width: 16, height: 16 },
        { tagName: 'a', parentId: 'toolbar', text: '' }
      ),
      el(
        'i2',
        'link',
        { x: 0, y: 18, width: 16, height: 16 },
        { tagName: 'a', parentId: 'toolbar', text: '' }
      ),
    ];
    const result = touchTargetCompliance(page, DESKTOP);
    expect(result.rawData?.failing).toEqual(['i1', 'i2']);
    expect(result.rawData?.undetermined).toEqual([]);
    expect(result.score).toBe(0);
  });

  it('a parent made only of links (a footer line) exempts none of them', () => {
    const page = [
      el(
        'footer',
        'paragraph',
        { x: 0, y: 0, width: 400, height: 60 },
        {
          tagName: 'p',
          text: 'Impressum · Datenschutz · AGB',
        }
      ),
      el(
        'l1',
        'link',
        { x: 0, y: 2, width: 70, height: 16 },
        { tagName: 'a', parentId: 'footer', text: 'Impressum' }
      ),
      el(
        'l2',
        'link',
        { x: 0, y: 20, width: 80, height: 16 },
        { tagName: 'a', parentId: 'footer', text: 'Datenschutz' }
      ),
      el(
        'l3',
        'link',
        { x: 0, y: 38, width: 30, height: 16 },
        { tagName: 'a', parentId: 'footer', text: 'AGB' }
      ),
    ];
    const result = touchTargetCompliance(page, DESKTOP);
    expect(result.rawData?.failing).toEqual(['l1', 'l2', 'l3']);
    expect(result.score).toBe(0);
  });

  it('links in a sentence are still exempt', () => {
    const page = [
      el(
        'para',
        'paragraph',
        { x: 0, y: 0, width: 300, height: 40 },
        {
          tagName: 'p',
          text: 'Read the terms and the privacy notice before ordering.',
        }
      ),
      el(
        'terms',
        'link',
        { x: 60, y: 2, width: 40, height: 16 },
        { tagName: 'a', parentId: 'para', text: 'terms' }
      ),
      el(
        'privacy',
        'link',
        { x: 60, y: 20, width: 90, height: 16 },
        {
          tagName: 'a',
          parentId: 'para',
          text: 'privacy notice',
        }
      ),
    ];
    const result = touchTargetCompliance(page, DESKTOP);
    expect(result.rawData?.failing).toEqual([]);
    expect(result.rawData?.exceptions).toEqual({ spacing: 0, inline: 2 });
  });
});

describe('spacingConsistency needs a measured gap and real grid evidence', () => {
  it('a row whose siblings all overlap (an avatar stack) is unmeasured, not 100', () => {
    const page = row('avatars', [16, 46, 76, 106]);
    const result = spacingConsistency(page, DESKTOP, rowsAsPainted(page));
    expect(result.score).toBeNull();
    expect(result.rawData?.unmeasured).toBe('no gap between siblings measured');
    expect(result.rawData?.overlaps).toBe(3);
  });

  it('the uneven-row finding counts only rows that contributed a gap', () => {
    const page = [...row('avatars', [16, 46, 76]), ...row('toolbar', [16, 84, 168, 268], 100)];
    const result = spacingConsistency(page, DESKTOP, rowsAsPainted(page));
    expect(result.findings[0].message).toContain('in 1 of 1 row(s)');
  });

  it('a header over a hero (two equal-count rows) is not a grid', () => {
    // Without structure: logo x16 + login x1180 over hero title x16 + CTA x1100.
    const page = [
      el('logo', 'generic', { x: 16, y: 20, width: 120, height: 40 }),
      el('login', 'button', { x: 1180, y: 20, width: 80, height: 40 }),
      el('hero-title', 'heading', { x: 16, y: 200, width: 600, height: 60 }),
      el('cta', 'button', { x: 1100, y: 200, width: 160, height: 60 }),
    ];
    const result = spacingConsistency(page, DESKTOP, rowsAsPainted(page));
    expect(result.rawData?.grids ?? []).toEqual([]);
    expect(result.score).toBeNull();
  });

  it('two stacked rows of one form group are a grid', () => {
    const FORM = {
      key: 'form#1',
      kind: 'form' as const,
      rect: { x: 0, y: 0, width: 800, height: 200 },
    };
    const page = [
      el(
        'form',
        'generic',
        { x: 0, y: 0, width: 800, height: 200 },
        { tagName: 'form', group: FORM }
      ),
      ...[0, 1].flatMap((r) => [
        el(
          `row${r}`,
          'generic',
          { x: 0, y: r * 60, width: 800, height: 50 },
          {
            tagName: 'div',
            parentId: 'form',
            group: FORM,
          }
        ),
        el(
          `lbl${r}`,
          'label',
          { x: 16, y: r * 60 + 10, width: 80 + r * 40, height: 20 },
          {
            tagName: 'label',
            parentId: `row${r}`,
            group: FORM,
          }
        ),
        el(
          `in${r}`,
          'input',
          { x: 200 + r * 12, y: r * 60 + 5, width: 300, height: 40 },
          {
            tagName: 'input',
            parentId: `row${r}`,
            group: FORM,
          }
        ),
      ]),
    ];
    const result = spacingConsistency(page, DESKTOP, rowsAsPainted(page));
    expect(result.rawData?.grids).toEqual([
      { parentId: 'form', columns: 2, misaligned: 1, flowColumns: 0 },
    ]);
    expect(result.score).toBe(50);
  });
});

describe('a box shadow is a surface only when a layer paints', () => {
  it('an all-transparent shadow is not a surface', () => {
    const cards = [0, 1].map((i) =>
      box(`card${i}`, 16, 16 + i * 220, {
        boxShadow: 'rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0) 0px 0px 0px 0px',
      })
    );
    expect(cardConsistency(cards, DESKTOP).rawData?.cardCount).toBe(0);
  });

  it('a zero-length coloured shadow (Tailwind ring-0, v4 and v3 forms) is not a surface', () => {
    for (const boxShadow of [
      'rgb(17, 24, 39) 0px 0px 0px 0px',
      'rgb(255, 255, 255) 0px 0px 0px 0px, rgb(59, 130, 246) 0px 0px 0px 0px',
    ]) {
      const cards = [0, 1].map((i) => box(`card${i}`, 16, 16 + i * 220, { boxShadow }));
      expect(cardConsistency(cards, DESKTOP).rawData?.cardCount).toBe(0);
    }
  });

  it('an inset shadow with a spread paints', () => {
    const cards = [0, 1].map((i) =>
      box(`card${i}`, 16, 16 + i * 220, { boxShadow: 'rgb(229, 231, 235) 0px 0px 0px 1px inset' })
    );
    expect(cardConsistency(cards, DESKTOP).rawData?.cardCount).toBe(2);
  });

  it('a shadow with one visible layer is a surface', () => {
    const cards = [0, 1].map((i) =>
      box(`card${i}`, 16, 16 + i * 220, {
        boxShadow: 'rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0.1) 0px 1px 3px 0px',
      })
    );
    expect(cardConsistency(cards, DESKTOP).rawData?.cardCount).toBe(2);
  });
});

describe('headingHierarchy with headings all of one level', () => {
  it('two or more headings all of one level are unmeasured', () => {
    const page = [0, 1, 2].map((i) =>
      el(`h${i}`, 'h2', { x: 0, y: i * 100, width: 400, height: 30 }, undefined, {
        fontSize: '24px',
      })
    );
    const result = headingHierarchy(page, DESKTOP);
    expect(result.score).toBeNull();
    expect(result.rawData).toMatchObject({
      unmeasured: 'every heading has the same level',
      headingCount: 3,
    });
  });
});

describe('headingHierarchy reads real SDK-registered headings', () => {
  const box = (i: number) => ({ x: 0, y: i * 100, width: 400, height: 30 });

  it('type "heading" with tagName h1/h2 and heading-N ids is measured, not unmeasured', () => {
    const page = [
      el('heading-1-x', 'heading', box(0), { tagName: 'h1' }, { fontSize: '32px' }),
      el('heading-2-y', 'heading', box(1), { tagName: 'h2' }, { fontSize: '24px' }),
    ];
    const result = headingHierarchy(page, DESKTOP);
    expect(result.rawData?.unmeasured).toBeUndefined();
    expect(result.score).toBe(100);
    expect(result.rawData).toMatchObject({ headingCount: 2, levels: [1, 2] });
  });

  it('reads the level from structure.tagName (case-insensitive)', () => {
    expect(headingLevelOf(el('content-heading-a', 'heading', box(0), { tagName: 'H3' }))).toBe(3);
  });

  it('reads the level from structure.ariaLevel when the tag is not h1-h6', () => {
    expect(
      headingLevelOf(el('content-heading-a', 'heading', box(0), { tagName: 'div', ariaLevel: 4 }))
    ).toBe(4);
  });

  it('reads the level from a heading-N- content id when no structure was collected', () => {
    expect(headingLevelOf(el('heading-2-material-je-projekt', 'heading', box(0)))).toBe(2);
  });

  it('keeps the legacy type and elementId forms', () => {
    expect(headingLevelOf(el('title', 'h5', box(0)))).toBe(5);
    expect(headingLevelOf(el('section-h3', 'heading', box(0)))).toBe(3);
  });

  it('tagName wins over a disagreeing id', () => {
    expect(headingLevelOf(el('heading-4-x', 'heading', box(0), { tagName: 'h2' }))).toBe(2);
  });

  it('an element with no level source is not a heading', () => {
    expect(headingLevelOf(el('content-heading-a', 'heading', box(0), { tagName: 'span' }))).toBe(0);
    expect(headingLevelOf(el('heading-9-x', 'heading', box(0)))).toBe(0);
  });

  it('a legacy h-digit id on a collected non-heading element is not a heading', () => {
    expect(headingLevelOf(el('toggle-h2-details', 'button', box(0), { tagName: 'button' }))).toBe(
      0
    );
  });

  it('an h1-h6 whose computed role was overridden is not a heading', () => {
    expect(headingLevelOf(el('t', 'tab', box(0), { tagName: 'h2', role: 'tab' }))).toBe(0);
  });

  it('a content-discovered h2 with an overriding role is not a heading through its id or type', () => {
    expect(
      headingLevelOf(el('heading-2-x', 'heading', box(0), { tagName: 'h2', role: 'tab' }))
    ).toBe(0);
    expect(headingLevelOf(el('t', 'h2', box(0), { tagName: 'h2', role: 'presentation' }))).toBe(0);
  });

  it('an unknown or differently-cased role token does not override the tag', () => {
    expect(headingLevelOf(el('t', 'heading', box(0), { tagName: 'h2', role: 'x-custom' }))).toBe(2);
    expect(headingLevelOf(el('t', 'heading', box(0), { tagName: 'h2', role: 'Heading' }))).toBe(2);
    expect(headingLevelOf(el('t', 'heading', box(0), { tagName: 'h2', role: 'Tab' }))).toBe(0);
  });

  it('a role="heading" div at the clamped aria-level 6 scores 6', () => {
    expect(
      headingLevelOf(el('t', 'text', box(0), { tagName: 'div', role: 'heading', ariaLevel: 6 }))
    ).toBe(6);
  });

  it('aria-level wins over the tag, as ARIA exposes it', () => {
    expect(headingLevelOf(el('t', 'heading', box(0), { tagName: 'h2', ariaLevel: 3 }))).toBe(3);
  });

  it('a heading-N- id on a non-heading element is not a heading', () => {
    expect(
      headingLevelOf(el('toggle-heading-2-details', 'button', box(0), { tagName: 'button' }))
    ).toBe(0);
  });

  it('role="heading" with no level takes ARIA\'s default level 2', () => {
    expect(
      headingLevelOf(el('page-title', 'text', box(0), { tagName: 'div', role: 'heading' }))
    ).toBe(2);
  });

  it('a skipped level (h1 -> h3) is still penalised', () => {
    const page = [
      el('heading-1-x', 'heading', box(0), { tagName: 'h1' }, { fontSize: '32px' }),
      el('heading-3-y', 'heading', box(1), { tagName: 'h3' }, { fontSize: '20px' }),
    ];
    const result = headingHierarchy(page, DESKTOP);
    // One size check passes, the one level-step check fails.
    expect(result.score).toBe(50);
    expect(result.findings[0]?.message).toContain('Skipped heading level: h1 to h3');
  });
});

describe('saturationConsistency reads a translucent colour as it renders over its painted backdrop', () => {
  const WHITE_BACKDROP = {
    kind: 'color' as const,
    color: 'rgb(255, 255, 255)',
    from: 'canvasDefault' as const,
    groupOpacity: 1,
  };
  const DARK_BACKDROP = {
    kind: 'color' as const,
    color: 'rgb(17, 24, 39)',
    from: 'canvas' as const,
    groupOpacity: 1,
  };
  type Roles = Record<string, { colors: string[] }>;

  const blueFills = (soft: ElementDesignData) => [
    el('f1', 'button', { x: 0, y: 0, width: 10, height: 10 }, undefined, {
      color: 'rgb(255, 255, 255)',
      backgroundColor: 'rgb(59, 130, 246)',
    }),
    el('f2', 'button', { x: 0, y: 0, width: 10, height: 10 }, undefined, {
      color: 'rgb(255, 255, 255)',
      backgroundColor: 'rgb(60, 131, 247)',
    }),
    soft,
  ];
  const soft = (structure?: Parameters<typeof el>[3]) =>
    el('soft', 'generic', { x: 0, y: 0, width: 10, height: 10 }, structure, {
      color: 'rgb(255, 255, 255)',
      backgroundColor: 'rgba(59, 130, 246, 0.6)',
    });

  it('over a white backdrop a translucent fill that stays chromatic is keyed by its rendered colour', () => {
    // rgba(59, 130, 246, 0.6) over white renders rgb(137, 180, 250): OKLab L 0.766, C 0.111 — a fill.
    const result = saturationConsistency(blueFills(soft({ backdrop: WHITE_BACKDROP })), DESKTOP);
    expect((result.rawData?.roles as Roles).fill.colors).toEqual([
      'rgb(59, 130, 246)',
      'rgb(60, 131, 247)',
      'rgb(137, 180, 250)',
    ]);
    expect(result.rawData?.translucentUnresolved).toBe(0);
  });

  it('with no backdrop read, the translucent fill is excluded and counted, not composited over white', () => {
    const result = saturationConsistency(blueFills(soft()), DESKTOP);
    expect((result.rawData?.roles as Roles).fill.colors).toEqual([
      'rgb(59, 130, 246)',
      'rgb(60, 131, 247)',
    ]);
    expect(result.rawData?.translucentUnresolved).toBe(1);
  });

  it('a translucent fill without structure is counted, not scored', () => {
    const page = [
      el('t', 'generic', { x: 0, y: 0, width: 10, height: 10 }, undefined, {
        color: 'rgba(37, 99, 235, 0.5)',
        backgroundColor: 'rgba(59, 130, 246, 0.2)',
      }),
    ];
    const result = saturationConsistency(page, DESKTOP);
    expect(result.score).toBeNull();
    expect(result.rawData?.translucentUnresolved).toBe(2);
    expect((result.rawData?.roles as Roles).fill.colors).toEqual([]);
    expect((result.rawData?.roles as Roles).text.colors).toEqual([]);
  });

  // Review finding A7: counted in distinct colours, as excludedLightBackgrounds is.
  // Review finding R2: one helper; a translucent colour in a faded group renders through it.
  it('a translucent fill in a faded group is read through the backdrop with the group fade', () => {
    const page = [
      el(
        'f',
        'button',
        { x: 0, y: 0, width: 10, height: 10 },
        { backdrop: { ...DARK_BACKDROP, groupOpacity: 0.5 } },
        { color: 'rgb(255, 255, 255)', backgroundColor: 'rgba(59, 130, 246, 0.6)' }
      ),
    ];
    // 0.6 x 0.5 = 0.3 over rgb(17, 24, 39): rgb(29.6, 55.8, 101.1).
    const roles = saturationConsistency(page, DESKTOP).rawData?.roles as Roles;
    expect(roles.fill.colors).toEqual(['rgb(30, 56, 101)']);
  });

  // Review finding F1: an opaque colour in a faded group is faded too.
  it('an opaque fill and a 0.999-alpha fill in one faded group read as one colour', () => {
    const faded = {
      kind: 'color' as const,
      color: 'rgb(17, 24, 40)',
      from: 'ancestor' as const,
      groupOpacity: 0.5,
    };
    const page = ['rgb(59, 130, 246)', 'rgba(59, 130, 246, 0.999)'].map((fill, i) =>
      el(
        `f${i}`,
        'button',
        { x: 0, y: i * 20, width: 10, height: 10 },
        { backdrop: faded },
        {
          color: 'rgb(255, 255, 255)',
          backgroundColor: fill,
        }
      )
    );
    // 0.5 x rgb(59, 130, 246) + 0.5 x rgb(17, 24, 40) = rgb(38, 77, 143); the
    // 0.999 one lands on the same rounded colour.
    const roles = saturationConsistency(page, DESKTOP).rawData?.roles as Roles;
    expect(roles.fill.colors).toEqual(['rgb(38, 77, 143)']);
  });

  // Review finding F3: a corrupt served map is not trusted.
  it('a translucent fill whose backdrop map is corrupt is unresolved, not read as zeros', () => {
    const page = [
      el(
        'f',
        'button',
        { x: 0, y: 0, width: 10, height: 10 },
        {
          backdrop: {
            ...DARK_BACKDROP,
            groupOpacity: 0.5,
            // A deserialised map with one null entry: it would read as a silent 0.
            map: {
              // type-boundary: the subject is a deserialised map entry the type forbids (null); the reader must reject it at runtime
              m: [null, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0] as unknown as number[],
              c: [8.5, 12, 20, 1],
            },
          },
        },
        { color: 'rgb(255, 255, 255)', backgroundColor: 'rgba(59, 130, 246, 0.6)' }
      ),
    ];
    const result = saturationConsistency(page, DESKTOP);
    expect((result.rawData?.roles as Roles).fill.colors).toEqual([]);
    // The fill and the (opaque, faded-group) white text are both unresolved.
    expect(result.rawData?.translucentUnresolved).toBe(2);
  });

  it('translucentUnresolved counts distinct colours, not elements', () => {
    const page = [0, 1, 2].map((i) =>
      el(`t${i}`, 'button', { x: 0, y: i * 20, width: 10, height: 10 }, undefined, {
        color: 'rgb(255, 255, 255)',
        backgroundColor: 'rgba(59, 130, 246, 0.2)',
      })
    );
    page.push(
      el('u', 'button', { x: 0, y: 80, width: 10, height: 10 }, undefined, {
        color: 'rgb(255, 255, 255)',
        backgroundColor: 'rgba(37, 99, 235, 0.4)',
      })
    );
    expect(saturationConsistency(page, DESKTOP).rawData?.translucentUnresolved).toBe(2);
  });

  it('rgba(59, 130, 246, 0.2) is a pale surface over white and a dark blue fill over a dark backdrop', () => {
    const fill = (backdrop: typeof WHITE_BACKDROP | typeof DARK_BACKDROP) => [
      el(
        't',
        'generic',
        { x: 0, y: 0, width: 10, height: 10 },
        { backdrop },
        {
          color: 'rgb(17, 17, 17)',
          backgroundColor: 'rgba(59, 130, 246, 0.2)',
        }
      ),
    ];
    // Over white: rgb(216, 230, 253), OKLab L above 0.85 with low chroma — excluded.
    expect(
      saturationConsistency(fill(WHITE_BACKDROP), DESKTOP).rawData?.excludedLightBackgrounds
    ).toBe(1);
    // Over rgb(17, 24, 39): rgb(25, 45, 80), dark — a fill, not a light surface.
    const dark = saturationConsistency(fill(DARK_BACKDROP), DESKTOP);
    expect(dark.rawData?.excludedLightBackgrounds).toBe(0);
    expect((dark.rawData?.roles as Roles).fill.colors).toEqual(['rgb(25, 45, 80)']);
  });

  it('one rgba fill over a white and over a dark backdrop is two rendered colours', () => {
    const page = [WHITE_BACKDROP, DARK_BACKDROP].map((backdrop, i) =>
      el(
        `s${i}`,
        'button',
        { x: 0, y: i * 20, width: 10, height: 10 },
        { backdrop },
        {
          color: 'rgb(255, 255, 255)',
          backgroundColor: 'rgba(59, 130, 246, 0.6)',
        }
      )
    );
    const result = saturationConsistency(page, DESKTOP);
    expect((result.rawData?.roles as Roles).fill.colors).toEqual([
      'rgb(137, 180, 250)',
      'rgb(42, 88, 163)',
    ]);
  });

  it('a translucent text colour renders over its own translucent fill over the backdrop', () => {
    // Fill rgba(255, 255, 255, 0.5) over rgb(17, 24, 39) is rgb(136, 139.5, 147);
    // text rgba(37, 99, 235, 0.5) over that is rgb(86.5, 119.25, 191) → rgb(87, 119, 191).
    const page = [
      el(
        't',
        'generic',
        { x: 0, y: 0, width: 10, height: 10 },
        { backdrop: DARK_BACKDROP },
        {
          color: 'rgba(37, 99, 235, 0.5)',
          backgroundColor: 'rgba(255, 255, 255, 0.5)',
        }
      ),
    ];
    const result = saturationConsistency(page, DESKTOP);
    expect((result.rawData?.roles as Roles).text.colors).toEqual(['rgb(87, 119, 191)']);
  });
});

describe('the inline exception reads redacted and truncated parent text as unknown', () => {
  const links = (parentText: string, texts: string[]) => [
    el(
      'para',
      'paragraph',
      { x: 0, y: 0, width: 300, height: 60 },
      { tagName: 'p', text: parentText }
    ),
    ...texts.map((text, i) =>
      el(
        `a${i}`,
        'link',
        { x: 0, y: 2 + i * 18, width: 60, height: 16 },
        { tagName: 'a', parentId: 'para', text }
      )
    ),
  ];

  it('a partly redacted parent made of links is undetermined', () => {
    const result = touchTargetCompliance(
      links('Impressum [REDACTED] AGB', ['Impressum', 'AGB']),
      DESKTOP
    );
    expect(result.rawData?.undetermined).toEqual(['a0', 'a1']);
    expect(result.rawData?.failing).toEqual([]);
  });

  it('a partly redacted sentence with other words is still exempt', () => {
    const result = touchTargetCompliance(
      links('Contact [REDACTED] or read the terms before ordering', ['terms', 'Contact']),
      DESKTOP
    );
    expect(result.rawData?.exceptions).toEqual({ spacing: 0, inline: 2 });
  });

  it('link texts are removed longest first, so a short text inside a longer one leaves nothing', () => {
    // "AGB" removed first would leave "Die  Seite" from "Die AGB Seite"; longest first empties it.
    const result = touchTargetCompliance(
      links('Die AGB Seite AGB', ['AGB', 'Die AGB Seite']),
      DESKTOP
    );
    expect(result.rawData?.failing).toEqual(['a0', 'a1']);
  });

  it('a parent text at the collection cap (truncated) is undetermined', () => {
    const long = 'Impressum ' + 'x'.repeat(290);
    expect(long.length).toBe(300);
    const result = touchTargetCompliance(links(long, ['Impressum', 'AGB']), DESKTOP);
    expect(result.rawData?.undetermined).toEqual(['a0', 'a1']);
  });
});

describe('row gaps are measured from the furthest right edge so far', () => {
  it('a kept wrapper with one nested item does not turn the next gap into a false outlier', () => {
    // Without structure: the wrapper at 92..152 holds one item (96..116), so both stay.
    // From the running right edge the gaps are 16, 16, 16 (one overlap).
    const page = [
      el('t0', 'button', { x: 16, y: 20, width: 60, height: 40 }),
      el('wrap', 'generic', { x: 92, y: 20, width: 60, height: 40 }),
      el('inner', 'generic', { x: 96, y: 21, width: 20, height: 20 }),
      el('t2', 'button', { x: 168, y: 20, width: 60, height: 40 }),
      el('t3', 'button', { x: 244, y: 20, width: 60, height: 40 }),
    ];
    const result = spacingConsistency(page, DESKTOP, rowsAsPainted(page));
    expect(result.rawData).toMatchObject({ gapCount: 3, overlaps: 1 });
    expect(result.score).toBe(100);
  });
});

describe('the inline exception strips redaction from link texts and reads near-cap parents as truncated', () => {
  const links = (parentText: string, texts: string[]) => [
    el(
      'para',
      'paragraph',
      { x: 0, y: 0, width: 300, height: 60 },
      { tagName: 'p', text: parentText }
    ),
    ...texts.map((text, i) =>
      el(
        `a${i}`,
        'link',
        { x: 0, y: 2 + i * 18, width: 60, height: 16 },
        { tagName: 'a', parentId: 'para', text }
      )
    ),
  ];

  it('a links-only parent whose link texts are partly redacted is undetermined, not exempt', () => {
    const result = touchTargetCompliance(
      links('Tel. [REDACTED] Fax [REDACTED]', ['Tel. [REDACTED]', 'Fax [REDACTED]']),
      DESKTOP
    );
    expect(result.rawData?.undetermined).toEqual(['a0', 'a1']);
    expect(result.rawData?.exceptions).toEqual({ spacing: 0, inline: 0 });
  });

  it('a parent text of 299 code points (a cut on whitespace, trimmed) is read as truncated', () => {
    const text = 'Impressum ' + 'x'.repeat(289);
    expect([...text].length).toBe(299);
    const result = touchTargetCompliance(links(text, ['Impressum', 'AGB']), DESKTOP);
    expect(result.rawData?.undetermined).toEqual(['a0', 'a1']);
  });

  it('a parent text cut before a straddling sentinel (290 code points after the trim) is read as truncated', () => {
    // truncateKeepingSentinel drops a sentinel starting past code point 290 whole,
    // leaving at least 291 code points, less one trailing space the trim removes.
    const text = 'Impressum ' + 'x'.repeat(280);
    expect([...text].length).toBe(290);
    const result = touchTargetCompliance(links(text, ['Impressum', 'AGB']), DESKTOP);
    expect(result.rawData?.undetermined).toEqual(['a0', 'a1']);
  });

  it('a parent text of 289 code points cannot be a truncation and is read', () => {
    const text = 'Impressum ' + 'x'.repeat(279);
    expect([...text].length).toBe(289);
    const result = touchTargetCompliance(links(text, ['Impressum', 'AGB']), DESKTOP);
    expect(result.rawData?.exceptions).toEqual({ spacing: 0, inline: 2 });
  });

  it('the mirrored structure-text cap equals the collector’s', () => {
    expect(STRUCTURE_TEXT_CAP_MIRROR).toBe(STRUCTURE_TEXT_MAX);
  });
});

describe('saturationConsistency excludes neutrals by OKLCH chroma and compares relative chroma', () => {
  const swatch = (id: string, color: string, backgroundColor = 'rgba(0, 0, 0, 0)') =>
    el(id, 'generic', { x: 0, y: 0, width: 10, height: 10 }, undefined, { color, backgroundColor });

  it('a token-derived neutral + brand palette has no role with 2 chromatic colours: unmeasured', () => {
    // Slate neutrals rgb(31, 41, 51) and rgb(82, 96, 109) have OKLCH C 0.023 and
    // 0.027; the light backgrounds (OKLab L 0.96-0.98) are excluded surfaces. Only the brand rgb(31, 78, 140)
    // (C 0.115) is chromatic, once as text and once as a fill.
    const page = [
      swatch('t1', 'rgb(31, 78, 140)'),
      swatch('t2', 'rgb(31, 41, 51)'),
      swatch('t3', 'rgb(82, 96, 109)'),
      swatch('f1', 'rgb(255, 255, 255)', 'rgb(31, 78, 140)'),
      swatch('f2', 'rgb(255, 255, 255)', 'rgb(82, 96, 109)'),
      swatch('n1', 'rgb(31, 41, 51)', 'rgb(245, 247, 250)'),
      swatch('n2', 'rgb(31, 41, 51)', 'rgb(234, 241, 251)'),
      swatch('n3', 'rgb(31, 41, 51)', 'rgb(238, 241, 245)'),
    ];
    const result = saturationConsistency(page, DESKTOP);
    expect(result.score).toBeNull();
    expect(result.rawData?.unmeasured).toBe('no colour role has 2+ distinct chromatic colours');
    const roles = result.rawData?.roles as Record<string, { colors: string[] }>;
    expect(roles.text.colors).toEqual(['rgb(31, 78, 140)']);
    expect(roles.fill.colors).toEqual(['rgb(31, 78, 140)']);
    expect(result.rawData?.excludedLightBackgrounds).toBe(3);
  });

  it('two genuinely different brand fills (saturated blue + dull brown) score 61', () => {
    // Relative chroma 0.857 and 0.379: CV 0.387, score 61.
    const page = [
      swatch('blue', 'rgb(255, 255, 255)', 'rgb(37, 99, 235)'),
      swatch('brown', 'rgb(255, 255, 255)', 'rgb(140, 115, 90)'),
    ];
    expect(saturationConsistency(page, DESKTOP).score).toBe(61);
  });
});

describe('rows placed in a grid are judged by their gaps and their columns', () => {
  it('an aligned 3-column grid (label, input, button over 3 rows) scores 100', () => {
    // Gaps per row are 144 and 20: as rows they would score 22.
    const page = [
      el('form', 'generic', { x: 0, y: 0, width: 600, height: 200 }, { tagName: 'form' }),
      ...[0, 1, 2].flatMap((r) => [
        el(
          `row${r}`,
          'generic',
          { x: 0, y: r * 60, width: 600, height: 50 },
          { tagName: 'div', parentId: 'form' }
        ),
        el(
          `lbl${r}`,
          'label',
          { x: 16, y: r * 60 + 10, width: 40, height: 20 },
          { tagName: 'label', parentId: `row${r}` }
        ),
        el(
          `in${r}`,
          'input',
          { x: 200, y: r * 60 + 5, width: 180, height: 40 },
          { tagName: 'input', parentId: `row${r}` }
        ),
        el(
          `btn${r}`,
          'button',
          { x: 400, y: r * 60 + 5, width: 80, height: 40 },
          { tagName: 'button', parentId: `row${r}` }
        ),
      ]),
    ];
    // The label column is wider than its labels: the room before the input is left over.
    const result = spacingConsistency(
      page,
      DESKTOP,
      rowsAsPainted(page, (before) => (before.startsWith('lbl') ? 'free' : 'gap'))
    );
    expect(result.rawData?.grids).toEqual([
      { parentId: 'form', columns: 3, misaligned: 0, flowColumns: 0 },
    ]);
    expect(result.score).toBe(100);
  });
});

describe('a composite button is one holding a rendered registered descendant (rule a only)', () => {
  const BUTTON = {
    paddingTop: '0px',
    paddingBottom: '0px',
    paddingLeft: '16px',
    paddingRight: '16px',
    borderRadius: '4px',
    fontSize: '14px',
  };
  const pair = [0, 1].map((i) =>
    el(
      `b${i}`,
      'button',
      { x: i * 150, y: 0, width: 120, height: 44 },
      { tagName: 'button', text: 'OK' },
      BUTTON
    )
  );

  it('guards against a height-based composite rule: fixed-height h-14 (56 px) and h-11 (44 px) one-line buttons are not composite', () => {
    const page = [
      ...pair,
      el(
        'h14',
        'button',
        { x: 400, y: 0, width: 120, height: 56 },
        { tagName: 'button', text: 'Speichern' },
        BUTTON
      ),
      el(
        'h11',
        'button',
        { x: 600, y: 0, width: 120, height: 44 },
        { tagName: 'button', text: 'Abbrechen' },
        BUTTON
      ),
    ];
    expect(buttonConsistency(page, DESKTOP).rawData?.excluded).toEqual([]);
  });

  it('guards against a height-based composite rule: a 100 px card-button with no registered descendant is not composite', () => {
    const page = [
      ...pair,
      el(
        'card',
        'button',
        { x: 400, y: 0, width: 224, height: 100 },
        { tagName: 'button', text: 'Projekt Nordhafen Lager drei' },
        {
          ...BUTTON,
          paddingTop: '8px',
          paddingBottom: '8px',
        }
      ),
    ];
    const result = buttonConsistency(page, DESKTOP);
    expect(result.rawData?.excluded).toEqual([]);
    expect(result.rawData?.buttonCount).toBe(3);
  });

  it('a button holding a registered icon or label element is composite', () => {
    const page = [
      ...pair,
      el(
        'icon-btn',
        'button',
        { x: 400, y: 0, width: 120, height: 44 },
        { tagName: 'button' },
        BUTTON
      ),
      el(
        'icon',
        'generic',
        { x: 410, y: 12, width: 20, height: 20 },
        { tagName: 'span', parentId: 'icon-btn' }
      ),
    ];
    expect(buttonConsistency(page, DESKTOP).rawData?.excluded).toEqual([
      { elementId: 'icon-btn', reason: 'composite' },
    ]);
  });
});

describe('saturationConsistency reads rendered elements only', () => {
  it('a hidden element’s colour is not counted', () => {
    const swatch = (id: string, backgroundColor: string, hidden = false) =>
      el(
        id,
        'button',
        { x: 0, y: 0, width: 40, height: 20 },
        {
          tagName: 'button',
          ...(hidden ? { visible: false, hiddenReason: 'hidden' as const } : {}),
        },
        { color: 'rgb(255, 255, 255)', backgroundColor }
      );
    const page = [
      swatch('a', 'rgb(59, 130, 246)'),
      swatch('b', 'rgb(60, 131, 247)'),
      swatch('ghost', 'rgb(139, 90, 43)', true),
    ];
    const result = saturationConsistency(page, DESKTOP);
    const roles = result.rawData?.roles as Record<string, { colors: string[] }>;
    expect(roles.fill.colors).toEqual(['rgb(59, 130, 246)', 'rgb(60, 131, 247)']);
    expect(result.score).toBe(100);
  });
});

describe('a shadow whose colour cannot be read makes no surface', () => {
  it('color-mix() and var() shadow colours are counted unreadable, not drawn in the text colour', () => {
    const cards = [
      box('mix', 16, 16, { boxShadow: 'color-mix(in srgb, red 50%, blue) 0px 4px 8px 0px' }),
      box('var', 16, 236, { boxShadow: 'var(--shadow-colour) 0px 4px 8px 0px' }),
    ];
    const result = cardConsistency(cards, DESKTOP);
    expect(result.rawData?.cardCount).toBe(0);
    expect(result.rawData?.shadowUnreadable).toBe(2);
  });
});

describe('a flow column (left edge = previous right edge + a constant gap) is not judged for alignment', () => {
  const NAME_WIDTHS = [80, 120, 60, 100];
  const listRows = (withPrice: boolean) => [
    el('list', 'generic', { x: 0, y: 0, width: 600, height: 240 }, { tagName: 'ul' }),
    ...NAME_WIDTHS.flatMap((w, r) => [
      el(
        `li${r}`,
        'list-item',
        { x: 0, y: r * 50, width: 600, height: 40 },
        { tagName: 'li', parentId: 'list' }
      ),
      el(
        `name${r}`,
        'label',
        { x: 16, y: r * 50 + 10, width: w, height: 20 },
        { tagName: 'span', parentId: `li${r}` }
      ),
      el(
        `badge${r}`,
        'badge',
        { x: 16 + w + 8, y: r * 50 + 10, width: 40, height: 20 },
        {
          tagName: 'span',
          parentId: `li${r}`,
        }
      ),
      ...(withPrice
        ? [
            el(
              `price${r}`,
              'paragraph',
              { x: 400, y: r * 50 + 10, width: 80, height: 20 },
              { tagName: 'span', parentId: `li${r}` }
            ),
          ]
        : []),
    ]),
  ];

  it('name + inline badge list items are not a grid, so nothing is misaligned', () => {
    const page = listRows(false);
    const result = spacingConsistency(page, DESKTOP, rowsAsPainted(page));
    expect(result.rawData?.grids ?? []).toEqual([]);
    expect(result.score).toBeNull();
  });

  it('with an aligned price column the grid stays, the badge column is flow, and nothing is penalised', () => {
    const page = listRows(true);
    // The price stands in a track of its own: the room before it is left over.
    const result = spacingConsistency(
      page,
      DESKTOP,
      rowsAsPainted(page, (_, after) => (after.startsWith('price') ? 'free' : 'gap'))
    );
    expect(result.rawData?.grids).toEqual([
      { parentId: 'list', columns: 3, misaligned: 0, flowColumns: 1 },
    ]);
    expect(result.score).toBe(100);
  });
});

describe('inputConsistency reads the rendered height', () => {
  it('inputs of rendered heights 32 and 48 under a computed `auto` height are inconsistent', () => {
    const inputs = [32, 48].map((h, i) =>
      el(
        `in${i}`,
        'input',
        { x: 0, y: i * 60, width: 300, height: h },
        { tagName: 'input' },
        { height: 'auto' }
      )
    );
    // Height CV 0.2 and font size CV 0 (the fixture's 16 px): mean 0.1, 100 - 200 x 0.1 = 80.
    expect(inputConsistency(inputs, DESKTOP).score).toBe(80);
  });
});

describe('excluded light backgrounds are counted as distinct colours', () => {
  it('three elements on one white and one pale-grey background count 2', () => {
    const page = ['rgb(255, 255, 255)', 'rgb(255, 255, 255)', 'rgb(245, 247, 250)'].map((bg, i) =>
      el(`s${i}`, 'generic', { x: 0, y: i * 20, width: 10, height: 10 }, undefined, {
        color: 'rgb(31, 41, 51)',
        backgroundColor: bg,
      })
    );
    expect(saturationConsistency(page, DESKTOP).rawData?.excludedLightBackgrounds).toBe(2);
  });
});

describe('a shifted row of equal-width cells is misaligned, not flow', () => {
  it('3 rows of three 100 px cells, middle row shifted 10 px: every column is misaligned', () => {
    const page = [
      el('table', 'generic', { x: 0, y: 0, width: 600, height: 200 }, { tagName: 'div' }),
      ...[0, 1, 2].flatMap((r) => {
        const shift = r === 1 ? 10 : 0;
        return [
          el(
            `row${r}`,
            'generic',
            { x: 0, y: r * 60, width: 600, height: 50 },
            { tagName: 'div', parentId: 'table' }
          ),
          ...[0, 1, 2].map((c) =>
            el(
              `cell${r}-${c}`,
              'paragraph',
              { x: 16 + shift + c * 120, y: r * 60 + 10, width: 100, height: 20 },
              {
                tagName: 'span',
                parentId: `row${r}`,
              }
            )
          ),
        ];
      }),
    ];
    const result = spacingConsistency(page, DESKTOP, rowsAsPainted(page));
    expect(result.rawData?.grids).toEqual([
      { parentId: 'table', columns: 3, misaligned: 3, flowColumns: 0 },
    ]);
    // No measured row, 3 of 3 columns misaligned: 100 x (1 - 3/3).
    expect(result.score).toBe(0);
  });
});

describe('inputConsistency reads rendered, reachable inputs', () => {
  it('a hidden input’s padding, radius and font no longer affect the CV, and it is reported excluded', () => {
    const FIELD = {
      paddingTop: '8px',
      paddingBottom: '8px',
      borderRadius: '4px',
      fontSize: '16px',
    };
    const page = [
      el('a', 'input', { x: 0, y: 0, width: 300, height: 40 }, { tagName: 'input' }, FIELD),
      el('b', 'input', { x: 0, y: 60, width: 300, height: 40 }, { tagName: 'input' }, FIELD),
      el(
        'ghost',
        'input',
        { x: 0, y: 120, width: 300, height: 40 },
        {
          tagName: 'input',
          visible: false,
          hiddenReason: 'hidden',
        },
        { paddingTop: '2px', paddingBottom: '2px', borderRadius: '16px', fontSize: '12px' }
      ),
    ];
    const result = inputConsistency(page, DESKTOP);
    expect(result.score).toBe(100);
    expect(result.rawData?.excluded).toEqual([{ elementId: 'ghost', reason: 'hidden' }]);
  });
});

describe('an all-zero shadow layer paints nothing, whatever its colour token', () => {
  it('a zero-length layer with an unparseable colour does not raise shadowUnreadable', () => {
    const cards = [0, 1].map((i) =>
      box(`card${i}`, 16, 16 + i * 220, { boxShadow: 'var(--tw-ring-color) 0px 0px 0px 0px' })
    );
    const result = cardConsistency(cards, DESKTOP);
    expect(result.rawData?.cardCount).toBe(0);
    expect(result.rawData?.shadowUnreadable).toBe(0);
  });
});

describe('spacingScaleAdherence judges the lengths somebody set', () => {
  const box = { x: 0, y: 0, width: 100, height: 20 };
  const page = [
    el('auto', 'button', box, undefined, { marginLeft: '409.328px', paddingLeft: '8px' }),
    el('set', 'button', box, undefined, { marginLeft: '13px', paddingLeft: '8px' }),
  ];

  it('an automatic margin is not off the grid, a set one of 13 px is', () => {
    const data = {
      autoMargins: new Map([['auto', ['marginLeft' as const]]]),
      marginsNotReadable: 0,
    };
    const { score, findings, rawData } = spacingScaleAdherence(page, DESKTOP, data);
    expect(Math.round(score ?? 0)).toBe(67);
    expect(findings[0].recommendation).toContain('Off-grid values: 13px.');
    expect(rawData).toMatchObject({ total: 3, autoMargins: 1, marginsNotReadable: 0 });
  });

  it('without page data every margin counts, and it says that nobody asked', () => {
    const { score, rawData } = spacingScaleAdherence(page, DESKTOP);
    expect(score).toBe(50);
    expect(rawData).toMatchObject({ total: 4, autoMargins: 0, marginsNotReadable: null });
  });
});
