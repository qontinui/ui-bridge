---
'@qontinui/ui-bridge': minor
'@qontinui/ui-bridge-wrapper': minor
---

The injected runtime's `settled` and `elementCount` now describe the registry that commands read. When a page's own `UIBridgeProvider` installed its registry after the runtime had settled, they went on describing the one seeded from the DOM, so a driver could take a snapshot of 0 elements from a page reported as settled with 23.

`settled` now returns to `false` when the page's registry takes over, until that registry holds elements and has gone quiet. The hard cap is not restarted. A page whose provider registers nothing settles at the cap with `expectSatisfied: false`, and `InjectedTransport` then reports that instead of handing back an empty page: `ready()` can now reject a page it used to accept. A `whenSettled()` promise that already resolved is unchanged.

New: `registrySource` (`'injected'` or `'page'`) on the runtime API and in what `whenSettled()` resolves to, and the opt-in `expectPageRegistry` in `window.__uiBridgeInjectedConfig`, which keeps the runtime from settling before the page's provider has mounted. `InjectedTransport` takes the same `expectPageRegistry` option, and `ui-bridge-inject` takes `--expect-page-registry`.
