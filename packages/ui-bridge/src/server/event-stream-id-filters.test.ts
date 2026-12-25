/**
 * Which `action:*` events reach a WebSocket or SSE client that narrowed its
 * stream by id: an event scoped to an element or a component only when the
 * client named that element or component.
 */
import { describe, expect, it } from 'vitest';
import type { BridgeEvent } from '../core/types';
import { SSEManager } from './sse-handler';
import type { UIBridgeServerHandlers } from './types';
import { UIBridgeWSHandler, type WebSocketLike } from './websocket-handler';

function event(data: Record<string, unknown>): BridgeEvent {
  return { type: 'action:completed', timestamp: 1, data } as BridgeEvent;
}
const onElement = event({ elementId: 'a', action: 'click' });
const onComponent = event({ componentId: 'form', action: 'submit' });
const onNeither = event({ note: 'x' });

/** Which of `events` a WebSocket client subscribed with `ids` receives. */
function overWebSocket(ids: { elementIds?: string[]; componentIds?: string[] }) {
  const handler = new UIBridgeWSHandler({} as UIBridgeServerHandlers, { log: () => {} });
  const sent: string[] = [];
  const ws: WebSocketLike = {
    readyState: 1,
    send: (data: string) => void sent.push(data),
    close() {},
    onmessage: null,
    onclose: null,
    onerror: null,
  };
  handler.handleConnection(ws);
  ws.onmessage!({
    data: JSON.stringify({
      type: 'subscribe',
      id: 'm1',
      timestamp: 0,
      payload: { events: ['action:completed'], ...ids },
    }),
  });
  return [onElement, onComponent, onNeither].map((e) => {
    const before = sent.length;
    handler.broadcastEvent(e);
    return sent.length > before;
  });
}

/** Which of `events` an SSE client with `elementFilter` receives. */
function overSse(elementFilter?: string) {
  const manager = new SSEManager();
  const sent: string[] = [];
  manager.addClient(
    (data) => {
      sent.push(data);
      return true;
    },
    () => {},
    undefined,
    elementFilter
  );
  const received = [onElement, onComponent, onNeither].map((e) => {
    const before = sent.length;
    manager.broadcast(e);
    return sent.length > before;
  });
  manager.dispose();
  return received;
}

describe('an id-narrowed event stream', () => {
  it.each([
    // subscription, [element 'a' event, component 'form' event, event of neither]
    ['no ids', {}, [true, true, true]],
    ["elementIds ['a']", { elementIds: ['a'] }, [true, false, true]],
    ["elementIds ['b']", { elementIds: ['b'] }, [false, false, true]],
    ["componentIds ['form']", { componentIds: ['form'] }, [false, true, true]],
    ["componentIds ['other']", { componentIds: ['other'] }, [false, false, true]],
    ['both', { elementIds: ['a'], componentIds: ['form'] }, [true, true, true]],
  ])('WebSocket with %s', (_n, ids, expected) => {
    expect(overWebSocket(ids)).toEqual(expected);
  });

  it.each([
    ['no filter', undefined, [true, true, true]],
    ["elements 'a'", 'a', [true, false, true]],
    ["elements 'b'", 'b', [false, false, true]],
  ])('SSE with %s', (_n, filter, expected) => {
    expect(overSse(filter)).toEqual(expected);
  });
});
