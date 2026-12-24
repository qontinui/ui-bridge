---
'@qontinui/ui-bridge': patch
'ui-bridge-python': patch
---

The diagnostics catalog's reload advice no longer carries `refresh` or `refresh page`. Neither parses as an instruction, so `attemptRecovery` ran it ahead of the advice without a command, failed with a parse error and spent a retry; with `maxRetries: 1` the original instruction was never replayed. The advice stays.
