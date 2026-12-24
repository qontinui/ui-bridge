---
'@qontinui/ui-bridge': patch
---

The XPath fallback of `findElementByIdentifier` returns SVG elements instead of dropping them, and no longer returns an element outside the given root.
