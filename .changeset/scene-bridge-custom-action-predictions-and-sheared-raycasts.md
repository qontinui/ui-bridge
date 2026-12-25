---
'@qontinui/ui-bridge': patch
'@qontinui/ui-bridge-scene': patch
---

An element's custom action named like a built-in verb (`fill`, `navigate`,
`type`, `click`, ...) no longer gets that verb's effect prediction, in
`verifyEffect`, or in workflow composition when the step targets a registered id. A signature lookup is told so by the
new `customAction` field of `SignatureLookupElement`. Built-in verbs keep their
predictions.

From an inferred registry, a custom action of any name now gets only the entry
recorded for that very element, found through `fingerprintOf`. It no longer
borrows one recorded for another element or for none. A component step in a
workflow is looked up with `resolveComponentSignature` instead of `resolve`, so a
custom registry must answer component actions there.

In a scene, a mesh under a rotation and a non-uniform scale is now measured
wherever its triangles are. three.js skips part of such a mesh when it casts a
ray, so an entity behind one could read `visible`. A click is still offered only
where three.js itself, and so React Three Fiber, hits the entity.
