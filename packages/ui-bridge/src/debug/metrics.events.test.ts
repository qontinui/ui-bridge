/**
 * The metrics collector over the real event producer
 * (`../core/element-action-events.ts`): an answer that carries no duration
 * still counts with a measured one, so no figure reads `NaN`, and a component
 * action is an entry of type `component` with no result.
 */
import { expect, it } from 'vitest';
import {
  withComponentActionEvents,
  withElementActionEvents,
  type ElementActionEventSink,
} from '../core/element-action-events';
import type { BridgeEvent } from '../core/types';
import { MetricsCollector } from './metrics';

function collecting() {
  const metrics = new MetricsCollector();
  const sink: ElementActionEventSink = {
    dispatchEvent: (type, data) =>
      metrics.recordEvent({ type, data, timestamp: Date.now() } as BridgeEvent),
    getComponent: () => ({ actions: [{ id: 'submit' }] }),
  };
  return { metrics, sink };
}

it('an answer with no duration or time is counted with measured ones', async () => {
  const { metrics, sink } = collecting();
  const before = Date.now();
  await withElementActionEvents(sink, 'go', 'click', async () => ({ success: true }));
  await withElementActionEvents(sink, 'go', 'click', async () => undefined);
  const history = metrics.getHistory({ since: before });
  expect(history).toHaveLength(2);
  for (const entry of history) {
    expect(entry.success).toBe(true);
    expect(Number.isFinite(entry.durationMs)).toBe(true);
  }
  expect(Number.isFinite(metrics.getMetrics().avgDurationMs)).toBe(true);
});

it('a component action is an entry of type component, without its result', async () => {
  const { metrics, sink } = collecting();
  await withComponentActionEvents(sink, 'form', 'submit', async () => ({
    success: true,
    result: 'secret-xyz',
  }));
  expect(metrics.getHistory()).toMatchObject([
    { type: 'component', target: 'form', action: 'submit', success: true },
  ]);
  expect(JSON.stringify(metrics.getHistory())).not.toContain('secret-xyz');
});
