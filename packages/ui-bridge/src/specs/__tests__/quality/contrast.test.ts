/**
 * `wcagContrastCompliance` reads the backdrop the page paints
 * (`structure.backdrop`), never an assumed white page, and scores `null` when
 * nothing, or a majority, could not be measured.
 *
 * Plan: 2026-12-02-wcag-contrast-compliance-resolves-the-painted-backdrop-not-white (Phase 4)
 */

import { describe, expect, it } from 'vitest';
import {
  CONTRAST_UNMEASURED_MAX_SHARE,
  measureElementContrast,
  wcagContrastCompliance,
} from '../../quality/contrast';
import type { ElementBackdrop } from '../../../core/types';
import { isFadedGroup, throughBackdrop, type ColorBackdrop } from '../../quality/backdrop';
import { saturationConsistency } from '../../quality-metrics';
import { DESKTOP, el } from './fixtures';

const rect = { x: 0, y: 0, width: 200, height: 20 };

/** A text element with the given styles and (when given) a collected backdrop. */
function text(id: string, styleOverrides: Record<string, string>, backdrop?: ElementBackdrop) {
  return el(id, 'paragraph', rect, backdrop ? { tagName: 'p', backdrop } : undefined, {
    backgroundColor: 'rgba(0, 0, 0, 0)',
    ...styleOverrides,
  });
}

const dark = (
  color: string,
  from: 'ancestor' | 'canvas' | 'canvasDefault' = 'ancestor',
  groupOpacity = 1
): ElementBackdrop => ({ kind: 'color', color, from, groupOpacity });

