import type { RenderLogEntryType } from './snapshot';

/** What a render log read may narrow by. */
export interface RenderLogEntryQuery {
  type?: RenderLogEntryType;
  since?: number;
  until?: number;
  limit?: number;
}

/**
 * The entries a render log read answers, oldest first: those of `type` within
 * `since`..`until` (both inclusive), and of those the NEWEST `limit`. Every
 * reader selects through this, so no transport keeps the oldest entries, or
 * ignores a filter, where another does not.
 */
export function selectRenderLogEntries<T extends { type?: string; timestamp: number }>(
  entries: readonly T[],
  query?: RenderLogEntryQuery
): T[] {
  let results = [...entries];
  if (query?.type) results = results.filter((e) => e.type === query.type);
  if (query?.since) results = results.filter((e) => e.timestamp >= query.since!);
  if (query?.until) results = results.filter((e) => e.timestamp <= query.until!);
  if (query?.limit) results = results.slice(-query.limit);
  return results;
}
