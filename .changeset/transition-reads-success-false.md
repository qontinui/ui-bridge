---
'@qontinui/ui-bridge': patch
---

`canExecuteTransition` and `findPath` answer `success: false` with `error` when the lookup could not run (the registry has no such method, or it throws), so the relay and a WebSocket-connected app report a failed request instead of a successful one. An answer that did run carries `success: true`, including `canExecute: false` and a `findPath` result with `found: false`. The `findPath` error answers carry `transitions: []` where they carried `path: []`.

Breaking in this release:

- A relay or HTTP caller now gets a failed response for these two error cases; the Python client raises on it. Read `transitions`, not `path`.
