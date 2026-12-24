---
'@qontinui/ui-bridge': patch
'ui-bridge-python': patch
---

The diagnostics catalog and the React relay no longer put a command on recovery advice that could never run: `refresh` and `refresh page` did not parse, and `wait for element`, `wait for page to load`, `wait for loading` and `scroll to element` searched for elements of those names. Each failed and spent a retry; with `maxRetries: 1` the original instruction was never replayed. The advice stays.
