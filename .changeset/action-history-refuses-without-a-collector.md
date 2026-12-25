---
'@qontinui/ui-bridge': minor
'@qontinui/ui-bridge-server': minor
---

The action history and metrics routes say when no metrics collector runs. `GET /debug/action-history` used to answer an empty list when the page collects no metrics (the `debug` feature is off, or the registry given to `createHandlers` supplies none). It now answers `success: false` with `code: UB-OBS-PRODUCER-NOT-RUN` and `data.failureDetails.errorCode: METRICS_UNAVAILABLE`, in process and over the relay. A client that read the empty list as "no actions" gets a refusal instead.

`GET /debug/metrics` on handlers built with `createHandlers` refuses the same way. It used to answer `{ elementCount, componentCount }`; those counts are gone. The page's `getMetrics` command refuses instead of answering a bare `{ timestamp }`. Relay handlers still answer `GET /debug/metrics` with the server's own uptime, memory and pending commands.

`createHandlers` takes a `metrics` option: a `MetricsCollector` that both routes then serve. `UIBridgeRegistry` supplies no metrics, so an in-process server had none to serve. `createHandlers` does not subscribe the collector to the registry's events.

A relayed `GET /debug/action-history` now honours `limit`, and keeps the newest entries.

The `action:failed` event of an action that threw now carries `durationMs`. Without it one such action turned the duration metrics into `NaN`.
