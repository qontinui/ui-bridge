---
'@qontinui/ui-bridge-wrapper': minor
---

Add the `ui-bridge-end-session` bin. It ends a session captured with `ui-bridge-login-web --storage-state-out`: it revokes the artifact's refresh token at the hosted UI, sends the hosted UI's logout, and reads back that the token stopped working. Deleting the artifact alone leaves that token usable until it expires. `--check` reads without revoking, except against an issuer that rotates refresh tokens, where any read ends the session.
