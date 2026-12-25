import { noMetrics, type InstrumentUnavailable } from '../core/instrument-unavailable';
import type { ErrorSnapshotAction } from './error-snapshot';
import type { ActionHistoryEntry, MetricsCollector } from './metrics';

/**
 * What the action history and metrics routes read: a `MetricsCollector`, or
 * anything with the same two methods.
 */
export type MetricsSource = Pick<MetricsCollector, 'getHistory' | 'getMetrics'>;

/**
 * The newest `limit` entries of `history` (all of them without a positive
 * `limit`), or the refusal when there is no history to read: no collector ran,
 * which is not "no actions". Both transports answer through this.
 */
export function answerActionHistory(
  history: unknown[] | undefined,
  limit?: unknown
): unknown[] | InstrumentUnavailable {
  if (!history) return noMetrics('its action history is UNKNOWN (not none)');
  const newest = Number(limit) || 0;
  return newest > 0 ? history.slice(-newest) : history;
}

/** How many actions an error snapshot carries. */
const RECENT_ACTION_COUNT = 5;

/**
 * The newest actions of `history` as an error snapshot carries them, oldest
 * first, or `undefined` when there is no history to read.
 */
export function recentActionsOf(
  history: ActionHistoryEntry[] | undefined
): ErrorSnapshotAction[] | undefined {
  return history
    ?.slice(-RECENT_ACTION_COUNT)
    .map(({ type, target, action, success, timestamp, error }) => ({
      type,
      target,
      action,
      success,
      timestamp,
      ...(error === undefined ? {} : { error }),
    }));
}

/** The metrics, or the refusal when no collector computed any. */
export function answerMetrics(metrics: unknown): unknown {
  return metrics ?? noMetrics('its interaction metrics are UNKNOWN (not zero)');
}
