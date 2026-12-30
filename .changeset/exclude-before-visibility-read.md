---
'@qontinui/ui-bridge': patch
---

Auto-registration refuses an excluded element (`excludeSelectors`, `data-bridge-invisible`) or a non-interactive one before it reads computed style and layout, so an excluded subtree that re-renders often no longer costs a layout read per element.
