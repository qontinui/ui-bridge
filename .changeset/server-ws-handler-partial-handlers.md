---
'@qontinui/ui-bridge-server': patch
---

`UIBridgeWSHandler` accepts partial handlers (`Partial<UIBridgeServerHandlers>`), as `@qontinui/ui-bridge`'s own WebSocket handler does. A message whose handler is absent now answers a failed `response` frame naming it (`find handler not available`), where it used to throw `this.handlers.find is not a function` and surface as a generic `HANDLER_ERROR`.
