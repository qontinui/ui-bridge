/**
 * UI Bridge Server
 *
 * HTTP/WebSocket server adapters for UI Bridge.
 */

// Types
export * from './types';

// Handler factory
export {
  createHandlers,
  createAIHandlers,
  closeAllSpawnedHeadlessTabs,
  type RegistryLike,
  type ActionExecutorLike,
  type CreateHandlersConfig,
} from './handlers';

// Express adapter
export {
  createExpressRouter,
  createExpressApp,
  uiBridgeMiddleware,
  type ExpressAdapterConfig,
} from './express';

// Next.js adapter
export {
  createNextRouteHandlers,
  createUIBridgeHandler,
  createRenderLogHandlers,
  createControlHandlers,
  createDebugHandlers,
  type NextJSAdapterConfig,
  type NextRouteContext,
  type NextRouteHandler,
} from './nextjs';

// Standalone server
export {
  StandaloneServer,
  createStandaloneServer,
  startCLI,
  type StandaloneServerConfig,
} from './standalone';

// WebSocket handler
export { UIBridgeWSHandler, type WebSocketLike } from './websocket-handler';

// WebSocket stream adapter
export {
  createWSStreamBroadcast,
  WSStreamAdapter,
  type WSStreamAdapterConfig,
} from './ws-stream-adapter';

// SSE handler
export { SSEManager } from './sse-handler';

// The one query reader every HTTP adapter answers a request's query string with
export {
  readRouteQuery,
  queryValue,
  searchParamsOfTarget,
  LIST_QUERY_KEYS,
  type RouteQuery,
  type RouteQueryRead,
} from './request-query';
// …and the typed reading of the keys a route declares (`queryTypes`)
export { typedRouteQuery } from './reserved-caller';
export type {
  QueryTypes,
  QueryValueType,
  QueryValueRefusal,
  TypedQueryRead,
} from '../core/query-values';

// Command relay
export {
  CommandRelay,
  TabRoutingError,
  OwnerMismatchError,
  RelayDestroyedError,
  type QueuedCommand,
  type CommandListener,
  type TabListener,
  type PendingCommand,
  type WebSocketClient,
  type TabInfo,
  type TransportDiagnostics,
  type CommandRelayOptions,
  type QueueCommandOptions,
} from './command-relay';

// What became of a result a tab posted (resolveCommand / rejectCommand)
export { type CommandResultOutcome } from './command-registry';

// A relayed command's live answer: a tab's reported failure, or none at all
export {
  TabReportedFailure,
  NoLiveAnswer,
  isTabReportedFailure,
  isNoLiveAnswer,
  type NoLiveAnswerReason,
} from './live-answer';

// Command stream lease and listener slots: the relay owns a stream's end
export { STREAM_LEASE_MS, type StreamEndReason, type StreamLeaseTimings } from './stream-lease';
export { type CommandStreamHandle, type CommandStreamOptions } from './stream-slot';

// Cross-instance relay bus (P0a) — optional shared-state for serverless scale-out.
// The consumer injects its own Redis client class (RedisRelayBusOptions.Redis).
export {
  RedisRelayBus,
  RelayBusInitError,
  createRedisRelayBus,
  redactRedisUserinfo,
  summarizeRedisError,
  type RedisRelayBusOptions,
  type RelayBusErrorSummary,
  type RelayBus,
  type RelayBusReadiness,
  type RelayCommandEnvelope,
  type RelayResponseEnvelope,
  type RedisConstructorLike,
  type RedisLike,
} from './relay-bus';

// Relay handlers
export { createRelayHandlers, type RelayHandlersOptions } from './relay-handlers';

// Window-scoped client facade (Phase 3 — sugar over the per-call windowLabel option)
export { windowScope, type WindowScopedBridge } from './window-scope';

// CDP tab discovery
export { CDPTabDiscovery, type CDPTarget, type CDPTabsConfig } from './cdp-tabs';

// Shared selector matcher (single source of truth for element filter queries)
export {
  matchesElementSelector,
  type MatchableElement,
  type ElementSelector,
} from './selector-match';
