---
'@qontinui/ui-bridge': minor
---

`IpcArtifactStore` no longer returns a stored row whose verdict it cannot read.

A row is unreadable when a payload does not parse to a plain object, or when its result has no `outcome` of `passed`, `failed` or `unknown`.

Breaking in this release:

- `IpcArtifactStore.get` throws for a row that is stored but unreadable. It used to answer `null`, which means that there is no such artifact, or to return the row when only its `outcome` was missing or invalid, or when a payload was an array. A missing id still answers `null`.
- `IpcArtifactStore.query` leaves out rows with a missing or invalid `outcome` and rows with an array payload. It used to list them, except that a query naming an outcome already left out rows without that outcome. `count` still counts every stored row, so it can be higher than the number of rows that `query({})` lists.
