/**
 * Geometry-backed elements — registry entries with no DOM node of their own.
 *
 * A 3D entity drawn in a WebGL canvas is registered as
 * `registerElement(id, host, { geometry })`: `host` is the canvas it is drawn
 * inside, and `geometry` is a reader returning a {@link GeometryReading} — the
 * entity's projected screen rect and its visibility. Every entity of a scene
 * shares the one host node, so NOTHING about an entity may be read off that
 * node: not its rect, not its visibility, not its tag, role, name, identifier
 * or fingerprint. Ten entities read off one canvas would serialize as ten
 * copies of the canvas.
 *
 * The one thing an entity legitimately inherits from its host is the §4.6
 * redaction boundary: an entity drawn inside a `data-bridge-redact` canvas is
 * inside that boundary, so callers keep scrubbing by `verdictOf(host)`.
 *
 * This module holds the pieces every reader of `RegisteredElement.element`
 * shares: the predicate, the guarded read, the `ElementState` mapping and the
 * identity an entity serializes with.
 */

import { scrubContentByVerdict, type RedactionVerdict, type Scrubbed } from './redaction';
import type {
  ElementBbox,
  ElementIdentifier,
  ElementState,
  GeometryPointerVerb,
  GeometryReading,
  RegisteredElement,
} from './types';

/**
 * The pointer verbs a geometry element with a `pointerTarget` reader
 * dispatches on its host, at the reader's point (plan
 * 2026-12-06-game-bridge-followups-scene-adapter D4). Such a row advertises
 * them when it declares no `actions` of its own.
 */
export const GEOMETRY_POINTER_VERBS: readonly GeometryPointerVerb[] = [
  'click',
  'doubleClick',
  'rightClick',
  'middleClick',
  'hover',
  'hoverClick',
];

/** Whether `action` is one of the {@link GEOMETRY_POINTER_VERBS}. */
export function isGeometryPointerVerb(action: string): action is GeometryPointerVerb {
  return (GEOMETRY_POINTER_VERBS as readonly string[]).includes(action);
}

/**
 * The `tagName` a geometry-backed element's row carries. It has no node, so it
 * has no tag; this names what it is instead of borrowing its host's `canvas`.
 */
export const GEOMETRY_TAG_NAME = 'geometry';

/**
 * The attribute a geometry identifier's selector names. No node carries it:
 * the selector and xpath are distinct per entity and match nothing, so a
 * resolver that tries them finds no node rather than the shared host.
 */
const GEOMETRY_ATTRIBUTE = 'data-ui-bridge-geometry';

/** A registered element that carries a geometry reader. */
export type GeometryRegisteredElement = RegisteredElement & {
  geometry: () => GeometryReading;
};

/**
 * Whether `el` is a geometry-backed element — one whose `element` is a shared
 * host node rather than its own.
 *
 * @example
 * ```ts
 * import { isGeometryElement, getGlobalRegistry } from '@qontinui/ui-bridge';
 *
 * const entry = getGlobalRegistry().getElement('scene:city:plot-7');
 * if (isGeometryElement(entry)) {
 *   console.log(entry.getState().visible);
 * }
 * ```
 */
export function isGeometryElement(
  el: RegisteredElement | null | undefined
): el is GeometryRegisteredElement {
  return typeof el?.geometry === 'function';
}

/**
 * The structural form of {@link isGeometryElement}, for a row typed by its
 * shape rather than as a `RegisteredElement` (a find-filter row, a design or
 * vision source, a forced-hover entry): whether it carries a geometry reader,
 * and so has no node of its own — its `element` is a shared host.
 */
export function isGeometryRow(row: unknown): boolean {
  return (
    typeof row === 'object' &&
    row !== null &&
    typeof (row as { geometry?: unknown }).geometry === 'function'
  );
}

