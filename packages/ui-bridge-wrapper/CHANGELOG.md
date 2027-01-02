<!-- Written by scripts/release.mjs from .changeset fragments; do not edit by hand. -->

## 0.21.0

- The injected runtime's `settled` and `elementCount` now describe the registry that commands read. When a page's own `UIBridgeProvider` installed its registry after the runtime had settled, they went on describing the one seeded from the DOM, so a driver could take a snapshot of 0 elements from a page reported as settled with 23. (aa286615ebf3)

  `settled` now returns to `false` when the page's registry takes over, until that registry holds elements and has gone quiet. The hard cap is not restarted. A page whose provider registers nothing settles at the cap with `expectSatisfied: false`, and `InjectedTransport` then reports that instead of handing back an empty page: `ready()` can now reject a page it used to accept. A `whenSettled()` promise that already resolved is unchanged.

  New: `registrySource` (`'injected'` or `'page'`) on the runtime API and in what `whenSettled()` resolves to, and the opt-in `expectPageRegistry` in `window.__uiBridgeInjectedConfig`, which keeps the runtime from settling before the page's provider has mounted. `InjectedTransport` takes the same `expectPageRegistry` option, and `ui-bridge-inject` takes `--expect-page-registry`.
- `peerDependencies` `@qontinui/ui-bridge` is now `>=0.96.0 <1` (co-release).
- `peerDependencies` `@qontinui/ui-bridge-headless` is now `>=0.9.3 <1` (co-release).

## 0.20.0

- Relayed error reads answer the declared shapes, and the injected runtime records action history and metrics. (50101eedbf5b)

  A relayed `getErrorSnapshots` answers `{ snapshots, count }` of real error snapshots, with `recentActions`, instead of raw console errors. `getHealthReport` answers a `HealthReport` and honours `windowMs`, and `getErrorReport` answers `{ health, recentErrors, activeSession, snapshots }`. `startErrorSession`, `endErrorSession` and `getErrorSessions` answer `{ sessionId }`, `ErrorSessionSummary | null` and `ErrorSessionSummary[]`. All six now come from the same code as the handlers `createHandlers` builds. A visible framework error overlay now makes the health `broken` in the error report too, not only in the health report. `GET /control/health` reads a `windowMs` query value as a number and refuses one that is not positive.

  A relayed `captureErrorBaseline` answers `{ label, capturedAt, fingerprintCount }` and `compareErrorBaseline` answers a `BaselineComparison`, from the same code as `createHandlers`. With no capture, a relayed comparison against a stored baseline is refused as UNKNOWN. In process no baseline can be stored without a capture, so `createHandlers` answers `NOT_FOUND`.

  A stopped capture that holds errors is now served, marked `recording: false`, by the health report and the error report, on both transports. It used to be refused when the health still scored `healthy`. Such a served health is `degraded`, never `healthy`. A health read whose window holds no error is still UNKNOWN, and so is a report that holds nothing. A `healthy` summary with an error below the degraded threshold now counts it, instead of saying "no errors".

  The page keeps its error snapshots and sessions on the browser capture it installs, from the moment of each error. A capture without them (an older SDK's, or one the app supplied) is refused as `UB-OBS-PRODUCER-NOT-RUN`, never answered with an empty list. The page's finished sessions stay listed after the capture is replaced. When a provider replaces the injected runtime's capture, the error snapshots carry over, but the console errors and other events that capture recorded do not: the event reads start at the provider's mount. The new `debug` exports `attachErrorSnapshots` and `errorStateOf` attach that state to a capture.

  The injected runtime collects action history and metrics by default: the newest 1000 actions it ran, in page memory only, holding no params, result or error text. Turn it off with `metrics: false` in `window.__uiBridgeInjectedConfig`, the `injected` transport's `metrics` option, or `ui-bridge-inject --no-metrics`. `window.__uiBridgeInjected.execute` can be called with no payload.

  Breaking in this release:

  - A relayed health read no longer has `healthy`, `errorCount`, `recentErrors` or `memoryTrend`, and a relayed error report no longer has `healthy`, `frameworkOverlays` or `sessionCount`. A visible overlay is named in the health's `summary`.
  - A relayed `getErrorSnapshots` no longer has `timestamp`, and its `snapshots` entries are error snapshots, not console errors.
  - A relayed `startErrorSession` no longer answers `startTime`; `endErrorSession` no longer answers `{ session, timestamp }`; `getErrorSessions` no longer answers `{ sessions, activeSession }`.
  - A relayed error session that a capture stop cut off is left out of `getErrorSessions`, or makes it UNKNOWN, as in process.
  - A relayed `captureErrorBaseline` no longer answers `success`, `errorCount` or `timestamp`, and `compareErrorBaseline` no longer answers `baseline` or `current`; its `newErrors` is a list of classified events, not a count.
  - `getActionHistory` and `getMetrics` on an injected page answer by default instead of refusing.
- `peerDependencies` `@qontinui/ui-bridge` is now `>=0.94.0 <1` (co-release).
- `peerDependencies` `@qontinui/ui-bridge-headless` is now `>=0.9.2 <1` (co-release).

## 0.19.0

- Add the `ui-bridge-end-session` bin. It ends a session captured with `ui-bridge-login-web --storage-state-out`: it revokes the artifact's refresh token at the hosted UI, sends the hosted UI's logout, and reads back that the token stopped working. Deleting the artifact alone leaves that token usable until it expires. `--check` reads without revoking, except against an issuer that rotates refresh tokens, where any read ends the session. (ec0faef6b22c)
- `peerDependencies` `@qontinui/ui-bridge` is now `>=0.93.0 <1` (co-release).
- `peerDependencies` `@qontinui/ui-bridge-headless` is now `>=0.9.1 <1` (co-release).

## 0.18.0

- `loginDrive`'s wait for the injected bridge to report ready now applies its 15 s timeout: the timeout was passed in Playwright's page-argument slot of `waitForFunction(fn, arg, options)`, so the wait ran on Playwright's default instead. `loginDrive` / `scrapeErrorCard` now take the narrow `LoginDrivePage` / `LoginDriveLocator` interfaces and `installRedactedConsoleForwarder` a `ForwardingContext` naming only the `console` and `weberror` events; a Playwright `Page` and `BrowserContext` satisfy them unchanged. (269c307e0c56)
- `peerDependencies` `@qontinui/ui-bridge` is now `>=0.88.0 <1` (co-release).
