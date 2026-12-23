---
"@qontinui/ui-bridge": patch
"@qontinui/ui-bridge-server": patch
---

The Next.js adapter serves ids that contain a `/`. Next decodes each catch-all segment before the handler sees it, so an element id such as `nav-/admin/coord/ci` was split into several path segments and `/control/element/:id` (and every other `:id` route) answered 404 or matched a different route. Each segment now stays one path segment, and the id reaches the handler exactly as registered. The `/tabs/:tabId/*` routes no longer decode an id twice, so a tab id holding a `%` is served too.
