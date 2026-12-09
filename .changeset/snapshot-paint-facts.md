---
'@qontinui/ui-bridge': minor
---

A snapshot element's `state` carries optional `paint` facts for a text element (one with a non-blank text node of its own): `paint.compositedOpacity` (its own `opacity` times every paint ancestor's), `paint.textFillColor` (`-webkit-text-fill-color`) and `paint.backgroundClip`. `computedStyles.opacity` keeps the element's own value. Each fact is measured; one the browser did not give, or an older SDK, is absent, which is UNKNOWN rather than a default.
