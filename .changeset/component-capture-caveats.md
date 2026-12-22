---
'@qontinui/ui-bridge': minor
---

A component capture (`GET /control/{component,element}/{id}/capture`) carries a new `caveats` list beside `unknownChecks`. `unknownChecks` now holds only facts the capture could not read; a limit on how a fact that was read was read is a caveat. The heuristic-owner note, which every React component capture carried, and the closed-shadow-root note, which every `?props=true` capture carried, move to `caveats`. `matches_isolated_render` answers `unknown` rather than `passed` while either side has an `unknownChecks` entry, so before this a component capture could never pass, even against itself. A `?props=true` capture with a withheld prop value (redacted, too deep or unreadable) gains an `unknownChecks` note of its own, so two redacted prop bags never compare as equal.
