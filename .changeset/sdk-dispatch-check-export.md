---
'@qontinui/ui-bridge': minor
---

Export `isSdkDispatching()` from the package root and `./core`, so a host need not read the SDK's counter off `globalThis` by name. Use it together with `event.isTrusted`: the SDK's own synthetic events are untrusted, and this check marks the trusted events the browser fires synchronously because of an SDK click, form submit or `execCommand`. A person's event is `event.isTrusted && !isSdkDispatching()`. Other trusted events can still read as a person's, including those from the SDK's other native calls (moving focus, resetting a form, scrolling, opening or closing a dialog or details), a trusted event page code fires later in response, and input injected from outside the page. `sdkDispatch`, which opens the scope, stays internal.
