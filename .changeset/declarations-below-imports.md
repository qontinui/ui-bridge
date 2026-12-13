---
---

`@qontinui/ui-bridge`, `@qontinui/ui-bridge-native`, `@qontinui/ui-bridge-server`: every top-level declaration now sits below its file's imports (eight moved, in seven source files), and `scripts/check-declarations-below-imports.cjs` refuses a new one above or between the imports of a non-test `packages/*/src` file. ES imports are hoisted, so nothing runs in a different order: no runtime or public-API change, so no release.
