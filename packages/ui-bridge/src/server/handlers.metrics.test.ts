/**
 * The in-process action history and metrics routes say when no metrics
 * collector runs — plan
 * 2026-12-25-ui-bridge-action-history-and-metrics-refuse-without-a-collector,
 * Phase 1.
 *
 * A registry that supplies neither (`UIBridgeRegistry` does not) used to
 * answer `GET /debug/action-history` with `success([])` and
 * `GET /debug/metrics` with element counts. Each now answers
 * `UB-OBS-PRODUCER-NOT-RUN` / `METRICS_UNAVAILABLE`, as the relay does for
 * the history.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { createHandlers, type CreateHandlersConfig, type RegistryLike } from './handlers';
import { createNextRouteHandlers } from './nextjs';
import { UIBridgeRegistry } from '../core/registry';
import { BrowserEventCapture } from '../debug/browser-capture';
import type { ErrorSnapshot } from '../debug/error-snapshot';
import { MetricsCollector } from '../debug/metrics';
import { fakeRegistryLike } from './__fixtures__/registry-like';
import { makeNextRequest } from './__fixtures__/next-request';
import { makeActionExecutorLike } from './__fixtures__/server-handlers';

function handlersOver(registry: Partial<RegistryLike>, config: CreateHandlersConfig = {}) {
  return createHandlers({ ...fakeRegistryLike(), ...registry }, makeActionExecutorLike(), {
    networkMonitoring: false,
    idleDetection: false,
    ...config,
  });
}

/** A collector that recorded one click on each of `targets`. */
function collectorWith(...targets: string[]) {
  const metrics = new MetricsCollector();
  targets.forEach((target, i) =>
    metrics.recordElementAction(target, 'click', {
      success: true,
      durationMs: 5,
      timestamp: 100 + i,
    })
  );
  return metrics;
}

const targets = (data: unknown) => (data as Array<{ target: string }>).map((e) => e.target);

const ARMS = [
  ['getActionHistory', 'its action history is UNKNOWN (not none)'],
  ['getMetrics', 'its interaction metrics are UNKNOWN (not zero)'],
] as const;

describe.each([
  ['a registry with neither member', {}],
  [
    'a registry whose members answer undefined',
    { getActionHistory: () => undefined, getMetrics: () => undefined },
  ],
] as const)('%s', (_name, registry) => {
  it.each(ARMS)('%s refuses', async (name, consequence) => {
    const message = `METRICS_UNAVAILABLE: No metrics collector is running in this page, so ${consequence}`;
    expect(await handlersOver(registry)[name]()).toMatchObject({
      success: false,
      error: message,
      code: 'UB-OBS-PRODUCER-NOT-RUN',
      data: { failureDetails: { errorCode: 'METRICS_UNAVAILABLE', message } },
    });
  });
});

async function expectNextRefusal(...path: string[]) {
  const response = await createNextRouteHandlers(handlersOver({})).GET(
    makeNextRequest(`http://app.test/ui-bridge/${path.join('/')}`),
    { params: Promise.resolve({ path }) }
  );
  expect(await response.json()).toMatchObject({
    success: false,
    code: 'UB-OBS-PRODUCER-NOT-RUN',
    data: { failureDetails: { errorCode: 'METRICS_UNAVAILABLE' } },
  });
}

it('GET /debug/action-history refuses through the Next.js adapter', () =>
  expectNextRefusal('debug', 'action-history'));

it('GET /debug/metrics refuses through the Next.js adapter', () =>
  expectNextRefusal('debug', 'metrics'));

it('GET /control/metrics refuses through the Next.js adapter', () =>
  expectNextRefusal('control', 'metrics'));

describe('the registry members', () => {
  const metrics = collectorWith('a', 'b', 'c');
  const handlers = handlersOver({
    getActionHistory: () => metrics.getHistory(),
    getMetrics: () => metrics.getMetrics(),
  });

  it('are served', async () => {
    const history = await handlers.getActionHistory();
    expect(history.success).toBe(true);
    expect(targets(history.data)).toEqual(['a', 'b', 'c']);
    expect(await handlers.getMetrics()).toMatchObject({
      success: true,
      data: { totalActions: 3 },
    });
  });

  it('answer the newest entries under `limit`', async () => {
    const history = await handlers.getActionHistory({ limit: '2' });
    expect(targets(history.data)).toEqual(['b', 'c']);
  });

  it('that throw answer their own failure, not the refusal', async () => {
    const boom = () => {
      throw new Error('boom');
    };
    const broken = handlersOver({ getActionHistory: boom, getMetrics: boom });
    const history = await broken.getActionHistory();
    expect(history).toMatchObject({ success: false, error: 'boom' });
    expect(history.code).not.toBe('UB-OBS-PRODUCER-NOT-RUN');
    const metrics = await broken.getMetrics();
    expect(metrics).toMatchObject({ success: false, error: 'boom' });
    expect(metrics.code).not.toBe('UB-OBS-PRODUCER-NOT-RUN');
  });
});

