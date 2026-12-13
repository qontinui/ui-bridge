---
'@qontinui/ui-bridge': minor
'@qontinui/ui-bridge-scene': patch
---

A recording reports how many times its point resolver threw. `RecordingSessionResult` gains `pointResolverErrors`: how many times a point resolver threw while this session's interceptor attributed a click, one per throw. Apart from being counted, a throw is handled as the resolver answering that no entity is under the pointer. `RecordingStatus` carries the same count while a session is active and leaves it out otherwise. It counts the session's own throws, not those of another interceptor on the same registry (passive capture runs one). `getPointResolverErrorCount` does not hold a session's throws in the published package: it counts the interceptors in its own module copy of core, and a session started through `@qontinui/ui-bridge/server` runs in a copy of its own. One case over-counts: a resolver that itself dispatches a click while it is asked, whose nested click's throws land in the count too. The WebSocket `recording:start`, `recording:stop` and `recording:status` answers carry it. The scene README's "Recording a scene" section says what a throwing resolver does.
