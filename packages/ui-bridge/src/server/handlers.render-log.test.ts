/**
 * The in-process render log routes say when there is no render log — plan
 * 2026-12-24-ui-bridge-docs-use-members-that-do-not-exist-and-no-check-sees-it,
 * Phase 3.
 *
 * A registry that supplies no render log (`UIBridgeRegistry` supplies none)
 * used to answer `GET /render-log` with `success([])`, and the clear and the
 * snapshot with a success for work nobody did. Each now answers
 * `UB-OBS-PRODUCER-NOT-RUN` / `RENDER_LOG_UNAVAILABLE`, as the relay does.
 */

import { describe, expect, it, vi } from 'vitest';
import { createHandlers, type RegistryLike } from './handlers';
import { createNextRouteHandlers } from './nextjs';
import { InMemoryRenderLogStorage, RenderLogManager, type RenderLogEntry } from '../render-log';
import { fakeRegistryLike } from './__fixtures__/registry-like';
import { makeNextRequest } from './__fixtures__/next-request';
import { makeActionExecutorLike } from './__fixtures__/server-handlers';

const ENTRIES: RenderLogEntry[] = [
  { id: 'a', type: 'custom', timestamp: 100, data: {} },
  { id: 'b', type: 'error', timestamp: 200, data: {} },
  { id: 'c', type: 'custom', timestamp: 300, data: {} },
  { id: 'd', type: 'error', timestamp: 400, data: {} },
];

function handlersOver(renderLog: Partial<RegistryLike>) {
  return createHandlers({ ...fakeRegistryLike(), ...renderLog }, makeActionExecutorLike(), {
    networkMonitoring: false,
    idleDetection: false,
  });
}

describe('a registry with no render log', () => {
  it.each([
    ['getRenderLog', 'its entries are UNKNOWN (not none)'],
    ['clearRenderLog', 'it had nothing to clear'],
    ['captureSnapshot', 'no snapshot was captured'],
  ] as const)('%s refuses', async (name, consequence) => {
    const message = `RENDER_LOG_UNAVAILABLE: No render log is running in this page, so ${consequence}`;
    expect(await handlersOver({})[name]()).toMatchObject({
      success: false,
      error: message,
      code: 'UB-OBS-PRODUCER-NOT-RUN',
      data: { failureDetails: { errorCode: 'RENDER_LOG_UNAVAILABLE', message } },
    });
  });
});

it('GET /render-log refuses through the Next.js adapter', async () => {
  const response = await createNextRouteHandlers(handlersOver({})).GET(
    makeNextRequest('http://app.test/ui-bridge/render-log'),
    { params: Promise.resolve({ path: ['render-log'] }) }
  );
  expect(await response.json()).toMatchObject({
    success: false,
    code: 'UB-OBS-PRODUCER-NOT-RUN',
  });
});

describe('a registry with a render log', () => {
  it.each([
    ['limit', '0'],
    ['limit', '-1'],
    ['limit', 'abc'],
    ['since', 'abc'],
    ['until', 'abc'],
  ])('refuses %s=%s, naming the key', async (key, value) => {
    const response = await createNextRouteHandlers(
      handlersOver({ getRenderLog: () => ENTRIES })
    ).GET(makeNextRequest(`http://app.test/ui-bridge/render-log?${key}=${value}`), {
      params: Promise.resolve({ path: ['render-log'] }),
    });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { success: boolean; error: string };
    expect(body.success).toBe(false);
    expect(body.error).toContain(`"${key}"`);
  });

  it('`until: 0` is a bound', async () => {
    const answer = await handlersOver({ getRenderLog: () => ENTRIES }).getRenderLog({ until: 0 });
    expect(answer.data).toEqual([]);
  });

  it('an empty log answers no entries, not a refusal', async () => {
    const answer = await handlersOver({ getRenderLog: () => [] }).getRenderLog();
    expect(answer).toMatchObject({ success: true, data: [] });
  });

  it.each([
    ['type', { type: 'error' }, ['b', 'd']],
    ['since', { since: 300 }, ['c', 'd']],
    ['until', { until: 200 }, ['a', 'b']],
    ['the newest under limit', { limit: 2 }, ['c', 'd']],
  ] as const)('answers %s', async (_name, query, expected) => {
    const answer = await handlersOver({ getRenderLog: () => ENTRIES }).getRenderLog(query);
    expect(answer.data?.map((e) => e.id)).toEqual(expected);
  });

  it('clears and captures through the registry', async () => {
    const clearRenderLog = vi.fn();
    const handlers = handlersOver({ clearRenderLog, captureSnapshot: () => ({ id: 's' }) });
    expect((await handlers.clearRenderLog()).success).toBe(true);
    expect(clearRenderLog).toHaveBeenCalledOnce();
    expect(await handlers.captureSnapshot()).toMatchObject({ success: true, data: { id: 's' } });
  });
});

