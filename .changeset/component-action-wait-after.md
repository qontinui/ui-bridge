---
'@qontinui/ui-bridge': minor
'@qontinui/ui-bridge-server': minor
'@qontinui/ui-bridge-native': minor
'@qontinui/ui-bridge-scene': patch
---

A component action now takes `waitAfter`, `waitAfterTimeout` and `waitAfterMinStable`, as an element action does, and its answer carries `idleWaitMs`. Send `{"waitAfter": "scene:<sceneId>"}` with a scene's `camera.set` or `time.resume`, and it answers once the frame it asked for has rendered, or once `waitAfterTimeout` (10 s by default) runs out without it, with no second request. Both answers are the same success, so compare `idleWaitMs` with the timeout to tell them apart. Every core door reads the three fields through one module (`control/wait-after.ts`): the executor, the server's component routes and WebSocket handler, the relay, and a `componentAction` batch step. The relay gives its executor its own idle detector, which follows registered signals, and resolves it only for a request that asks for a wait.

A wait a door cannot run is refused by name with `UB-VALIDATION-ERROR` before the action runs. That covers a `waitAfter` of a shape no wait reads, a door with no idle detector, a signal the detector does not have, and an indicator that is not a CSS selector. It also covers a `waitAfterTimeout` or `waitAfterMinStable` that is not a finite number at or above 0, which the element path now refuses as well. On the wire doors (the server's routes and the relay) it covers a `waitAfterTimeout` above 29000 ms, too. That bound is per wait, not per request: a slow action, or an element action that also spends its `waitOptions` wait, can still outlast the runner's 30 s command. A batch counts each `action` and `componentAction` step's `waitAfterTimeout` toward its planned wait.

`@qontinui/ui-bridge-server` hoists the three fields out of the component route's body rather than merging them into `params`. Its routes hand them to the host's executor unbounded, as they do `waitOptions`. `@qontinui/ui-bridge-native` has no idle detector, so its element and component routes refuse a `waitAfter` with `NOT_SUPPORTED`, naming the fields sent. The scene README documents the wait.
