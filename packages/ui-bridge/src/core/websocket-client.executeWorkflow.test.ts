/**
 * The bundled client's `executeWorkflow` (plan
 * 2026-11-07-an-sdk-contract-never-counts-a-skipped-check-as-passed, Phase 2,
 * review round 5): it sends the verdict wait (`timeoutMs`) and waits for the
 * answer that long plus a grace period, and a run that did not pass rejects
 * with a `UIBridgeRequestError` carrying the run and its `runId`, so the
 * caller never loses the run it started.
 */

import { afterEach, describe, it, expect, vi } from 'vitest';
import { UIBridgeRequestError, UIBridgeWSClient } from './websocket-client';

function captureSend(client: UIBridgeWSClient) {
  const sent: Array<{ message: Record<string, unknown>; timeoutMs: unknown }> = [];
  Reflect.set(
    client,
    'sendRequest',
    async (message: Record<string, unknown>, _progress: unknown, timeoutMs: unknown) => {
      sent.push({ message, timeoutMs });
      return { outcome: 'passed' };
    }
  );
  return sent;
}

describe('UIBridgeWSClient.executeWorkflow', () => {
  it('sends timeoutMs and waits that long plus 5 s', async () => {
    const client = new UIBridgeWSClient({ url: 'ws://127.0.0.1:1/ws', autoReconnect: false });
    const sent = captureSend(client);

    await client.executeWorkflow('wf-1', { a: 1 }, undefined, { timeoutMs: 60_000 });

    expect(sent[0].message.payload).toEqual({
      workflowId: 'wf-1',
      params: { a: 1 },
      streamProgress: false,
      timeoutMs: 60_000,
    });
    expect(sent[0].timeoutMs).toBe(65_000);
  });

  it("without timeoutMs, waits the server's default verdict wait plus 5 s", async () => {
    const client = new UIBridgeWSClient({ url: 'ws://127.0.0.1:1/ws', autoReconnect: false });
    const sent = captureSend(client);

    await client.executeWorkflow('wf-1');

    expect(sent[0].message.payload).not.toHaveProperty('timeoutMs');
    expect(sent[0].timeoutMs).toBe(30_000);
  });
});

describe('UIBridgeWSClient — a failed response keeps its data', () => {
  it('rejects with a UIBridgeRequestError carrying the run and its runId', async () => {
    const client = new UIBridgeWSClient({ url: 'ws://127.0.0.1:1/ws', autoReconnect: false });
    const pending = Reflect.get(client, 'pendingRequests') as Map<string, unknown>;
    const answered = new Promise((resolve, reject) => {
      pending.set('req-1', { resolve, reject, timeout: setTimeout(() => {}, 0) });
    });
    const run = { runId: 'tr-1', status: 'failed', outcome: 'failed' };
    const handleResponse = Reflect.get(client, 'handleResponse') as (m: unknown) => void;
    handleResponse.call(client, {
      type: 'response',
      requestId: 'req-1',
      payload: { success: false, error: 'boom [run tr-1]', data: run },
    });

    const error = await answered.then(
      () => null,
      (e: unknown) => e
    );
    expect(error).toBeInstanceOf(UIBridgeRequestError);
    expect(error).toMatchObject({ message: 'boom [run tr-1]', runId: 'tr-1', data: run });
  });
});

/** A client whose socket is a stub, so the real `sendRequest` runs; returns the frames it sent. */
function connected(client: UIBridgeWSClient): Array<{ id: string }> {
  const sent: Array<{ id: string }> = [];
  Reflect.set(client, 'ws', { send: (raw: string) => sent.push(JSON.parse(raw)) });
  Reflect.set(client, 'state', 'connected');
  return sent;
}

function deliver(client: UIBridgeWSClient, message: unknown): void {
  const handleMessage = Reflect.get(client, 'handleMessage') as (m: unknown) => void;
  handleMessage.call(client, message);
}

