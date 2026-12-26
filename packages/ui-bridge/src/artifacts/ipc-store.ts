/**
 * IPC Artifact Store
 *
 * ArtifactStore implementation that persists artifacts to the runner's
 * Rust backend via Tauri IPC for SQLite storage.
 *
 * Falls back to MemoryArtifactStore when not running in a Tauri context.
 */

import type { ResultArtifact, ArtifactStore, ArtifactQuery } from './types';
import type { AssertionOutcome } from '../observation/outcome';
import { MemoryArtifactStore, matchesArtifactQuery, pageArtifacts } from './memory-store';

/**
 * Tauri invoke function type (from @tauri-apps/api).
 */
type TauriInvoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

/**
 * Detect whether we're in a Tauri environment and get the invoke function.
 */
function getTauriInvoke(): TauriInvoke | null {
  try {
    if (typeof window !== 'undefined' && '__TAURI__' in window) {
      const tauri = (window as Record<string, unknown>).__TAURI__ as Record<string, unknown>;
      const core = tauri.core as Record<string, unknown> | undefined;
      if (core && typeof core.invoke === 'function') {
        return core.invoke as TauriInvoke;
      }
    }
  } catch {
    // Not in Tauri
  }
  return null;
}

/**
 * One row as the runner stores and serves it (`qontinui-runner`
 * `src-tauri/src/database/types.rs` `Artifact`, camelCase): the three payload
 * objects travel as JSON strings, and `passed` is the runner's own two-valued
 * index column — `null` for a result that is neither passed nor failed.
 */
interface RunnerArtifactRow {
  artifactId: string;
  sourceJson: string;
  resultJson: string;
  environmentJson: string;
  createdAt: string;
  passed: boolean | null;
}

/** The runner's `query_artifacts` filter (its `ArtifactQuery`, camelCase). */
interface RunnerArtifactQuery {
  specId?: string;
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
  offset?: number;
}

/**
 * Rows fetched per `query_artifacts` call while paging. The runner applies
 * `LIMIT 100` when none is sent, so an outcome, contract or run filter — which
 * it cannot apply itself — must page through explicitly or it reads only the
 * 100 newest rows.
 */
const RUNNER_PAGE = 500;

function toRunnerRow(artifact: ResultArtifact): RunnerArtifactRow {
  const outcome = artifact.result.outcome;
  return {
    artifactId: artifact.artifactId,
    sourceJson: JSON.stringify(artifact.source),
    resultJson: JSON.stringify(artifact.result),
    environmentJson: JSON.stringify(artifact.environment),
    createdAt: artifact.createdAt,
    passed: outcome === 'passed' ? true : outcome === 'failed' ? false : null,
  };
}

/** Whether a parsed `resultJson` states one of the three verdicts. */
function hasOutcome(result: object): result is { outcome: AssertionOutcome } {
  const outcome = (result as { outcome?: unknown }).outcome;
  return outcome === 'passed' || outcome === 'failed' || outcome === 'unknown';
}

/**
 * A runner row as a ResultArtifact, or null when it cannot be read: a payload
 * that does not parse to a plain object (an array is not one), or a result
 * that states no valid `outcome` — returned as is, its verdict would read
 * `undefined` or a value that is not a verdict. `query` drops such a row from
 * the rows the runner returns, so it is never listed under any outcome,
 * `unknown` included.
 */
function fromRunnerRow(row: unknown): ResultArtifact | null {
  if (typeof row !== 'object' || row === null) return null;
  const r = row as Partial<RunnerArtifactRow>;
  const parse = (json: unknown): object | null => {
    if (typeof json !== 'string') return null;
    try {
      const v: unknown = JSON.parse(json);
      return typeof v === 'object' && v !== null && !Array.isArray(v) ? v : null;
    } catch {
      return null;
    }
  };
  const source = parse(r.sourceJson);
  const result = parse(r.resultJson);
  const environment = parse(r.environmentJson);
  if (!source || !result || !environment || !hasOutcome(result)) return null;
  if (typeof r.artifactId !== 'string' || typeof r.createdAt !== 'string') return null;
  return {
    artifactId: r.artifactId,
    source: source as ResultArtifact['source'],
    result: result as ResultArtifact['result'],
    environment: environment as ResultArtifact['environment'],
    createdAt: r.createdAt,
    immutable: true,
  };
}

/**
 * Whether an invoke rejection is the runner's own "no such artifact" answer
 * for this id. Tauri rejects a `Result<_, String>` command with the bare
 * string; match it exactly, because Tauri's own rejections (an absent plugin,
 * an unknown command, an ACL denial) also say "not found" and must propagate
 * rather than read as an absent artifact.
 */
