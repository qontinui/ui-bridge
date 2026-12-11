---
---

`@qontinui/ui-bridge-native`: `pairing-shared-state.test.ts` warms the `pairing.ts` import once in a `beforeAll`, gives each re-importing test a 30 s timeout instead of the 5 s default, and restores the suspect-store registry in an `afterEach`. A cold import that timed out on a loaded CI runner no longer leaves the planted non-WeakMap in place for the next test. Test-only; nothing published changes, so no release.
