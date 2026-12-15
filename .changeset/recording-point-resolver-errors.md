---
'@qontinui/ui-bridge': minor
'@qontinui/ui-bridge-scene': patch
---

A recording reports how many times its point resolver threw. The WebSocket `recording:stop` answer gains `pointResolverErrors`: how many times a point resolver threw while the session's interceptor attributed a click, one per throw. Apart from being counted, a throw is handled as the resolver answering that no entity is under the pointer. The `recording:start` and `recording:status` answers carry the count so far while a session is active, and leave the key out otherwise. It counts the session's own throws, not those of another interceptor on the same registry (passive capture runs one). `getPointResolverErrorCount(registry)` holds every interceptor's throws on that registry, read as one count from every entry point. The scene README's "Recording a scene" section says what a throwing resolver does.
