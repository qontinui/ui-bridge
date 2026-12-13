---
'@qontinui/ui-bridge': patch
---

A semantic contributor whose answer is malformed is now left out of `GET /ai/snapshot` (and of the snapshots `GET /ai/diff` compares) whole, as a contributor that throws is. A contribution needs a string `summary` and `digest`, and a `facts` that is a plain object whose every value is a string, a finite number, a boolean or `null`. Before, a fact that was an array, an object, `undefined`, `NaN` or a bigint was served as given: a bigint fact made the whole snapshot's JSON serialization throw, and a `NaN` fact reached the client as `null`. With `verbose` on, the registry's warning names the contributor and what is wrong with its answer.

A click recorded on a canvas is attributed to the entity its point resolver names only when that entity's row is registered on the innermost geometry host holding the resolver's host. A resolver on a canvas that carries entity rows of its own can no longer attribute a click, or an SDK pointer verb dispatched on a wrapper around it, to an outer host's entity: such an event records what the DOM walk records. A scene hosted on a wrapper (its entity rows on the wrapper, its resolver on a canvas with no rows) is attributed as before.
