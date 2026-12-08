---
'@qontinui/ui-bridge': patch
---

The Next.js App Router handlers (`createNextRouteHandlers`, `createControlHandlers`, `createDebugHandlers`) accept `params` as a plain object (Next 13.2-14) or a Promise (Next 15+), and await it, so one handler satisfies Next's generated route validator across the whole `next >=13.0.0` peer range. The new `NextRouteContext` type is exported from `@qontinui/ui-bridge/server`, and a catch-all `params.path` is typed `string | string[]`. `ControlSnapshot` elements declare the optional `title` attribute `materializeElements` already emits. The server tests are now type-checked.