/**
 * The rows a DOM scan may read: every row but a geometry-backed one
 * ({@link isGeometryRow}), in their order. A geometry row (a 3D entity drawn in
 * a canvas) has no DOM node of its own; its `element` is the host canvas,
 * shared by every entity drawn there, so a scan that read it would answer for
 * the canvas once per entity. The relationship tracker would give each entity
 * the canvas's ARIA references. The drag-drop detector would make each entity a
 * drag source or drop zone of its own, labelled from the canvas, whenever the
 * canvas carries `aria-grabbed`, `aria-dropeffect`, `draggable` or a grab
 * cursor, which it can (OrbitControls with `cursorStyle = 'grab'`). And a map
 * from nodes to ids built over the rows would put the last entity's id in place
 * of the canvas's own row, as a relationship's reference target or in a
 * container's `containedDragSources`. A geometry row's relationships and
 * drag-drop roles can still be declared.
 */
export function domRowsOnly<T extends { id: string; element: Element }>(rows: T[]): T[] {
  return rows.filter((row) => !isGeometryRow(row));
}

/**
 * Whether the row under `id` is `element`'s own DOM row: it points at `element`
 * and is not a geometry row ({@link isGeometryElement}), whose `element` is the
 * host it is drawn in, shared by every entity drawn there, while the row is the
 * entity's. It does not ask who registered the row. `useAutoRegister` and the
 * injected seeder ask through this whether a node still holds an id, so that a
 * geometry row registered under an id they gave a canvas never stands for the
 * canvas's own row. Where a read also requires the row to be a scanner's
 * (`origin: 'auto'`), as the hook's `ownsRow` and content discovery's do, it
 * takes the row's `element` for the node without asking this:
 * `registerElement` refuses a geometry row with that origin. Not exported from
 * the package.
 */
export function holdsOwnDomRow(
  registry: { getElement(id: string): RegisteredElement | undefined },
  id: string,
  element: Element
): boolean {
  const holder = registry.getElement(id);
  return holder?.element === element && !isGeometryElement(holder);
}

/**
 * The message a read that needs the element's own node (its styles, its
 * state styles, its design data) answers with for a geometry-backed element.
 * The same on every transport.
 */
