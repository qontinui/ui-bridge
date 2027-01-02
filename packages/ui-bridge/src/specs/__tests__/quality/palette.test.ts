/**
 * One palette and one neutral for the colour metrics (`quality/palette.ts`,
 * `isNeutral`): pages that look the same read the same, and a real accent
 * still counts.
 */

import { describe, expect, it } from 'vitest';
import type { ElementDesignData } from '../../../core/types';
import { isNeutral, parseColor, type RGBA } from '../../color-utils';
import { colorHarmony, saturationConsistency } from '../../quality-metrics';
import { DESKTOP, el } from './fixtures';

const BOX = { x: 0, y: 0, width: 10, height: 10 };
const CANVAS = 'rgb(9, 9, 11)';

/** Elements that show the given text colours and fills over one dark page. */
function show(colours: { text?: readonly string[]; fill?: readonly string[] }) {
  const structure: Partial<NonNullable<ElementDesignData['structure']>> = {
    backdrop: { kind: 'color', color: CANVAS, from: 'canvas', groupOpacity: 1 },
  };
  const { text = [], fill = [] } = colours;
  return [
    ...text.map((color, i) => el(`text-${i}`, 'paragraph', BOX, structure, { color })),
    ...fill.map((backgroundColor, i) =>
      el(`fill-${i}`, 'button', BOX, structure, { color: '#000000', backgroundColor })
    ),
  ];
}

function harmony(colours: Parameters<typeof show>[0]) {
  const { score, rawData } = colorHarmony(show(colours), DESKTOP);
  return { score, hues: (rawData?.distinctHues as number | undefined) ?? 0 };
}

const TRUE_GREYS = ['#fafafa', '#a3a3a3', '#737373', '#171717', '#262626'];
/** The cool greys of Tailwind 3 and 4. */
const SLATE = ['#f8fafc', '#94a3b8', '#64748b', '#62748e', '#334155', '#0f172a', '#020617'];
const ACCENTS = ['#f59e0b', '#dc2626', '#16a34a', '#2563eb'];

describe('a near-grey is a grey', () => {
  it.each([
    [0, null],
    [1, 100],
    [2, 100],
    [3, 30],
    [4, 70],
  ])('%i accent(s) read the same on slate as on true greys, and each one counts', (n, score) => {
    const fill = ACCENTS.slice(0, n);
    const onGrey = harmony({ text: TRUE_GREYS, fill });
    expect(onGrey).toEqual({ score, hues: n });
    expect(harmony({ text: SLATE, fill })).toEqual(onGrey);
  });

  it.each([
    ['the earth tone of a shop', 'rgb(140, 115, 90)'],
    ['a dark blue', '#172554'],
    ['a dark green', '#052e16'],
    ['a colour in `oklch()`', 'oklch(0.55 0.2 260)'],
  ])('%s is a hue', (_name, colour) => {
    expect(harmony({ text: SLATE, fill: [colour] })).toEqual({ score: 100, hues: 1 });
  });

  it('both colour metrics take the same colours for hues', () => {
    const colours = [...TRUE_GREYS, ...SLATE, ...ACCENTS, 'rgb(140, 115, 90)', '#172554'];
    for (const colour of colours) {
      const isHue = !isNeutral(parseColor(colour) as RGBA);
      const page = show({ text: [colour] });
      const roles = saturationConsistency(page, DESKTOP).rawData?.roles as Record<
        string,
        { colors: string[] }
      >;
      expect([colour, harmony({ text: [colour] }).hues]).toEqual([colour, isHue ? 1 : 0]);
      expect([colour, roles.text.colors.length]).toEqual([colour, isHue ? 1 : 0]);
    }
  });
});

describe('a colour counts as it shows', () => {
  it('a tint reads the same as `rgba()` and as the colour it makes', () => {
    // 10 % of each accent over the page (9, 9, 11).
    const tints = ['rgba(245, 158, 11, 0.1)', 'rgba(37, 99, 235, 0.1)', 'rgba(22, 163, 74, 0.1)'];
    const opaque = ['rgb(33, 24, 11)', 'rgb(12, 18, 33)', 'rgb(10, 24, 17)'];
    const text = ['#dc2626'];
    expect(harmony({ text, fill: tints })).toEqual({ score: 100, hues: 1 });
    expect(harmony({ text, fill: opaque })).toEqual({ score: 100, hues: 1 });
  });

  it('a pale background is no accent, and is counted', () => {
    const fill = ['#fef3c7', '#dbeafe', '#fee2e2', '#dcfce7'];
    const result = colorHarmony(show({ text: ['#dc2626'], fill }), DESKTOP);
    expect(result).toMatchObject({
      score: 100,
      rawData: { distinctHues: 1, excludedLightBackgrounds: 4 },
    });
  });

  it('a page with pale tints only has no hue, and says why', () => {
    const only = (fill: string[]) => colorHarmony(show({ text: TRUE_GREYS, fill }), DESKTOP);
    expect(only(['#fef3c7', '#dbeafe', '#fee2e2', '#dcfce7'])).toMatchObject({
      score: null,
      rawData: { unmeasured: 'only pale background tints', excludedLightBackgrounds: 4 },
    });
    expect(only(['#ffffff', '#f1f5f9'])).toMatchObject({
      score: null,
      rawData: { unmeasured: 'no non-grey colour', excludedLightBackgrounds: 2 },
    });
  });

  it('a translucent colour over an unknown page is left out, and counted', () => {
    const tint = el('tint', 'button', BOX, undefined, {
      color: '#dc2626',
      backgroundColor: 'rgba(37, 99, 235, 0.4)',
    });
    expect(colorHarmony([tint], DESKTOP)).toMatchObject({
      score: 100,
      rawData: { distinctHues: 1, translucentUnresolved: 1 },
    });
  });

  it('an element that is not rendered shows no colour', () => {
    const hidden = el('hidden', 'button', BOX, { visible: false }, { backgroundColor: '#2563eb' });
    expect(colorHarmony([...show({ fill: ['#dc2626'] }), hidden], DESKTOP).rawData).toMatchObject({
      distinctHues: 1,
    });
  });

  it('hues on both sides of 0 degrees are one', () => {
    // Hue 358 and 2.
    expect(harmony({ fill: ['hsl(358, 80%, 50%)', 'hsl(2, 80%, 50%)'] })).toEqual({
      score: 100,
      hues: 1,
    });
  });
});
