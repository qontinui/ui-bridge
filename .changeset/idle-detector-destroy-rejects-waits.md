---
'@qontinui/ui-bridge': patch
---

A destroyed idle detector rejects its pending waits at once; no timer of the detector's own outlives it. `CompositeIdleDetector.destroy()` now rejects every pending `waitForIdle`, `waitFor` and `waitForSignal` before it returns, where each wait used to notice the teardown only at its next 50 ms poll, and a `waitForSignal` kept a detector poll timer running for its whole life (the signal's own inner wait is not aborted, and ends on its own timeout). `isDestroyed()` already reads `true` when a wait is rejected, so a wait ended by the teardown still reports `detector_disposed`. A wait whose idle check throws (a signal's `getStatus`, or an invalid `waitFor` indicator selector) now rejects with that error on any tick, where a throw after the first tick escaped as an uncaught error and left the wait pending.