/**
 * Plan 2026-12-24-a-render-log-that-is-not-running-still-reads-as-empty-in-the-runner-and-has-no-way-into-createhandlers,
 * Phase 1: an in-process server serves the render log it is given.
 */
describe('a render log given to createHandlers', () => {
  async function served(entries: RenderLogEntry[], isRunning?: boolean) {
    const storage = new InMemoryRenderLogStorage();
    for (const entry of entries) await storage.append(entry);
    const manager = new RenderLogManager({ storage });
    const captureSnapshot = vi.fn<RenderLogManager['captureSnapshot']>();
    const ofRegistry = {
      getRenderLog: vi.fn(() => []),
      clearRenderLog: vi.fn(),
      captureSnapshot: vi.fn(),
    };
    const handlers = createHandlers(
      { ...fakeRegistryLike(), ...ofRegistry },
      makeActionExecutorLike(),
      {
        networkMonitoring: false,
        idleDetection: false,
        renderLog: {
          getEntries: () => manager.getEntries(),
          clear: () => manager.clear(),
          captureSnapshot,
          isRunning,
        },
      }
    );
    return { handlers, captureSnapshot, ofRegistry };
  }

  it.each([true, false, undefined])('answers its entries (isRunning: %s)', async (isRunning) => {
    const { handlers } = await served(ENTRIES, isRunning);
    expect((await handlers.getRenderLog({ type: 'error', limit: 1 })).data).toEqual([ENTRIES[3]]);
  });

  it.each([
    ['holds nothing', [], undefined],
    ['holds nothing that matches', ENTRIES, { since: 500 }],
  ] as const)('that %s: none while it runs, a refusal once it stopped', async (_n, held, query) => {
    const running = await served([...held], true);
    expect(await running.handlers.getRenderLog(query)).toMatchObject({ success: true, data: [] });
    const stopped = await served([...held], false);
    expect(await stopped.handlers.getRenderLog(query)).toMatchObject({
      success: false,
      code: 'UB-OBS-PRODUCER-NOT-RUN',
    });
  });

  it('is cleared, and confirms a capture without its content', async () => {
    const { handlers, captureSnapshot } = await served(ENTRIES, true);
    expect(await handlers.captureSnapshot()).toMatchObject({
      success: true,
      data: { captured: true, timestamp: expect.any(Number) },
    });
    expect(captureSnapshot).toHaveBeenCalledOnce();
    expect((await handlers.clearRenderLog()).success).toBe(true);
    expect((await handlers.getRenderLog()).data).toEqual([]);
  });

  it('answers GET /render-log through the Next.js adapter', async () => {
    const storage = new InMemoryRenderLogStorage();
    await storage.append(ENTRIES[0]);
    const handlers = createHandlers(fakeRegistryLike(), makeActionExecutorLike(), {
      networkMonitoring: false,
      idleDetection: false,
      renderLog: new RenderLogManager({ storage }),
    });
    const response = await createNextRouteHandlers(handlers).GET(
      makeNextRequest('http://app.test/ui-bridge/render-log'),
      { params: Promise.resolve({ path: ['render-log'] }) }
    );
    expect(await response.json()).toMatchObject({ success: true, data: [ENTRIES[0]] });
  });

  it("is never mixed with the registry's", async () => {
    const { handlers, ofRegistry } = await served([], false);
    await handlers.getRenderLog();
    await handlers.clearRenderLog();
    await handlers.captureSnapshot();
    for (const member of Object.values(ofRegistry)) expect(member).not.toHaveBeenCalled();
  });

  it('that fails answers the failure', async () => {
    const fail = async () => {
      throw new Error('storage gone');
    };
    const handlers = createHandlers(fakeRegistryLike(), makeActionExecutorLike(), {
      renderLog: { getEntries: fail, clear: fail, captureSnapshot: fail },
    });
    for (const name of ['getRenderLog', 'clearRenderLog', 'captureSnapshot'] as const) {
      expect(await handlers[name]()).toMatchObject({ success: false, error: 'storage gone' });
    }
  });
});