describe('wcagContrastCompliance reads the painted backdrop', () => {
  it('light text on a dark painted backdrop passes', () => {
    const result = wcagContrastCompliance(
      [text('t', { color: '#ffffff' }, dark('rgb(18, 18, 18)', 'canvasDefault'))],
      DESKTOP
    );
    expect(result.score).toBe(100);
    expect(result.rawData).toMatchObject({
      passing: 1,
      total: 1,
      unmeasuredCount: 0,
      backdropFrom: { own: 0, ancestor: 0, canvas: 0, canvasDefault: 1 },
    });
  });

  it('the live shape: 2784 transparent elements with rgb(138, 138, 138) text over rgb(17, 24, 39) pass', () => {
    const page = Array.from({ length: 2784 }, (_, i) =>
      text(`t${i}`, { color: 'rgb(138, 138, 138)' }, dark('rgb(17, 24, 39)'))
    );
    const result = wcagContrastCompliance(page, DESKTOP);
    expect(result.score).toBe(100);
    expect(result.findings).toEqual([]);
    expect(result.rawData).toEqual({
      passing: 2784,
      total: 2784,
      unmeasuredCount: 0,
      unmeasuredBy: { ownBackground: 0, image: 0, unparseable: 0, escapes: 0, notRead: 0 },
      backdropFrom: { own: 0, ancestor: 2784, canvas: 0, canvasDefault: 0 },
      unreadableBackground: 0,
    });
  });

  it('the null line is a majority unmeasured: share 0.5 exactly', () => {
    expect(CONTRAST_UNMEASURED_MAX_SHARE).toBe(0.5);
  });

  it('3 measured + 4 notRead is null, naming notRead', () => {
    const page = [
      ...[0, 1, 2].map((i) => text(`m${i}`, { color: '#ffffff' }, dark('rgb(17, 24, 39)'))),
      ...[0, 1, 2, 3].map((i) => text(`u${i}`, { color: '#ffffff' })),
    ];
    const result = wcagContrastCompliance(page, DESKTOP);
    expect(result.score).toBeNull();
    expect(result.findings).toEqual([]);
    expect(result.rawData).toMatchObject({
      passing: 3,
      total: 3,
      unmeasuredCount: 4,
      unmeasuredBy: { notRead: 4 },
    });
    expect(result.rawData?.unmeasured).toBe(
      '4 of 7 text elements (57%) sit over a backdrop that could not be read (notRead 4); a score over the 3 measured would not describe the page.'
    );
  });

  it('4 measured + 3 unmeasured keeps the score and adds an info finding', () => {
    const page = [
      ...[0, 1, 2, 3].map((i) => text(`m${i}`, { color: '#ffffff' }, dark('rgb(17, 24, 39)'))),
      text('e', { color: '#ffffff' }, { kind: 'unmeasured', reason: 'escapes' }),
      text('i', { color: '#ffffff' }, { kind: 'unmeasured', reason: 'image' }),
      text('n', { color: '#ffffff' }),
    ];
    const result = wcagContrastCompliance(page, DESKTOP);
    expect(result.score).toBe(100);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].severity).toBe('info');
    expect(result.findings[0].message).toBe(
      '3 text element(s) were not measured: their backdrop could not be read (image 1, escapes 1, notRead 1).'
    );
    expect(result.rawData).toMatchObject({
      unmeasuredCount: 3,
      unmeasuredBy: { image: 1, escapes: 1, notRead: 1, ownBackground: 0, unparseable: 0 },
    });
  });

  it('at exactly half unmeasured (2 + 2) the score stands', () => {
    const page = [
      text('m0', { color: '#ffffff' }, dark('rgb(17, 24, 39)')),
      text('m1', { color: '#ffffff' }, dark('rgb(17, 24, 39)')),
      text('u0', { color: '#ffffff' }),
      text('u1', { color: '#ffffff' }),
    ];
    const result = wcagContrastCompliance(page, DESKTOP);
    expect(result.score).toBe(100);
    expect(result.rawData?.unmeasured).toBeUndefined();
  });

  it('an own gradient is image, even over an own opaque colour', () => {
    const gradient = 'linear-gradient(rgb(0, 0, 0), rgb(255, 255, 255))';
    const page = [
      text('g', { color: '#ffffff', backgroundImage: gradient }, dark('rgb(17, 24, 39)')),
      text(
        'gc',
        { color: '#ffffff', backgroundColor: 'rgb(0, 0, 0)', backgroundImage: gradient },
        dark('rgb(17, 24, 39)')
      ),
    ];
    expect(page.map((e) => measureElementContrast(e))).toEqual([
      { kind: 'unmeasured', reason: 'image' },
      { kind: 'unmeasured', reason: 'image' },
    ]);
    const result = wcagContrastCompliance(page, DESKTOP);
    expect(result.score).toBeNull();
    expect(result.rawData).toMatchObject({ total: 0, unmeasuredBy: { image: 2 } });
  });

  it('a backdrop colour outside the grammar is unparseable, not white', () => {
    expect(
      measureElementContrast(text('p', { color: '#000000' }, dark('color(display-p3 1 1 1)')))
    ).toEqual({ kind: 'unmeasured', reason: 'unparseable' });
  });

  it('groupOpacity 0.5 fades the foreground before the ratio', () => {
    const white = measureElementContrast(
      text('w', { color: '#ffffff' }, dark('rgb(17, 24, 39)', 'ancestor', 0.5))
    );
    expect(white).toMatchObject({
      kind: 'measured',
      text: { r: 136, g: 139.5, b: 147, a: 1 },
      under: { r: 17, g: 24, b: 39, a: 1 },
      from: 'ancestor',
    });
    expect(white.kind === 'measured' && white.ratio).toBeCloseTo(5.2292, 4);
    // rgb(150, 150, 150) passes at full opacity (6.0:1) and fails faded (2.45:1).
    const grey = (g: number) =>
      wcagContrastCompliance(
        [text('g', { color: 'rgb(150, 150, 150)' }, dark('rgb(17, 24, 39)', 'ancestor', g))],
        DESKTOP
      );
    expect(grey(1).score).toBe(100);
    expect(grey(0.5).score).toBe(0);
  });

  it('a translucent own background is faded by groupOpacity and composited over the backdrop', () => {
    const reading = measureElementContrast(
      text(
        'v',
        { color: 'rgb(255, 255, 255)', backgroundColor: 'rgba(255, 255, 255, 0.5)' },
        dark('rgb(0, 0, 0)', 'ancestor', 0.5)
      )
    );
    // Own 50% white at group 0.5 → 25% white over black: rgb(63.75, 63.75, 63.75).
    // White text over that fill is white; the group at 0.5 over black: rgb(127.5, ...).
    expect(reading).toMatchObject({
      kind: 'measured',
      text: { r: 127.5, g: 127.5, b: 127.5, a: 1 },
      under: { r: 63.75, g: 63.75, b: 63.75, a: 1 },
    });
  });

  // Review finding A2: what is not rendered is not judged.
  it('an unrendered element and one at groupOpacity 0 are skipped, not failed', () => {
    const hidden = el(
      'hidden',
      'paragraph',
      rect,
      { tagName: 'p', visible: false, hiddenReason: 'hidden', backdrop: dark('rgb(17, 24, 39)') },
      { color: 'rgb(17, 24, 39)', backgroundColor: 'rgba(0, 0, 0, 0)' }
    );
    const faded = text('faded', { color: '#ffffff' }, dark('rgb(17, 24, 39)', 'ancestor', 0));
    const shown = text('shown', { color: '#ffffff' }, dark('rgb(17, 24, 39)'));
    expect(measureElementContrast(faded)).toEqual({ kind: 'skipped' });
    const result = wcagContrastCompliance([hidden, faded, shown], DESKTOP);
    expect(result.score).toBe(100);
    expect(result.findings).toEqual([]);
    expect(result.rawData).toMatchObject({ passing: 1, total: 1, unmeasuredCount: 0 });
  });

  // Review finding A3: a faded element with an opaque fill is faded over its backdrop.
  // Review findings A3 + R1: opacity flattens the GROUP (text over its fill), then fades it.
  it('an own opaque fill in a faded group is flattened with its text, then faded over the backdrop', () => {
    const reading = measureElementContrast(
      text(
        'card',
        { color: '#ffffff', backgroundColor: 'rgb(0, 0, 0)' },
        dark('rgb(255, 255, 255)', 'ancestor', 0.5)
      )
    );
    // Group: white text over black = white; at 0.5 over white = white.
    // Fill: black at 0.5 over white = rgb(127.5, 127.5, 127.5).
    expect(reading).toMatchObject({
      kind: 'measured',
      text: { r: 255, g: 255, b: 255, a: 1 },
      under: { r: 127.5, g: 127.5, b: 127.5, a: 1 },
      from: 'ancestor',
    });
    expect(reading.kind === 'measured' && reading.ratio).toBeCloseTo(3.9767, 4);
  });

  it('a disabled button (opacity 0.5, white fill, black text) on a black page passes', () => {
    const button = text(
      'button',
      { color: 'rgb(0, 0, 0)', backgroundColor: 'rgb(255, 255, 255)' },
      dark('rgb(0, 0, 0)', 'ancestor', 0.5)
    );
    const reading = measureElementContrast(button);
    // Group: black over white = black, at 0.5 over black = black. Fill: white at 0.5 over black = 127.5.
    expect(reading).toMatchObject({
      kind: 'measured',
      text: { r: 0, g: 0, b: 0, a: 1 },
      under: { r: 127.5, g: 127.5, b: 127.5, a: 1 },
    });
    expect(reading.kind === 'measured' && reading.ratio).toBeCloseTo(5.2808, 4);
    expect(wcagContrastCompliance([button], DESKTOP).score).toBe(100);
  });

  it('an own opaque fill at groupOpacity 1, or with no backdrop read, is measured on its own', () => {
    const own = { color: '#ffffff', backgroundColor: 'rgb(0, 0, 0)' };
    expect(measureElementContrast(text('a', own, dark('rgb(255, 255, 255)')))).toMatchObject({
      under: { r: 0, g: 0, b: 0, a: 1 },
      from: 'own',
    });
    expect(measureElementContrast(text('b', own))).toMatchObject({ from: 'own' });
    expect(
      measureElementContrast(text('c', own, { kind: 'unmeasured', reason: 'escapes' }))
    ).toMatchObject({ from: 'own' });
  });

  // Review finding F3: a corrupt served map is not trusted.
  it('a backdrop map with a non-finite entry or the wrong shape is unparseable, not zeros', () => {
    const identityish = [0.5, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0];
    const corrupt = (map: object | null): ElementBackdrop => ({
      kind: 'color',
      color: 'rgb(0, 0, 0)',
      from: 'ancestor',
      groupOpacity: 0.5,
      // type-boundary: the subject is a deserialised map the type forbids (a null entry, or no map at all); the reader must reject it at runtime
      map: map as unknown as { m: number[]; c: number[] },
    });
    const withNull = { m: [null, ...identityish.slice(1)], c: [0, 0, 0, 1] };
    const withNaN = { m: identityish, c: [Number.NaN, 0, 0, 1] };
    const short = { m: identityish.slice(0, 15), c: [0, 0, 0, 1] };
    for (const map of [withNull, withNaN, short, null]) {
      expect(
        throughBackdrop(corrupt(map) as ColorBackdrop, { r: 255, g: 255, b: 255, a: 1 })
      ).toBeNull();
      expect(measureElementContrast(text('t', { color: '#ffffff' }, corrupt(map)))).toEqual({
        kind: 'unmeasured',
        reason: 'unparseable',
      });
    }
    const result = wcagContrastCompliance(
      [text('t', { color: '#ffffff' }, corrupt(withNull))],
      DESKTOP
    );
    expect(result.rawData).toMatchObject({ total: 0, unmeasuredBy: { unparseable: 1 } });
  });

  // Review finding N3: one predicate decides "faded" for both metrics.
  it('a served map with groupOpacity 1 is faded for contrast and saturation alike', () => {
    // Fade 0.5 over a black canvas, as a map; the groupOpacity field disagrees.
    const backdrop: ElementBackdrop = {
      kind: 'color',
      color: 'rgb(0, 0, 0)',
      from: 'ancestor',
      groupOpacity: 1,
      map: { m: [0.5, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0], c: [0, 0, 0, 1] },
    };
    const element = text('t', { color: '#ff0000', backgroundColor: 'rgb(200, 100, 50)' }, backdrop);
    expect(isFadedGroup(backdrop)).toBe(true);
    const reading = measureElementContrast(element);
    expect(reading).toMatchObject({
      kind: 'measured',
      from: 'ancestor',
      under: { r: 100, g: 50, b: 25 },
      text: { r: 127.5, g: 0, b: 0 },
    });
    const roles = saturationConsistency([element], DESKTOP).rawData?.roles as {
      text: { colors: string[] };
      fill: { colors: string[] };
    };
    expect(roles.fill.colors).toEqual(['rgb(100, 50, 25)']);
    expect(roles.text.colors).toEqual(['rgb(128, 0, 0)']);
  });

  it('isFadedGroup: a finite groupOpacity below 1, or a map; never an unmeasured backdrop', () => {
    expect(isFadedGroup(dark('rgb(0, 0, 0)', 'ancestor', 0.5))).toBe(true);
    expect(isFadedGroup(dark('rgb(0, 0, 0)', 'ancestor', 1))).toBe(false);
    expect(isFadedGroup(dark('rgb(0, 0, 0)', 'ancestor', Number.NaN))).toBe(false);
    expect(isFadedGroup({ kind: 'unmeasured', reason: 'escapes' })).toBe(false);
    expect(isFadedGroup(undefined)).toBe(false);
  });
});
