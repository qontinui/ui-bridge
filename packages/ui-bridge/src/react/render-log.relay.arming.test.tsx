/**
 * ARMING — plan 2026-12-24-ui-bridge-docs-use-members-that-do-not-exist-and-no-check-sees-it,
 * Phase 3: a tab whose provider has the `renderLog` feature off answers a
 * relayed `getRenderLog` with `RENDER_LOG_UNAVAILABLE`, and one with it on
 * answers its entries.
 *
 * It enters where the population enters: a real `UIBridgeProvider` with
 * `useCommandRelay` under it, one command served on the relay's SSE stream,
 * and the answer read from what the tab POSTs back.
 */

import { useLayoutEffect } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { UIBridgeProvider } from './UIBridgeProvider';
import { useCommandRelay } from './useCommandRelay';

interface Posted {
  commandId: string;
  success: boolean;
  error?: string;
  result?: { entries?: Array<{ type: string }>; failureDetails?: { errorCode: string } };
}
const posted: Posted[] = [];

/** The relay as the tab sees it: an open command stream, and a door for the answer. */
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
  return async function readRenderLog(): Promise<Posted> {
    await waitFor(() => expect(stream).toBeDefined(), { timeout: 3000 });
    const command = { commandId: 'cmd-1', action: 'getRenderLog', payload: { type: 'snapshot' } };
    stream!.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(command)}\n\n`));
    await waitFor(() => expect(posted.length).toBe(1), { timeout: 3000 });
    return posted[0];
  };
}

function RelayTab() {
  useCommandRelay({ basePath: '/relay', heartbeatInterval: 3_600_000, disablePhoneHome: true });
  return null;
}

function app(renderLog: boolean) {
  return (
    <UIBridgeProvider features={{ renderLog }}>
      <RelayTab />
    </UIBridgeProvider>
  );
}

async function answerWith(renderLog: boolean): Promise<Posted> {
  const readRenderLog = openRelay();
  render(app(renderLog));
  return readRenderLog();
}

beforeEach(() => {
  posted.length = 0;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('with the renderLog feature off, the tab refuses instead of answering an empty list', async () => {
  const answer = await answerWith(false);
  expect(answer.success).toBe(false);
  expect(answer.error).toBe(
    'RENDER_LOG_UNAVAILABLE: No render log is running in this page, so its entries are UNKNOWN (not none)'
  );
  expect(answer.result?.entries).toBeUndefined();
});

it('with it on, the tab answers the entries its log holds', async () => {
  const answer = await answerWith(true);
  expect(answer.success).toBe(true);
  // Starting the log writes a first snapshot.
  expect(answer.result?.entries?.[0]?.type).toBe('snapshot');
});

it('turned off after it ran, the tab refuses instead of answering the stopped log', async () => {
  const readRenderLog = openRelay();
  const { rerender } = render(app(true));
  rerender(app(false));
  const answer = await readRenderLog();
  expect(answer.success).toBe(false);
  expect(answer.error).toContain('RENDER_LOG_UNAVAILABLE');
});

it('a log that could not start refuses instead of answering an empty list', async () => {
  const original = Object.getOwnPropertyDescriptor(history, 'pushState');
  const { pushState } = history;
  // The provider starts its log after the app's own effects, so this lock comes first.
  function LocksHistory() {
    useLayoutEffect(() => {
      Object.defineProperty(history, 'pushState', {
        value: pushState,
        writable: false,
        configurable: true,
      });
    }, []);
    return null;
  }
  const readRenderLog = openRelay();
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  try {
    render(
      <UIBridgeProvider features={{ renderLog: true }}>
        <LocksHistory />
        <RelayTab />
      </UIBridgeProvider>
    );
    const answer = await readRenderLog();
    expect(
      info.mock.calls.some(([m]) => String(m).includes('could not start its render log'))
    ).toBe(true);
    expect(answer.success).toBe(false);
    expect(answer.error).toContain('RENDER_LOG_UNAVAILABLE');
  } finally {
    info.mockRestore();
    if (original) Object.defineProperty(history, 'pushState', original);
    else delete (history as { pushState?: unknown }).pushState;
  }
});

it('a tab with no log at all refuses instead of answering an empty list', async () => {
  const readRenderLog = openRelay();
  render(<RelayTab />);
  const answer = await readRenderLog();
  expect(answer.success).toBe(false);
  expect(answer.error).toContain('RENDER_LOG_UNAVAILABLE');
});
