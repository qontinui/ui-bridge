/**
 * Which events reach a WebSocket or SSE client that narrowed its
 * stream by id: an event scoped to an element or a component only when the
 * client named that element or component.
 */
import { describe, expect, it } from 'vitest';
import type { BridgeEvent } from '../core/types';
import { SSEManager } from './sse-handler';
import { UIBridgeWSHandler, type WebSocketLike } from './websocket-handler';

function event(
  data: Record<string, unknown>,
  type: BridgeEvent['type'] = 'action:completed'
): BridgeEvent {
  return { type, timestamp: 1, data };
}
const onElement = event({ elementId: 'a', action: 'click' });
const onComponent = event({ componentId: 'form', action: 'submit' });
const onNeither = event({ note: 'x' });
const byAction = [onElement, onComponent, onNeither];
/** The registry's lifecycle events name what they are about as `id`. */
const byLifecycle = [
  event({ id: 'a' }, 'element:registered'),
  event({ id: 'a' }, 'element:unregistered'),
  event({ id: 'form' }, 'component:registered'),
  event({ id: 'form' }, 'component:unregistered'),
];

/** Which of `events` a WebSocket client subscribed with `ids` receives. */
function overWebSocket(
  ids: { elementIds?: string[]; componentIds?: string[] },
  events: BridgeEvent[] = byAction
) {
  const handler = new UIBridgeWSHandler({}, { log: () => {} });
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
      payload: { events: events.map((e) => e.type), ...ids },
    }),
  });
  return events.map((e) => {
    const before = sent.length;
    handler.broadcastEvent(e);
    return sent.length > before;
  });
}

/** Which of `events` an SSE client with `elementFilter` receives. */
function overSse(elementFilter?: string, events: BridgeEvent[] = byAction) {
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
  const received = events.map((e) => {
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

  it.each([
    // subscription, ['a' registered, 'a' unregistered, 'form' registered, 'form' unregistered]
    ['no ids', {}, [true, true, true, true]],
    ["elementIds ['a']", { elementIds: ['a'] }, [true, true, false, false]],
    ["elementIds ['form']", { elementIds: ['form'] }, [false, false, false, false]],
    ["componentIds ['form']", { componentIds: ['form'] }, [false, false, true, true]],
    ["componentIds ['a']", { componentIds: ['a'] }, [false, false, false, false]],
  ])('WebSocket registrations with %s', (_n, ids, expected) => {
    expect(overWebSocket(ids, byLifecycle)).toEqual(expected);
  });

  it.each([
    ['no filter', undefined, [true, true, true, true]],
    ["elements 'a'", 'a', [true, true, false, false]],
    ["elements 'form'", 'form', [false, false, false, false]],
  ])('SSE registrations with %s', (_n, filter, expected) => {
    expect(overSse(filter, byLifecycle)).toEqual(expected);
  });
});
