/**
 * The four diff reads beside `/ai/diff` — categorize the last diff, a scoped
 * diff, a budgeted summary, and the structured (table/list) change analysis —
 * computed ONCE here and called by every door that answers them: the
 * in-process `createHandlers` and the relay's `executeCommand`. So a relayed
 * read answers exactly what the in-process door answers, and the two cannot
 * drift (plan `2026-12-14-game-bridge-residue-followups`, Phase 1).
 *
 * What each read compares:
 * - `categorizeLastDiff` and a `summarizeDiff` with no bookmark read the
 *   ChangeTracker's last diff (the one its `executeWithDiff`, `waitForChange`
 *   or a bookmark diff computed). A door that has not built its tracker holds
 *   no last diff, so it answers as an empty tracker does.
 * - `getScopedDiff` and `analyzeStructuredChanges` with no bookmark compare the
 *   `/ai/diff` door's newest snapshot with an uncapped capture of the page,
 *   which does not move that door's baseline.
 * - With `fromBookmark`, each compares the named bookmark with the page now,
 *   through the tracker, as the tracker saved it.
 *
 * With nothing to compare, each answers what the in-process door always has:
 * `null` (categorize, scoped), `NO_DIFF` (summarize) and `NO_SNAPSHOT`
 * (structured). None of them takes `since`; an unheld `since` is `/ai/diff`'s
 * refusal alone (`./semantic-diff-door.ts`).
 */

import type { ChangeTracker } from './change-tracker';
import { analyzeStructuredChanges } from './change-tracker';
import { capDiff, DEFAULT_DIFF_CONFIG } from './semantic-diff';
import { noChangeBuffer, type InstrumentUnavailable } from '../core/instrument-unavailable';
import type { SemanticDiffDoor } from './semantic-diff-door';
import type {
  BufferEntry,
  CategorizedDiff,
  SemanticDiff,
  SemanticSnapshot,
  StructuredChangeAnalysis,
} from './types';

/** What a door reads its diffs from. */
export interface DiffReadDeps {
  /** The door's `/ai/diff` door: its newest snapshot is the no-bookmark baseline. */
  door: SemanticDiffDoor;
  /**
   * The door's ChangeTracker, for the reads that compute through it (a scoped
   * diff, a summary, a bookmark diff). It may be built on first use.
   */
  tracker: () => ChangeTracker | Promise<ChangeTracker>;
  /**
   * The door's ChangeTracker if it is already built, else `null`. The last-diff
   * reads use this, so they never build a tracker only to find it empty.
   */
  builtTracker: () => ChangeTracker | null;
  /** Bring the registry's scraped labels up to date before a snapshot is taken. */
  refresh: () => void;
}

/** A read's answer, or the refusal a door maps onto its own envelope. */
export type DiffReadResult<T> = { ok: true; data: T } | { ok: false; error: string; code: string };

function ok<T>(data: T): DiffReadResult<T> {
  return { ok: true, data };
}

function refused<T>(error: string, code: string): DiffReadResult<T> {
  return { ok: false, error, code };
}

/** Categorize the tracker's last diff; `null` while it holds none. */
export function categorizeLastDiffRead(deps: DiffReadDeps): DiffReadResult<CategorizedDiff | null> {
  return ok(deps.builtTracker()?.categorizeLastDiff() ?? null);
}

/**
 * A diff scoped to the elements inside `scope`: from the named bookmark when
 * one is given (`null` when no such bookmark exists), else from the `/ai/diff`
 * door's newest snapshot (`null` while the door holds none).
 */
export async function scopedDiffRead(
  deps: DiffReadDeps,
  request: { scope: string; fromBookmark?: string }
): Promise<DiffReadResult<SemanticDiff | null>> {
  if (request.fromBookmark) {
    const tracker = await deps.tracker();
    return ok(tracker.scopedDiffFromBookmark(request.fromBookmark, request.scope));
  }
  const lastSnapshot = deps.door.latest();
  if (!lastSnapshot) return ok(null);
  const tracker = await deps.tracker();
  deps.refresh();
  const currentSnapshot = deps.door.capture();
  return ok(tracker.computeScopedDiff(lastSnapshot, currentSnapshot, request.scope));
}

/**
 * A text summary of a diff within `budget` characters: of the diff from the
 * named bookmark when one is given, else of the tracker's last diff.
 */
