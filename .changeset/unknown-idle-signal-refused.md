---
'@qontinui/ui-bridge': patch
---

`waitForTargets` and `CompositeIdleDetector.waitFor` reject a signal name that is not registered when the wait starts with `Signal not found: <name>`, as `waitForSignalIdle` does. It used to skip the name, so a wait on a misspelt signal answered as settled. A `waitAfter` array still drops a signal the action itself unregistered and waits on the rest.
