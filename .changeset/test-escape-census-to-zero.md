---
---

`@qontinui/ui-bridge`: every test file and test helper module is now free of unmarked type escapes (`as unknown as`, `any`, `@ts-*` directives), through typed test builders under `__fixtures__`; the census sentinel asserts zero and pins the marked boundaries. Test-only code; nothing published changes, so no release.
