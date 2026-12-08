/**
 * Specs Module
 *
 * Declarative specification system for UI Bridge elements.
 * Specs define expected element behavior as assertions that can
 * be authored, stored, executed, and used for regression testing.
 */

// Types
export type {
  SpecCategory,
  SpecSeverity,
  SpecSource,
  SpecTarget,
  SpecAssertion,
  SpecGroup,
  SpecConfig,
  SpecMetadata,
  SpecAssertionResult,
  SpecGroupResult,
  SpecExecutionResult,
  SpecExecutionOptions,
  SpecCoverage,
  SpecEventType,
  SpecEvent,
  AssertionCondition,
  SetupAction,
  // State machine section types
  SpecState,
  SpecStateShape,
  SpecTransition,
  SpecTransitionAction,
  SpecStateMachine,
  SpecStateMachineShape,
  // Discovered spec wrapper
  DiscoveredSpec,
  SpecValidationRollup,
  // Testing section types
  SpecTestingConfig,
  SpecGroupTesting,
  TestScenario,
  TestStep,
  TestFixture,
  TestDataAsset,
  AsyncStrategy,
  TestInfrastructureRequirements,
} from './types';

// Re-export AI types used in spec assertions
export type { AssertionType, SearchCriteria } from '../ai/types';

export {
  SPEC_CONFIG_VERSION,
  SPEC_FILE_EXTENSION,
  VALID_ASSERTION_TYPES,
  VALID_SPEC_CATEGORIES,
  VALID_SPEC_SEVERITIES,
  VALID_SPEC_SOURCES,
} from './types';

// Validator
export {
  validateSpecConfig,
  validateSpecGroup,
  validateSpecAssertion,
  isValidAssertionType,
  isValidSpecCategory,
  isValidSpecSeverity,
  isValidSpecSource,
} from './validator';
export type { ValidationResult, ValidationError } from './validator';

// Migration
export {
  migrateFromTestGeneratorOutput,
  migrateLegacyAssertion,
  migrateLegacyTarget,
  coerceAssertionType,
} from './migration';
export type {
  LegacyTestGeneratorOutput,
  LegacyTestSpecification,
  LegacyTestAssertion,
  LegacyTestTarget,
} from './migration';

// Store
export { SpecStore, getGlobalSpecStore, resetGlobalSpecStore } from './store';
export type { SpecListener, SpecFilterOptions } from './store';

// Executor
export { SpecExecutor, resolveTarget } from './executor';
export type { SpecExecutorConfig } from './executor';

// Style types
export type {
  DesignTokens,
  StyleConstraint,
  StyleRule,
  StyleGuideConfig,
  StyleConstraintResult,
  StyleValidationResult,
  StyleAuditReport,
} from './style-types';
export { STYLE_GUIDE_FILE_EXTENSION, STYLE_GUIDE_VERSION } from './style-types';

// Style validator
export {
  validateElement,
  resolveTokenValue,
  runStyleAudit,
  evaluateConstraint,
} from './style-validator';
export type { StyleValidationOptions } from './style-validator';

// Design-inspection requests: the one implementation both in-package transports
// (server handlers, browser command handlers) answer `/design/element/:id/styles`,
// `/design/snapshot`, `/design/responsive`, `/design/audit` and
// `/control/viewport-constraints` with. Exported so
// a host with its own dispatcher (the qontinui-runner webview's
// `useDesignEvents`) answers with the same model instead of a third copy. The
// root entry already exports the design inspector these functions call, so it
// gains no DOM code. The `./specs` subpath does: it now bundles the inspector,
// token and root-width modules. None of them touches `window` or `document` at
// module load, so a Node consumer of `./specs` still imports it safely; the
// cost is bundle size, accepted so the subpath and the root expose one model.
export {
  elementStylesOf,
  designSnapshotOf,
  responsiveSnapshotsOf,
  parseDesignSnapshotRequest,
  parseResponsiveSnapshotsRequest,
  designAuditOf,
  viewportConstraintsOf,
  DesignRequestError,
  designFailureCode,
  DEFAULT_DESIGN_RECORD_BUDGET,
  DEFAULT_AUDIT_ELEMENT_LIMIT,
  DEFAULT_AUDIT_MAX_RESULTS,
  MAX_RESPONSIVE_VIEWPORTS,
} from './design-request';
export type {
  DesignElementSource,
  ViewportConstraintsResponse,
  ElementStylesResponse,
  AuditResultBounds,
  DesignSelectionReport,
  DesignSelectionBounds,
  DesignAuditBounds,
  DesignSnapshotRequest,
  DesignSnapshotResponse,
  ResponsiveSnapshotsRequest,
  ResponsiveSnapshotsResponse,
  ParsedDesignSnapshotRequest,
  ParsedResponsiveSnapshotsRequest,
  DesignAuditRequest,
  DesignAuditResponse,
  StyleGuideDesignAuditReport,
  HeuristicDesignAuditReport,
  HeuristicDesignAuditIssue,
} from './design-request';

