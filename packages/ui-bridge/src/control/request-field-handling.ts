/**
 * What each element-action door does with each request field of
 * `ControlActionRequest`: reads it, or refuses a request that asks for it.
 *
 * The two SDK doors, the HTTP executor (`DefaultActionExecutor.executeAction`)
 * and the React relay (`executeCommand('executeElementAction', …)`), are DOM
 * doors of their own, and a field either one left unread used to be dropped:
 * the request ran without it and answered success, as if it had been honoured.
 * This one table says, per field and per door, which it is. It is typed over
 * every key of `ControlActionRequest`, so a field added to the request type
 * does not compile until both doors are given a rule for it. A door refuses a
 * field only where it cannot honour it, so the doors differ only where one can
 * do what the other cannot (`verifyEffect`, `includeResolutionAlternates`,
 * `waitAfter`: the relay waits after a component action, not yet after an
 * element action).
 *
 * When a field ASKS for something:
 *   - a `value` field asks whenever it is sent with a value other than
 *     `undefined` or `null`. `0`, `''` and `{}` are values and ask: a door that
 *     cannot honour the field refuses them rather than guess they mean nothing;
 *   - a `flag` field asks only when it is `true`, as both doors read it
 *     (`=== true`); `false`, or anything else, asks for nothing;
 *   - a `window` field (`windowLabel`) asks only for a window other than the
 *     default: `''` and {@link DEFAULT_WINDOW_LABEL} (`'main'`) ask for no
 *     particular window, as the runner reads them, so a `'main'` window scope
 *     stays the bare call it promises to be (`../server/window-scope.ts`);
 *   - a `modifier` never asks on its own: `waitAfterTimeout` and
 *     `waitAfterMinStable` only shape the `waitAfter` wait, so without a
 *     `waitAfter` that asks they change nothing on either door, and with one
 *     they are read, or refused with it, by its rule.
 *
 * Plan: 2026-12-08-ui-bridge-element-action-door-parity-follow-ups, Phase 1 item 5.
 */

import { DEFAULT_WINDOW_LABEL } from '../core/registry';
import type { ControlActionRequest } from './types';

export type ElementActionDoor = 'executor' | 'relay';

type FieldAsks = 'value' | 'flag' | 'window' | 'modifier';

/**
 * `read`: the door applies the field. `read-with-idle-detector`: it applies it
 * when it has an idle detector to wait with, and refuses it otherwise. A
 * `refused` reason: the door cannot honour it, and says why.
 */
type DoorHandling = 'read' | 'read-with-idle-detector' | { readonly refused: string };

interface RequestFieldRule {
  readonly asks: FieldAsks;
  readonly executor: DoorHandling;
  readonly relay: DoorHandling;
}

const READ_ON_BOTH: RequestFieldRule = { asks: 'value', executor: 'read', relay: 'read' };

/** Both doors' reason for refusing a window label. */
const WINDOW_LABEL_REFUSED = {
  refused:
    "this door serves one window; send a window label to the runner's control route, which resolves the window",
};

export const REQUEST_FIELD_HANDLING: Readonly<
  Record<keyof ControlActionRequest, RequestFieldRule>
> = {
  action: READ_ON_BOTH,
  params: READ_ON_BOTH,
  waitOptions: READ_ON_BOTH,
  fromSnapshotId: READ_ON_BOTH,
  // Echoed on every answer, on both doors.
  requestId: READ_ON_BOTH,
  windowLabel: { asks: 'window', executor: WINDOW_LABEL_REFUSED, relay: WINDOW_LABEL_REFUSED },
  captureAfter: {
    asks: 'flag',
    executor: {
      refused:
        'the element-state diff is taken by the HTTP route around the executor (POST /control/element/:id/action), which reads the field before the executor runs',
    },
    relay: {
      refused:
        'the element-state diff is taken by the HTTP route around the executor (POST /control/element/:id/action), not by the relay',
    },
  },
  retryOptions: {
    asks: 'value',
    executor: { refused: 'no door retries an element action' },
    relay: { refused: 'no door retries an element action' },
  },
  waitAfter: {
    asks: 'value',
    executor: 'read-with-idle-detector',
    relay: { refused: "the React relay's element path does not wait for idle after an action yet" },
  },
  waitAfterTimeout: { asks: 'modifier', executor: 'read', relay: 'read' },
  waitAfterMinStable: { asks: 'modifier', executor: 'read', relay: 'read' },
  verifyEffect: {
    asks: 'flag',
    executor: 'read',
    relay: { refused: 'the React relay runs no effect verification' },
  },
  includeResolutionAlternates: {
    asks: 'flag',
    executor: 'read',
    relay: {
      refused: 'the React relay reports no element resolution, so it has no alternates to add',
    },
  },
};

