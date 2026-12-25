/**
 * ARMING — plan
 * 2026-12-25-ui-bridge-action-history-and-metrics-refuse-without-a-collector,
 * Phase 1: a tab whose provider has the `debug` feature off answers a relayed
 * `getActionHistory` and `getMetrics` with `METRICS_UNAVAILABLE`, and one with
 * it on answers what its collector holds.
 *
 * And plan 2026-12-25-ui-bridge-metrics-and-action-history-follow-ups, Phase 1:
 * a relayed component action is in that history.
 *
 * It enters where the population enters: a real `UIBridgeProvider` with
 * `useCommandRelay` under it, commands served on the relay's SSE stream, and
 * the answers read from what the tab POSTs back.
 */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { UIBridgeProvider } from './UIBridgeProvider';
import { useCommandRelay } from './useCommandRelay';
import { useUIBridge } from './useUIBridge';
import { useUIComponent } from './useUIComponent';
import { useUIElement } from './useUIElement';

interface Posted {
  commandId: string;
  success: boolean;
  error?: string;
  result?: unknown;
}
const posted: Posted[] = [];
let bridge: ReturnType<typeof useUIBridge>;

/** The relay as the tab sees it: an open command stream, and a door for the answers. */
function openRelay() {
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/commands/stream')) {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            stream = controller;
          },
        });
        return new Response(body, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }
      if (url.endsWith('/commands') && init?.method === 'POST') {
        posted.push(JSON.parse(String(init.body)) as Posted);
      }
      return new Response('{}', { status: 200 });
    })
  );
  return async function ask(action: string, payload: object = {}): Promise<Posted> {
    await waitFor(() => expect(stream).toBeDefined(), { timeout: 3000 });
    const commandId = `cmd-${action}-${posted.length}`;
    const command = { commandId, action, payload };
    stream!.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(command)}\n\n`));
    const answered = () => posted.find((p) => p.commandId === commandId);
    await waitFor(() => expect(answered()).toBeDefined(), { timeout: 3000 });
    return answered()!;
  };
}

function RelayTab() {
  useCommandRelay({ basePath: '/relay', heartbeatInterval: 3_600_000, disablePhoneHome: true });
  bridge = useUIBridge();
  const { ref } = useUIElement({ id: 'save', type: 'button', label: 'Save' });
  useUIComponent({ id: 'form', name: 'Form', actions: [{ id: 'submit', handler: () => 'sent' }] });
  return <button ref={ref}>Save</button>;
}

function openTab(debug: boolean) {
  const ask = openRelay();
  render(
    <UIBridgeProvider features={{ debug }}>
      <RelayTab />
    </UIBridgeProvider>
  );
  return ask;
}

beforeEach(() => {
  posted.length = 0;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('with the debug feature off, the tab refuses both reads', async () => {
  const ask = openTab(false);
  const history = await ask('getActionHistory');
  expect(history.success).toBe(false);
  expect(history.error).toBe(
    'METRICS_UNAVAILABLE: No metrics collector is running in this page, so its action history is UNKNOWN (not none)'
  );
  const metrics = await ask('getMetrics');
  expect(metrics.success).toBe(false);
  expect(metrics.error).toBe(
    'METRICS_UNAVAILABLE: No metrics collector is running in this page, so its interaction metrics are UNKNOWN (not zero)'
  );
});

it('with it on, the tab answers an empty history, then the action it ran', async () => {
  const ask = openTab(true);
  expect(await ask('getActionHistory')).toMatchObject({ success: true, result: [] });
  expect(await ask('getMetrics')).toMatchObject({ success: true, result: { totalActions: 0 } });

  await act(async () => {
    await bridge.executeAction('save', { action: 'click' });
  });

  const history = await ask('getActionHistory');
  expect(history.success).toBe(true);
  expect(history.result).toMatchObject([{ type: 'element', target: 'save', action: 'click' }]);
  expect(await ask('getMetrics')).toMatchObject({ result: { totalActions: 1 } });
});

it('each relayed component action adds one entry, and one naming no action adds none', async () => {
  const ask = openTab(true);
  const request = { action: 'submit' };
  await ask('executeComponentAction', { id: 'form', request });
  await ask('execute_component_action', { componentId: 'form', action: 'submit' });
  await ask('controlBatch', {
    steps: [{ type: 'componentAction', componentId: 'form', actionId: 'submit' }],
  });
  const submitted = { type: 'component', target: 'form', action: 'submit', success: true };
  expect((await ask('getActionHistory')).result).toMatchObject([submitted, submitted, submitted]);

  // Refused lookups are failures the history holds; the id asked for is not kept.
  await ask('executeComponentAction', { id: 'form', request: { action: 'nope' } });
  const failed = { type: 'component', target: 'form', action: 'unknown', success: false };
  const all = [submitted, submitted, submitted, failed];
  expect((await ask('getActionHistory')).result).toMatchObject(all);

  await ask('executeComponentAction', { id: 'form', request: {} });
  await ask('execute_component_action', { componentId: 'form' });
  expect((await ask('getActionHistory')).result).toHaveLength(all.length);
});
