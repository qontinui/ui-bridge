---
'@qontinui/ui-bridge': patch
---

The React relay's `aiExecute` now sends `confidence`, `elementUsed` and `elementState` on every answer, as `NLActionResponse` requires, so the Python client can parse it.
