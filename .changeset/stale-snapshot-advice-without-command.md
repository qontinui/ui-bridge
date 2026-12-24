---
'@qontinui/ui-bridge': patch
---

The stale-snapshot recovery suggestion no longer carries the command `snapshot`. It does not parse as an instruction, so running it only used up a retry. The advice is unchanged.