export async function summarizeDiffRead(
  deps: DiffReadDeps,
  request: {
    budget: number;
    includeIds?: boolean;
    includeCategory?: boolean;
    fromBookmark?: string;
  }
): Promise<DiffReadResult<{ summary: string }>> {
  if (!request.budget || request.budget < 1) {
    return refused('Budget must be a positive number', 'VALIDATION_ERROR');
  }
  const options = {
    budget: request.budget,
    includeIds: request.includeIds,
    includeCategory: request.includeCategory,
  };
  // Both arms summarize the tracker's UNCAPPED diff, so the category printed
  // is the one `categorizeLastDiff` answers even past the answer cap.
  if (request.fromBookmark) {
    const tracker = await deps.tracker();
    const summary = tracker.summarizeDiffFromBookmark(request.fromBookmark, options);
    if (summary === null) {
      return refused(`Bookmark not found: ${request.fromBookmark}`, 'NOT_FOUND');
    }
    return ok({ summary });
  }
  const summary = deps.builtTracker()?.summarizeLastDiff(options) ?? null;
  if (summary === null) {
    return refused(
      'No diff available. Execute an action or diff from a bookmark first.',
      'NO_DIFF'
    );
  }
  return ok({ summary });
}

/**
 * The table/list-level changes: from the named bookmark to a snapshot the
 * tracker takes now, or from the `/ai/diff` door's newest snapshot to an
 * uncapped capture.
 */
export async function structuredChangesRead(
  deps: DiffReadDeps,
  request: { fromBookmark?: string } | undefined,
  snapshotNow: () => SemanticSnapshot
): Promise<DiffReadResult<StructuredChangeAnalysis>> {
  let before: SemanticSnapshot;
  let after: SemanticSnapshot;
  if (request?.fromBookmark) {
    const tracker = await deps.tracker();
    const bookmark = tracker.getBookmark(request.fromBookmark);
    if (!bookmark) return refused(`Bookmark not found: ${request.fromBookmark}`, 'NOT_FOUND');
    before = bookmark.snapshot;
    deps.refresh();
    after = snapshotNow();
  } else {
    const lastSnapshot = deps.door.latest();
    if (!lastSnapshot) {
      return refused(
        'No previous snapshot available. Save a bookmark or take a snapshot first.',
        'NO_SNAPSHOT'
      );
    }
    before = lastSnapshot;
    deps.refresh();
    after = deps.door.capture();
  }
  return ok(analyzeStructuredChanges(before, after));
}

/** How many entries {@link changesSinceRead} answers when none is asked for. */
const DEFAULT_CHANGES_LIMIT = 100;

/**
 * The newest `limit` changes the tracker's buffer recorded at or after `since`,
 * left in the buffer, each diff capped as a drain caps it, and how many older
 * ones `limit` left out. `since` is inclusive: two changes can share a
 * millisecond, so a caller that passes its newest `recordedAt` loses none, and
 * drops an entry when both its `recordedAt` and its `sequence` match one it has
 * (`sequence` alone starts again with a new page). While the buffer is not
 * enabled nothing records, so the answer is UNKNOWN.
 */
export function changesSinceRead(
  tracker: ChangeTracker | null,
  { since = 0, limit = DEFAULT_CHANGES_LIMIT }: { since?: number; limit?: number }
): { events: BufferEntry[]; count: number; omitted: number } | InstrumentUnavailable {
  if (!tracker?.isBufferEnabled()) return noChangeBuffer();
  const recorded = tracker.peekBuffer().filter((entry) => entry.recordedAt >= since);
  const omitted = Math.max(0, recorded.length - limit);
  const events = recorded
    .slice(omitted)
    .map((entry) =>
      'diff' in entry
        ? { ...entry, diff: capDiff(entry.diff, DEFAULT_DIFF_CONFIG.maxModifications) }
        : entry
    );
  return { events, count: events.length, omitted };
}

/** A registry element as a scope lookup reads it: its id and its host node. */
interface ScopedElement {
  id: string;
  element?: unknown;
}

/**
 * The ids of the registered elements inside the container `scope` selects, by
 * DOM containment, or `null` when no DOM is available, `scope` selects nothing
 * or is not a valid selector (a scoped diff then falls back to string
 * matching). A geometry row's `element` is the host it is drawn in: an entity
 * lies in every scope that holds its host, as a node inside the host does.
 * One rule for every door's ChangeTracker (`resolveScope`).
 */
export function registeredIdsInScope(
  scope: string,
  elements: () => ReadonlyArray<ScopedElement>
): Set<string> | null {
  if (typeof document === 'undefined') return null;
  try {
    const container = document.querySelector(scope);
    if (!container) return null;
    const ids = new Set<string>();
    for (const el of elements()) {
      if (el.element && container.contains(el.element as Node)) ids.add(el.id);
    }
    return ids;
  } catch {
    // An invalid CSS selector: fall back to string matching.
    return null;
  }
}
