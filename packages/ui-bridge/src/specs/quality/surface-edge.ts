/**
 * Surface edges — the raw `border` shorthand reading the quality metrics use
 * to tell a painted surface from a bare box (`isSurface`, `borderUnreadable`
 * in `quality-metrics.ts`), factored out so the style fingerprint
 * (`style-fingerprint.ts` `borderShare`) reads a border the same way. Moving
 * it here changed no metric: the functions are byte-for-byte the ones
 * `quality-metrics.ts` held. Pure, no DOM.
 */

import type { ExtendedComputedStyles } from '../../core/types';
import { isVisibleColor, parseColor } from '../color-utils';

/**
 * What the border reading needs of an element: its `border` shorthand and its
 * text colour (a colourless border is drawn in it). `ElementDesignData` and
 * the comparable snapshot's elements both satisfy it.
 */
export interface BorderedElement {
  styles: Partial<Pick<ExtendedComputedStyles, 'border' | 'color'>>;
}

/** A CSS length's leading number (`12px` -> 12); 0 when it does not parse. */
export function parsePx(value: string): number {
  const n = parseFloat(value);
  return isNaN(n) ? 0 : n;
}

/** Split a CSS value on whitespace outside parentheses (`1px solid rgb(0, 0, 0)` -> 3 tokens). */
export function cssTokens(value: string): string[] {
  const tokens: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of value.trim()) {
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && (ch === ' ' || ch === '\t' || ch === '\n')) {
      if (current) tokens.push(current);
      current = '';
    } else current += ch;
  }
  if (current) tokens.push(current);
  return tokens;
}

const BORDER_STYLES = new Set([
  'none',
  'hidden',
  'dotted',
  'dashed',
  'solid',
  'double',
  'groove',
  'ridge',
  'inset',
  'outset',
]);

/**
 * The `border` shorthand as a surface edge: `visible` (a non-zero width, a
 * drawn style and a visible colour), `none`, or `unreadable`. Unreadable is
 * an empty shorthand (only the shorthand is collected, and a computed
 * shorthand is `""` when the four sides differ, so an empty value says
 * nothing about the border) or a colour that cannot be parsed (the token, or
 * the text colour a colourless or `currentcolor` border falls back to).
 * `currentcolor` is the text colour.
 *
 * Known inflation: ui-bridge-native's `borderToCss` also emits `""` when no
 * border is set at all, and `ExtendedComputedStyles` carries no other border
 * signal to tell the two apart, so on native design data `borderUnreadable`
 * counts borderless candidates too. It stays a count beside the score; it
 * never detects a surface.
 */
export function readBorder(el: BorderedElement): 'visible' | 'none' | 'unreadable' {
  const border = parseBorderShorthand(el);
  if (!border) return 'unreadable';
  const { width, style, colour } = border;
  if (width <= 0 || !style || style === 'none' || style === 'hidden') return 'none';
  // No colour in the shorthand: the border is drawn in the text colour. A
  // colour token that cannot be parsed is unreadable, as for a shadow layer.
  const token = colour?.toLowerCase() === 'currentcolor' ? undefined : colour;
  // A colour that cannot be parsed, whether the token or the text colour it
  // falls back to, is unreadable rather than "no border".
  const c = parseColor(token ?? el.styles.color);
  if (c === null) return 'unreadable';
  return isVisibleColor(c) ? 'visible' : 'none';
}

/**
 * The `border` shorthand's width (`<number>px`), style and colour tokens.
 * Null when the shorthand is absent or empty.
 */
export function parseBorderShorthand(
  el: BorderedElement
): { width: number; style: string; colour: string | undefined } | null {
  const raw: unknown = el.styles.border;
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  let width = 0;
  let style = '';
  const colour: string[] = [];
  for (const token of cssTokens(raw)) {
    const lower = token.toLowerCase();
    if (!style && BORDER_STYLES.has(lower)) style = lower;
    else if (!width && /^[\d.]+px$/.test(lower)) width = parsePx(lower);
    else colour.push(token);
  }
  return { width, style, colour: colour.length > 0 ? colour.join(' ') : undefined };
}

/** Split a CSS list on commas outside parentheses (`box-shadow` layers). */
function cssLayers(value: string): string[] {
  const layers: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of value) {
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      layers.push(current);
      current = '';
    } else current += ch;
  }
  layers.push(current);
  return layers.map((l) => l.trim()).filter((l) => l !== '');
}

/**
 * What a `box-shadow` paints: `visible` when a layer has a visible colour (a
 * layer with no colour token, or a `currentcolor` one, is drawn in the text
 * colour; an unreadable text colour makes the layer unreadable) AND a non-zero
 * length — x or y offset, blur or spread (`inset` still counts); a layer with
 * every length 0 paints nothing, whatever its colour (e.g. Tailwind's ring-0 /
 * shadow-none layers). A layer whose colour token the parser cannot read
 * (`color-mix()`, a `var()` fallback) is never drawn in the text colour: it
 * makes no surface, and when no other layer paints the shadow is `unreadable`
 * (counted, like an unreadable border) — unless every length of that layer is
 * 0, when it paints nothing either way.
 */
export function readShadow(styles: {
  boxShadow?: string;
  color?: string;
}): 'visible' | 'none' | 'unreadable' {
  const shadow: unknown = styles.boxShadow;
  if (typeof shadow !== 'string' || shadow.trim().toLowerCase() === 'none') return 'none';
  let unreadable = false;
  for (const layer of cssLayers(shadow)) {
    let colour: string | undefined;
    let paints = false;
    let unknown = false;
    for (const token of cssTokens(layer)) {
      // `currentcolor` is the text colour, the same as no colour token.
      if (token.toLowerCase() === 'inset' || token.toLowerCase() === 'currentcolor') continue;
      const n = parseFloat(token);
      if (!isNaN(n)) {
        if (n !== 0) paints = true;
      } else if (parseColor(token) !== null) colour = token;
      else unknown = true;
    }
    // A layer with every length 0 paints nothing, readable colour or not.
    if (!paints) continue;
    if (unknown) {
      unreadable = true;
      continue;
    }
    const c = parseColor(colour ?? styles.color ?? '');
    // The text colour a colourless or currentcolor layer falls back to may
    // itself be unreadable (absent on native data, var(), color(display-p3)).
    if (c === null) {
      unreadable = true;
      continue;
    }
    if (isVisibleColor(c)) return 'visible';
  }
  return unreadable ? 'unreadable' : 'none';
}
