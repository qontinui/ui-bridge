---
'@qontinui/ui-bridge': patch
'@qontinui/ui-bridge-headless': patch
---

An element id, `data-testid` or field name containing a quote or backslash no longer makes a lookup throw or miss, or a generated selector or XPath invalid. Density analysis reads the single-quoted XPath form.

`generateXPath` now writes paths that resolve: an attribute anchor is written as `//tag[@...]` and only when one element carries that value; otherwise the path is positional.
SVG steps are written as `*[local-name(.)="..."]`, a shadow-root element never gets a `//` path, and element serialization loops share one sibling-index pass.
SVG steps are written as `*[local-name(.)="..."]`, a shadow-root element never gets a `//` path, and element serialization loops share one sibling-index pass.
