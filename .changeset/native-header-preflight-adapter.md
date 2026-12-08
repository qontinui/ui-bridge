---
"@qontinui/ui-bridge-native": minor
---

An adapter handed to `UIBridgeNativeProvider` as `serverAdapter` can refuse an unpaired LAN caller on its headers: `start()` sets `adapter.onNetworkRequestHead` to the server's header preflight before it starts the adapter, and takes it off again at `stop()` and on a failed start.
