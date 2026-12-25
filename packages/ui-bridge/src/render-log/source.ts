import { selectRenderLogEntries, type RenderLogEntryQuery } from './select-entries';
import type { RenderLogEntry, RenderLogManager } from './snapshot';

/**
 * The render log a transport reads, clears and captures into: a
 * `RenderLogManager`, or anything with the same three methods. One that can
 * stop says so through `isRunning`.
 */
export type RenderLogSource = Pick<RenderLogManager, 'getEntries' | 'clear' | 'captureSnapshot'> & {
  readonly isRunning?: boolean;
};

/** What a read needs of a log. A page's own `__UI_BRIDGE__.renderLog` may supply less than a source. */
export interface ReadableRenderLog {
  getEntries?(): RenderLogEntry[] | Promise<RenderLogEntry[]>;
  readonly isRunning?: boolean;
}

/**
 * The entries of `log` that match `query`, or `undefined` when there is no log
 * or it cannot say.
 * What a log that is not running holds is evidence; that it holds nothing that
 * matches is not. Both transports read through this.
 */
export async function readRenderLog(
  log: ReadableRenderLog | undefined,
  query?: RenderLogEntryQuery
): Promise<RenderLogEntry[] | undefined> {
  const held = await log?.getEntries?.();
  if (!held) return undefined;
  const entries = selectRenderLogEntries(held, query);
  return entries.length === 0 && log?.isRunning === false ? undefined : entries;
}
