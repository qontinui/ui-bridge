---
'@qontinui/ui-bridge-wrapper': patch
---

`InjectedContext.settleState()` now reports `registrySource` (`'injected'` or `'page'`), and the `InjectedSettleState` type declares it, so a driver can tell which registry `whenSettled()` or `settleState()` counted. The field is absent when the injected runtime is too old to report it. `InjectedSettleState` is now exported.
