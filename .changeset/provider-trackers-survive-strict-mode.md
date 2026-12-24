---
'@qontinui/ui-bridge': patch
---

What `UIBridgeProvider` watches the page with keeps running in React's `StrictMode`, and starts again when an `<Activity>` shows the app again. In development, `StrictMode` cleans up the effects of what React has just mounted and runs them again. The provider stopped its browser capture, navigation tracker, shortcut tracker and toast capture in that clean-up and never started them again. The bridge then answered that there were no errors, no toasts and no navigations, whatever happened. This hit apps that start with `createRoot`, and a provider that mounts only after the hydration. It did not hit a provider in the server's HTML, because React 19 does not run the effects of hydrated components again. An `<Activity>` did the same in production once it had hidden the app.

- The trackers now stop one microtask after the provider unmounts or is hidden. A request that was in flight during the `StrictMode` clean-up is still recorded. They start again one microtask after the provider is shown, so what the app does in its own effects at that moment is not recorded.
- When they stop, in whatever order, the page gets its own `history.pushState` and `history.replaceState` back, unless something else has wrapped them since. The navigation tracker and the render log used to leave their patches there, and the render log then logged each navigation once per start.
- `NavigationTracker` can be installed again after `uninstall()`. After a second install, `history.pushState` used to call itself until the stack overflowed.
- A capture that is installed again does not record the browser's buffered long tasks and long animation frames a second time, nor an error overlay that is still on the page. It hears the dev server again over the connection that it was listening to.
- `waitForRouteChange` over the relay no longer removes a wrapper that the page has put on `history` while it waited.
