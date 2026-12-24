---
'@qontinui/ui-bridge': patch
'@qontinui/ui-bridge-native': patch
---

`UIBridgeProvider`, `UIBridgeNativeProvider`, `UIBridgeComponentScope` and `UIBridgeWindowProvider` now work in React 18. Both packages allow React 18, but they rendered their contexts as `<Context value>` and read them with `use()`, which only React 19 has. An app on React 18 that rendered a provider failed with `render is not a function` (`d is not a function` in React's production build) and lost its page.
