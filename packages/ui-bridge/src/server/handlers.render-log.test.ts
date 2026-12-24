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
import type { RenderLogEntry } from '../render-log';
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
