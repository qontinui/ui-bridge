---
---

Split `core/registry.ts` along responsibility into `core/registry-serialize.ts`, `core/registry-search.ts`, `core/registry-ui-states.ts` and `core/registry-snapshot.ts`. A behaviour-preserving move: no public API or behaviour changes.
