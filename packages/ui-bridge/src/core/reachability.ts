/**
 * The ONE hit-test: what the compositor paints at an element's sample points,
 * who owns each point, and whether a user's pointer could reach the element.
 *
 * Two readers fold the same samples:
 *
 * - the registry's visibility verdict (`core/element-state.ts`), which asks
 *   "is any of it painted" and reads an unmeasurable environment as visible;
 * - {@link measureReachability}, the action layer's question: "could a user
 *   have pressed this". It never turns an absent measurement into an answer.
 *   Only a MEASURED cover reads `blocked`; a point it cannot judge makes the
 *   reading `unknown`.
 *
 * Plan `2026-11-06-a-ui-action-counts-as-user-evidence-only-when-a-user-could-have-performed-it`,
 * B-D1 and B-D2.
 */

import { readInteractionBlockers } from './a11y';
import { classList } from './class-name';
import { clipBoxOf, insideClip, type ClipBox } from './clip-box';
import { composedAncestry } from './composed-tree';

/**
 * Sample points used by the occlusion hit-test, as fractions of the
 * element's own box. The centre is FIRST and is always probed; the eight
 * perimeter points are added only for elements large enough that partial
 * occlusion is a distinct outcome (see `OCCLUSION_PERIMETER_MIN_PX`).
 *
 * A single centre probe — which is all this used to do — cannot see PARTIAL
 * occlusion, and partial is the common shape: a floating widget parked in a
 * corner clips the end of a wide label while its centre stays clear, so the
 * element reported `visible: true` while a human could not read its name.
 *
 * Inset from the true edges so a 1px border or a neighbour's touching box
 * doesn't register as covering this one.
 */
const OCCLUSION_SAMPLE_POINTS: ReadonlyArray<readonly [number, number]> = [
  [0.5, 0.5],
  [0.06, 0.06],
  [0.94, 0.06],
  [0.06, 0.94],
  [0.94, 0.94],
  [0.5, 0.06],
  [0.5, 0.94],
  [0.06, 0.5],
  [0.94, 0.5],
];

/**
 * Below this size on BOTH axes, only the centre point is probed.
 *
 * `getElementState` is a hot path — it recomputes live on every `getState()`,
 * and callers iterate the whole registry — so going from one probe to nine
 * unconditionally would be a 9x multiplier on every snapshot. It buys nothing
 * for a 24x24 icon: an overlay covering part of it covers essentially all of
 * it, so the centre already answers correctly. The perimeter samples exist for
 * WIDE or TALL elements, where a corner widget can hide the end of a label
 * while the middle stays clear — which is the defect class this is for.
 *
 * 48px is two minimum WCAG touch targets: below it there is no room for a
 * meaningful partial overlap.
 */
const OCCLUSION_PERIMETER_MIN_PX = 48;

/**
 * `document.elementFromPoint` guarded for environments that don't implement
 * it. jsdom does not, and an unguarded call would throw during any test that
 * snapshots the registry — which would make the hit-test's absence a crash
 * rather than a missing measurement.
 */
export function safeElementFromPoint(
  x: number,
  y: number,
  doc: Document = document
): Element | null {
  try {
    return typeof doc.elementFromPoint === 'function' ? doc.elementFromPoint(x, y) : null;
  } catch {
    return null;
  }
}

/**
 * The two attributes that make an element registered, and what its registry
 * id is: `data-ui-bridge-id` is the id verbatim; `data-ui-bridge-content` (a
 * semantic content element, `react/useAutoRegister`
 * `registerSemanticContentElement`) is the id trimmed — the same string the
 * registry and every snapshot key it by.
 */
const REGISTERED_ANCESTOR_SELECTOR = '[data-ui-bridge-id],[data-ui-bridge-content]';

function registryIdOf(el: Element): string | undefined {
  const id = el.getAttribute('data-ui-bridge-id');
  if (id) return id;
  const content = el.getAttribute('data-ui-bridge-content')?.trim();
  return content ? content : undefined;
}

