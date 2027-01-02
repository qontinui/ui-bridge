---
'@qontinui/ui-bridge-native': patch
---

The optional `@qontinui/ui-bridge` peer is now bundled by Metro. The build turned `require('@qontinui/ui-bridge/specs')` into a `__require` shim that Metro does not follow, so `/design/audit`, `/design/evaluate` and the other routes backed by the peer answered as if it were not installed, even when it was.

What an app with the peer installed needs:

- Metro must resolve package exports (`/specs` is a subpath export).
- Metro's `transformer.allowOptionalDependencies` must be `true`. Without it the bundle fails to build, because `specs` holds a guarded `import('crypto')`. It also must be `true` for an app that does not install the peer.
- The app bundle grows by about 1 MB, now that the peer is really in it.
