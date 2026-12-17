---
'@qontinui/ui-bridge': patch
---

The relay's diff settle always waits on the idle detector the relay serves. The relay rebuilds its `ChangeTracker` when the detector the tracker settles on is no longer the one it serves over that network source, as well as when the source changes: a source sequence A -> B -> A no longer leaves `executeWithDiff` settling on the detector the B change destroyed (which ended the settle at once, reported as timed out), and a tracker built while the idle detector failed to load is rebuilt once one loads. While every load fails, each `executeWithDiff` retries the load and keeps its tracker.
