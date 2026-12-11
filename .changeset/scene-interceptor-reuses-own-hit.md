---
'@qontinui/ui-bridge-scene': patch
---

Internal, no public API change: the pointer target's R3F interceptor check reuses the entity's own hit that the visibility rule already found at each read, instead of casting for it again. In a scene with an R3F handler for the verb, a candidate that passes visibility no longer pays one extra camera-layer raycast per read.
