/**
 * `UIBridgeWSHandler` takes PARTIAL handlers: a message whose handler is absent
 * answers a failed `response` frame naming the handler, rather than throwing
 * `this.handlers.<name> is not a function` as a generic `HANDLER_ERROR`.
 */
import { describe, it, expect } from 'vitest';
import { UIBridgeWSHandler, type WebSocketLike } from './websocket-handler';

function fakeWs(): WebSocketLike & { sent: string[] } {
  const sent: string[] = [];
  return {
    sent,
    readyState: 1,
    send(data: string) {
      sent.push(data);
    },
    close() {},
    onmessage: null,
    onclose: null,
    onerror: null,
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const MESSAGES: Array<[handler: string, message: Record<string, unknown>]> = [
  ['find', { type: 'find', payload: {} }],
  ['getElement', { type: 'getElement', payload: { elementId: 'e' } }],
  ['getControlSnapshot', { type: 'getSnapshot' }],
  ['executeElementAction', { type: 'executeAction', payload: { elementId: 'e', action: 'click' } }],
  [
    'executeComponentAction',
    { type: 'executeComponentAction', payload: { componentId: 'c', action: 'submit' } },
  ],
  ['runWorkflow', { type: 'executeWorkflow', payload: { workflowId: 'w' } }],
  ['getElementHistory', { type: 'getElementHistory', payload: { elementId: 'e' } }],
];

describe('UIBridgeWSHandler — a message whose handler is absent', () => {
  it('answers a failed response naming the absent handler, for every handler-backed message', async () => {
    for (const [name, message] of MESSAGES) {
      const handler = new UIBridgeWSHandler({}, { log: () => {} });
      const ws = fakeWs();
      handler.handleConnection(ws);
      const before = ws.sent.length;
      ws.onmessage!({ data: JSON.stringify({ id: 'm1', ...message }) });
      await settle();
      const replies: unknown[] = ws.sent.slice(before).map((raw): unknown => JSON.parse(raw));
      expect(replies, name).toEqual([
        expect.objectContaining({
          type: 'response',
          requestId: 'm1',
          payload: { success: false, error: `${name} handler not available` },
        }),
      ]);
    }
  });
});