describe('the `metrics` option', () => {
  it('that recorded nothing answers an empty history and zero totals', async () => {
    const handlers = handlersOver({}, { metrics: collectorWith() });
    expect(await handlers.getActionHistory()).toMatchObject({ success: true, data: [] });
    expect(await handlers.getMetrics()).toMatchObject({ success: true, data: { totalActions: 0 } });
  });

  it('is served instead of the registry, for both routes', async () => {
    const other = collectorWith('x', 'y', 'z');
    const handlers = handlersOver(
      { getActionHistory: () => other.getHistory(), getMetrics: () => other.getMetrics() },
      { metrics: collectorWith('a', 'b') }
    );
    expect(targets((await handlers.getActionHistory()).data)).toEqual(['a', 'b']);
    expect(targets((await handlers.getActionHistory({ limit: 1 })).data)).toEqual(['b']);
    expect(await handlers.getMetrics()).toMatchObject({ data: { totalActions: 2 } });
  });
});

it('an action that throws leaves the duration metrics finite', async () => {
  const registry = new UIBridgeRegistry();
  const metrics = new MetricsCollector();
  registry.on('action:failed', (event) => metrics.recordEvent(event));
  const executor = makeActionExecutorLike({
    executeAction: async () => {
      throw new Error('boom');
    },
  });
  const routes = createNextRouteHandlers(
    createHandlers(registry, executor, { networkMonitoring: false, idleDetection: false, metrics })
  );

  const action = ['control', 'element', 'save', 'action'];
  await routes.POST(
    makeNextRequest(`http://app.test/ui-bridge/${action.join('/')}`, {
      method: 'POST',
      body: JSON.stringify({ action: 'click' }),
    }),
    { params: Promise.resolve({ path: action }) }
  );

  const answer = await routes.GET(makeNextRequest('http://app.test/ui-bridge/debug/metrics'), {
    params: Promise.resolve({ path: ['debug', 'metrics'] }),
  });
  expect((await answer.json()).data).toMatchObject({
    failedActions: 1,
    avgDurationMs: expect.closeTo(0, -4),
    p95DurationMs: expect.closeTo(0, -4),
  });
});

// Plan 2026-12-25-ui-bridge-metrics-and-action-history-follow-ups, Phase 2.
describe("an error snapshot's recentActions", () => {
  const realError = console.error;
  let capture: BrowserEventCapture | undefined;
  afterEach(() => {
    capture?.uninstall();
    console.error = realError;
  });

  /** The snapshot both reads carry after one page error. */
  async function snapshotOf(registry: Partial<RegistryLike>, config: CreateHandlersConfig = {}) {
    console.error = () => undefined;
    capture = new BrowserEventCapture();
    capture.install();
    const handlers = handlersOver(registry, { consoleCapture: capture, ...config });
    console.error('the page broke');
    const snapshots = (await handlers.getErrorSnapshots!()).data!.snapshots as ErrorSnapshot[];
    const report = (await handlers.getErrorReport!()).data as { snapshots: ErrorSnapshot[] };
    expect(snapshots).toHaveLength(1);
    expect(report.snapshots).toEqual(snapshots);
    return snapshots[0];
  }

  it('are unknown, with the reason, when no collector runs', async () => {
    expect(await snapshotOf({})).toMatchObject({
      recentActions: null,
      recentActionsUnavailable:
        'METRICS_UNAVAILABLE: No metrics collector is running in this page, so its recent actions are UNKNOWN (not none)',
    });
  });

  it('are empty when a collector recorded none', async () => {
    const snapshot = await snapshotOf({}, { metrics: collectorWith() });
    expect(snapshot.recentActions).toEqual([]);
    expect(snapshot).not.toHaveProperty('recentActionsUnavailable');
  });

  it('are the newest five, oldest first, without params or response', async () => {
    const metrics = collectorWith('a', 'b', 'c', 'd', 'e');
    metrics.recordComponentAction(
      'form',
      'submit',
      { success: false, error: 'refused', durationMs: 5, timestamp: 200, result: 'secret-xyz' },
      { text: 'secret-xyz' }
    );
    const snapshot = await snapshotOf({}, { metrics });
    expect(snapshot.recentActions?.map((a) => a.target)).toEqual(['b', 'c', 'd', 'e', 'form']);
    expect(snapshot.recentActions?.[0]).toEqual({
      type: 'element',
      target: 'b',
      action: 'click',
      success: true,
      timestamp: 101,
    });
    expect(snapshot.recentActions?.[4]).toEqual({
      type: 'component',
      target: 'form',
      action: 'submit',
      success: false,
      timestamp: 200,
      error: 'refused',
    });
  });

  it("read the registry's history when there is no `metrics` option", async () => {
    const history = collectorWith('a').getHistory();
    const snapshot = await snapshotOf({ getActionHistory: () => history });
    expect(snapshot.recentActions).toMatchObject([{ target: 'a', action: 'click' }]);
  });
});
