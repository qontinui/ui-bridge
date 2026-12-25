---
'@qontinui/ui-bridge': minor
'@qontinui/ui-bridge-server': minor
---

`createHandlers` takes a `renderLog` option: a `RenderLogManager` that `GET /render-log`, `DELETE /render-log` and `POST /render-log/snapshot` then serve. `UIBridgeRegistry` supplies no render log, so an in-process server had none to serve. Without the option nothing changes.

Element actions run through `UIBridgeProvider`'s executor (`useUIBridge().executeAction`, `useUIElement().trigger`, a workflow's element action steps) now emit `action:started` and `action:completed` or `action:failed`. They used to emit nothing, so `getActionHistory()` and `getMetrics()` (the `debug` feature) missed them. `getElementHistory()` holds them too when `config.elementLog` is enabled at level `info`; at its default level it holds only the failures. If you emit these events yourself around such a call, remove that, or each action is counted twice. If you call `createHandlers` with an executor of your own that calls the provider's, build it on `createActionExecutor` instead, for the same reason.
