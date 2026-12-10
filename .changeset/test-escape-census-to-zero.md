---
---

`@qontinui/ui-bridge`: every test file, every helper module under `__tests__/` / `__fixtures__/`, the vitest setup file and `*-test-fixture` modules are free of unmarked type escapes (`as unknown as`, `any`, `@ts-*` directives), through typed test builders under `__fixtures__`; the census sentinel asserts zero and pins the marked boundaries. Test-only code; nothing published changes, so no release.
