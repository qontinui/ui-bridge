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
 * `waitAfter`).
 *
 * When a field ASKS for something:
 *   - a `value` field asks whenever it is sent with a value other than
 *     `undefined` or `null`. `0`, `''` and `{}` are values and ask: a door that
 *     cannot honour the field refuses them rather than guess they mean nothing;
 *   - a `flag` field asks only when it is `true`, as both doors read it
 *     (`=== true`); `false`, or anything else, asks for nothing;
 *   - a `modifier` never asks on its own: `waitAfterTimeout` and
 *     `waitAfterMinStable` only shape the `waitAfter` wait, so without a
 *     `waitAfter` that asks they change nothing on either door, and with one
 *     they are read, or refused with it, by its rule.
 *
 * Plan: 2026-12-08-ui-bridge-element-action-door-parity-follow-ups, Phase 1 item 5.
 */

import type { ControlActionRequest } from './types';

export type ElementActionDoor = 'executor' | 'relay';

type FieldAsks = 'value' | 'flag' | 'modifier';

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
    "it names a runner window, which only the runner's control route resolves (it reads it off the ?windowLabel= query and does not forward it)",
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
  windowLabel: { asks: 'value', executor: WINDOW_LABEL_REFUSED, relay: WINDOW_LABEL_REFUSED },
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
    relay: { refused: 'the React relay has no wait for idle after an action' },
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
  request: Record<string, unknown>,
  door: ElementActionDoor,
  options: { idleDetector: boolean }
): UnhonouredRequestFields | undefined {
  const refused: Array<[string, string]> = [];
  for (const [field, rule] of Object.entries(REQUEST_FIELD_HANDLING) as Array<
    [string, RequestFieldRule]
  >) {
    if (!requestFieldAsks(rule.asks, request[field])) continue;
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
