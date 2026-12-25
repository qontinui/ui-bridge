---
'@qontinui/ui-bridge': minor
'@qontinui/ui-bridge-server': minor
---

The action history and metrics count component actions, and a relayed metrics read asks the page.

A component action emits `action:started` and `action:completed` or `action:failed`, as an element action does, with a `componentId` instead of an `elementId`. The provider's executor, `createHandlers` and the page's relay commands all emit them, so `GET /debug/action-history` lists the action with `type: component`. The event holds no params, result or error text, and names an action that the component does not declare `unknown`.

The `response` of `action:completed` and `action:failed` always has `success`, `durationMs` and `timestamp`. An action whose answer carried no duration used to turn the duration metrics into `NaN`.

Relay handlers answer `GET /debug/metrics` (and `/control/metrics`, `/control/interaction-metrics`) from the page's metrics collector. They refuse with `METRICS_UNAVAILABLE` when the page runs none, and fail when there is no page to ask.

An error snapshot's `recentActions` tells "none" from "unknown". It lists the last five actions as objects, or is `null` with the reason in `recentActionsUnavailable` when no metrics collector runs. It used to be an empty list then, and a list of `unknown action` otherwise. The new type `ErrorSnapshotAction` describes an entry.

Breaking in this release:

- `ErrorSnapshot.recentActions` is `ErrorSnapshotAction[] | null`, no longer `string[]`.
- `ErrorSnapshotConfig.getRecentActions` answers `ErrorSnapshotAction[] | undefined`, no longer `string[]`.
- `RegistryLike.getActionHistory` answers `ActionHistoryEntry[] | undefined`, no longer `unknown[] | undefined`.
- Relay handlers no longer answer `GET /debug/metrics` with the server's `uptime`, `memory` and `pendingCommands`. `relay.getTransportDiagnostics()` has the pending count as `pendingCommandCount`, and so does the Next.js adapter's `GET /health` when you give it the relay; nothing replaces the other two.
- An `action:*` event can carry `componentId` and no `elementId`. If your app feeds a collector from these events and also calls `recordComponentAction` for the same action, drop the call, or the action counts twice.
- A WebSocket client that set only `componentIds` no longer receives element events. A WebSocket or SSE client that named only elements receives no component events. A WebSocket client's ids now also narrow the `element:registered`, `element:unregistered`, `component:registered` and `component:unregistered` events.
