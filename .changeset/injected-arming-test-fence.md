---
'@qontinui/ui-bridge': patch
---

Test-only: the cold-boot injected tests run in their own vitest project, fenced per case, so they no longer time out under CI load. No runtime change.
