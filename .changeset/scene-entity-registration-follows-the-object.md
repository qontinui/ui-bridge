---
---

`@qontinui/ui-bridge-scene`: a scene entity's registration follows the object under its ref, so a `key` change, a conditional, a child swapping its element or R3F rebuilding the instance no longer leaves the entity registered to a detached object whose row reads `unmeasured`. No release: this change does not publish `@qontinui/ui-bridge-scene`; its first publish stays with the scene adapter plan's Phase 3.
