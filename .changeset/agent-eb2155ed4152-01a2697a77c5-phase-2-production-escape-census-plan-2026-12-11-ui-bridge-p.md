---
---

`@qontinui/ui-bridge`: test-only — a production type-escape census (`production-escape-census.test.ts`) now pins every `packages/*/src` production file at zero `as never` and directives and holds its double casts, partial casts and `any` to a per-file budget; the census rule moved into `src/__fixtures__/escape-census.ts`, shared with the test census. No runtime or public-API change, so no release.