// The pure core of `/design/audit`: `designAuditOf` above is its web adapter,
// and the React Native server reaches `auditDesign` through this entry with an
// adapter over its registered elements, so both answer with one model. No DOM
// access.
export { auditDesign } from './design-audit-core';
export type {
  DesignAuditAdapter,
  HeuristicInput,
  HeuristicId,
  HeuristicCoverage,
  HeuristicCoverageStatus,
  HeuristicCoverageDeclaration,
} from './design-audit-core';

// `/design/evaluate*` requests over registered elements — the same shared
// implementation pattern, exported for the same reason. `parseEvaluateRequest`
// is the pure body parse alone, so a transport with no DOM (the React Native
// server) refuses with the same rules.
export {
  evaluateRegisteredQuality,
  parseEvaluateRequest,
  captureQualityBaseline,
  diffQualityBaseline,
  collectDesignData as collectRegisteredDesignData,
  QualityRequestError,
  qualityFailureCode,
} from './quality-request';
export type {
  QualityElementSource,
  QualityBaselineRequest,
  QualityDiffRequest,
  DesignCollectOptions,
  ParsedEvaluateRequest,
} from './quality-request';

// Style inference (draft style guide + token drift from computed styles).
// Pure — no DOM access — so the native package reaches it through this entry.
export {
  STYLE_CATEGORIES,
  ORDINAL_PREFIX,
  DEFAULT_MAX_PER_CATEGORY,
  DEFAULT_COLOR_DELTA_E,
  DEFAULT_PX_TOLERANCE,
  DEFAULT_MAX_LISTED,
  COLOR_MATCH_DELTA_E,
  buildStyleInventory,
  inferStyleGuideFromInventory,
  computeTokenDrift,
  styleValuesEquivalent,
  canonicalColorsMatch,
  lengthCategoryOfName,
} from './style-inference';
export type {
  StyleCategory,
  StyleSample,
  StyleInventory,
  StyleInventoryOptions,
  InventoryEntry,
  CategoryTruncation,
  InferOptions,
  InferredStyleGuide,
  DeclaredTokenSet,
  DeepPartialTokens,
  DriftOptions,
  DriftTolerance,
  DriftVerdict,
  DriftUnit,
  NearestToken,
  UndeclaredValue,
  UnusedToken,
  UnresolvedToken,
  CategoryDrift,
  CategoryDriftStatus,
  ListTruncation,
  TokenDriftReport,
} from './style-inference';
export {
  DEFAULT_MAX_ELEMENTS,
  StyleInferenceRequestError,
  styleInferenceFailureCode,
  parseInferBody,
  parseDriftBody,
  loadedGuideTokens,
} from './style-inference-body';
export type {
  StyleSampleOptions,
  InferBody,
  DriftBody,
  DeclaredSourceSpec,
} from './style-inference-body';
export { inferRegisteredStyleGuide, diffRegisteredDesignTokens } from './style-inference-request';
export type {
  StyleCaptureReport,
  StyleInferenceResponse,
  TokenDriftResponse,
} from './style-inference-request';
export type { StyleSampleScope } from './style-inference-body';
// color-utils' parseColor delegates to style-color's: the quality metrics, the audit
// heuristics and computeContrastRatio read colour through it.
export { canonicalColor, deltaE2000 } from './style-color';

