<!-- Written by scripts/release.mjs from .changeset fragments; do not edit by hand. -->

## 0.10.1

- `UIBridgeWSHandler` accepts partial handlers (`Partial<UIBridgeServerHandlers>`), as `@qontinui/ui-bridge`'s own WebSocket handler does. A message whose handler is absent now answers a failed `response` frame naming it (`find handler not available`), where it used to throw `this.handlers.find is not a function` and surface as a generic `HANDLER_ERROR`. (4ed2525e5b47)
- `dependencies` `@qontinui/ui-bridge` is now `>=0.87.0 <1` (co-release).