export function geometryNoNodeMessage(id: string): string {
  return `Element ${id} is a geometry element (a 3D entity drawn in a canvas): it has no DOM node of its own to read`;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isGeometryReading(value: unknown): value is GeometryReading {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Record<string, unknown>;
  if (typeof r.visible !== 'boolean' || typeof r.inViewport !== 'boolean') return false;
  if (r.rect === null) return true;
  if (typeof r.rect !== 'object' || r.rect === undefined) return false;
  const rect = r.rect as Record<string, unknown>;
  return (
    isFiniteNumber(rect.x) &&
    isFiniteNumber(rect.y) &&
    isFiniteNumber(rect.width) &&
    isFiniteNumber(rect.height)
  );
}

/**
 * One read of `el`'s reader. `null` when the reader threw or returned
 * something that is not a {@link GeometryReading}: there is then no
 * measurement, which {@link geometryElementState} reports as `unmeasured`,
 * never as a default.
 */
export function readGeometry(el: GeometryRegisteredElement): GeometryReading | null {
  try {
    const reading: unknown = el.geometry();
    return isGeometryReading(reading) ? reading : null;
  } catch {
    return null;
  }
}

const ZERO_RECT: ElementState['rect'] = {
  x: 0,
  y: 0,
  width: 0,
  height: 0,
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
};

/**
 * The {@link ElementState} of a geometry-backed element, from one reading.
 *
 * - `rect` maps to the eight-field rect; a `null` rect to an all-zero rect,
 *   which is what a non-rendered DOM node reports.
 * - `visible` is the reading's, except that any `visibilityReason` forces it
 *   `false`: a reason means "not visible", and an `unmeasured` entity must
 *   not read as visible by default.
 * - The interaction fields are fixed: `enabled: true, disabled: false,
 *   ariaDisabled: false, focused: false, ariaBusy: false`. An entity has no
 *   focus and no disabled state of its own.
 * - Nothing is borrowed from the host node: no `computedStyles`, no text.
 * - A `null` reading (the reader threw or returned garbage) is
 *   `visible: false, visibilityReason: 'unmeasured'` with no `inViewport`.
 */
export function geometryElementState(reading: GeometryReading | null): ElementState {
  const interaction = {
    enabled: true,
    disabled: false,
    ariaDisabled: false,
    focused: false,
    ariaBusy: false,
  };
  if (reading === null) {
    return {
      visible: false,
      ...interaction,
      rect: { ...ZERO_RECT },
      visibilityReason: 'unmeasured',
    };
  }
  const { rect } = reading;
  const state: ElementState = {
    visible: reading.visible && reading.visibilityReason === undefined,
    ...interaction,
    rect: rect
      ? {
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          top: rect.y,
          right: rect.x + rect.width,
          bottom: rect.y + rect.height,
          left: rect.x,
        }
      : { ...ZERO_RECT },
    inViewport: reading.inViewport,
  };
  if (reading.visibilityReason !== undefined) state.visibilityReason = reading.visibilityReason;
  if (reading.occludedBy !== undefined) state.occludedBy = reading.occludedBy;
  if (reading.occludedPct !== undefined) state.occludedPct = reading.occludedPct;
  return state;
}

/**
 * The top-level `bbox` a geometry-backed element's row carries, from its
 * state: the state's rect when it has area, else none. A `null` reading rect
 * (an entity off camera) maps to an all-zero rect and so gives no `bbox` —
 * never the host's rect and never a cached one. That is the rule
 * `measureFreshBbox` applies to a fresh DOM measurement (no area, no
 * measurement); a geometry row has no tracker cache to fall back to.
 */
export function geometryBbox(state: Pick<ElementState, 'rect'>): ElementBbox | undefined {
  const { rect } = state;
  if (!(rect.width > 0 && rect.height > 0)) return undefined;
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

/** `s` as a CSS double-quoted string body. */
function cssStringBody(s: string): string {
  return s.replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\a ');
}

/** `s` as an XPath 1.0 string literal (which has no escape character). */
function xpathLiteral(s: string): string {
  if (!s.includes('"')) return `"${s}"`;
  if (!s.includes("'")) return `'${s}'`;
  return `concat(${s
    .split('"')
    .map((part) => `"${part}"`)
    .join(`, '"', `)})`;
}

/**
 * The {@link ElementIdentifier} of the geometry-backed element `id`: a
 * selector and an xpath that are distinct per entity and match no node (no
 * node carries `data-ui-bridge-geometry`). An identifier read off the shared
 * host would give every entity the canvas's selector.
 */
export function geometryIdentifier(id: string): ElementIdentifier {
  return {
    xpath: `//*[@${GEOMETRY_ATTRIBUTE}=${xpathLiteral(id)}]`,
    selector: `[${GEOMETRY_ATTRIBUTE}="${cssStringBody(id)}"]`,
  };
}

/**
 * The fingerprint a geometry-backed element's stable ref carries. It is not a
 * DOM structural hash (there is no node to hash), so it can never equal the
 * host's fingerprint, and it is distinct per entity.
 */
export function geometryFingerprint(id: string): string {
  return `geometry:${id}`;
}

/**
 * The text a geometry-backed element is known by: its registered label, else
 * its id. Never its host's text or `aria-label`.
 */
export function geometryName(el: RegisteredElement): string {
  return el.label ?? el.id;
}

/**
 * The `entityKind` field a geometry-backed row carries, scrubbed by `verdict`
 * (the host's §4.6 verdict, as `label` is): `{ entityKind }`, or `{}` for a
 * row registered without one and for every DOM row. Spread into a row.
 */
export function geometryEntityKindField(
  el: RegisteredElement,
  verdict: RedactionVerdict
): { entityKind?: Scrubbed<string> } {
  if (!isGeometryElement(el) || el.entityKind === undefined) return {};
  const entityKind = scrubContentByVerdict(el.entityKind, verdict);
  return entityKind === undefined ? {} : { entityKind };
}
