---
"@qontinui/ui-bridge": minor
---

A recorded canvas click is attributed to the geometry row under the pointer. New `UIBridgeRegistry.registerPointResolver(host, resolve)` (returns an idempotent disposer) and `getPointResolverFor(node)`: the innermost host wins, and on one host the latest registration wins. The interaction recorder asks the resolver first on a click and uses its answer only when it names a geometry row drawn in that host; a registered DOM control inside the host keeps its own attribution, and a resolver that throws is counted and the click falls back to the host. A recorded click carries `point`, in px relative to the canvas. New public names: the `PointResolver` type. The `recording:stop` response now carries `interactions`, and a recorded click attributed to a geometry row has a `point`.
