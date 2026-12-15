---
---

`@qontinui/ui-bridge`: the doc comments on `readContribution` and `getSemanticContributions`, the header of `semantic-contributions.facts.test.ts` and `docs-site/docs/ai/visual-context.md` now say that a revoked Proxy of anything but a function throws while it is read; a revoked Proxy of a function is a function to `typeof`, so it is reported as a malformed answer. Comments and docs only: no runtime or public-API change, so no release. The pending note on `GET /ai/diff` and contributors named like `Object.prototype` members is corrected in its own fragment.
