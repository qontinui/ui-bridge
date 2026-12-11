---
'@qontinui/ui-bridge': minor
---

The registry's element type admits SVG. An inline `<svg>` (or any SVG node) was always registered at runtime, but the types said `HTMLElement`, so callers and the media snapshot cast around it. `registerElement`, `registerMediaElement` (and its `refreshMetadata` callback), `registerContentElement`, `RegisteredElement.element` and `isDomElement`'s predicate now say `HTMLElement | SVGElement`, as do the readers and actors that take a registered node (redaction verdicts, element state, fingerprints and identifiers, the control arms, design inspection, recording). The media snapshot narrows an `<svg>` with a guard instead of `as unknown as SVGElement`, and an action that would call `click()` on an SVG node (which has none) dispatches a bubbling, cancelable, composed `MouseEvent` `click` instead, built with the node's own window's `MouseEvent` constructor. No route or response shape changes.

Breaking in this version, for TypeScript consumers only: fields that carry a registered node — `RegisteredElement.element`, `QueryResult.domElement`, `useUIElement(...).element`, `InteractionEvent.targetElement` and `PointerAttribution.element` — are typed `HTMLElement | SVGElement`, so code reading an HTML-only member (`innerText`, `click()`, `offsetParent`, …) off them must narrow first (`if (el instanceof HTMLElement)`).
