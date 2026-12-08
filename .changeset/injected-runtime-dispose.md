---
'@qontinui/ui-bridge': minor
---

The injected runtime (`window.__uiBridgeInjected`) gains `dispose()`. It disconnects the MutationObserver that keeps the registry live, stops the settle tracker's quiet and cap timers and the relay client, uninstalls the console / network capture it installed (clearing the `consoleCapture` alias only while it still names that capture, and never touching a provider's), resets the global registry while it is still this runtime's, and removes itself from `window` so a later injection installs a fresh runtime. Idempotent. The relay client now calls `execute` through whatever `window.__uiBridgeInjected.execute` is at the time of the call, rather than the one the bootstrap first installed.

Breaking in: code that builds its own object typed `InjectedRuntimeApi` must now supply `dispose`.
