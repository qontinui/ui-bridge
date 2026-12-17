---
'@qontinui/ui-bridge': patch
---

A destroyed idle detector rejects its pending waits at once; no wait timer outlives it. `CompositeIdleDetector.destroy()` now rejects every pending `waitForIdle`, `waitFor` and `waitForSignal` before it returns, where each wait used to notice the teardown only at its next 50 ms poll, and a `waitForSignal` kept a poll timer running for its whole life. `isDestroyed()` already reads `true` when a wait is rejected, so a wait ended by the teardown still reports `detector_disposed`.
