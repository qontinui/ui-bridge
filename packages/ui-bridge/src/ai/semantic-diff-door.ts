/**
 * The semantic-diff door: the ONE module behind every `/ai/diff` door
 * (in-process `createHandlers` / `createAIHandlers`, the relay command, and
 * `@qontinui/ui-bridge-server`'s two handler sets), so each door reads `since`
 * the same way and computes the same diff (plan
 * `2026-12-13-game-bridge-followups-residue`, Phase 1, D1 and D3).
 *
 * A door holds its own snapshot history: every `/ai/diff` and `/ai/snapshot`
 * read on that door records into it, uncapped, so a diff never compares
 * truncated element lists and a `snapshotId` read from either route names a
 * snapshot the door holds. The door owns its retention: it keeps the newest
 * snapshots while their elements total at most `maxRetainedElements` (default
 * {@link DEFAULT_MAX_RETAINED_ELEMENTS}) and there are at most
 * `maxRetainedSnapshots` of them (default {@link DEFAULT_MAX_RETAINED_SNAPSHOTS}),
 * evicting the oldest first, and it always keeps the newest one, however large.
 * So with the defaults a page of 3,000 elements retains its 10 newest
 * snapshots (the count bound binds), a page of 20,000 elements its 2 newest
 * (the element budget binds), and a page of 60,000 elements only its newest.
 *
 * An `/ai/snapshot` read records ONCE ({@link SemanticDiffDoor.snapshotForAnswer}):
 * the door converts each element and reads each semantic contributor one time,
 * records that uncapped snapshot, and answers a capped view built from it that
 * shares no object with the record, so a later `since` naming that answer diffs
 * from exactly what the caller was given, and an in-process caller that edits
 * its answer cannot rewrite the history.
 *
 * A diff the door answers carries at most `maxModifications` (20) entries in
 * each of `changes.appeared`, `changes.disappeared` and `changes.modified`,
 * with `appearedTotal` / `appearedTruncated`, `disappearedTotal` /
 * `disappearedTruncated` and `modifiedTotal` / `modifiedTruncated` saying how
 * many there were; its summary names at most 20 appeared and 20 disappeared
 * elements and counts the rest.
 *
 * Each of those reads records one snapshot, a `since` read included (a refused
 * one records none), so a snapshot can be named only while it is retained. A
 * loop that names the same snapshot on every read is refused once it has been
 * evicted: to poll, pass each answer's `toSnapshotId` as the next `since`.
 *
 * `since` is parsed HERE only — every forwarder passes it through unchanged:
 * - absent (or `null`): diff from the newest snapshot the door holds (taken
 *   by an earlier `/ai/diff` or `/ai/snapshot`); with none held, the answer
 *   is `null`;
 * - a finite number, or a string that parses as one: a timestamp in
 *   milliseconds, naming the newest retained snapshot taken at or before it.
 *   Two snapshots taken in the same millisecond resolve to the later one, so
 *   pass a `snapshotId` for an exact baseline;
 * - any other string: a `snapshotId` (`snapshot-<n>-<ms>`). An empty string is
 *   not read as absent: it names no snapshot, and is refused like an id the
 *   door never issued.
 *
 * A `since` the door holds no snapshot for — older than the retained ones, an
 * id it never issued (or no longer retains), a seconds-valued timestamp (an
 * instant in 1970), a non-finite number (on every door but the relay, whose JSON
 * hop carries one as `null`), or a value that is neither a string nor a number
 * (`null` aside) — is refused with
 * `SEMANTIC_DIFF_BASELINE_UNAVAILABLE`, naming the oldest retained snapshot. It
 * is never answered with an empty diff. A long `since` is echoed into the
 * refusal cut to 120 characters and marked with its length. The refusal also
 * carries that echo, the oldest retained snapshot and the retained count as
 * structured `data`, which every door answers beside the message
 * ({@link semanticDiffRefusal}).
 */

import type { ControlSnapshot } from '../control/types';
import { truncateCodePoints } from '../core/text';
import type { FormsResponse, SemanticContribution, SemanticDiff, SemanticSnapshot } from './types';
import { DEFAULT_SNAPSHOT_CONFIG, SemanticSnapshotManager } from './semantic-snapshot';
import { computeDiff, copyContributions } from './semantic-diff';

/** How many elements a door's retained snapshots may hold in all, by default. */
export const DEFAULT_MAX_RETAINED_ELEMENTS = 50_000;

