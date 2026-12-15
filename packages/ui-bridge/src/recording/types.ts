/**
 * Recording Session Types
 *
 * Types for the recording session that captures user interactions and produces
 * CooccurrenceExport data for state machine bootstrapping.
 *
 * The CooccurrenceExportData interface matches the Python
 * CooccurrenceExport.to_dict() output exactly (camelCase keys).
 */

import type { ElementFingerprintData } from '../core/element-fingerprint';
import type { Scrubbed } from '../core/redaction';

// ============================================================================
// Recording Session Configuration
// ============================================================================

export interface RecordingSessionConfig {
  /** Post-interaction settle time in ms before taking "after" snapshot (default: 300) */
  debounceMs?: number;
  /** Max fingerprint snapshots to store (default: 500) */
  maxCaptures?: number;
  /** Only capture interactions on registered elements (default: true) */
  filterUnregistered?: boolean;
  /** Keystroke coalescing window in ms (default: 100) */
  keystrokeCoalesceMs?: number;
  /** Auto-save interval in ms for periodic export snapshots (default: 30000) */
  autoSaveIntervalMs?: number;
  /** Callback invoked periodically with a partial CooccurrenceExportData for crash recovery */
  onAutoSave?: (partialExport: CooccurrenceExportData) => void;
}

// ============================================================================
// Recording Session Output
// ============================================================================

export interface RecordingSessionResult {
  sessionId: string;
  duration: number;
  exportData: CooccurrenceExportData;
  /**
   * Each recorded interaction, in order, with the registry id it was recorded
   * against. A geometry row (an entity drawn in a canvas) has no fingerprint,
   * so its `targetElementId` is the only identifier the session keeps for it.
   */
  interactions: RecordedInteraction[];
  variables: VariableCandidate[];
  interactionCount: number;
  captureCount: number;
  /**
   * How many times a point resolver threw while this session's interceptor
   * attributed a click: one per throw, counted at the throw, so one click whose
   * resolvers throw twice counts 2, and a throw inside a click a resolver
   * itself dispatches counts once.
   * Apart from being counted, a throw is handled as the resolver answering
   * `null`, no entity under the pointer, and it never reaches the page.
   */
  pointResolverErrors: number;
  /**
   * {@link pointResolverErrors} by the thrown value's constructor name
   * (`TypeError`, the `typeof` of a thrown primitive, `null` for null, `unknown` when unreadable),
   * never its message. At most 16 names; throws of any further name count
   * under `'other'`. The values sum to `pointResolverErrors`.
   */
  pointResolverErrorsByName: Record<string, number>;
}

export interface VariableCandidate {
  /** Fingerprint hash of the input element */
  fingerprint: string;
  /** Registry element ID */
  elementId: string;
  /** Input type: text, select, checkbox, radio, etc. */
  inputType: string;
  /** Value the user entered during recording. §4.6 VALUE-bearing — `Scrubbed<string>`. */
  enteredValue: Scrubbed<string>;
  /** Accessible name or label for this field. §4.6 CONTENT-bearing — `Scrubbed<string>`. */
  label: Scrubbed<string>;
  /** Derived parameter name in camelCase */
  suggestedParamName: string;
}

// ============================================================================
// Recorded Interaction
// ============================================================================

export type InteractionActionType =
  | 'click'
  | 'type'
  | 'select'
  | 'submit'
  | 'navigate'
  | 'check'
  | 'uncheck';

export interface RecordedInteraction {
  id: string;
  timestamp: number;
  actionType: InteractionActionType;
  targetFingerprint: string | null;
  targetElementId: string | null;
  beforeCaptureId: string;
  afterCaptureId: string;
  /** For type/select actions, the value entered. §4.6 VALUE-bearing — `Scrubbed<string>`. */
  value?: Scrubbed<string>;
  /** The click's point from the row's host, for a click attributed to a geometry row ({@link InteractionEvent.point}). */
  point?: { x: number; y: number };
}

// ============================================================================
// Interaction Interceptor Events
// ============================================================================

export interface InteractionEvent {
  timestamp: number;
  actionType: InteractionActionType;
  targetElementId: string;
  targetElement: HTMLElement | SVGElement;
  /** §4.6 VALUE-bearing — `Scrubbed<string>`; gated where the value enters (interceptor). */
  value?: Scrubbed<string>;
  /**
   * Where a click attributed to a geometry row (an entity drawn in a canvas,
   * resolved by its host's point resolver) landed, in CSS px from the border
   * box of the row's `element` (the scene's host): what a replay passes to the entity's pointer
   * verbs. Set only for a geometry attribution.
   */
  point?: { x: number; y: number };
}

// ============================================================================
// CooccurrenceExport — matches Python CooccurrenceExport.to_dict()
// ============================================================================

export interface TransitionRecordData {
  actionId: string;
  actionType: string;
  targetFingerprint: string | null;
  beforeCaptureId: string;
  afterCaptureId: string;
  appearedFingerprints: string[];
  disappearedFingerprints: string[];
  timestamp: number;
}

export interface PresenceMatrixEntryData {
  captureId: string;
  url: string;
  fingerprints: string[];
}

export interface FingerprintStatsData {
  totalAppearances: number;
  captureIds: string[];
  firstSeen: number;
  lastSeen: number;
}

export interface StateCandidateData {
  fingerprints: string[];
  cooccurrenceRate: number;
  positionZone?: string;
  landmarkContext?: string;
}

/**
 * Full export from a recording session.
 * This is the canonical input to FingerprintStateDiscovery.load_cooccurrence_export().
 */
export interface CooccurrenceExportData {
  sessionId: string;
  exportedAt: number;
  allFingerprints: string[];
  fingerprintDetails: Record<string, ElementFingerprintData>;
  presenceMatrix: PresenceMatrixEntryData[];
  cooccurrenceCounts: Record<string, Record<string, number>>;
  fingerprintStats: Record<string, FingerprintStatsData>;
  transitions: TransitionRecordData[];
  stateCandidates: StateCandidateData[];
}

// ============================================================================
// Recording Status
// ============================================================================

export interface RecordingStatus {
  active: boolean;
  sessionId?: string;
  duration: number;
  interactionCount: number;
  captureCount: number;
  /**
   * The active session's point-resolver throws so far
   * ({@link RecordingSessionResult.pointResolverErrors}). Absent when no
   * session is active.
   */
  pointResolverErrors?: number;
  /**
   * The active session's throws so far by error name
   * ({@link RecordingSessionResult.pointResolverErrorsByName}). Absent when no
   * session is active.
   */
  pointResolverErrorsByName?: Record<string, number>;
}
