/**
 * Compositing an element's own paint through the backdrop collected for it
 * (`ElementStructure.backdrop`). One helper for every colour metric, so
 * `wcagContrastCompliance` and `saturationConsistency` read a translucent or
 * faded element the same way.
 *
 * Opacity flattens a GROUP: the element's content is composited in isolation
 * (its text over its own fill), and only then is the result faded and
 * composited over what lies beneath. So a caller first builds the element's
 * isolated pixel with {@link sourceOver}, then passes it to
 * {@link throughBackdrop} — never fading text and fill separately.
 */

import type { ElementBackdrop } from '../../core/types';
import { parseColor, type RGBA } from '../color-utils';

/** The `color` arm of a collected backdrop. */
export type ColorBackdrop = Extract<ElementBackdrop, { kind: 'color' }>;

/**
 * `top` over `under`, source-over in straight (non-premultiplied) alpha: any
 * alphas. A fully transparent result is `{0, 0, 0, 0}`.
 */
export function sourceOver(top: RGBA, under: RGBA): RGBA {
  const a = top.a + under.a * (1 - top.a);
  if (a <= 0) return { r: 0, g: 0, b: 0, a: 0 };
  const k = under.a * (1 - top.a);
  return {
    r: (top.r * top.a + under.r * k) / a,
    g: (top.g * top.a + under.g * k) / a,
    b: (top.b * top.a + under.b * k) / a,
    a,
  };
}

/**
 * The opaque pixel the page shows for `paint`, the element's own isolated
 * pixel (straight alpha; its content composited over its own fill, BEFORE its
 * own opacity), drawn through `backdrop`: the group faded by
 * `backdrop.groupOpacity` and composited over `backdrop.color`. `null` when
 * the backdrop colour does not parse.
 */
export function throughBackdrop(backdrop: ColorBackdrop, paint: RGBA): RGBA | null {
  const base = parseColor(backdrop.color);
  if (base === null || base.a < 1) return null;
  const g = Number.isFinite(backdrop.groupOpacity) ? backdrop.groupOpacity : 1;
  return sourceOver({ ...paint, a: paint.a * g }, base);
}