/** How many snapshots a door retains at most, by default. */
export const DEFAULT_MAX_RETAINED_SNAPSHOTS = 10;

/** The internal code a door refuses an unheld `since` with (`UB-VALIDATION-ERROR`). */
export const SEMANTIC_DIFF_BASELINE_UNAVAILABLE = 'SEMANTIC_DIFF_BASELINE_UNAVAILABLE';

/**
 * Thrown by {@link SemanticDiffDoor.diff} when `since` names no snapshot the
 * door holds. Carries its `code` the way the SDK's other thrown errors do, so
 * `codeOfThrown` (the relay client's thrown-error arm) and every in-process
 * door answer it as `UB-VALIDATION-ERROR`.
 */
export class SemanticDiffBaselineUnavailableError extends Error {
  readonly code = SEMANTIC_DIFF_BASELINE_UNAVAILABLE;

  /**
   * What the refusal saw, for a caller that reads it rather than the prose:
   * the `since` it refused (as the message echoes it), the oldest snapshot the
   * door still retains (`null` when it holds none), and how many it retains.
   */
  readonly data: SemanticDiffBaselineUnavailableData;

  constructor(message: string, data: SemanticDiffBaselineUnavailableData) {
    super(message);
    this.name = 'SemanticDiffBaselineUnavailableError';
    this.data = data;
  }
}

/** The structured half of a {@link SemanticDiffBaselineUnavailableError}. */
export interface SemanticDiffBaselineUnavailableData {
  /** The refused `since`, as the message echoes it (cut to 120 characters). */
  since: string;
  /** The oldest snapshot the door retains, or `null` when it holds none. */
  oldestRetained: { snapshotId: string; timestamp: number } | null;
  /** How many snapshots the door retains. */
  retained: number;
}

/**
 * The internal code a door answers a thrown `err` under: the refusal's own
 * code for an unheld baseline, `SEMANTIC_DIFF_ERROR` for anything else.
 */
export function semanticDiffErrorCode(err: unknown): string {
  return err instanceof SemanticDiffBaselineUnavailableError ? err.code : 'SEMANTIC_DIFF_ERROR';
}

/**
 * A thrown `err` as every `/ai/diff` door answers it: its message, its
 * internal code ({@link semanticDiffErrorCode}), and for an unheld baseline the
 * refusal's structured `data`, so a caller can read the oldest retained
 * snapshot instead of parsing the message. Each door maps `code` onto its own
 * envelope.
 */
export function semanticDiffRefusal(err: unknown): {
  error: string;
  code: string;
  data?: SemanticDiffBaselineUnavailableData;
} {
  const error = err instanceof Error ? err.message : String(err);
  const code = semanticDiffErrorCode(err);
  return err instanceof SemanticDiffBaselineUnavailableError
    ? { error, code, data: err.data }
    : { error, code };
}

/** What a door is built from. */
export interface SemanticDiffDoorOptions {
  /** Takes the page's current control snapshot (every registered element). */
  takeControlSnapshot: () => ControlSnapshot;
  /**
   * The registry's semantic contributors, as `SemanticSnapshotConfig.contributionSource`.
   * It must answer a fresh record on each call (each contribution and its
   * `facts` included), never one it keeps and hands out again, because the
   * door records what it returns uncopied: `diff()` and `snapshotForAnswer()`
   * keep it in the history and `capture()` in the snapshot it answers, so an edit made through a
   * record handed out twice would rewrite them.
   * `UIBridgeRegistry.getSemanticContributions` answers a fresh one.
   */
  contributionSource?: () => Record<string, SemanticContribution> | undefined;
  /**
   * The most elements the retained snapshots may hold in all (default
   * {@link DEFAULT_MAX_RETAINED_ELEMENTS}). The oldest snapshots are evicted
   * until the total fits; the newest is kept even when it alone exceeds it.
   * A value that is not a finite number of at least 0 reads as the default.
   */
  maxRetainedElements?: number;
  /**
   * The most snapshots the door retains (default
   * {@link DEFAULT_MAX_RETAINED_SNAPSHOTS}). It bounds a small page's history,
   * which the element budget alone would not (contributions are not counted).
   * A value that is not a finite number of at least 1 reads as the default.
   */
  maxRetainedSnapshots?: number;
}

/** How a {@link SemanticDiffDoor.snapshotForAnswer} view is capped. */
export interface SnapshotAnswerOptions {
  /** The most elements the view lists (default 500, `DEFAULT_SNAPSHOT_CONFIG.maxElements`). */
  maxElements?: number;
  /** The view's estimated token budget, pruning by region priority (default 0 = none). */
  maxTokens?: number;
  /** Detailed form state the view carries as `formsDetail` (the record does not). */
  formsResponse?: FormsResponse;
}

