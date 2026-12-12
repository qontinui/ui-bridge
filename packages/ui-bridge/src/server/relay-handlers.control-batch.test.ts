/**
 * The relay's `controlBatch` (plan 2026-11-08-relayed-ui-bridge-actions-have-no-browser-case,
 * Phase 1, D2): the body reaches the tab as sent, and the page's batch verdict
 * IS the envelope's verdict — a failed batch is a failure envelope that keeps
 * every step result under `data`.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { CommandRelay } from './command-relay';
import { createRelayHandlers } from './relay-handlers';
import type {
  ControlBatchRequest,
  ControlBatchResponse,
  ControlBatchStep,
} from '../control/control-batch';
import type { RelayTabRouting } from './types';

const relays: CommandRelay[] = [];

afterEach(() => {
  for (const relay of relays.splice(0)) relay.destroy();
});

function freshRelay(): CommandRelay {
  const prefix = `__uiBridgeTest_${Math.random().toString(36).slice(2, 10)}`;
  const relay = new CommandRelay({ globalPrefix: prefix, proactiveSnapshot: false });
  relays.push(relay);
  return relay;
}

/** A tab answering every command with `answer`, recording what it was sent. */
function tab(relay: CommandRelay, answer: unknown, tabId = 'tab-a') {
  const seen: Array<{ action: string; payload: unknown }> = [];
  relay.subscribeToCommands((cmd) => {
    seen.push({ action: cmd.action, payload: cmd.payload });
    setTimeout(() => relay.resolveCommand(cmd.commandId, answer, tabId), 0);
  }, tabId);
  return seen;
}

const REQUEST: ControlBatchRequest = {
  steps: [
    { type: 'action', element_id: 'dom-go', action: 'click', label: 'press' },
    { type: 'wait', ms: 10 },
    { type: 'snapshot' },
  ],
  stopOnFailure: false,
};

const SUCCEEDED: ControlBatchResponse = {
  success: true,
  results: [
    {
      index: 0,
      type: 'action',
      label: 'press',
      success: true,
      durationMs: 2,
      data: { success: true },
    },
    { index: 1, type: 'wait', success: true, durationMs: 10, data: { waited_ms: 10 } },
    { index: 2, type: 'snapshot', success: true, durationMs: 1, data: { elements: [] } },
  ],
  completed: 3,
  total: 3,
  succeededCount: 3,
  failedCount: 0,
  skippedCount: 0,
  durationMs: 13,
};

const FAILED: ControlBatchResponse = {
  success: false,
  results: [
    {
      index: 0,
      type: 'action',
      label: 'press',
      success: false,
      durationMs: 2,
      data: {
        success: false,
        error: 'Element dom-go not found',
        failureDetails: { errorCode: 'ELEMENT_NOT_FOUND' },
      },
      error: 'Element dom-go not found',
      code: 'UB-ELEM-NOT-FOUND',
    },
  ],
  completed: 1,
  total: 3,
  succeededCount: 0,
  failedCount: 1,
  skippedCount: 2,
  durationMs: 2,
  error:
    'controlBatch: 1 of 3 steps failed (first: step 0 (action): Element dom-go not found); 2 skipped after it (stop_on_error)',
  code: 'UB-ELEM-NOT-FOUND',
};

describe('relay controlBatch', () => {
  it('forwards the body as given, under the controlBatch action', async () => {
    const relay = freshRelay();
    const seen = tab(relay, SUCCEEDED);
    await createRelayHandlers(relay).controlBatch(REQUEST);
    expect(seen).toEqual([{ action: 'controlBatch', payload: REQUEST }]);
  });

  it("a succeeded batch is the envelope's data", async () => {
    const relay = freshRelay();
    tab(relay, SUCCEEDED);
    const result = await createRelayHandlers(relay).controlBatch(REQUEST);
    expect(result.success).toBe(true);
    expect(result.data).toEqual(SUCCEEDED);
  });

  it('an inner success: false becomes the failure envelope, with data.results kept', async () => {
    const relay = freshRelay();
    tab(relay, FAILED);
    const result = await createRelayHandlers(relay).controlBatch(REQUEST);
    expect(result.success).toBe(false);
    expect(result.error).toBe(FAILED.error);
    expect(result.code).toBe('UB-ELEM-NOT-FOUND');
    expect(result.data).toEqual(FAILED);
    expect((result.data as ControlBatchResponse).results).toEqual(FAILED.results);
  });

  // A tab is picked for the whole batch, by the request; the steps ride inside it.
  it.each<['tabId' | 'targetTabId']>([['tabId'], ['targetTabId']])(
    'queues the batch to the tab its request names with %s, whatever tab a step names',
    async (key) => {
      const relay = freshRelay();
      const seenA = tab(relay, SUCCEEDED, 'tab-a');
      // Registered last, so it is the relay's primary tab: a command that is not
      // pinned, or is pinned by the step, lands here.
      const seenB = tab(relay, SUCCEEDED, 'tab-b');
      const actions: ControlBatchStep[] = [
        {
          type: 'componentAction',
          componentId: 'scene:city',
          actionId: 'time.freeze',
          tabId: 'tab-b',
        },
      ];
      const request: ControlBatchRequest & RelayTabRouting =
        key === 'tabId' ? { actions, tabId: 'tab-a' } : { actions, targetTabId: 'tab-a' };
      await createRelayHandlers(relay).controlBatch(request);

      expect(seenB).toEqual([]);
      // The request's own routing key is lifted off; the step reaches the tab as
      // sent, its tab key unread.
      expect(seenA).toEqual([{ action: 'controlBatch', payload: { actions } }]);
    }
  );

  // The other side of the same rule: a request that names no tab is queued
  // unpinned, and a tab only a STEP names does not pin it.
  it.each([['tabId'], ['targetTabId']])(
    'queues the batch unpinned when only a step names a tab, with %s',
    async (key) => {
      const relay = freshRelay();
      const seenA = tab(relay, SUCCEEDED, 'tab-a');
      // Registered last, so it is the relay's primary tab: where an unpinned
      // command lands.
      const seenB = tab(relay, SUCCEEDED, 'tab-b');
      const actions: ControlBatchStep[] = [
        {
          type: 'componentAction',
          componentId: 'scene:city',
          actionId: 'time.freeze',
          [key]: 'tab-a',
        },
      ];
      await createRelayHandlers(relay).controlBatch({ actions });

      // The step's tab was not read: the primary tab runs the batch, and the step
      // reaches it as sent.
      expect(seenA).toEqual([]);
      expect(seenB).toEqual([{ action: 'controlBatch', payload: { actions } }]);
    }
  );
});