describe('UIBridgeWSClient.executeWorkflow over the real request path', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('rejects a success:true answer whose run did not pass (an old server answering the start)', async () => {
    const client = new UIBridgeWSClient({ url: 'ws://127.0.0.1:1/ws', autoReconnect: false });
    const sent = connected(client);
    const result = client.executeWorkflow('wf-1').then(
      () => null,
      (e: unknown) => e
    );
    deliver(client, {
      type: 'response',
      requestId: sent[0].id,
      payload: { success: true, data: { runId: 'tr-1', status: 'running' } },
    });

    const error = await result;
    expect(error).toBeInstanceOf(UIBridgeRequestError);
    expect(error).toMatchObject({ message: 'workflow outcome missing', runId: 'tr-1' });
  });

  it('a client-side timeout after workflowStarted rejects with the announced runId', async () => {
    vi.useFakeTimers();
    const client = new UIBridgeWSClient({ url: 'ws://127.0.0.1:1/ws', autoReconnect: false });
    const sent = connected(client);
    const result = client.executeWorkflow('wf-1', undefined, undefined, { timeoutMs: 0 }).then(
      () => null,
      (e: unknown) => e
    );
    deliver(client, {
      type: 'workflowStarted',
      requestId: sent[0].id,
      payload: { workflowId: 'wf-1', runId: 'tr-7' },
    });
    await vi.advanceTimersByTimeAsync(5_001);

    const error = await result;
    expect(error).toBeInstanceOf(UIBridgeRequestError);
    expect(error).toMatchObject({
      message: 'Request timeout [run tr-7]',
      runId: 'tr-7',
      data: { runId: 'tr-7', workflowId: 'wf-1' },
    });
  });

  it('clamps a wait too long for setTimeout instead of timing out at once', async () => {
    vi.useFakeTimers();
    const client = new UIBridgeWSClient({ url: 'ws://127.0.0.1:1/ws', autoReconnect: false });
    connected(client);
    let settled = false;
    const result = client
      .executeWorkflow('wf-1', undefined, undefined, { timeoutMs: 1e12 })
      .catch(() => undefined)
      .finally(() => {
        settled = true;
      });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(2 ** 31);
    await result;
    expect(settled).toBe(true);
  });

  it('an error frame after workflowStarted rejects with the announced runId', async () => {
    const client = new UIBridgeWSClient({ url: 'ws://127.0.0.1:1/ws', autoReconnect: false });
    const sent = connected(client);
    const result = client.executeWorkflow('wf-1').then(
      () => null,
      (e: unknown) => e
    );
    deliver(client, {
      type: 'workflowStarted',
      requestId: sent[0].id,
      payload: { workflowId: 'wf-1', runId: 'tr-8' },
    });
    deliver(client, {
      type: 'error',
      requestId: sent[0].id,
      payload: { code: 'HANDLER_ERROR', message: 'runner went away' },
    });

    const error = await result;
    expect(error).toBeInstanceOf(UIBridgeRequestError);
    expect(error).toMatchObject({
      message: 'runner went away [run tr-8]',
      runId: 'tr-8',
      data: { runId: 'tr-8', workflowId: 'wf-1' },
    });
  });

  it('keeps a workflowStarted only for a pending request with a string runId', () => {
    const client = new UIBridgeWSClient({ url: 'ws://127.0.0.1:1/ws', autoReconnect: false });
    const sent = connected(client);
    void client.executeWorkflow('wf-1').catch(() => undefined);
    const startedRuns = Reflect.get(client, 'startedRuns') as Map<string, string>;

    // Late: no request is pending under this id.
    deliver(client, {
      type: 'workflowStarted',
      requestId: 'not-pending',
      payload: { workflowId: 'wf-1', runId: 'tr-late' },
    });
    // Malformed: the id is not a string.
    deliver(client, {
      type: 'workflowStarted',
      requestId: sent[0].id,
      payload: { workflowId: 'wf-1', runId: 42 },
    });
    expect(startedRuns.size).toBe(0);

    deliver(client, {
      type: 'workflowStarted',
      requestId: sent[0].id,
      payload: { workflowId: 'wf-1', runId: 'tr-ok' },
    });
    expect([...startedRuns.values()]).toEqual(['tr-ok']);
  });
});
