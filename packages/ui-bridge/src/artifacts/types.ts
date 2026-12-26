/**
 * Artifact Types
 *
 * Immutable, content-addressed result records for verification evidence.
 * Each artifact is a tamper-evident envelope around a spec or contract execution result.
 */

import type { SpecExecutionResult, SpecGroupResult } from '../specs/types';
import type { ContractExecutionResult } from '../contracts/types';
import type { AssertionOutcome } from '../observation/outcome';

// =============================================================================
// Core Types
// =============================================================================

export interface ArtifactSource {
  /** Spec config ID (if from spec execution). */
  specId?: string;
  /** Contract ID (if from contract execution). */
  contractId?: string;
  /** Workflow run ID from the runner (for traceability). */
  runId?: string;
  /** How this execution was triggered. */
  triggeredBy: 'manual' | 'ci' | 'scheduled' | 'workflow-step';
}

export interface ArtifactEnvironment {
  /** Browser user agent string. */
  userAgent?: string;
  /** Viewport dimensions at time of execution. */
  viewport?: { width: number; height: number };
  /** Page URL at time of execution. */
  url?: string;
  /** Execution timestamp (ms since epoch). */
  timestamp: number;
  /** UI Bridge SDK version. */
  sdkVersion: string;
}

/**
 * The result payload union covering all execution result types.
 */
export type ArtifactResult = SpecExecutionResult | SpecGroupResult | ContractExecutionResult;

/**
 * An immutable, content-addressed verification result record.
 */
export interface ResultArtifact {
  /** Content-addressed ID: SHA-256 hex digest of the canonical JSON payload. */
  artifactId: string;
  /** What produced this artifact. */
  source: ArtifactSource;
  /** The execution result payload. */
  result: ArtifactResult;
  /** Environment context at time of execution. */
  environment: ArtifactEnvironment;
  /** ISO 8601 creation timestamp. */
  createdAt: string;
  /** Marker field — always true. Signals this record must not be mutated. */
  readonly immutable: true;
}

// =============================================================================
// Query
// =============================================================================

export interface ArtifactQuery {
  /** Filter by spec ID. */
  specId?: string;
  /** Filter by contract ID. */
  contractId?: string;
  /** Filter by workflow run ID. */
  runId?: string;
  /** Filter by date range (ISO 8601). */
  dateRange?: { from: string; to: string };
  /**
   * Only include results whose folded `outcome` is this one. `'passed'` never
   * matches an `unknown` result: a run that decided nothing is not a pass.
   */
  outcome?: AssertionOutcome;
  /** Maximum number of results. */
  limit?: number;
  /** Offset for pagination. */
  offset?: number;
}

// =============================================================================
// Store Interface
// =============================================================================

/**
 * Pluggable storage backend for artifacts.
 * Implementations: MemoryArtifactStore (in-SDK), IpcArtifactStore (runner SQLite).
 */
export interface ArtifactStore {
  /** Persist an artifact. Throws if artifactId already exists (immutable). */
  save(artifact: ResultArtifact): Promise<void>;
  /**
   * Retrieve by content-addressed ID. `null` means there is no such artifact;
   * a store that holds the id but cannot read what it stored throws.
   */
  get(artifactId: string): Promise<ResultArtifact | null>;
  /** Query with filters. */
  query(query: ArtifactQuery): Promise<ResultArtifact[]>;
  /** Verify integrity by recomputing hash and comparing to artifactId. */
  verify(artifactId: string): Promise<boolean>;
  /** Total number of stored artifacts. */
  count(): Promise<number>;
}

// =============================================================================
// Events
// =============================================================================

export type ArtifactEventType =
  | 'artifact:saved'
  | 'artifact:integrity-passed'
  | 'artifact:integrity-failed';

export interface ArtifactEvent {
  type: ArtifactEventType;
  artifactId: string;
  timestamp: number;
}

export type ArtifactListener = (event: ArtifactEvent) => void;
