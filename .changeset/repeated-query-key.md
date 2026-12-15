---
'@qontinui/ui-bridge': minor
'@qontinui/ui-bridge-server': minor
---

A repeated query key reads one way on every HTTP adapter. Each adapter of both packages (Express, the Next.js catch-all and named helpers, the standalone server) reads a request's query once, through one reader, `readRouteQuery` (exported from `@qontinui/ui-bridge/server`), before anything uses it, the tab pin included. A key given once is its string. A key given more than once is refused with HTTP 400 `UB-VALIDATION-ERROR`, the same answer as a malformed body, and the message names the key, unless it is a list-valued key (`properties`, `attributes` on `GET /control/element/:id/state`), which keeps every value in order. Before, a repeated key read three ways: the Next.js and standalone adapters took its last value (`?since=<id1>&since=<id2>` diffed from `<id2>`), the Express adapters passed it on as an array, and the tab-pin sniff took the first value on Next.js and standalone and none on Express. A request-supplied `__callerUserId` is dropped by name before the reader looks for repeats, so repeating it is never refused. Only the WebSocket upgrade's `?tabId=` is still read directly, as no HTTP refusal can answer there.

Breaking in this release:

- A repeated scalar query key, `tabId` included, is refused `UB-VALIDATION-ERROR` (HTTP 400) on every adapter of `@qontinui/ui-bridge` and `@qontinui/ui-bridge-server`.
- The Express adapters no longer apply the host app's query parser: they read the query from the request URL rather than `req.query`, so `?a[b]=1` and `?k[]=1` stay literal keys (`a[b]`, `k[]`) whatever `query parser` the app sets. A qs-style array (`?k[]=a&k[]=b`), which Express used to read as a list, is therefore the key `k[]` given twice, and is refused.
