---
'@qontinui/ui-bridge': patch
'@qontinui/ui-bridge-scene': patch
---

An element's custom action named like a built-in verb (`fill`, `navigate`,
`type`, `click`, ...) no longer gets that verb's effect prediction, in
`verifyEffect` or in workflow composition. A signature lookup is told so by the
new `customAction` field of `SignatureLookupElement`. Built-in verbs keep their
predictions.

In a scene, a mesh under a rotation and a non-uniform scale is now measured
wherever its triangles are. three.js skips part of such a mesh when it casts a
ray, so an entity behind one could read `visible`. A click is still offered only
where three.js itself, and so React Three Fiber, hits the entity.
