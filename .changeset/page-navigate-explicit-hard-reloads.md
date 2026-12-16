---
'@qontinui/ui-bridge': patch
---

`pageNavigate` with an explicit `mode: "hard"` now reloads (assigns `window.location.href`) and never calls a registered navigate-handler, exactly as `hard: true` does; only an omitted mode still takes the handler. The handler path's answer names the path that ran — `mode: "soft"`, `hard: false`, `clientSideNavigation: true` — where it answered `mode: "hard"` beside `hard: false`. `hard` in a `PageNavigationResponse` is the reload witness: `true` only when the location was assigned, so the in-process handlers' bare-name tab-ID branch (which only dispatches `ui-bridge-navigate`) now answers `hard: false`, keeping `mode: "hard"`.
