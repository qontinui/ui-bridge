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
