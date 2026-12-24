---
'@qontinui/ui-bridge': minor
---

`UIBridgeProvider` no longer takes the host app down on a page whose `window.fetch` cannot be replaced, for example because another script made it read-only. The provider installs its browser capture in its first render, and the capture's failure was thrown out of that render. The app now renders, with a note in the console, and element actions work there, in the page and over the relay.

What such a page cannot measure, it says:

- A read of its browser events, console errors or health answers `CAPTURE_UNAVAILABLE`. A relay caller gets `UB-OBS-PRODUCER-NOT-RUN`, with `CAPTURE_UNAVAILABLE` in `data.failureDetails.errorCode`. `clearConsoleErrors` now answers `cleared`, which is `false` there, as the HTTP route does.
- The response of an action run in the page carries the new `browserEventsMeasured: false`: `consoleErrors`, `browserEvents`, `errorDiff` and `errorImpact` are then absent because nobody watched. An executor that was given no capture answers it on every page.
- An action diff that asked for `timeline: false` carries the new `settleMeasured: false`: it waited a fixed time, because there was no idle detector to settle on.
- Over the relay, a read of the page's requests and `registerNetworkStub` answer `CAPTURE_UNAVAILABLE`. Before, the first such call failed and later ones answered that there were no requests, or that the stub was registered. `waitForIdle` answers `IDLE_DETECTOR_UNAVAILABLE`, and an action with `waitAfter` is refused.

Over the relay, a capture that has stopped, as when its provider unmounted, still answers with what it recorded, now marked `recording: false`. Where it holds nothing of what was asked for, the answer is `CAPTURE_UNAVAILABLE`; it used to say that there were no errors.

A capture that still records, the injected runtime's or another provider's, now stays in use when a new provider cannot install its own. `NetworkRequestTracker.install()` and `NetworkChainTracker.install()` throw with nothing patched where `fetch` or `XMLHttpRequest` cannot be replaced. The first used to count as installed after such a failure.

Not covered: a page that refuses to have `history.pushState` or `history.replaceState` replaced still loses the app, because the provider's navigation tracker replaces them in the same render. Where the page ignores the new method instead, the app stays and its navigations are missed. A page that builds the control API itself with `createHandlers` gets the error thrown. That is new for a page that ignores the new `fetch`, or a new method of `XMLHttpRequest`, instead of refusing it: there the control API used to come up, and to report the page's requests incompletely.
