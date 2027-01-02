---
'@qontinui/ui-bridge': patch
---

Content and media discovery (in `useAutoRegister` and the injected seeder) now keep a `data-bridge-invisible` subtree out of the registry, semantic `data-ui-bridge-content` cards included, and the injected seeder does the same for controls. As for controls in `useAutoRegister`, changing the attribute on an element already on the page is not observed by itself. Removing it takes effect the next time the element is read. Adding it does not drop an existing row at an ordinary scan: the hook releases it on a route change or auth-complete reset, and the seeder keeps it while the element stays on the page.