/** Whether a request field's value asks the door for something (module comment). */
export function requestFieldAsks(asks: FieldAsks, value: unknown): boolean {
  switch (asks) {
    case 'value':
      return value !== undefined && value !== null;
    case 'flag':
      return value === true;
    case 'window':
      return (
        value !== undefined && value !== null && value !== '' && value !== DEFAULT_WINDOW_LABEL
      );
    case 'modifier':
      return false;
  }
}

/** A request a door cannot honour in full: the fields it asks for that the door cannot. */
export interface UnhonouredRequestFields {
  readonly fields: string[];
  readonly message: string;
}

/**
 * The request fields `request` asks for that `door` cannot honour, with the
 * message the request is refused with; `undefined` when there are none.
 * `idleDetector` says whether the door has an idle detector to wait with.
 */
export function unhonouredRequestFields(
  request: object,
  door: ElementActionDoor,
  options: { idleDetector: boolean }
): UnhonouredRequestFields | undefined {
  const waitAfter = requestField(request, 'waitAfter');
  // A `waitAfter` that asks is checked for a shape any door could wait on
  // before whether this door can: a shape no wait reads is refused by name on
  // every door, rather than run with a wait that waits for nothing.
  if (requestFieldAsks('value', waitAfter) && !isWaitAfterShape(waitAfter)) {
    return { fields: ['waitAfter'], message: waitAfterShapeRefusal(waitAfter) };
  }
  const refused: Array<[string, string]> = [];
  for (const [field, rule] of Object.entries(REQUEST_FIELD_HANDLING) as Array<
    [string, RequestFieldRule]
  >) {
    if (!requestFieldAsks(rule.asks, requestField(request, field))) continue;
    const handling = rule[door];
    if (handling === 'read') continue;
    if (handling === 'read-with-idle-detector') {
      if (!options.idleDetector) {
        refused.push([field, 'this door has no idle detector to wait with']);
      }
      continue;
    }
    refused.push([field, handling.refused]);
  }
  if (refused.length === 0) return undefined;
  const named = refused.map(([field, why]) => `'${field}' (${why})`).join(', ');
  const plural = refused.length > 1;
  return {
    fields: refused.map(([field]) => field),
    message: `This element-action door cannot honour the request field${plural ? 's' : ''} ${named}. Send the request without ${plural ? 'them' : 'it'}.`,
  };
}

/**
 * A request field, read from any object without a cast: every door's
 * request type (`ControlActionRequest`, a parsed relay payload) is accepted
 * as it is, and a field it does not carry reads `undefined`.
 */
function requestField(request: object, field: string): unknown {
  return Reflect.get(request, field);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/**
 * Whether `value` is a shape `waitAfter` waits on: `'idle'` or another signal
 * name, a non-empty array of signal names, or `{ indicator }`, a CSS selector
 * to wait to disappear. The executor's idle wait reads exactly these.
 */
export function isWaitAfterShape(
  value: unknown
): value is NonNullable<ControlActionRequest['waitAfter']> {
  if (isNonEmptyString(value)) return true;
  if (Array.isArray(value)) return value.length > 0 && value.every(isNonEmptyString);
  if (value !== null && typeof value === 'object') {
    return isNonEmptyString((value as { indicator?: unknown }).indicator);
  }
  return false;
}

/**
 * The refusal of a `waitAfter` that asks for a wait in a shape no wait reads
 * ({@link isWaitAfterShape}), on every door that refuses one.
 */
export function waitAfterShapeRefusal(value: unknown): string {
  return `The request field 'waitAfter' must be 'idle', a signal name, a non-empty array of signal names, or { indicator: '<CSS selector>' } (found ${describeKind(value)}). Send it in one of those shapes, or without it.`;
}

/** The kind of a value, as a refusal names it: never its content. */
function describeKind(value: unknown): string {
  if (Array.isArray(value)) return value.length === 0 ? 'an empty array' : 'an array';
  if (typeof value === 'string') return value.length === 0 ? 'an empty string' : 'a string';
  if (value !== null && typeof value === 'object') return 'an object';
  return typeof value;
}
