---
'@qontinui/ui-bridge': minor
'@qontinui/ui-bridge-scene': patch
---

A recording stop that succeeds loses nothing. `RecordingSessionManager.stop()` (the WebSocket `recording:stop`) records every interaction still waiting for the page to settle, the last click and the last burst of typing included, against the session's final capture, where it used to drop them. `InteractionInterceptor.stop()` removes its listeners even when its keystroke flush throws, so a stop that fails no longer leaves listeners that record every later click twice. A point resolver's throws are counted once each, at the throw, including a throw inside a click the resolver itself dispatches, and the session result and status gain `pointResolverErrorsByName`: the count by the thrown value's constructor name, never its message, kept to 16 names with the rest under `other`. The registry-wide `getPointResolverErrorCount` now reads one count from every bundle copy of the module, and `PassiveCaptureStatus` gains `pointResolverErrors` for its mount. The scene README's "Recording a scene" section says where a throwing resolver is counted.
