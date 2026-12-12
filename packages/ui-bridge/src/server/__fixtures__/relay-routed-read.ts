/**
 * Test-only typed read body for a relay handler, with the tab routing and
 * recency the relay reads off it (plan
 * `2026-12-10-ui-bridge-test-escape-census-counts-as-never-and-pins-boundaries-per-file`).
 *
 * Over HTTP the relay reads `tabId` / `targetTabId` (`RelayTabRouting`) and
 * `recency` off a read's own body, but several handlers declare a request type
 * that carries neither (`find`'s `FindRequest`, `aiFind`'s query). A test
 * routing such a read used to write the literal `as never`. Here the literal is
 * checked against the handler's own request type plus those keys, then handed
 * on as that request type — an upcast, no cast.
 */

import type { RelayTabRouting, UIBridgeServerHandlers } from '../types';

/** Every handler whose first parameter is an object request. */
type HandlerName = keyof UIBridgeServerHandlers;

/** The declared first parameter of handler `K`. */
export type HandlerRequest<K extends HandlerName> = Parameters<
  NonNullable<UIBridgeServerHandlers[K]>
>[0];

/** What the relay reads off a read body beside the handler's own request. */
export interface RelayReadKeys extends RelayTabRouting {
  recency?: string;
}

/** `request`, checked as `K`'s request plus the relay's routing keys, typed as `K`'s request. */
export function routedRead<K extends HandlerName>(
  _handler: K,
  request: NonNullable<HandlerRequest<K>> & RelayReadKeys
): HandlerRequest<K> {
  return request;
}
