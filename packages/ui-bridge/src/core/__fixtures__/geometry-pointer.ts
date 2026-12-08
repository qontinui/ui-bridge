/**
 * Test-only: the pointer half of a geometry scene (plan
 * `2026-12-06-game-bridge-followups-scene-adapter`, Phase 1). A host canvas
 * whose rect is NOT at the origin, so a point read off the wrong origin shows,
 * a recorder of every pointer and mouse event the host receives with its
 * client point, and the sequence each pointer verb delivers there.
 */

import type { GeometryPointerVerb } from '../types';
import { makeSceneHost } from './geometry-scene';

/** The pointer host's rect: offset from the viewport origin. */
export const POINTER_HOST_RECT = { x: 30, y: 20, width: 800, height: 600 } as const;

/** The point every reader in these tests answers, from the host's top-left. */
export const POINTER_TARGET = { x: 60, y: 40 } as const;

/** {@link POINTER_TARGET} in viewport coordinates: the host's top-left plus the point. */
export const POINTER_CLIENT = {
  x: POINTER_HOST_RECT.x + POINTER_TARGET.x,
  y: POINTER_HOST_RECT.y + POINTER_TARGET.y,
} as const;

/** The events a pointer verb delivers to the host, in order (`control/pointer-input.ts`). */
const CLICK = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'];
const HOVER = [
  'pointerover',
  'mouseover',
  'pointerenter',
  'mouseenter',
  'pointermove',
  'mousemove',
];
export const POINTER_SEQUENCES: Record<GeometryPointerVerb, string[]> = {
  click: CLICK,
  doubleClick: [...CLICK, ...CLICK, 'dblclick'],
  rightClick: ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'contextmenu'],
  middleClick: ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'auxclick'],
  hover: HOVER,
  hoverClick: [...HOVER, ...CLICK],
};

const RECORDED = [...new Set(Object.values(POINTER_SEQUENCES).flat())];

/** One event the host received: its type and client point. */
export interface HostEvent {
  type: string;
  x: number;
  y: number;
}

/** One event the host received, with the button state it carried. */
export interface HostRecord extends HostEvent {
  /** `MouseEvent.buttons`: 1 while the primary button is down, 0 once released. */
  buttons: number;
  /**
   * `UIEvent.detail`: the click count on mousedown, mouseup, click and
   * dblclick (0 on hover mouse events and on pointer events).
   */
  detail: number;
}

/**
 * A host canvas at {@link POINTER_HOST_RECT}, the events it receives
 * (`events`: type and client point), and the same events (without
 * {@link withMarks} marks) with their `buttons` and `detail` (`records`).
 */
export function makePointerHost(): {
  host: HTMLCanvasElement;
  events: HostEvent[];
  records: HostRecord[];
} {
  const host = makeSceneHost();
  const r = POINTER_HOST_RECT;
  host.getBoundingClientRect = () =>
    ({
      ...r,
      top: r.y,
      left: r.x,
      right: r.x + r.width,
      bottom: r.y + r.height,
      toJSON: () => ({}),
    }) as DOMRect;
  const events: HostEvent[] = [];
  const records: HostRecord[] = [];
  for (const type of RECORDED) {
    host.addEventListener(type, (e) => {
      if (e.target !== host) return;
      const m = e as MouseEvent;
      events.push({ type, x: m.clientX, y: m.clientY });
      records.push({ type, x: m.clientX, y: m.clientY, buttons: m.buttons, detail: m.detail });
    });
  }
  return { host, events, records };
}

/** The events `verb` delivers at {@link POINTER_CLIENT}. */
export function expectedAtTarget(verb: GeometryPointerVerb): HostEvent[] {
  return POINTER_SEQUENCES[verb].map((type) => ({ type, ...POINTER_CLIENT }));
}

/** The reader fields a door must not let overwrite its own `action`, `refusal` and `code`. */
export const CLASHING_FIELDS = {
  action: 'reader-action',
  refusal: 'reader-refusal',
  code: 'reader-code',
  by: 'occluder-wall',
} as const;

/**
 * The event types `events` holds, with each `beforeDispatch` call recorded as
 * `mark`: the order the door runs the reader's hook in, against what it
 * dispatches.
 */
export function withMarks(events: HostEvent[]): { mark: () => void; types: () => string[] } {
  return {
    mark: () => events.push({ type: 'mark', x: 0, y: 0 }),
    types: () => events.map((e) => e.type),
  };
}

const PRESS = ['pointerdown', 'mousedown'];
const RELEASE = ['pointerup', 'mouseup', 'click'];

/**
 * What each verb dispatches with every `beforeDispatch` call recorded as
 * `mark` (see {@link withMarks}): one before the hover's enter chain, one
 * before every press and every release of a click, one before a right or
 * middle click's single group.
 */
export const MARKED_SEQUENCES: Record<GeometryPointerVerb, string[]> = {
  click: ['mark', ...PRESS, 'mark', ...RELEASE],
  doubleClick: [
    'mark',
    ...PRESS,
    'mark',
    ...RELEASE,
    'mark',
    ...PRESS,
    'mark',
    ...RELEASE,
    'dblclick',
  ],
  rightClick: ['mark', ...POINTER_SEQUENCES.rightClick],
  middleClick: ['mark', ...POINTER_SEQUENCES.middleClick],
  hover: ['mark', ...HOVER],
  hoverClick: ['mark', ...HOVER, 'mark', ...PRESS, 'mark', ...RELEASE],
};

/** A {@link HostRecord} at {@link POINTER_CLIENT}. */
export function recordAt(type: string, buttons: number, detail: number): HostRecord {
  return { type, ...POINTER_CLIENT, buttons, detail };
}

/** Press number `n` of a primary click, as the host records it. */
export function pressRecords(n: number): HostRecord[] {
  return [recordAt('pointerdown', 1, 0), recordAt('mousedown', 1, n)];
}

/** The button-up pair that releases press `n` (no `click`, no `dblclick`). */
export function buttonUpRecords(n: number): HostRecord[] {
  return [recordAt('pointerup', 0, 0), recordAt('mouseup', 0, n)];
}