/**
 * Best-effort identifier for whatever is covering an element. Prefers the
 * UI Bridge registry id of the NEAREST registered ancestor (the hit itself
 * included) — registered by `data-ui-bridge-id` or as content by
 * `data-ui-bridge-content`, whichever is closer — because that is the name
 * every downstream report and assertion speaks, and the name an effect
 * prediction's `coveredBy` matches. A hit on an overlay's padding or an
 * unregistered child therefore still names the overlay. Falls back to a
 * DOM-shaped descriptor so an unregistered overlay is still NAMED rather than
 * reported as an anonymous "something".
 *
 * Exported so a hit-test outside core (a 3D scene's DOM-occlusion pass) names
 * a DOM occluder exactly the way the registry's own visibility verdict does.
 *
 * @example
 * ```ts
 * import { describeOccluder } from '@qontinui/ui-bridge';
 *
 * const hit = document.elementFromPoint(120, 80);
 * if (hit) console.log(describeOccluder(hit)); // e.g. 'toolbar' or 'div.panel'
 * ```
 */
export function describeOccluder(hit: Element): string {
  const el = hit as HTMLElement;
  let registered = el.closest(REGISTERED_ANCESTOR_SELECTOR);
  while (registered) {
    const id = registryIdOf(registered);
    if (id) return id;
    // An empty attribute registers nothing; keep walking outward.
    registered = registered.parentElement?.closest(REGISTERED_ANCESTOR_SELECTOR) ?? null;
  }
  const tag = el.tagName.toLowerCase();
  if (el.id) return `${tag}#${el.id}`;
  // `classList(el)`, never raw `.className`: an SVG element's className is an
  // SVGAnimatedString, and the occluder here is very often exactly that — the
  // widget that motivated this work is an <svg>.
  const cls = classList(el)[0] ?? '';
  return cls ? `${tag}.${cls}` : tag;
}

/** One in-viewport point of an element's box, and what the hit-test answered there. */
export interface HitPoint {
  readonly x: number;
  readonly y: number;
  /** The painted element, or `null` when the hit-test answered nothing. */
  readonly hit: Element | null;
  /** The hit is the element itself or one of its DOM descendants. */
  readonly own: boolean;
  /**
   * An ancestor's overflow cuts the element off at this point. Lazy: the clip
   * walk runs once per sampled element, and only when a fold asks.
   */
  isClipped(): boolean;
  /** The clip box behind {@link isClipped}. */
  clipBox(): ClipBox;
}

/**
 * Adaptive: the centre alone for small elements, the full perimeter for
 * elements big enough to be partially covered in a way a reader would notice.
 */
function samplesPerimeter(rect: DOMRect): boolean {
  return rect.width >= OCCLUSION_PERIMETER_MIN_PX || rect.height >= OCCLUSION_PERIMETER_MIN_PX;
}

/** The box sample points of `rect`, in client pixels: the centre, plus the perimeter when asked. */
function boxPoints(
  rect: DOMRect,
  perimeter = samplesPerimeter(rect)
): Array<readonly [number, number]> {
  const points = perimeter ? OCCLUSION_SAMPLE_POINTS : OCCLUSION_SAMPLE_POINTS.slice(0, 1);
  return points.map(([fx, fy]) => [rect.left + rect.width * fx, rect.top + rect.height * fy]);
}

/**
 * Hit-test `element` at `points` (its box sample points when omitted). A point
 * outside the viewport is dropped: `elementFromPoint` answers null there, which
 * is not evidence of covering.
 */
export function sampleHitPoints(
  element: HTMLElement | SVGElement,
  rect: DOMRect,
  points: ReadonlyArray<readonly [number, number]> = boxPoints(rect)
): HitPoint[] {
  let clip: ClipBox | undefined;
  const clipBox = (): ClipBox => (clip ??= clipBoxOf(element));
  const out: HitPoint[] = [];
  for (const [x, y] of points) {
    if (x < 0 || x >= window.innerWidth || y < 0 || y >= window.innerHeight) continue;
    const hit = safeElementFromPoint(x, y);
    out.push({
      x,
      y,
      hit,
      own: hit !== null && (hit === element || element.contains(hit)),
      clipBox,
      isClipped: () => {
        const { box } = clipBox();
        return box !== null && !insideClip(box, x, y);
      },
    });
  }
  return out;
}

/** Why a point, or the whole element, could not be judged. */
export type UnmeasuredArm =
  | 'zero-rect'
  | 'no-hit-test'
  | 'null-hit'
  | 'shadow-host'
  | 'canvas-layer'
  | 'pointer-events-none'
  | 'visually-hidden'
  | 'embedding-frame'
  | 'no-sample-point';

/** A sampled point nothing could be concluded from. */
export interface UnmeasuredPoint {
  readonly x: number;
  readonly y: number;
  readonly arm: UnmeasuredArm;
}

