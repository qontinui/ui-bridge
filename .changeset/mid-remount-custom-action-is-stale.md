---
'@qontinui/ui-bridge': minor
---

A custom action requested while its element is remounting no longer runs the unmounted component's handler. Between a React remount putting the new node on the page and its hook registering it, the HTTP executor resolved the new node but kept the old registration, ran the old handler and answered `success: true`. It now answers `UB-STALE-ELEMENT` with `staleReason: 'rerendered'`, with or without `waitOptions`; the relay already refused this request with that code. A custom action that shares a built-in verb's name is refused too, not run as the built-in. A built-in verb still acts on the new node. When another registration already holds the new node, its handlers and its `reveals` are the ones used. That also holds for an id that is not registered itself: with `verifyEffect`, a `click` on it is now verified against the `reveals` of the registration that holds its node.
