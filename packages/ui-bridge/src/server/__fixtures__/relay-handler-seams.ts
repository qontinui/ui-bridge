/**
 * Test-only typed reach into the seams `createRelayHandlers` hangs on its
 * handlers object (plan `2026-12-07-ui-bridge-test-escape-census-to-zero`, D2).
 *
 * `createRelayHandlers` (`relay-handlers.ts`) attaches `__addRenderLogEntry`,
 * `__addRenderLogEntries` and `__pushChangeEvent` to the object it returns,
 * outside its declared `UIBridgeServerHandlers` type. A test feeding the
 * server-side render log or the change-event buffer used to reach them through
 * `handlers as unknown as Record<string, …>`. These wrappers type each seam's
 * argument as the production seam declares it, and fail loudly — instead of
 * calling `undefined` — when a seam is renamed or removed.
 */

import type { RenderLogEntry } from '../../render-log';
import type { DOMChangeEvent, UIBridgeServerHandlers } from '../types';

function callSeam(handlers: UIBridgeServerHandlers, name: string, arg: unknown): void {
  const seam: unknown = Reflect.get(handlers, name);
  if (typeof seam !== 'function') {
    throw new Error(`createRelayHandlers no longer attaches ${name}`);
  }
  seam.call(handlers, arg);
}

/** `handlers.__addRenderLogEntry(entry)`: one entry into the server-side render log. */
export function addRenderLogEntry(handlers: UIBridgeServerHandlers, entry: RenderLogEntry): void {
  callSeam(handlers, '__addRenderLogEntry', entry);
}

/** `handlers.__addRenderLogEntries(entries)`: several entries into the server-side render log. */
export function addRenderLogEntries(
  handlers: UIBridgeServerHandlers,
  entries: RenderLogEntry[]
): void {
  callSeam(handlers, '__addRenderLogEntries', entries);
}

/** `handlers.__pushChangeEvent(event)`: one event into the change-event buffer. */
export function pushChangeEvent(handlers: UIBridgeServerHandlers, event: DOMChangeEvent): void {
  callSeam(handlers, '__pushChangeEvent', event);
}
