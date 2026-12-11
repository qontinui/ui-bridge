---
---

`@qontinui/ui-bridge-scene`: a scene entity's registration follows the object under its ref, so a `key` change, a conditional, a child swapping its element or R3F rebuilding the instance no longer leaves the entity registered to a detached object whose row reads `unmeasured`. The scene entry's `registrationIssues` reports each object two or more declared entities are registered with as a `shared_object` issue (R3F leaves a rebuilt object in two refs when an unkeyed element takes another entity's ref), and a pick on an object several entities hold answers the last registered of those still registered. No release: this change does not publish `@qontinui/ui-bridge-scene`; its first publish stays with the scene adapter plan's Phase 3.
