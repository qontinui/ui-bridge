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
 * snapshot the door holds. Retention is the snapshot manager's own: the 10
 * newest snapshots.
 *
 * An `/ai/snapshot` read reads the semantic contributors ONCE: the snapshot
 * the door records carries a copy of the contributions its handler's answer
 * carries ({@link SemanticDiffDoor.recordSnapshot}), so a later `since` naming
 * that answer diffs from the contributions the caller was given.
 *
 * Each of those reads records one snapshot, a `since` read included (a refused
 * one records none), so a snapshot can be named only while it is among the 10
 * newest. A loop that names the same snapshot on every read is refused once
 * ten newer ones exist: to poll, pass each answer's `toSnapshotId` as the next
 * `since`.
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
import type { SemanticContribution, SemanticDiff, SemanticSnapshot } from './types';
import { SemanticSnapshotManager } from './semantic-snapshot';
import { computeDiff, copyContributions } from './semantic-diff';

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
   * door records what it returns uncopied: `diff()` keeps it in the history
   * and `capture()` in the snapshot it answers, so an edit made through a
   * record handed out twice would rewrite them.
   * `UIBridgeRegistry.getSemanticContributions` answers a fresh one.
   */
  contributionSource?: () => Record<string, SemanticContribution> | undefined;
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
   * Record the control snapshot an `/ai/snapshot` handler already took into
   * the history, uncapped, and answer it. The handler answers its own (capped)
   * view under this snapshot's `snapshotId` and `timestamp`.
   *
   * `contributions` is what that view carries (its `contributions`, or
   * `undefined` when it carries none). The recorded snapshot carries a copy of
   * that record and the contributors are not read again, so one `/ai/snapshot`
   * is one read of each contributor, and the snapshot a `since` names holds the
   * contributions its caller was answered. The copy is the door's own: an
   * in-process caller that edits the view it was answered does not rewrite the
   * baseline a later `since` diffs from.
   *
   * It returns the history's own snapshot, which must not be handed on to a
   * caller: read what the answer needs from it (as each handler reads its
   * `snapshotId` and `timestamp`), copy it, or answer a fresh one.
   */
  recordSnapshot(
    control: ControlSnapshot,
    contributions: Record<string, SemanticContribution> | undefined
  ): SemanticSnapshot;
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
  // While `recordSnapshot` records, the contributions it was handed: the
  // snapshot it takes carries them instead of reading the contributors again.
  let handed: { contributions: Record<string, SemanticContribution> | undefined } | null = null;
  const config = {
    maxElements: Infinity,
    contributionSource: () => (handed ? handed.contributions : options.contributionSource?.()),
  };
  // The history every `since` is looked up in (10 snapshots, uncapped). Its
  // manager's search index also keeps a record per element of the newest one.
  const history = new SemanticSnapshotManager(config);
  // Captures are built the same way and never enter the history, but this
  // manager's search index keeps the last capture's elements reachable.
  const captures = new SemanticSnapshotManager(config);

  function refuse(since: unknown, why: string): never {
    const held = history.getHistory();
    const oldest = held[0];
    const retained = oldest
      ? `the oldest of the ${held.length} retained snapshot(s) is ${oldest.snapshotId}, taken at ${oldest.timestamp} (${new Date(oldest.timestamp).toISOString()})`
      : 'this door holds no snapshot yet: read GET /ai/snapshot or GET /ai/diff first';
    const echoed = describeSince(since);
    throw new SemanticDiffBaselineUnavailableError(
      `No retained snapshot for since=${echoed}: ${why}; ${retained}. ` +
        '`since` is a snapshotId or a timestamp in milliseconds.',
      {
        since: echoed,
        oldestRetained: oldest
          ? { snapshotId: oldest.snapshotId, timestamp: oldest.timestamp }
          : null,
        retained: held.length,
      }
    );
  }

  function baselineFor(since: unknown): SemanticSnapshot | null {
    if (since === undefined || since === null) return history.getLastSnapshot();
    const instant = timestampOf(since);
    if (instant !== undefined) {
      const held = history.getHistory();
      for (let i = held.length - 1; i >= 0; i--) {
        if (held[i].timestamp <= instant) return held[i];
      }
      return refuse(since, 'no retained snapshot was taken at or before that instant');
    }
    if (typeof since === 'string') {
      return history.getSnapshot(since) ?? refuse(since, 'no retained snapshot has that id');
    }
    return refuse(since, 'it is neither a snapshotId nor a timestamp');
  }

  return {
    diff(since) {
      const baseline = baselineFor(since);
      const current = history.createSnapshot(options.takeControlSnapshot());
      return baseline ? computeDiff(baseline, current) : null;
    },
    recordSnapshot(control, contributions) {
      // The door's own copy: a caller in the same process (`createHandlers`,
      // or `executeCommand` called in the page) holds the very record its
      // answer carries, and a record the history shared would change whenever
      // that caller edited its answer.
      handed = { contributions: copyContributions(contributions) };
      try {
        return history.createSnapshot(control);
      } finally {
        handed = null;
      }
    },
    latest() {
      return history.getLastSnapshot();
    },
    capture() {
      const snapshot = captures.createSnapshot(options.takeControlSnapshot());
      captures.clearHistory();
      snapshot.snapshotId = snapshot.snapshotId.replace(/^snapshot-/, 'capture-');
      return snapshot;
    },
  };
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
