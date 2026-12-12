/**
 * What the React relay's `executeElementAction` does with each request field
 * of `ControlActionRequest`: reads it, or refuses a request that asks for it.
 *
 * The relay is a DOM door of its own: it never calls the HTTP executor, so a
 * field the executor (or the HTTP route around it) applies reaches this door
 * only where it was wired here. A field this door left unread used to be
 * dropped: the request ran without it and answered success, as if it had been
 * honoured. Every field is now one of two kinds, and the record below is typed
 * over every key of `ControlActionRequest`, so a field added to the request
 * type does not compile until it is given one:
 *   - `read`: the relay applies it (`requestId` is echoed on every answer, as
 *     the executor echoes it);
 *   - a refusal reason: the relay cannot honour it, and a request that asks for
 *     it is refused, naming the field and why, before anything runs.
 *
 * A field "asks" when it carries a value other than `undefined`, `null` or
 * `false`: `captureAfter: false` asks for nothing this door would have to do.
 *
 * Plan: 2026-12-08-ui-bridge-element-action-door-parity-follow-ups, Phase 1 item 5.
 */

import type { ControlActionRequest } from '../control/types';

type RelayRequestFieldHandling = 'read' | { readonly refused: string };

export const RELAY_REQUEST_FIELD_HANDLING: Readonly<
  Record<keyof ControlActionRequest, RelayRequestFieldHandling>
> = {
  action: 'read',
  params: 'read',
  waitOptions: 'read',
  fromSnapshotId: 'read',
  requestId: 'read',
  windowLabel: {
    refused: "it names a runner window, which only the runner's control route resolves",
  },
  captureAfter: {
    refused: 'the element-state diff is taken by the HTTP route, not by this door',
  },
  retryOptions: { refused: 'this door runs an action once and retries nothing' },
  waitAfter: { refused: 'this door has no wait for idle after an action' },
  waitAfterTimeout: { refused: 'this door has no wait for idle after an action' },
  waitAfterMinStable: { refused: 'this door has no wait for idle after an action' },
  verifyEffect: { refused: 'this door runs no effect verification' },
  includeResolutionAlternates: {
    refused: 'this door reports no element resolution, so it has no alternates to add',
  },
};

/** Whether a request field's value asks the door for something. */
function asks(value: unknown): boolean {
  return value !== undefined && value !== null && value !== false;
}

/** A request the relay cannot honour in full: the fields it asks for that this door cannot. */
export interface UnhonouredRequestFields {
  readonly fields: string[];
  readonly message: string;
}

/**
 * The request fields `request` asks for that the relay cannot honour, with
 * the message it is refused with; `undefined` when there are none.
 */
export function unhonouredRelayRequestFields(
  request: Record<string, unknown>
): UnhonouredRequestFields | undefined {
  const refused: Array<[string, string]> = [];
  for (const [field, handling] of Object.entries(RELAY_REQUEST_FIELD_HANDLING) as Array<
    [string, RelayRequestFieldHandling]
  >) {
    if (handling !== 'read' && asks(request[field])) refused.push([field, handling.refused]);
  }
  if (refused.length === 0) return undefined;
  const named = refused.map(([field, why]) => `'${field}' (${why})`).join(', ');
  const plural = refused.length > 1;
  return {
    fields: refused.map(([field]) => field),
    message: `The React relay cannot honour the request field${plural ? 's' : ''} ${named}; send the element action without ${plural ? 'them' : 'it'}.`,
  };
}
