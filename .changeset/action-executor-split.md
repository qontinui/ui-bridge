---
---

`@qontinui/ui-bridge`: `control/action-executor.ts` is split along responsibility into `control/executor-{support,context,discovery-ids,find,element-action,element-verbs,component-action}.ts`. `DefaultActionExecutor` keeps its state and a one-line delegator per public method, and `action-executor.ts` re-exports every name it exported before, so no import changes. A behaviour-preserving move: no runtime or public-API change, so no release.