// Design compare and style fingerprint (per-dimension differences between two
// pages, and a per-component style vector). Pure — no DOM access — and no
// score, total or similarity anywhere in either output.
export {
  DESIGN_SNAPSHOT_SCHEMA,
  COMPARE_READ_SET,
  COMPARE_LABEL_MAX,
  MAX_COMPARE_ELEMENTS,
  MAX_COMPARE_VIEWPORTS,
  COMPARE_BODY_BUDGET_BYTES,
  DesignCompareInputError,
  designCompareFailureCode,
  normalizeCompareSnapshot,
  toCompareSnapshot,
  readBackdrop,
} from './design-snapshot';
export type {
  DesignCompareSnapshot,
  CompareElement,
  CompareViewport,
  CompareViewportInput,
  CompareColorScheme,
  CompareSnapshotContext,
  CompareStyleProperty,
} from './design-snapshot';
export { segmentBands, buildContainmentTree } from './design-bands';
export type {
  BandSegmentation,
  BandsUnknown,
  BandsUnknownReason,
  DesignBand,
  SegmentBandsOptions,
  StructureSource,
  ContainmentTree,
} from './design-bands';
export {
  compareDesignSnapshots,
  compareNormalizedSnapshots,
  matchElements,
  alignBands,
  normalizeCompareSide,
  MATCHING_MODES,
  COMPARE_DIMENSIONS,
  DEFAULT_MAX_MATCH_DISTANCE,
} from './design-compare';
export type {
  DesignComparison,
  DesignCompareOptions,
  CompareSideInput,
  ComparedPair,
  CompareDimensions,
  DimensionResult,
  DimensionUnknownReason,
  ElementMatching,
  MatchingMode,
  MatchPass,
  MatchedPair,
  UnmatchedElement,
  BandAlignment,
  BandEditOp,
} from './design-compare';
export {
  computeStyleFingerprint,
  fingerprintDistance,
  FINGERPRINT_TEST_TOLERANCES,
  FINGERPRINT_COMPONENTS,
  STYLE_FINGERPRINT_VERSION,
} from './style-fingerprint';
export type {
  StyleFingerprint,
  FingerprintComponent,
  FingerprintComponentId,
  FingerprintGroup,
  FingerprintDistance,
  FingerprintDistanceComponent,
  FingerprintUnknownReason,
} from './style-fingerprint';
// The two routes' bodies and answers (pure, shared with ui-bridge-native) and
// their DOM live capture (shared by the server handlers and the relay).
export {
  parseCompareBody,
  parseFingerprintBody,
  answerDesignCompare,
  answerStyleFingerprint,
  stripCompareLabels,
  DEFAULT_LIVE_MAX_ELEMENTS,
  DESIGN_COMPARE_ROUTE,
  STYLE_FINGERPRINT_ROUTE,
} from './design-compare-body';
export type {
  CompareBody,
  FingerprintBody,
  ParsedCompareSide,
  LiveSideSpec,
  LiveCaptureReport,
  LiveCapturer,
  CompareSideCapture,
  DesignCompareResponse,
  StyleFingerprintResponse,
} from './design-compare-body';
export {
  captureCompareSnapshot,
  compareRegisteredDesigns,
  fingerprintRegistered,
} from './design-compare-request';
export type { CompareCaptureOptions } from './design-compare-request';

// Quality evaluator types
export type {
  ViewportDimensions,
  QualityMetricCategory,
  QualityMetricId,
  MetricFindingSeverity,
  MetricFinding,
  MetricResult,
  MetricContextConfig,
  QualityContext,
  QualityEvaluationReport,
  SnapshotBaseline,
  StyleChange,
  LayoutShift,
  ElementDiff,
  SnapshotDiffReport,
  MetricFunction,
  EvaluateRequest,
} from './quality-types';

// Color utilities
export {
  parseColor,
  rgbToHsl,
  relativeLuminance,
  contrastRatio,
  contrastOfColors,
  isVisibleColor,
  VISIBLE_ALPHA,
  colorDistance,
  clusterColors,
  isGrayscale,
  hueDistance,
} from './color-utils';
export type { RGBA, HSL } from './color-utils';

// Quality metrics
export { METRIC_FUNCTIONS } from './quality-metrics';

// Quality contexts
export { BUILT_IN_CONTEXTS, getContext, listContexts, mergeContext } from './quality-contexts';

// Quality evaluator
export { evaluateQuality, qualityContextProblem } from './quality-evaluator';

// Snapshot diff
export { createBaseline, diffSnapshots } from './quality-diff';

// Architecture spec types
export type {
  TechStackEntry,
  DirectoryEntry,
  ArchitecturePattern,
  ArchitectureConstraint,
  FeatureDependency,
  FeatureSpec,
  ArchitectureConfig,
} from './architecture-types';
export { ARCHITECTURE_FILE_EXTENSION, ARCHITECTURE_CONFIG_VERSION } from './architecture-types';

// API spec types
export type { HttpMethod, SchemaField, ApiEndpoint, DataModel, ApiConfig } from './api-types';
export { API_FILE_EXTENSION, API_CONFIG_VERSION } from './api-types';

// Data spec types
export type {
  ColumnType,
  DataColumn,
  DataIndex,
  DataRelation,
  DataEntity,
  DataSeed,
  DataMigration,
  DataConfig,
} from './data-types';
export { DATA_FILE_EXTENSION, DATA_CONFIG_VERSION } from './data-types';

// Dependency spec types
export type {
  ArtifactKind,
  ArtifactRef,
  DependencyLink,
  ModuleRef,
  DependencyCluster,
  DependencyConfig,
} from './dependency-types';
export { DEPENDENCY_FILE_EXTENSION, DEPENDENCY_CONFIG_VERSION } from './dependency-types';

// Constraint spec types
export type {
  PerformanceBudget,
  BundleBudget,
  BrowserTarget,
  ResponsiveBreakpoint,
  AccessibilityTarget,
  CapacityConstraint,
  ConstraintConfig,
} from './constraint-types';
export { CONSTRAINT_FILE_EXTENSION, CONSTRAINT_CONFIG_VERSION } from './constraint-types';
