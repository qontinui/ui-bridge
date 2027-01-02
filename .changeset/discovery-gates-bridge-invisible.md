---
'@qontinui/ui-bridge': patch
---

Content and media discovery (in `useAutoRegister` and the injected seeder) now keep a `data-bridge-invisible` subtree out of the registry, semantic `data-ui-bridge-content` cards included, and the injected seeder does the same for controls. Both discovery gates also read computed style and layout last, so a candidate they refuse for another reason costs no layout read.
