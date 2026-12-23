---
'@qontinui/ui-bridge': patch
---

An injected runtime no longer fails on a page that ships an older SDK. It works on the registry that page created, and it called methods the registry may not have. On a page older than 0.80.0, commands that let the page settle first (`visionAssert`, `aiFind`, a click) answered `onIdleSignalsChanged is not a function` from the second one on, and explicit waits such as `waitForIdle` were refused from the first. On a page older than 0.81.0, `getSemanticSnapshot` and `getSemanticDiff` always failed. On a page older than 0.25.0, so did an element action with `fromSnapshotId`. Such a page now contributes no idle signals and no semantic contributions, and a cited snapshot reads `indeterminate` where the page cannot check it.

The runtime also no longer shares its action windows with a page older than 0.53.0. With 0.26.0 to 0.52.0, the side that used them second failed on every component action that verifies its effect, sometimes after the action had run.
