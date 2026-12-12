/**
 * IPC Artifact Store
 *
 * ArtifactStore implementation that persists artifacts to the runner's
 * Rust backend via Tauri IPC for SQLite storage.
 *
 * Falls back to MemoryArtifactStore when not running in a Tauri context.
 */

import type { ResultArtifact, ArtifactStore, ArtifactQuery } from './types';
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

/**
 * A runner row as a ResultArtifact, or null when a payload does not parse to
 * an object. A row that cannot be read matches no query: it is never counted
 * under any outcome, `unknown` included.
 */
function fromRunnerRow(row: unknown): ResultArtifact | null {
  if (typeof row !== 'object' || row === null) return null;
  const r = row as Partial<RunnerArtifactRow>;
  const parse = (json: unknown): Record<string, unknown> | null => {
    if (typeof json !== 'string') return null;
    try {
      const v: unknown = JSON.parse(json);
      return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  const source = parse(r.sourceJson);
  const result = parse(r.resultJson);
  const environment = parse(r.environmentJson);
  if (!source || !result || !environment) return null;
  if (typeof r.artifactId !== 'string' || typeof r.createdAt !== 'string') return null;
  return {
    artifactId: r.artifactId,
    source: source as unknown as ResultArtifact['source'],
    result: result as unknown as ResultArtifact['result'],
    environment: environment as unknown as ResultArtifact['environment'],
    createdAt: r.createdAt,
    immutable: true,
  };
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
      const row = await this.invoke('plugin:ui-bridge|get_artifact', { artifactId });
      return fromRunnerRow(row);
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
    for (let offset = 0; matching.length < want; offset += RUNNER_PAGE) {
      const rows = (await this.invoke('plugin:ui-bridge|query_artifacts', {
        query: { ...runnerQuery, limit: RUNNER_PAGE, offset },
      })) as unknown[];
      for (const row of rows) {
        const artifact = fromRunnerRow(row);
        if (artifact && matchesArtifactQuery(artifact, query)) matching.push(artifact);
      }
      // A short page is the last one. Rows inserted while paging can shift a
      // row across a page boundary (the order is newest first); that window is
      // accepted rather than read as completeness.
      if (rows.length < RUNNER_PAGE) break;
    }
    return pageArtifacts(matching, query);
  }

  async verify(artifactId: string): Promise<boolean> {
    if (this.invoke) {
      const result = await this.invoke('plugin:ui-bridge|verify_artifact', { artifactId });
      return result as boolean;
    }
    return this.fallback.verify(artifactId);
  }

  async count(): Promise<number> {
    if (this.invoke) {
      const result = await this.invoke('plugin:ui-bridge|count_artifacts', {});
      return result as number;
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
