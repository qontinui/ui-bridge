---
---

`@qontinui/ui-bridge-scene`: a pointer verb no longer lands where React Three Fiber would hand its events to another object's handlers first. R3F's raycast meets what the visibility rule passes through (a `gpuDriven` entity's CPU geometry, a pane marked `occludes: false`, an invisible mesh) and calls the handlers of each hit and its ancestors, nearest first; a candidate point where the first such handler the verb fires is not the entity's own is skipped, and when no point is left the verb is refused `entity_intercepted` with `by` and `through`. The `pointerTarget` read action takes an optional `verb`. No release: this change does not publish `@qontinui/ui-bridge-scene`.