/**
 * Whether a user's pointer could reach an element, as measured:
 *
 * - `reachable`: at least one sample point is owned by the target, so a
 *   partial cover is still reachable;
 * - `blocked`: at least one in-clip point was sampled and EVERY in-clip point
 *   is covered by another element. `occludedBy` names the one covering most. A
 *   control a label can stand in for is judged by its labels too
 *   ({@link measureReachability});
 * - `clipped`: every sampled point is cut off by an ancestor's overflow;
 * - `off-screen`: the box (or the aimed point) is outside the viewport;
 * - `unknown`: no owned point and at least one that could not be judged. `arm`
 *   says why. Never read it as clear, nor as covered.
 */
export type ReachabilityReading = {
  readonly unmeasured: readonly UnmeasuredPoint[];
  /** How many points were hit-tested: 0 when the box alone decided. */
  readonly sampled: number;
} & (
  | { readonly verdict: 'reachable' | 'clipped' | 'off-screen' }
  | { readonly verdict: 'blocked'; readonly occludedBy: string; readonly occludedPct: number }
  | { readonly verdict: 'unknown'; readonly arm: UnmeasuredArm }
);

const INTERACTIVE_CONTENT = 'a[href], button, input, select, textarea, summary, [tabindex]';

/** The labels whose press activates `element` (`HTMLInputElement.labels` and its siblings). */
function labelsOf(element: Element): HTMLLabelElement[] {
  const labels = (element as Partial<HTMLInputElement>).labels;
  return labels ? Array.from(labels) : [];
}

/** Whether a press on `node` counts as one on `label` around it: a link or a button inside keeps its own. */
function passesToLabel(node: Element, label: Element): boolean {
  const interactive = node.closest(INTERACTIVE_CONTENT);
  return interactive === null || interactive === label || !label.contains(interactive);
}

/**
 * Who owns an in-clip, non-null, non-own hit. The path is COMPOSED:
 * `document.elementFromPoint` retargets a hit inside a shadow tree to its host,
 * so a host on the target's own path says nothing about what is painted there.
 *
 * Canvases stacked in one parent are layers of one drawing surface (xterm draws
 * its links on a canvas over its text). The surface may listen on their parent,
 * where a press on any layer lands, or on one layer, and which is unknowable.
 */
function foreignHitOwner(
  element: Element,
  hit: Element,
  path: readonly Element[]
): 'owned' | 'covered' | 'shadow-host' | 'canvas-layer' {
  if (path.includes(hit)) {
    const crossesShadow = hit.shadowRoot !== null || !hit.contains(element);
    return crossesShadow ? 'shadow-host' : 'owned';
  }
  // A light node slotted into the target's own shadow tree is its composed
  // descendant, though `contains` does not see it.
  if (composedAncestry(hit).includes(element)) return 'owned';
  const pressesLabel = (label: Element) => label.contains(hit) && passesToLabel(hit, label);
  if (labelsOf(element).some(pressesLabel)) return 'owned';
  // The other way round: a label's transparent control drawn over its text. A
  // press there activates the control the label stands for.
  const label = element.closest('label');
  if (label?.control === hit && passesToLabel(element, label)) return 'owned';
  if (
    element instanceof HTMLCanvasElement &&
    hit instanceof HTMLCanvasElement &&
    hit.parentElement === element.parentElement
  ) {
    return 'canvas-layer';
  }
  return 'covered';
}

/**
 * Whether the page is embedded in another document. What that page paints over
 * the frame is outside this document's hit-test, so an owned point in here is
 * not proof a user can reach it.
 */
export function isEmbedded(): boolean {
  return window.parent !== window;
}

/** How a caller would press the element {@link measureReachability} judges. */
export interface PressAim {
  /** The one client point pressed; unset, anywhere on the box. */
  readonly point?: { readonly x: number; readonly y: number };
  /**
   * The press activates the element, which a press on its label does as well. A
   * right-click or a double-click does not: a label passes on one `click`.
   */
  readonly viaLabel?: boolean;
}

/**
 * Measure whether a user's pointer could reach `element`: at `aim.point` alone
 * when given, else at its box sample points. Reads only; see
 * {@link ReachabilityReading} for the verdicts.
 */
