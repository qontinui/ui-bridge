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
 * Whether `backdrop` is a resolved colour whose group is faded: a finite
 * `groupOpacity` below 1, or a served `map` (served only for a faded group,
 * so it wins over a `groupOpacity` that disagrees). The one predicate both
 * contrast and saturationConsistency use to read an element through its
 * backdrop rather than its own fill alone.
 */
export function isFadedGroup(backdrop: ElementBackdrop | undefined): backdrop is ColorBackdrop {
  if (backdrop?.kind !== 'color') return false;
  return (
    (Number.isFinite(backdrop.groupOpacity) && backdrop.groupOpacity < 1) ||
    backdrop.map !== undefined
  );
}

function isFiniteVector(v: unknown, length: number): v is number[] {
  return Array.isArray(v) && v.length === length && v.every((x) => Number.isFinite(x));
}

/**
 * The opaque pixel the page shows for `paint`, the element's own isolated
 * pixel (straight alpha; its content composited over its own fill, BEFORE its
 * own opacity), drawn through `backdrop`: through its exact chain `map` when
 * served (a faded group), else the group faded by `backdrop.groupOpacity` and
 * composited over `backdrop.color` (exact when no faded ancestor paints).
 * `null` when the backdrop colour does not parse, or a served map is not 16 + 4
 * finite numbers.
 */
export function throughBackdrop(backdrop: ColorBackdrop, paint: RGBA): RGBA | null {
  const map = backdrop.map;
  if (map !== undefined) {
    // A served map that is not 16 + 4 finite numbers (a corrupt or truncated
    // deserialisation) is not trusted, and neither is the backdrop: null, so a
    // reader counts it unmeasured rather than reading missing entries as 0.
    const served = map as { m?: unknown; c?: unknown } | null;
    if (!isFiniteVector(served?.m, 16) || !isFiniteVector(served?.c, 4)) return null;
    const v = [paint.r * paint.a, paint.g * paint.a, paint.b * paint.a, paint.a];
    const out = [0, 1, 2, 3].map(
      (i) =>
        map.c[i] +
        map.m[i * 4] * v[0] +
        map.m[i * 4 + 1] * v[1] +
        map.m[i * 4 + 2] * v[2] +
        map.m[i * 4 + 3] * v[3]
    );
    // The chain ends on the opaque canvas or an opaque layer: alpha is 1 up to rounding.
    if (!(out[3] > 0)) return null;
    return { r: out[0] / out[3], g: out[1] / out[3], b: out[2] / out[3], a: 1 };
  }
  const base = parseColor(backdrop.color);
  if (base === null || base.a < 1) return null;
  const g = Number.isFinite(backdrop.groupOpacity) ? backdrop.groupOpacity : 1;
  return sourceOver({ ...paint, a: paint.a * g }, base);
}