function isRunnerNotFound(err: unknown, artifactId: string): boolean {
  const msg = typeof err === 'string' ? err : err instanceof Error ? err.message : '';
  return msg === `Artifact '${artifactId}' not found`;
}

export class IpcArtifactStore implements ArtifactStore {
  private invoke: TauriInvoke | null;
  private fallback: MemoryArtifactStore;

  constructor() {
    this.invoke = getTauriInvoke();
    this.fallback = new MemoryArtifactStore();
  }

  async save(artifact: ResultArtifact): Promise<void> {
    if (this.invoke) {
      await this.invoke('plugin:ui-bridge|save_artifact', { artifact: toRunnerRow(artifact) });
    } else {
      await this.fallback.save(artifact);
    }
  }

  async get(artifactId: string): Promise<ResultArtifact | null> {
    if (this.invoke) {
      let row: unknown;
      try {
        row = await this.invoke('plugin:ui-bridge|get_artifact', { artifactId });
      } catch (err) {
        // The runner answers a missing id with an error, not a null row; the
        // store contract is null for "no such artifact". Anything else is a
        // real failure and propagates.
        if (isRunnerNotFound(err, artifactId)) return null;
        throw err;
      }
      if (row === null || row === undefined) return null;
      const artifact = fromRunnerRow(row);
      // The runner HAS this id, so null ("no such artifact") would be false.
      if (!artifact) {
        throw new Error(`Artifact '${artifactId}' is stored but its row cannot be read`);
      }
      return artifact;
    }
    return this.fallback.get(artifactId);
  }

  async query(query: ArtifactQuery): Promise<ResultArtifact[]> {
    if (!this.invoke) return this.fallback.query(query);
    // The runner filters only by spec and date (and its two-valued `passed`
    // column, which cannot express `unknown`). Ask it for those, page through
    // every row it returns (newest first), apply the full filter here, and
    // page the matches — so a match older than the runner's default 100 rows
    // is still found.
    const runnerQuery: RunnerArtifactQuery = {
      ...(query.specId ? { specId: query.specId } : {}),
      ...(query.dateRange ? { dateFrom: query.dateRange.from, dateTo: query.dateRange.to } : {}),
    };
    const want = query.limit ? (query.offset ?? 0) + query.limit : Infinity;
    const matching: ResultArtifact[] = [];
    const seen = new Set<string>();
    for (let offset = 0; matching.length < want; offset += RUNNER_PAGE) {
      const rows = (await this.invoke('plugin:ui-bridge|query_artifacts', {
        query: { ...runnerQuery, limit: RUNNER_PAGE, offset },
      })) as unknown[];
      for (const row of rows) {
        const artifact = fromRunnerRow(row);
        // OFFSET paging over a newest-first order can hand the same row back
        // on the next page when a save lands mid-loop; count each id once.
        if (!artifact || seen.has(artifact.artifactId)) continue;
        seen.add(artifact.artifactId);
        if (matchesArtifactQuery(artifact, query)) matching.push(artifact);
      }
      // A short page is the last one. A row saved while paging shifts older
      // rows down a page (the duplicates are dropped above). Rows can still be
      // missed: the runner orders by created_at alone, so rows sharing a
      // timestamp may reorder between page requests, and a row stamped before
      // rows already read can commit after them.
      if (rows.length < RUNNER_PAGE) break;
    }
    return pageArtifacts(matching, query);
  }

  async verify(artifactId: string): Promise<boolean> {
    if (this.invoke) {
      // The runner answers { valid, computedHash, artifactId }, and rejects a
      // missing id the way get_artifact does — which, like the in-memory
      // store, is not a valid artifact.
      let result: { valid?: unknown } | null;
      try {
        result = (await this.invoke('plugin:ui-bridge|verify_artifact', { artifactId })) as {
          valid?: unknown;
        } | null;
      } catch (err) {
        if (isRunnerNotFound(err, artifactId)) return false;
        throw err;
      }
      if (typeof result?.valid !== 'boolean') {
        throw new Error('verify_artifact answered without a boolean valid');
      }
      return result.valid;
    }
    return this.fallback.verify(artifactId);
  }

  async count(): Promise<number> {
    if (this.invoke) {
      // The runner answers { count }.
      const result = (await this.invoke('plugin:ui-bridge|count_artifacts', {})) as {
        count?: unknown;
      } | null;
      if (typeof result?.count !== 'number') {
        throw new Error('count_artifacts answered without a numeric count');
      }
      return result.count;
    }
    return this.fallback.count();
  }

  /**
   * Whether this store is using Tauri IPC (true) or in-memory fallback (false).
   */
  get isIpcAvailable(): boolean {
    return this.invoke !== null;
  }
}
