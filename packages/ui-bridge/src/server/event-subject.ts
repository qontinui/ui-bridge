import type { BridgeEvent } from '../core/types';

/**
 * The element or component an event is about, for a stream that a client
 * narrowed by id. Most events name it as `elementId` or `componentId`; the
 * registry's `element:*` and `component:*` lifecycle events name it as `id`.
 */
export function eventSubject(event: BridgeEvent): { elementId?: string; componentId?: string } {
  const data = (event.data ?? {}) as { elementId?: string; componentId?: string; id?: string };
  return {
    elementId: data.elementId || (event.type.startsWith('element:') ? data.id : undefined),
    componentId: data.componentId || (event.type.startsWith('component:') ? data.id : undefined),
  };
}
