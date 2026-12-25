/**
 * The instrument-unavailable prefix contract, end to end — plan
 * 2026-11-08-ui-bridge-relay-client-drops-refused-results-and-heartbeats-silently,
 * Phase 8 (D3), review fix n5.
 *
 * `server/relay-handlers.ts` recognises a tab's "cannot measure" by the code
 * leading the failure's message, because the result route hands
 * `rejectCommand` the message alone. This test does not hand-copy that
 * message: it runs the REAL in-page dispatcher (`executeCommand`) with no
 * console capture in the realm, posts its actual answer to the Next.js
 * `POST /commands` route in the body shape the relay client sends
 * (`relay/relay-client.ts` `sendResponse`: `success:false`, `result`,
 * `error: result.error`), and reads the HTTP answer of the caller's
 * `GET /control/console-errors`. If either side drifts — the page's message
 * format or the server's prefix match — `CAPTURE_UNAVAILABLE` stops coming out.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CommandRelay } from './command-relay';
import { createRelayHandlers } from './relay-handlers';
import { relayIntoListener } from '../react/__tests__/relay-into-listener';
import { createDebugHandlers, createNextRouteHandlers } from './nextjs';
import { executeCommand, type BridgeAccess } from '../react/commandHandlers';
import { setBridgeGlobal } from '../core/__fixtures__/bridge-global';
import { MetricsCollector } from '../debug/metrics';
import { makeNextRequest } from './__fixtures__/next-request';
import { InMemoryRenderLogStorage, RenderLogManager } from '../render-log';

const BASE = '/api/ui-bridge';
type Routes = ReturnType<typeof createNextRouteHandlers>;

const emptyBridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

function call(
  routes: Routes,
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  options: { caller?: string; body?: unknown; signal?: AbortSignal } = {}
): Promise<Response> {
  const url = `http://app.test${BASE}${path}`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.caller) headers['X-Caller-User-Id'] = options.caller;
  const init: RequestInit = { method, headers, signal: options.signal };
  if (options.body !== undefined) init.body = JSON.stringify(options.body);
  const nextUrl = new URL(url);
  const request = Object.assign(new Request(url, init), { nextUrl });
  return routes[method](request, {
    params: { path: nextUrl.pathname.slice(BASE.length + 1).split('?')[0] },
  });
}

interface Tab {
  streamId: () => string | undefined;
  command: (action: string) => Promise<{ commandId: string; payload: unknown }>;
  close: () => void;
}

/** An open command stream, as a browser tab holds one (SSE frames parsed). */
async function openTab(routes: Routes, tabId: string, caller: string): Promise<Tab> {
  const controller = new AbortController();
  const response = await call(routes, 'GET', `/commands/stream?tabId=${tabId}`, {
    caller,
    signal: controller.signal,
  });
  const events: Array<Record<string, unknown>> = [];
  if (response.body) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    void (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let sep: number;
          while ((sep = buffer.indexOf('\n\n')) !== -1) {
            const block = buffer.slice(0, sep);
            buffer = buffer.slice(sep + 2);
            const data = block
              .split('\n')
              .filter((line) => line.startsWith('data: '))
              .map((line) => line.slice(6))
              .join('\n');
            if (data) events.push(JSON.parse(data) as Record<string, unknown>);
          }
        }
      } catch {
        /* aborted */
      }
    })();
  }
  await call(routes, 'POST', '/heartbeat', {
    caller,
    body: {
      tabId,
      url: `http://app.test/${tabId}`,
      title: tabId,
      visibility: 'visible',
      registrationMetadata: { userId: caller, sessionId: `session-${caller}-${tabId}` },
    },
  });
  const seen = new Set<string>();
  return {
    streamId: () => events.find((e) => e.type === 'connected')?.streamId as string | undefined,
    command: async (action) => {
      for (let i = 0; i < 400; i++) {
        const hit = events.find((e) => e.action === action && !seen.has(e.commandId as string));
        if (hit) {
          seen.add(hit.commandId as string);
          return { commandId: hit.commandId as string, payload: hit.payload };
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      throw new Error(`no ${action} command arrived on the stream`);
    },
    close: () => controller.abort(),
  };
}

let relay: CommandRelay;
let routes: Routes;
let tab: Tab;

beforeEach(async () => {
  // No console capture in the page's realm: the arm under test.
  setBridgeGlobal({});
  relay = new CommandRelay({
    globalPrefix: `__uiBridgeE2E_${Math.random().toString(36).slice(2, 10)}`,
    sseTimeoutMs: 3000,
    proactiveSnapshot: false,
    pruneSweepIntervalMs: 60_000,
  });
  routes = createNextRouteHandlers(createRelayHandlers(relay), { relay });
  tab = await openTab(routes, 'tab-a', 'user-a');
});

afterEach(() => {
  tab.close();
  relay.destroy();
  setBridgeGlobal({});
});

describe("the page's real no-capture answer, relayed, comes out as CAPTURE_UNAVAILABLE", () => {
  // `code` is canonical (`UB-OBS-PRODUCER-NOT-RUN`: the instrument never ran,
  // so the observation is unknown); which instrument is kept verbatim in
  // `data.failureDetails.errorCode`.
  it.each([
    ['flat, with the posted result', '/control/console-errors', true],
    ['grouped, with the posted result', '/control/console-errors?group=true', true],
    // A post carrying the message alone (a client that sends no `result`):
    // only the `CAPTURE_UNAVAILABLE:` prefix the page puts first can tell the
    // relay which instrument was missing.
    ['flat, message only (the CODE: prefix contract)', '/control/console-errors', false],
    [
      'grouped, message only (the CODE: prefix contract)',
      '/control/console-errors?group=true',
      false,
    ],
  ])('%s', async (_mode, path, withResult) => {
    const pending = call(routes, 'GET', path, { caller: 'user-a' });
    const cmd = await tab.command('getConsoleErrors');

    // The tab runs the real dispatcher …
    const result = (await executeCommand(
      'getConsoleErrors',
      (cmd.payload ?? {}) as Record<string, unknown>,
      emptyBridge
    )) as { success?: boolean; error?: string };
    expect(result.success).toBe(false);
    expect(result.error?.startsWith('CAPTURE_UNAVAILABLE: ')).toBe(true);

    // … and posts it the way the relay client does.
    const posted = await call(routes, 'POST', '/commands', {
      caller: 'user-a',
      body: {
        commandId: cmd.commandId,
        success: false,
        ...(withResult ? { result } : {}),
        tabId: 'tab-a',
        streamId: tab.streamId(),
        error: result.error,
      },
    });
    expect(posted.status).toBe(200);

    const answer = (await (await pending).json()) as {
      success: boolean;
      code?: string;
      data?: { errors?: unknown; groups?: unknown; failureDetails?: { errorCode?: string } };
    };
    expect(answer.success).toBe(false);
    expect(answer.code).toBe('UB-OBS-PRODUCER-NOT-RUN');
    expect(answer.data?.failureDetails?.errorCode).toBe('CAPTURE_UNAVAILABLE');
    expect(answer.data?.errors).toBeUndefined();
    expect(answer.data?.groups).toBeUndefined();
  });
});

describe("the page's real no-capture answer for the other capture reads, relayed (plan 2026-11-30-ui-bridge-pr-547-followups, Phase 4)", () => {
  it.each([
    ['getHealthReport', '/control/health', 'healthy'],
    ['getBrowserEvents', '/control/browser-events', 'events'],
    ['getTimeline', '/control/timeline', 'events'],
    ['getErrorReport', '/control/error-report', 'healthy'],
  ])('%s (%s) answers UB-OBS-PRODUCER-NOT-RUN, not `%s`', async (action, path, replaced) => {
    const pending = call(routes, 'GET', path, { caller: 'user-a' });
    const cmd = await tab.command(action);

    const result = (await executeCommand(
      action,
      (cmd.payload ?? {}) as Record<string, unknown>,
      emptyBridge
    )) as { success?: boolean; error?: string };
    expect(result.success).toBe(false);
    expect(result.error?.startsWith('CAPTURE_UNAVAILABLE: ')).toBe(true);

    const posted = await call(routes, 'POST', '/commands', {
      caller: 'user-a',
      body: {
        commandId: cmd.commandId,
        success: false,
        result,
        tabId: 'tab-a',
        streamId: tab.streamId(),
        error: result.error,
      },
    });
    expect(posted.status).toBe(200);

    const answer = (await (await pending).json()) as {
      success: boolean;
      code?: string;
      data?: Record<string, unknown> & { failureDetails?: { errorCode?: string } };
    };
    expect(answer.success).toBe(false);
    expect(answer.code).toBe('UB-OBS-PRODUCER-NOT-RUN');
    expect(answer.data?.failureDetails?.errorCode).toBe('CAPTURE_UNAVAILABLE');
    expect(answer.data?.[replaced]).toBeUndefined();
  });
});

/** One request, answered by the tab's real dispatcher over `bridge`. */
async function relayed(
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  action: string,
  bridge: BridgeAccess
) {
  const pending = call(routes, method, path, { caller: 'user-a' });
  const cmd = await tab.command(action);
  const result = (await executeCommand(
    action,
    (cmd.payload ?? {}) as Record<string, unknown>,
    bridge
  )) as { success?: boolean; error?: string };
  await call(routes, 'POST', '/commands', {
    caller: 'user-a',
    body: {
      commandId: cmd.commandId,
      success: result.success !== false,
      result,
      tabId: 'tab-a',
      streamId: tab.streamId(),
      ...(result.error ? { error: result.error } : {}),
    },
  });
  return (await (await pending).json()) as {
    success: boolean;
    code?: string;
    data?: Array<{ id: string }> & { failureDetails?: { errorCode?: string } };
  };
}

describe("the page's render log and action history, relayed (plan 2026-12-24-ui-bridge-docs-use-members-that-do-not-exist-and-no-check-sees-it, Phase 3)", () => {
  it.each([
    ['GET', '/render-log', 'getRenderLog'],
    ['DELETE', '/render-log', 'clearRenderLog'],
    ['POST', '/render-log/snapshot', 'captureSnapshot'],
  ] as const)(
    '%s %s with none running answers RENDER_LOG_UNAVAILABLE',
    async (method, path, action) => {
      const answer = await relayed(method, path, action, emptyBridge);
      expect(answer.success).toBe(false);
      expect(answer.code).toBe('UB-OBS-PRODUCER-NOT-RUN');
      expect(answer.data?.failureDetails?.errorCode).toBe('RENDER_LOG_UNAVAILABLE');
    }
  );

  it('the query reaches the tab: `until` bounds, `limit` keeps the newest', async () => {
    const storage = new InMemoryRenderLogStorage();
    for (const [id, timestamp] of [
      ['a', 100],
      ['b', 200],
      ['c', 300],
      ['d', 400],
    ] as const) {
      await storage.append({ id, type: 'custom', timestamp, data: {} });
    }
    const answer = await relayed('GET', '/render-log?until=300&limit=2', 'getRenderLog', {
      ...emptyBridge,
      renderLog: new RenderLogManager({ storage }),
    });
    expect(answer.success).toBe(true);
    expect(answer.data?.map((e) => e.id)).toEqual(['b', 'c']);
  });

  // Plan 2026-12-25-ui-bridge-action-history-and-metrics-refuse-without-a-collector, Phase 1.
  it('GET /debug/action-history with no metrics collector answers METRICS_UNAVAILABLE', async () => {
    const answer = await relayed('GET', '/debug/action-history', 'getActionHistory', emptyBridge);
    expect(answer.success).toBe(false);
    expect(answer.code).toBe('UB-OBS-PRODUCER-NOT-RUN');
    expect(answer.data?.failureDetails?.errorCode).toBe('METRICS_UNAVAILABLE');
  });

  it("GET /debug/action-history's `limit` reaches the tab and keeps the newest", async () => {
    const answer = await relayed('GET', '/debug/action-history?limit=2', 'getActionHistory', {
      ...emptyBridge,
      getActionHistory: () => [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    });
    expect(answer.success).toBe(true);
    expect(answer.data?.map((e) => e.id)).toEqual(['b', 'c']);
  });
});

/**
 * ARMING — plan 2026-12-25-ui-bridge-metrics-and-action-history-follow-ups,
 * Phase 2: a relayed metrics read asks the page. It used to answer the
 * server's own uptime, memory and pending commands without asking.
 */
describe("the page's interaction metrics, relayed", () => {
  const PATHS = [['/debug/metrics'], ['/control/metrics'], ['/control/interaction-metrics']];

  it.each(PATHS)('GET %s with no metrics collector answers METRICS_UNAVAILABLE', async (path) => {
    const answer = await relayed('GET', path, 'getMetrics', emptyBridge);
    expect(answer.success).toBe(false);
    expect(answer.code).toBe('UB-OBS-PRODUCER-NOT-RUN');
    expect(answer.data?.failureDetails?.errorCode).toBe('METRICS_UNAVAILABLE');
  });

  it.each(PATHS)("GET %s answers the page's figures, and none of the server's", async (path) => {
    const metrics = new MetricsCollector();
    metrics.recordElementAction('save', 'click', { success: true, durationMs: 5, timestamp: 1 });
    const answer = await relayed('GET', path, 'getMetrics', {
      ...emptyBridge,
      getMetrics: () => metrics.getMetrics(),
    });
    expect(answer.success).toBe(true);
    expect(answer.data).toMatchObject({ totalActions: 1 });
    for (const figure of ['uptime', 'memory', 'pendingCommands']) {
      expect(answer.data).not.toHaveProperty(figure);
    }
  });

  it.each(PATHS)('GET %s with no tab to ask fails', async (path) => {
    tab.close();
    const alone = new CommandRelay({
      globalPrefix: `__uiBridgeE2E_${Math.random().toString(36).slice(2, 10)}`,
      sseTimeoutMs: 50,
      proactiveSnapshot: false,
      pruneSweepIntervalMs: 60_000,
    });
    try {
      const noTab = createNextRouteHandlers(createRelayHandlers(alone), { relay: alone });
      const answer = await (await call(noTab, 'GET', path, { caller: 'user-a' })).json();
      expect(answer.success).toBe(false);
    } finally {
      alone.destroy();
    }
  });

  // Builds its routes itself, so the arming record can see that it enters at one.
  it('a request for the metrics of a page that collects none is refused', async () => {
    const own = createNextRouteHandlers(relayIntoListener());
    const answer = await (await call(own, 'GET', '/debug/metrics')).json();
    expect(answer).toMatchObject({ success: false, code: 'UB-OBS-PRODUCER-NOT-RUN' });
  });

  it("createDebugHandlers' metrics.GET asks only the caller's own tab", async () => {
    const other = await openTab(routes, 'tab-b', 'user-b');
    try {
      const debug = createDebugHandlers(createRelayHandlers(relay));
      const ask = (caller: string) =>
        debug.metrics.GET(
          makeNextRequest(`http://app.test${BASE}/debug/metrics`, {
            headers: { 'X-Caller-User-Id': caller },
          })
        );
      for (const [caller, own, tabId] of [
        ['user-a', tab, 'tab-a'],
        ['user-b', other, 'tab-b'],
      ] as const) {
        const pending = ask(caller);
        const { commandId } = await own.command('getMetrics');
        await call(routes, 'POST', '/commands', {
          caller,
          body: {
            commandId,
            success: true,
            result: { totalActions: 7, tabId },
            tabId,
            streamId: own.streamId(),
          },
        });
        const answer = await (await pending).json();
        expect(answer).toMatchObject({ success: true, data: { totalActions: 7, tabId } });
      }
    } finally {
      other.close();
    }
  });
});