export function measureReachability(
  element: HTMLElement | SVGElement,
  aim: PressAim = {}
): ReachabilityReading {
  const reading = measureBox(element, aim.point);
  // An aimed press lands on the point, not on a label.
  if (aim.point || reading.verdict === 'reachable' || reading.verdict === 'unknown') {
    return reading;
  }
  const { width, height } = element.getBoundingClientRect();
  const visuallyHidden = width <= 1 && height <= 1;
  if (reading.verdict !== 'blocked' && !visuallyHidden) return reading;

  const labels = aim.viaLabel ? labelsOf(element).map((label) => measureReachability(label)) : [];
  // In a frame or a shadow root an uncovered label reads `unknown`. Any other
  // `unknown` is a label no one can press: not rendered, or `pointer-events: none`.
  const clear = labels.find(
    (r) =>
      r.verdict === 'reachable' ||
      (r.verdict === 'unknown' && (r.arm === 'embedding-frame' || r.arm === 'shadow-host'))
  );
  if (clear) return clear;
  if (!visuallyHidden) return reading;
  // A visually hidden control is clipped to nothing, so a neighbour's text at its
  // pixel covers nothing a user would press. What covers its label does, or with
  // no label what covers all of the box it sits in.
  const parent = element.parentElement;
  const standIns = labels.length > 0 ? labels : parent ? [measureReachability(parent)] : [];
  return (
    standIns.find((r) => r.verdict === 'blocked') ?? {
      verdict: 'unknown',
      arm: 'visually-hidden',
      unmeasured: [],
      sampled: 0,
    }
  );
}

/** {@link measureReachability} by the element's own box. */
function measureBox(
  element: HTMLElement | SVGElement,
  aim: PressAim['point']
): ReachabilityReading {
  const rect = element.getBoundingClientRect();
  let samples: HitPoint[] = [];
  const unknown = (arm: UnmeasuredArm, unmeasured: UnmeasuredPoint[] = []) =>
    ({ verdict: 'unknown', arm, unmeasured, sampled: samples.length }) as const;

  if (rect.width === 0 || rect.height === 0) return unknown('zero-rect');
  if (typeof document.elementFromPoint !== 'function') return unknown('no-hit-test');
  // A node of another document (inside an iframe): its box is in that frame's
  // coordinates, so a hit-test in this one would judge an unrelated point.
  if (element.ownerDocument !== document) return unknown('embedding-frame');

  samples = sampleHitPoints(element, rect, aim ? [[aim.x, aim.y]] : undefined);
  // A small box is judged by its centre alone, where a corner badge can sit: look
  // at the rest of it before calling it covered.
  if (!aim && !samplesPerimeter(rect) && !samples.some((point) => point.own)) {
    samples = sampleHitPoints(element, rect, boxPoints(rect, true));
  }
  if (samples.length === 0) {
    const boxOutside =
      rect.right <= 0 ||
      rect.bottom <= 0 ||
      rect.left >= window.innerWidth ||
      rect.top >= window.innerHeight;
    return aim || boxOutside
      ? { verdict: 'off-screen', unmeasured: [], sampled: 0 }
      : unknown('no-sample-point');
  }

  const path = composedAncestry(element);
  const unmeasured: UnmeasuredPoint[] = [];
  const blame = new Map<string, number>();
  let owned = 0;
  let covered = 0;
  let clipped = 0;
  for (const point of samples) {
    if (point.own) {
      owned++;
      continue;
    }
    if (point.isClipped()) {
      clipped++;
      continue;
    }
    if (point.hit === null) {
      unmeasured.push({ x: point.x, y: point.y, arm: 'null-hit' });
      continue;
    }
    const owner = foreignHitOwner(element, point.hit, path);
    if (owner === 'owned') {
      owned++;
    } else if (owner !== 'covered') {
      unmeasured.push({ x: point.x, y: point.y, arm: owner });
    } else {
      covered++;
      const who = describeOccluder(point.hit);
      blame.set(who, (blame.get(who) ?? 0) + 1);
    }
  }

  if (owned > 0) {
    return isEmbedded()
      ? unknown('embedding-frame', unmeasured)
      : { verdict: 'reachable', unmeasured, sampled: samples.length };
  }
  if (clipped === samples.length) {
    return { verdict: 'clipped', unmeasured, sampled: samples.length };
  }
  // The hit-test skips a `pointer-events: none` node, so the sibling beneath it
  // is an artefact, not a cover.
  if (readInteractionBlockers(element).pointerEventsNone) {
    return unknown('pointer-events-none', unmeasured);
  }
  if (unmeasured.length > 0) return unknown(unmeasured[0].arm, unmeasured);

  const [occludedBy] = [...blame].reduce((worst, next) => (next[1] > worst[1] ? next : worst));
  return {
    verdict: 'blocked',
    occludedBy,
    occludedPct: Math.round((covered / (samples.length - clipped)) * 100),
    unmeasured,
    sampled: samples.length,
  };
}
