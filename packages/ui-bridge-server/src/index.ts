/**
 * UI Bridge Server
 *
 * `@qontinui/ui-bridge/server` under this package's name, with the page-health
 * and observation names a server consumer reads its answers by. There is no
 * implementation here: a change to a route, a handler or an adapter is made in
 * `packages/ui-bridge/src/server`.
 */

export * from '@qontinui/ui-bridge/server';

// Page health diagnostics, and the observation envelope every page-health
// answer rides in, so a consumer need not import
// `@qontinui/ui-bridge/observation` itself.
export {
  diagnosePageHealth,
  pageHealthUnknown,
  type PageHealthValue,
  type PageHealthObservation,
  type PageHealthInput,
  type PageHealthOptions,
  type PageHealthFinding,
  type PageHealthSeverity,
  Observation,
  ObservationError,
  UNKNOWN_CODES,
  isUnknownCode,
  type UnknownCode,
  type ObservationStatus,
  type ObservationProducer,
  type ObservationCoverage,
  type UnmeasuredDimension,
  type ObservationCache,
  type ObservationProvenance,
  type ObservationUnknown,
  type MeasuredObservation,
  type AbsentObservation,
  type UnknownObservation,
} from '@qontinui/ui-bridge/observation';
