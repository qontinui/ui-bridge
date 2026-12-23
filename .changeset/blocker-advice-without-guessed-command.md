---
'@qontinui/ui-bridge': patch
---

The recovery suggestion to close a visible blocking element no longer carries the command `click close button`. A recovery runs a suggestion's command as an instruction, so it could press any control that matched those words. It now runs the original instruction instead, and the advice to close the blocker stays.
