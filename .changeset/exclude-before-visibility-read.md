---
'@qontinui/ui-bridge': patch
---

The interactive auto-registration gate refuses an excluded element (`excludeSelectors`, `data-bridge-invisible`) or a non-interactive one before it reads computed style and layout, so an excluded subtree's re-renders no longer cost that gate a layout read per element. Content discovery has its own gate and still reads the content candidates it finds there.