/** One door's diff, snapshot history and captures. */
export interface SemanticDiffDoor {
  /**
   * Take one snapshot into the history and diff it from the baseline `since`
   * names (a `snapshotId`, or a timestamp in milliseconds), or from the newest
   * snapshot held when `since` is absent. `null` when no `since` is given and
   * the door held no snapshot yet. Throws
   * {@link SemanticDiffBaselineUnavailableError} for a `since` the door holds
   * no snapshot for, before taking any snapshot.
   *
   * The answer shares no object with the history: its `contributionChanges`
   * carry copies of the contributions compared, so an in-process caller that
   * edits the answer does not rewrite the baseline the next diff reads.
   */
  diff(since?: unknown): SemanticDiff | null;
  /**
   * Record the control snapshot an `/ai/snapshot` handler took into the
   * history, uncapped, and answer a capped view of that record: its first
   * `maxElements` elements, then pruned to `maxTokens`, with `elementsTotal`
   * / `elementsTruncated` counting the record's elements, under the record's
   * `snapshotId` and `timestamp` (so a `since` read from the answer names it),
   * and carrying `formsResponse` as `formsDetail`.
   *
   * Each element is converted once and each contributor read once: the view is
   * built from the record's own converted elements. It shares no object with
   * the record — its elements are copies and its contributions are copied with
   * `copyContributions` — so the handler may add to it (`networkActivity`) and
   * an in-process caller may edit it without rewriting the baseline a later
   * `since` diffs from.
   */
  snapshotForAnswer(control: ControlSnapshot, options?: SnapshotAnswerOptions): SemanticSnapshot;
  /** How many snapshots the door retains and how many elements they hold in all. */
  retention(): { snapshots: number; elements: number };
  /**
   * The newest retained snapshot, or `null` when the door holds none. It is
   * the history's own snapshot, which must not be handed on to a caller: copy
   * it, or answer a fresh one.
   */
  latest(): SemanticSnapshot | null;
  /**
   * An uncapped snapshot of the current page that does NOT enter the history,
   * so a scoped or structured diff never moves `/ai/diff`'s baseline. Its id
   * reads `capture-<n>-<ms>`, which no `since` can name.
   */
  capture(): SemanticSnapshot;
}

