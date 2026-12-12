---
---

Every workspace package's test code (`src/`, `tests/` and a root `__tests__/` under each `packages/<name>/`, discovered from the directory listing) is free of unmarked type escapes in all five census categories (`as unknown as`, `any`, `@ts-*` directives, `as never`, and object-literal / `Partial`-typed casts to a named or indexed-access type), through typed builders under each package's `__fixtures__`. The census walks every package, pins the kept boundaries per file, and its per-file `ESCAPE_BUDGET` is gone. Test-only code; nothing published changes, so no release.
