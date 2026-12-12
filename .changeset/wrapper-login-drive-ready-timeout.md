---
'@qontinui/ui-bridge-wrapper': patch
---

`loginDrive`'s wait for the injected bridge to report ready now applies its 15 s timeout: the timeout was passed in Playwright's page-argument slot of `waitForFunction(fn, arg, options)`, so the wait ran on Playwright's default instead. `loginDrive` / `scrapeErrorCard` now take the narrow `LoginDrivePage` / `LoginDriveLocator` interfaces and `installRedactedConsoleForwarder` a `ForwardingContext` naming only the `console` and `weberror` events; a Playwright `Page` and `BrowserContext` satisfy them unchanged.
