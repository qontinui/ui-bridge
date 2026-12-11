---
"@qontinui/ui-bridge": minor
---
Export `primaryClickSyncAt` from `@qontinui/ui-bridge/control` (and the root entry): the positioned primary click the relay's and the standalone server's `clickByText` / `clickBySelector` already send. A host that answers those requests over its own transport (the Qontinui runner's IPC fallback) can now pass it to `clickByTextPrimitive` / `clickBySelectorPrimitive` and honour `position`, instead of a bare `element.click()`.
