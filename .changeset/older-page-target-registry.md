---
'@qontinui/ui-bridge': patch
---

An element action executor no longer fails beside a Central Target Registry that an SDK older than 0.25.0 created on the same page. That registry has no `probeInDOM`, so an element action with `includeResolutionAlternates` failed for a target that was also registered there, and a pass of the server's `clickable` wait stopped at an element whose node it had to look for there. A probe now finds nothing through that registry, so the wait does not report a target that only it can resolve as clickable.