/** Build a door. Each `/ai/diff` door holds exactly one. */
export function createSemanticDiffDoor(options: SemanticDiffDoorOptions): SemanticDiffDoor {
  const maxRetainedElements = boundOr(
    options.maxRetainedElements,
    0,
    DEFAULT_MAX_RETAINED_ELEMENTS
  );
  const maxRetainedSnapshots = boundOr(
    options.maxRetainedSnapshots,
    1,
    DEFAULT_MAX_RETAINED_SNAPSHOTS
  );
  const config = { maxElements: Infinity, contributionSource: options.contributionSource };
  // Builds every snapshot this door records, uncapped. A manager keeps no
  // history: the door's own `retained` list is the history.
  const manager = new SemanticSnapshotManager(config);
  // Captures are built the same way by their own manager, so their ids count
  // apart from the recorded ones. Its search index keeps the last capture's
  // elements reachable.
  const captures = new SemanticSnapshotManager(config);
  // The history every `since` is looked up in, oldest first, and the number of
  // elements it holds in all.
  let retained: SemanticSnapshot[] = [];
  let retainedElements = 0;

  function retain(snapshot: SemanticSnapshot): void {
    retained.push(snapshot);
    retainedElements += snapshot.elements.length;
    // Evict the oldest while either bound is exceeded, never the newest.
    let evict = 0;
    let elements = retainedElements;
    while (
      retained.length - evict > 1 &&
      (elements > maxRetainedElements || retained.length - evict > maxRetainedSnapshots)
    ) {
      elements -= retained[evict].elements.length;
      evict++;
    }
    if (evict > 0) {
      retained = retained.slice(evict);
      retainedElements = elements;
    }
  }

  function record(control: ControlSnapshot): SemanticSnapshot {
    const snapshot = manager.createSnapshot(control);
    retain(snapshot);
    return snapshot;
  }

  function newest(): SemanticSnapshot | null {
    return retained.length > 0 ? retained[retained.length - 1] : null;
  }

  function refuse(since: unknown, why: string): never {
    const oldest = retained[0];
    const held = oldest
      ? `the oldest of the ${retained.length} retained snapshot(s) is ${oldest.snapshotId}, taken at ${oldest.timestamp} (${new Date(oldest.timestamp).toISOString()})`
      : 'this door holds no snapshot yet: read GET /ai/snapshot or GET /ai/diff first';
    const echoed = describeSince(since);
    throw new SemanticDiffBaselineUnavailableError(
      `No retained snapshot for since=${echoed}: ${why}; ${held}. ` +
        '`since` is a snapshotId or a timestamp in milliseconds.',
      {
        since: echoed,
        oldestRetained: oldest
          ? { snapshotId: oldest.snapshotId, timestamp: oldest.timestamp }
          : null,
        retained: retained.length,
      }
    );
  }

  function baselineFor(since: unknown): SemanticSnapshot | null {
    if (since === undefined || since === null) return newest();
    const instant = timestampOf(since);
    if (instant !== undefined) {
      for (let i = retained.length - 1; i >= 0; i--) {
        if (retained[i].timestamp <= instant) return retained[i];
      }
      return refuse(since, 'no retained snapshot was taken at or before that instant');
    }
    if (typeof since === 'string') {
      return (
        retained.find((s) => s.snapshotId === since) ??
        refuse(since, 'no retained snapshot has that id')
      );
    }
    return refuse(since, 'it is neither a snapshotId nor a timestamp');
  }

  return {
    diff(since) {
      const baseline = baselineFor(since);
      const current = record(options.takeControlSnapshot());
      return baseline ? computeDiff(baseline, current) : null;
    },
    snapshotForAnswer(control, answer = {}) {
      const recorded = record(control);
      const elements = manager.budgetElements(
        recorded.elements,
        answer.maxElements ?? DEFAULT_SNAPSHOT_CONFIG.maxElements,
        answer.maxTokens ?? 0
      );
      // Everything but the elements and contributions is the record's own,
      // copied: the page context, forms, modals and counts are derived from
      // every element, as a capped `createSnapshot` derives them.
      const { elements: all, contributions: recordedContributions, ...rest } = recorded;
      const view: SemanticSnapshot = {
        ...structuredClone(rest),
        elements: elements.map((el) => structuredClone(el)),
        elementsTotal: all.length,
        elementsTruncated: elements.length < all.length,
      };
      const contributions = copyContributions(recordedContributions);
      if (contributions) view.contributions = contributions;
      if (answer.formsResponse) view.formsDetail = answer.formsResponse;
      return view;
    },
    retention() {
      return { snapshots: retained.length, elements: retainedElements };
    },
    latest() {
      return newest();
    },
    capture() {
      const snapshot = captures.createSnapshot(options.takeControlSnapshot());
      snapshot.snapshotId = snapshot.snapshotId.replace(/^snapshot-/, 'capture-');
      return snapshot;
    },
  };
}

/**
 * A retention bound as the door applies it: `value` when it is a finite number
 * of at least `min`, otherwise `fallback` (the default), so a bound read from
 * configuration as `NaN`, a string or a negative number cannot switch
 * retention off or empty the history.
 */
function boundOr(value: unknown, min: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min ? value : fallback;
}

/** A `since` read as a timestamp in milliseconds, or `undefined` when it is not one. */
function timestampOf(since: unknown): number | undefined {
  if (typeof since === 'number') return Number.isFinite(since) ? since : undefined;
  if (typeof since === 'string' && since.trim() !== '') {
    const n = Number(since);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

/** The most characters of a `since` a refusal echoes. */
const SINCE_ECHO_LIMIT = 120;

/**
 * A `since` as the refusal names it: cut to {@link SINCE_ECHO_LIMIT} characters
 * and marked with its length, so an oversized `since` cannot grow the refusal
 * with it.
 */
function describeSince(since: unknown): string {
  const text = sinceText(since);
  const cut = truncateCodePoints(text, SINCE_ECHO_LIMIT);
  if (cut === text) return text;
  // A string is counted as it was sent, without the quotes its echo adds.
  const length = typeof since === 'string' ? since.length : text.length;
  return `${cut}... (${length} chars)`;
}

/** A `since` written out whole: a string quoted, anything else as JSON or text. */
function sinceText(since: unknown): string {
  if (typeof since === 'string') return JSON.stringify(since);
  if (typeof since === 'number') return String(since);
  try {
    return JSON.stringify(since) ?? String(since);
  } catch {
    return String(since);
  }
}
