/**
 * The palette of a page, as the colour metrics compare it (`colorHarmony`,
 * `saturationConsistency`): the hues its rendered elements show. Both read it
 * here, so a near-grey is a neutral to both.
 */

import type { ElementDesignData } from '../../core/types';
import {
  isNeutral,
  isVisibleColor,
  NON_COLOR_VALUES,
  oklch,
  parseColor,
  type RGBA,
} from '../color-utils';
import { isFadedGroup, sourceOver, throughBackdrop } from './backdrop';
import { isRendered } from './geometry';

export type ColourRole = 'text' | 'fill';

/**
 * A light background (OKLab lightness above `LIGHT_BACKGROUND_L`) with chroma
 * below `LIGHT_TINT_MAX_CHROMA` is a near-neutral surface or pale tint, not a
 * fill, so it is excluded (and counted) rather than compared. Lightness alone
 * does not make a colour neutral: bright fills sit above the lightness line
 * with brand-level chroma (Tailwind yellow-400 L 0.861 C 0.173, lime-300
 * L 0.897 C 0.179, cyan-300 L 0.865 C 0.115), while the -50/-100 pale tints stay below
 * the chroma bound (blue-100 C 0.032, amber-100 C 0.058, the bauhaus tints
 * 0.005-0.018; Tailwind v3 values). An absolute bound depends on hue: the
 * sRGB gamut at high lightness is wider for yellow and green, so some -200
 * shades (green-200 C 0.081, amber-200 0.115) are compared as fills while
 * others (orange-200 0.073, sky-200 0.055) stay excluded.
 */
const LIGHT_BACKGROUND_L = 0.85;
const LIGHT_TINT_MAX_CHROMA = 0.08;

/**
 * How a colour of `el` renders, through its collected backdrop
 * (`quality/backdrop.ts`, the helper contrast uses): a fill as the element's
 * group with only that fill; a text colour over the element's own fill (the
 * group flattened first). Null when that needs a backdrop that did not
 * resolve, or the own fill is unreadable. With an own opaque fill and no
 * backdrop, the text is read over that fill alone.
 */
function renderedColour(
  el: ElementDesignData,
  prop: 'color' | 'backgroundColor',
  colour: RGBA
): RGBA | null {
  const backdrop = el.structure?.backdrop?.kind === 'color' ? el.structure.backdrop : null;
  if (prop === 'backgroundColor') return backdrop ? throughBackdrop(backdrop, colour) : null;
  const raw: unknown = el.styles.backgroundColor;
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  const ownFill = parseColor(value);
  if (ownFill === null && (!NON_COLOR_VALUES.has(value) || value === 'currentcolor')) return null;
  const group = ownFill !== null && ownFill.a > 0 ? sourceOver(colour, ownFill) : colour;
  if (backdrop) return throughBackdrop(backdrop, group);
  return ownFill !== null && ownFill.a >= 1 ? group : null;
}

export interface Palette {
  /** The distinct hues of each role, by the `rgb()` they render as. */
  hues: Record<ColourRole, Map<string, RGBA>>;
  /** What is not compared, as the metrics report it. */
  leftOut: {
    /** Distinct pale backgrounds. */
    excludedLightBackgrounds: number;
    /** Distinct raw colours of which the page does not say what they render as. */
    translucentUnresolved: number;
  };
  /** One of the pale backgrounds is a tint of a hue, not white or a light grey. */
  hasPaleTint: boolean;
}

/**
 * Read the palette of the rendered elements. A translucent colour, and any
 * colour in a faded group (`isFadedGroup`), is read as it renders, through the
 * element's collected backdrop (`structure.backdrop`): a fill alone, a text
 * colour over the element's own fill. One whose rendering does not resolve is
 * left out and counted, never composited over an assumed white page. Colours
 * are deduplicated by what they render as, so one translucent colour over two
 * backdrops is two colours. Neutrals (`isNeutral`) and pale backgrounds are
 * left out.
 */
export function readPalette(elements: readonly ElementDesignData[]): Palette {
  const hues: Palette['hues'] = { text: new Map(), fill: new Map() };
  const lightBackgrounds = new Map<string, RGBA>();
  const unresolved = new Set<string>();

  for (const el of elements.filter(isRendered)) {
    for (const prop of ['color', 'backgroundColor'] as const) {
      const parsed = parseColor(el.styles[prop]);
      if (!isVisibleColor(parsed)) continue;
      let shown: RGBA = parsed;
      if (parsed.a < 1 || isFadedGroup(el.structure?.backdrop)) {
        const rendered = renderedColour(el, prop, parsed);
        if (rendered === null) {
          const rgb = `${Math.round(parsed.r)}, ${Math.round(parsed.g)}, ${Math.round(parsed.b)}`;
          unresolved.add(`rgba(${rgb}, ${Math.round(parsed.a * 100) / 100})`);
          continue;
        }
        shown = rendered;
      }
      const key = `rgb(${Math.round(shown.r)}, ${Math.round(shown.g)}, ${Math.round(shown.b)})`;
      if (prop === 'backgroundColor') {
        const { l, c } = oklch(shown);
        if (l > LIGHT_BACKGROUND_L && c < LIGHT_TINT_MAX_CHROMA) {
          lightBackgrounds.set(key, shown);
          continue;
        }
      }
      if (!isNeutral(shown)) hues[prop === 'color' ? 'text' : 'fill'].set(key, shown);
    }
  }

  return {
    hues,
    leftOut: {
      excludedLightBackgrounds: lightBackgrounds.size,
      translucentUnresolved: unresolved.size,
    },
    hasPaleTint: [...lightBackgrounds.values()].some((c) => !isNeutral(c)),
  };
}
