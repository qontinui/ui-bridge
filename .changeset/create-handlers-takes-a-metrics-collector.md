---
'@qontinui/ui-bridge': minor
'@qontinui/ui-bridge-server': minor
---

`createHandlers` takes a `metrics` option: a `MetricsCollector` that `GET /debug/action-history` and `GET /debug/metrics` then serve. `UIBridgeRegistry` supplies no action history, so an in-process server had none to serve.

With no collector, the action history is now refused with `METRICS_UNAVAILABLE` (`UB-OBS-PRODUCER-NOT-RUN`) instead of answering an empty list with success. This holds for an in-process server without the option (and without `getActionHistory` on its registry), and for a page whose `debug` feature is off. An empty list now means that a running collector recorded no action.
