---
'@qontinui/ui-bridge-headless': patch
---

A launch with `waitForUiBridgeMs` no longer outlasts that wait when the relay accepts the registration poll and never answers it, or never finishes its answer. The request is aborted when the wait runs out, and the launch reports `uiBridgeRegistered: false` as it does for a tab that never registered.
