<!-- Written by scripts/release.mjs from .changeset fragments; do not edit by hand. -->

## 0.18.0

- `loginDrive`'s wait for the injected bridge to report ready now applies its 15 s timeout: the timeout was passed in Playwright's page-argument slot of `waitForFunction(fn, arg, options)`, so the wait ran on Playwright's default instead. `loginDrive` / `scrapeErrorCard` now take the narrow `LoginDrivePage` / `LoginDriveLocator` interfaces and `installRedactedConsoleForwarder` a `ForwardingContext` naming only the `console` and `weberror` events; a Playwright `Page` and `BrowserContext` satisfy them unchanged. (269c307e0c56)
- `peerDependencies` `@qontinui/ui-bridge` is now `>=0.88.0 <1` (co-release).
