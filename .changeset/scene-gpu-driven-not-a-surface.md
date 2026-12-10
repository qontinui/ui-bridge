---
---

`@qontinui/ui-bridge-scene`: the CPU geometry of an entity declared `gpuDriven` is no longer a surface for any other ray. It occludes no other entity, and `pick`, the pointer target and recorded clicks pass through it to the next surface (the entity behind, the ground or the sky). No release: this change does not publish `@qontinui/ui-bridge-scene`.
