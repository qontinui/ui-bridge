/**
 * `/design/evaluate` hands the metrics what the page shows beside the
 * registered elements. Each metric has tests of its own with data built by
 * hand. Here the data comes from a DOM, through the function that every
 * transport calls.
 *
 * jsdom lays nothing out, so each element is given a box. The distances are
 * paddings, a length jsdom can read.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { evaluateRegisteredQuality } from '../quality-request';

/** A card with one row: a number, a name without an entry, a state and a time. */
const card = (beforeTime: number): string => `
  <div data-testid="card" data-box="0 0 300 100"
    style="display: flex; flex-direction: row; background-color: white; border-radius: 8px">
    <div data-testid="count" data-box="0 0 40 20">1/4</div>
    <div data-box="40 0 108 20" style="padding-left: 8px">
      <div data-box="48 0 100 20" style="background-color: rgb(238, 238, 238)">Alpha</div>
    </div>
    <div data-box="148 0 48 20" style="padding-left: 8px">
      <div data-testid="state" data-box="156 0 40 20">open</div>
    </div>
    <div data-box="196 0 ${beforeTime + 40} 20" style="padding-left: ${beforeTime}px">
      <div data-testid="time" data-box="${196 + beforeTime} 0 40 20">2h</div>
    </div>
  </div>`;

/** Evaluate a page whose elements with a `data-testid` have an entry. */
function evaluate(html: string) {
  document.body.innerHTML = html;
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-box]'))) {
    const [x, y, width, height] = (el.dataset.box ?? '').split(' ').map(Number);
    el.getBoundingClientRect = () => new DOMRect(x, y, width, height);
  }
  const registered = Array.from(document.querySelectorAll<HTMLElement>('[data-testid]')).map(
    (element) => ({ id: element.dataset.testid ?? '', type: 'generic', element })
  );
  const { metrics } = evaluateRegisteredQuality(registered, {}, null);
  return (id: string): Record<string, unknown> => {
    const metric = metrics.find((m) => m.metricId === id);
    return { metricId: id, score: metric?.score, ...metric?.rawData };
  };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('/design/evaluate reads the page around the registered elements', () => {
  it('a name without an entry stands between its neighbours', () => {
    expect(evaluate(card(8))('spacingConsistency')).toMatchObject({ score: 100, gapCount: 3 });
  });

  it('a wider gap in the same row is still uneven', () => {
    const { score, unevenRows } = evaluate(card(24))('spacingConsistency');
    expect(score).toBeLessThan(60);
    expect(unevenRows).toEqual([{ elementIds: ['count', 'state', 'time'], gaps: [8, 8, 24] }]);
  });

  it('a name without an entry counts in every metric that measures area', () => {
    const metric = evaluate(card(8));
    for (const metricId of [
      'containerEfficiency',
      'viewportUtilization',
      'elementDensity',
      'whitespaceRatio',
      'localDensityBalance',
      'horizontalBalance',
      'verticalBalance',
    ])
      expect(metric(metricId)).toMatchObject({ metricId, paintedWithoutEntry: 1 });
  });

  it('an automatic margin is not a length somebody set', () => {
    const metric = evaluate(
      '<div data-testid="a" data-box="0 0 90 20" style="margin-left: auto; padding-left: 8px">A</div>'
    );
    expect(metric('spacingScaleAdherence')).toMatchObject({ score: 100, autoMargins: 1 });
  });

  it('an element may be called like a member of an object', () => {
    const metric = evaluate(
      `<div data-testid="constructor" data-box="0 0 90 20" style="margin-left: auto">A</div>
       <div data-testid="toString" data-box="0 30 90 20" style="padding-left: 8px">B</div>`
    );
    expect(metric('spacingScaleAdherence')).toMatchObject({ score: 100, autoMargins: 1 });
  });

  it('a grey with a blue tint is no hue beside an accent', () => {
    const metric = evaluate(
      `<div data-testid="text" data-box="0 0 90 20" style="color: rgb(98, 116, 142)">Text</div>
       <div data-testid="word" data-box="0 30 90 20" style="color: rgb(220, 38, 38)">Word</div>`
    );
    expect(metric('colorHarmony')).toMatchObject({ score: 100, distinctHues: 1 });
    expect(metric('saturationConsistency').score).toBeNull();
  });
});
