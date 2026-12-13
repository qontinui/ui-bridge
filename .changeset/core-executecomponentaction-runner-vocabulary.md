---
'@qontinui/ui-bridge': patch
---

The in-page `executeComponentAction` command now reads the runner's WebSocket vocabulary (`{componentId, actionId, body}`) as well as the relay shape (`{id, request}`), so a single component action sent over a WebSocket-connected app no longer throws.
