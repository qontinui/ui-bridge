---
'@qontinui/ui-bridge-wrapper': minor
---

Add the `ui-bridge-end-session` bin. It ends a session captured with `ui-bridge-login-web --storage-state-out`: it revokes the artifact's refresh token at the hosted UI, ends the hosted cookie session, and reads back that the token stopped working. Deleting the artifact alone leaves that token usable until it expires. `--check` only reads.
