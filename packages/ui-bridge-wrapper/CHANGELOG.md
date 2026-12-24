<!-- Written by scripts/release.mjs from .changeset fragments; do not edit by hand. -->

## 0.19.0

- Add the `ui-bridge-end-session` bin. It ends a session captured with `ui-bridge-login-web --storage-state-out`: it revokes the artifact's refresh token at the hosted UI, sends the hosted UI's logout, and reads back that the token stopped working. Deleting the artifact alone leaves that token usable until it expires. `--check` reads without revoking, except against an issuer that rotates refresh tokens, where any read ends the session. (ec0faef6b22c)
- `peerDependencies` `@qontinui/ui-bridge` is now `>=0.93.0 <1` (co-release).
- `peerDependencies` `@qontinui/ui-bridge-headless` is now `>=0.9.1 <1` (co-release).

## 0.18.0

- `loginDrive`'s wait for the injected bridge to report ready now applies its 15 s timeout: the timeout was passed in Playwright's page-argument slot of `waitForFunction(fn, arg, options)`, so the wait ran on Playwright's default instead. `loginDrive` / `scrapeErrorCard` now take the narrow `LoginDrivePage` / `LoginDriveLocator` interfaces and `installRedactedConsoleForwarder` a `ForwardingContext` naming only the `console` and `weberror` events; a Playwright `Page` and `BrowserContext` satisfy them unchanged. (269c307e0c56)
- `peerDependencies` `@qontinui/ui-bridge` is now `>=0.88.0 <1` (co-release).
