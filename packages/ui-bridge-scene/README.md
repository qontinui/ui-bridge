# @qontinui/ui-bridge-scene

UI Bridge for React Three Fiber worlds. Every 3D entity you mark becomes a
UI Bridge element: a geometry-backed row in `GET /control/snapshot` with its
projected screen bounds and a raycast visibility verdict (`visible`,
`occluded` with the occluder's name, `offscreen`, or `unmeasured` when nothing
could be measured), and which rays measured it (`visibilityMethod`). The scene itself gets a component, `scene:<id>`, with
`pick`, `camera.set`, `camera.frame`, `readback` and `expect` actions, and an entry under the snapshot's
`scenes` key carrying provenance: the frame, the camera, the world clock and
the renderer's identity, plus a freshness token an action can be made
conditional on. `GET /ai/snapshot` and `GET /ai/diff` carry a digest of the
scene (see [Freshness and the AI digest](#freshness-and-the-ai-digest)).

A dev-only time control (`@qontinui/ui-bridge-scene/dev`) freezes, steps and
sets the world clock. It is compiled out of production builds.

## Install

```bash
npm install @qontinui/ui-bridge-scene @qontinui/ui-bridge @react-three/fiber three react
```

## Use

Mount `<SceneBridge>` inside R3F's `<Canvas>` and mark entities with
`useSceneEntity`. The registry defaults to your `UIBridgeProvider`'s.

```tsx
import { Canvas } from '@react-three/fiber';
import { SceneBridge, useSceneEntity } from '@qontinui/ui-bridge-scene';

function Plot({ id, x }: { id: string; x: number }) {
  const ref = useSceneEntity({
    id,
    kind: 'plot',
    label: `Plot ${id}`,
    actions: [
      {
        id: 'inspect',
        effect: 'read',
        // A parameterless action still declares its (empty) params.
        paramSchema: { type: 'object', properties: {}, additionalProperties: false },
        handler: () => ({ id }),
      },
    ],
  });
  return (
    <mesh ref={ref} position={[x, 0.5, 0]}>
      <boxGeometry />
      <meshStandardMaterial />
    </mesh>
  );
}

export function City() {
  return (
    <Canvas>
      <SceneBridge id="city">
        <Plot id="plot-0" x={0} />
        <Plot id="plot-1" x={2} />
      </SceneBridge>
    </Canvas>
  );
}
```

The object the ref holds is registered in the commit its ref attaches in, and
registered again, in the commit that changes it, whenever another object
replaces it: a `key` change, a conditional that renders another element, a
child the ref is passed to swapping its own element, or R3F rebuilding the
instance (a new `object` on `<primitive>`, or new `args`). Its row goes when the
component unmounts, or when the object detaches and no object takes its place,
and only the hook's own registration goes: an entity another registration has
since put under the id, another `useSceneEntity` or a glTF walk on the same
object included, stays registered, and the hook's state changes never reach it.
A detach is heard in a microtask, after the commit that made it. So a ref
merged with a second one through an inline callback
(`ref={(mesh) => { ref.current = mesh; otherRef.current = mesh; }}`), which
React detaches with `null` and attaches again with the same object on every
commit of its owner (each render makes it a new callback), registers nothing
again. If the merging callback returns a cleanup, React calls that cleanup to
detach it instead of calling it with `null`, so the cleanup must set
`ref.current = null` itself, or a detach leaves the entity registered to the
detached object. `ref.current` is always the live object, so a `useFrame`
callback can animate the entity through it. Following the object renders
nothing, but a `<primitive>` given a new `object` on every render, or `args`
holding a new object, is rebuilt by R3F on every render and registered again
each time: create that object once, with `useMemo`.

R3F assigns an object it rebuilds an element with to the element's ref, and
also to the ref the element had before that render (`setFiberRef` in
`@react-three/fiber` 9). So a render that gives an element another entity's
ref and a new `object` or new `args` leaves both refs holding the new object,
and both entities registered to it. A conditional that renders one type in
one slot does this: closing
`open ? <primitive ref={doorRef} object={door} /> : <primitive ref={wallRef} object={wall} />`
registers `door` to the wall as well as `wall`, and a pick on the wall can
answer `door`. Give each such element its own `key`, so React mounts a new
element in place of the old one.

While two or more entities are registered with one object, whatever the cause
(an auto entity of `useGltfEntities` counts too), the scene entry's
`registrationIssues` carries one `{ code: 'shared_object', ids }` for that
object, naming them, sorted: here
`{ code: 'shared_object', ids: ['door', 'wall'] }`. It goes once they no longer
share it. Its `ids` are entity ids, which every row serves inside a
`data-bridge-redact` boundary too, so a redacting host serves them as well. A
pick on an object several entities hold answers the one registered last, and,
once its row goes, the last registered of the rest.

While a Suspense fallback or a hidden `<Activity>` hides the entity's
component, the entity has no row. A hidden `<Activity>` still commits updates
to its content, so R3F can rebuild the entity's object meanwhile, and that
registers nothing either. A Suspense boundary commits nothing under its
fallback, so a new `object` or new `args` reaches R3F only when the content is
shown again. Shown again, the entity is registered with the object then under
its ref.

A registration carries what the entity's component last committed: its
`state`, and each action's schema and handler. A render that never commits (a
transition that suspended) reaches neither the row nor a later registration,
and an action dispatched to the entity runs the handler of the last commit.

Each entity is the element `scene:<sceneId>:<entityId>`. Every action's
`effect` (`read`, `write` or `destructive`) and `paramSchema` are required.

`paramSchema` is a JSON Schema for the action's params. It is served verbatim
on the entity's row — `GET /control/element/scene:<sceneId>:<entityId>` lists
each custom action with its `paramSchema` — so an agent reads the contract
before it calls. Every door that dispatches the action (the HTTP element action
and the relay) validates the call against it before the handler runs, in the
host's param-validation mode (`setDefaultParamValidationMode` in
`@qontinui/ui-bridge`; `warn` by default). Under `enforce`, an invalid call is
refused with `UB-ACTION-REJECTED` and `failureDetails.invalidParams`, and the
handler never runs. A changed schema re-registers the entity's row.

### Clicking an entity

Every entity row advertises the six pointer verbs — `click`, `doubleClick`,
`rightClick`, `middleClick`, `hover` and `hoverClick` — on both doors (the
HTTP element action and the relay). A custom action with the same name wins
over the verb. The verb is dispatched on the scene's host (the canvas by
default), where your React Three Fiber
handlers (`onClick`, `onPointerOver`, …) receive it through R3F's own raycast,
at a point the bridge chose for that entity:

- The candidates are tried in order: the centre of the entity's projected
  bounds, then the 5 x 5 sampling grid nearest the centre first, then (for an
  entity measured through its triangle centroids) those centroids.
- A candidate is taken only when the scene's ray there meets the entity with
  no occluding surface in front of it **and** the page's `elementFromPoint`
  there is the canvas, not a DOM panel over it. The ray must meet the entity
  first at the points a click there is read at, too: the whole pixel up and
  left of it, where the recorder reads a click whose `clientX` and `clientY`
  the browser floored (Chromium does), and the nearest whole canvas pixel,
  where R3F raycasts at the click's `offsetX` and `offsetY`, which Chromium
  rounds. Every point is measured from the canvas's border box, while the
  canvas draws inside its CSS border and padding, so on a canvas with either
  every point, the client point included, is off what is drawn there by that
  inset, and a border also puts R3F's read off the rounded one by its width.
  The page is probed at the point alone, where a trusted click is
  hit-tested; a dispatched one is not hit-tested at all. Occluding is the snapshot's
  rule: a transparent pane in front of a candidate fails that candidate
  unless it is marked `occludes: false` (see
  [Glass, foliage and other see-through surfaces](#glass-foliage-and-other-see-through-surfaces)),
  and the verb is refused `entity_occluded` only when every candidate fails
  and something covers one of them, in the page over its point or at any pixel
  a click there is read at; `by` names a surface found only past a
  candidate's first miss last of all. When nothing does, because each fails at
  a pixel a click there is read at that misses the entity, it is refused
  `entity_unclickable`.
  Where the page could not answer that probe, the point is reported
  `dom: 'not-measured'`, never `clear`, and so is an `entity_unclickable`
  refusal at whose candidates it could not answer.
- The entity's own surface must be met there by three.js's own raycast, the one
  R3F delivers events by. That raycast misses part of a mesh under shear (a
  rotated child of a parent scaled unevenly). The snapshot and `pick` measure
  all of such a mesh, unless it has a `raycast` of its own, which is called as
  it is. So a sheared entity can read `visible` and still be refused
  `entity_unclickable`, where no point of it can receive a click.
- R3F must also hand the verb's events to the entity first there. R3F's own
  raycast meets what the visibility rule passes through (a
  [`gpuDriven`](#gpu-driven-geometry) entity's CPU geometry, a pane marked
  `occludes: false`, an invisible mesh) and calls the handlers of each hit and
  its ancestors, nearest first. So a candidate is skipped where, before the
  ray meets an object of the entity's own that R3F calls a handler for (or
  level with its surface), it meets another object whose first handler the verb fires (`onClick`,
  `onPointerDown`, `onPointerUp` for a click; `onPointerOver`,
  `onPointerEnter`, `onPointerMove` for a hover; `onDoubleClick` and
  `onContextMenu` for their verbs) is not the entity's own, at the point or a
  pixel a click there is read at. When every candidate is skipped this way and
  none is found covered, the verb is refused `entity_intercepted`.

When no point qualifies, the verb is refused and nothing is dispatched: the
answer is `success: false` with the code at the top level and in
`failureDetails.context`:

| `code`               | When                                                                                                                                                  |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `entity_hidden`      | three.js hides it (`visible: false` on it or an ancestor)                                                                                             |
| `entity_offscreen`   | it is outside the camera's frustum or the browser viewport                                                                                            |
| `entity_sub_pixel`   | its projection is too small to hold a point                                                                                                           |
| `entity_unmeasured`  | it has no world bounds (a `gpuDriven` child entity's geometry does not count), no ray meets it, or it is declared `gpuDriven`                         |
| `entity_occluded`    | every candidate is covered; `by` names the occluder (an entity, a DOM panel, or `[REDACTED]` for an unregistered three.js object in a redacting host) |
| `entity_intercepted` | nothing covers a candidate, but at each R3F calls another object's handlers first; `by` names it, `through` what it hit (named as `by` is)            |
| `entity_unclickable` | no candidate is found covered, but at each a pixel a click is read at misses it, or three.js's own raycast does                                       |

A disabled entity (`state.enabled: false`) is refused as disabled (see
[Entity state and kind](#entity-state-and-kind)) before any point is looked
for. An ok answer carries `pointerTarget: { x, y, detail }`:
`x` and `y` are relative to the scene's host element (the canvas unless
`SceneBridge` was given a `host`), and `detail` is the
`ScenePointerTarget` — `canvas` and `client` (viewport CSS px) points, the
`frame` it was read at, which candidate it was (`sample`, `index`), `dom`, and
the `verb`.

The dispatched events are synthetic (`isTrusted: false`). For a game that
reads trusted input only, ask the scene's `pointerTarget` read action for the
point and click there yourself (Playwright's `page.mouse.click(client.x,
client.y)`): it answers the same `ScenePointerTarget` and the same refusals,
plus `entity_not_found`, and dispatches nothing. Pass it the `verb` you will
perform (`pointerTarget({ entityId, verb: 'click' })`) so only the R3F
handlers that verb fires count; without one, a handler any verb fires does.

### Entity state and kind

`useSceneEntity({ state })` takes the entity's domain state, read from the app
state the component renders from — a value, never a reader callback:

```tsx
const ref = useSceneEntity({
  id,
  kind: 'plot',
  label: `Plot ${id}`,
  state: { enabled: plot.forSale, values: { owner: plot.owner, price: plot.price } },
  actions,
});
```

- **`enabled: false`** makes the entity's row read `enabled: false` /
  `disabled: true`, and every door refuses its custom actions and its pointer
  verbs (`click`, `doubleClick`, `rightClick`, `middleClick`, `hover`,
  `hoverClick`) before a handler runs: `UB-ELEM-DISABLED` with
  `failureDetails.context.entityDisabled` on the HTTP element action,
  `ELEMENT_NOT_ENABLED` on the relay. Absent reads as enabled.
- **`values`** are served as `scenes[].entities[].state.values`, a frozen
  object in the app's key order. At most 32 keys are kept, and keys and
  strings are cut to 256 characters; when a cap cut anything the entry says
  `truncated: true`. Inside a `data-bridge-redact`
  boundary `values` reads `[REDACTED]`, as `kind` and `label` do.
- A commit that changes `state` updates the row in place; it never
  re-registers it. An entity given no `state` serves no `state` in its entry.
- Once another entity registers the same id, the row is that entity's, and the
  first one's `state` no longer reaches it until the first registers again (its
  object is replaced, or attaches again after a detach; it is shown again after
  a Suspense fallback or a hidden `<Activity>`; its `kind`, `label` or
  `gpuDriven` changes; or an action is added, removed or reordered, or changes
  its id, label, description, effect or schema, while a new handler alone does
  not): the last registration of an id wins. Once any other registration puts a
  row under the entity's element id, `scene:<sceneId>:<id>`, the entity's
  `state` still reaches its scenes entry, and never that row.

The entity's `kind` is also its row's `entityKind` (the row's own `kind` field
means interactive or content). `POST /control/find` with `{ "entityKind":
"plot" }` returns exactly the rows of that kind; a DOM row never matches, and
inside a redaction boundary the row carries `[REDACTED]` and matches no kind.

### Auto-registering loaded content

A loaded glTF can register its own entities. `useGltfEntities(root, { assetId })`
walks the loaded root once per `(root, assetId)` and registers each node whose
glTF `extras` carry a `bridge` object (GLTFLoader copies `extras` into
`userData`). No other node registers. Unmounting, or a new root or asset id,
unregisters them all.

```tsx
import { useLoader } from '@react-three/fiber';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { useGltfEntities } from '@qontinui/ui-bridge-scene';

function Town({ url }: { url: string }) {
  const gltf = useLoader(GLTFLoader, url);
  const { issues } = useGltfEntities(gltf.scene, { assetId: 'town' });
  return <primitive object={gltf.scene} />;
}
```

A node's `extras.bridge` may carry `id`, `kind` and `label`:

- **Ids are stable across reloads.** None uses three.js's `id` or `uuid`, or a
  child index. An authored `bridge.id` is used as given when it matches
  `^[a-z0-9][a-z0-9._-]{0,127}$` (no `:` or `/`, since the id ends up in the
  element id and in URL paths). An authored id outside that grammar is
  refused, never replaced. A node with `bridge` but no `id` gets
  `<assetId>.<path>`: the original glTF names from the root down to the node,
  each slugified to `[a-z0-9_-]` and joined with `.` (unnamed nodes are
  skipped). A node's original name is GLTFLoader's `userData.name`, which an
  asset's own `extras.name` overrides. `assetId` must match the same grammar,
  or the hook throws.
- **Kind** is `bridge.kind`, else `unclassified`. **Label** is `bridge.label`,
  else the node's original name. Both are untrusted, so control characters,
  bidi controls and invisible zero-width marks are stripped (ZWJ and ZWNJ
  stay), and they are cut to 200 characters.
- **Actions.** `actions` (a list, or a function of the node) attaches custom
  actions to every auto entity. Only `effect: 'read'` actions may be attached;
  any other throws. Each declares its `paramSchema`, as every entity action
  does, and the schema reaches the auto entity's row. The walk validates every node before it registers any, so
  a throw (from an option, `select` or `actions`) leaves nothing registered.
- **Rows** read `registration: 'auto'` in the `scenes` block, and
  `useSceneEntity` rows read `'declared'`.

What the hook refuses, or registers and then loses to a later registration that
replaces it, is in its result's `issues` and in the scene entry's `registrationIssues`, as
`{ code, id?, path?, count? }`. `id` and `path` come
from the asset's names, so inside a `data-bridge-redact` boundary the scene
entry serves only `code` and `count`, as it redacts `label` and `kind`:

| Code                    | When                                                                                                                                                                                                                                                                                                                     |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `duplicate_entity_id`   | the id is registered by another entity of this asset or the app: when the walk runs, the holder stays and the node is not registered; after it, a registration of the same id replaces the auto entity, and the id leaves `entityIds`, also when that registration throws after removing it, which can leave the id free |
| `entity_cap_exceeded`   | past `cap` (default 256) entities; one issue, `count` nodes                                                                                                                                                                                                                                                              |
| `invalid_bridge_extras` | `bridge` is not an object, an authored id is outside the grammar (named in `id`), or a generated id is too long (`path`) or has no named node on its path (no locator)                                                                                                                                                   |

The scene entry lists these before its `shared_object` issues (see [Use](#use),
the paragraph after the note on keys), which count auto entities too: a
declared entity on a node the walk registered under another id raises one
naming both, and a pick on the node answers whichever of the two registered
last, so a re-walk (a new root or `assetId`) can change it. To give the node
one entity, declare it under the walk's id (below), which reports the node
`duplicate_entity_id` whichever registers first, or leave it out of the walk
with `select`, which reports nothing.
A walk refuses an id that is registered when it runs
(`duplicate_entity_id`; the holder stays, as the table says). A later walk (a
new root or `assetId`) computes the same id again for a node with an authored
id, and for one with a generated id under the same `assetId`, so it refuses
that id while a declaration still holds it. Under a new `assetId` alone, a
declaration still under a generated id's old `<assetId>.<path>` shares the
node again. A node `select` leaves out raises neither issue.

A declared entity registered after the walk under the same id replaces the auto
one, and the hook's cleanup leaves the id alone from then on, whoever registers
it next; when that declared entity unmounts or its object detaches, the id is
gone (the auto entity does not come back until the next walk).

The hook reports that replacement as it reports an id the walk finds taken: the
id leaves the result's `entityIds`, and a `duplicate_entity_id` issue for the
node is appended to `issues`, and to this hook's own issues within the scene
entry's `registrationIssues`, where it stays until the hook's cleanup, which
runs on unmount and whenever `root`, the asset id or the scene runtime changes
(a nullish root walks nothing). `registrationIssues` groups its issues by source, so the new one need not be
last there. Either order is reported, but not identically: an id taken before
the walk is refused in walk order and frees its `cap` slot, and one taken after
it follows the walk's own issues and has used its slot. An id taken while the
walk is still registering (by a synchronous registry listener), before or after
the walk registers it, is reported after the walk's own issues and has used its
`cap` slot.

The hook's cleanup removes only the entities its walk registered: each walk
registers them under a new `owner` (`EntityRegistration.owner`, which no
runtime read returns), and the cleanup removes an id only while the runtime's
`entityHeldBy(id, owner)` answers true. A node moved out of the root afterwards
is still removed, and an entity another registration made under the id is
left, a later walk's entity on the same node included. An id that other code
unregisters (with the runtime's `unregisterEntity`) is not a replacement: it
stays in `entityIds` until the hook's cleanup, also once the freed id is
registered again, and neither is reported. `select(object)`
overrides which nodes are candidates (default: those with a `bridge` key), so
the asset convention can grow without a release; `cap`, `actions` and `select`
are read at the walk. GLTFLoader also copies a glTF mesh's `extras` onto each of
its primitive meshes, so a `bridge` put on a mesh rather than a node makes each
primitive a candidate; put it on the node.

**Which nodes carry extras, the ids authors write and the upload rules are not
this package's.** They belong to the asset convention of the app loading the
content (for archipolis, its world client's CP2 convention).

### Scene component actions

| Action          | Effect | Params                                         | Answer                                                                                                                       |
| --------------- | ------ | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `pick`          | `read` | `{ x, y }` viewport CSS px                     | `{ entityId \| null, distance?, point? }`; refuses `point_outside_canvas`; the ray passes through a `gpuDriven` entity       |
| `camera.set`    | `read` | `{ position, target, fov? }`                   | `{ camera }`; also moves R3F's default controls' target                                                                      |
| `camera.frame`  | `read` | `{ entityId, padding? }`                       | `{ camera, projectedBounds, visibility, padding, fills }`; see [Expect and frame](#expect-and-frame)                         |
| `readback`      | `read` | `{ entityId }`                                 | `{ sha256, backgroundSha256, differs, … }`; see [Readback](#readback)                                                        |
| `expect`        | `read` | `{ entityId, …predicates, timeout?, pollMs? }` | `{ passed: true, frame, token }`; refuses `expectation_failed`; see [Expect and frame](#expect-and-frame)                    |
| `pointerTarget` | `read` | `{ entityId }`                                 | `ScenePointerTarget`; refuses as a pointer verb does, plus `entity_not_found`; see [Clicking an entity](#clicking-an-entity) |

Every scene component action, the time control's and any extension's
included, also takes an optional `ifToken` (see
[Freshness and the AI digest](#freshness-and-the-ai-digest)), declared in its
`paramSchema`.

A refusal is a failed action carrying its typed code at the top level of the
answer (`code: 'point_outside_canvas'`), with the code and its fields in
`failureDetails.context` and a readable `error` message. Match the `code`,
never the message. That holds for the scene's own refusals. An action id the
scene does not have is not one of them, and its code differs by transport
today: the page answers `UB-ELEM-NOT-FOUND` and the in-process handlers
`UB-UNSUPPORTED-ACTION`, so match `success: false` there.

### Batching scene actions

The control batch (`POST /control/batch-execute`) runs a scene's component
actions beside the reads around them, in one request and in order, through its
`componentAction` step. A step is the body of `POST
/control/component/:id/action/:actionId` with the two ids beside it:

```json
{
  "actions": [
    { "type": "componentAction", "componentId": "scene:city", "actionId": "time.freeze" },
    {
      "type": "componentAction",
      "componentId": "scene:city",
      "actionId": "camera.set",
      "params": { "position": [14, 3, 8], "target": [14, 0.5, 0], "fov": 50 }
    },
    {
      "type": "componentAction",
      "componentId": "scene:city",
      "actionId": "time.step",
      "params": { "n": 3 }
    },
    { "type": "snapshot" }
  ]
}
```

The snapshot step reads the scene after the three steps before it. A refusal
fails its step with its own typed code and, under the default `stop_on_error`,
stops the batch: `time.step` before `time.freeze` ends it with `time_not_frozen`.

No released runner serves the step on its own
`/ui-bridge/control/batch-execute` yet: its twin of the step ships in a separate
qontinui-runner change of the same plan, and a runner without it fails the step
with `Unknown step type: componentAction`.

### Freshness and the AI digest

Every scene entry's `provenance.token` is a hash of the scene id, `frame`,
`worldTick` and the camera pose. Pass the token you read back as `ifToken` on
any scene component action, and the action runs only if no frame was drawn and
neither the camera nor the world tick moved since: otherwise it is refused `scene_token_stale`, with `expected` (your
token) and `current` in `failureDetails.context`, before it acts. Without
`ifToken` nothing is checked. On a scene that renders continuously the frame
moves every frame, so the token goes stale every frame: freeze the scene first
(`time.freeze`), as a gating run must anyway. Entity custom actions take no
`ifToken`: their parameters are the app's. The token does not see an entity
moved on a frozen scene with no frame drawn (by the app, or by an entity
action); the digest below does.

`provenance.kernelHash` is the world clock's optional `stateHash()`, the
simulation kernel's hash of its own state. Without one (or when it answers
`null`) it is `null` with `kernelHashReason: 'no-kernel-hash'`; a `stateHash`
that throws or answers a non-string reads `kernel-hash-unreadable`.

```ts
import type { SceneProvenance, SceneWorldClock } from '@qontinui/ui-bridge-scene';
```

Each mounted scene registers a semantic contributor, `scene:<sceneId>`, on its
registry (core's `registerSemanticContributor`). `GET /ai/snapshot` carries it
under `contributions['scene:<sceneId>']`:

- `summary`: visible and total entities per kind, how many are disabled when
  any is, how many registration issues the scene has, per code, when it has
  any (codes and counts only, never an id or a path:
  `2 registration issues (duplicate_entity_id 1, shared_object 1)`), the
  camera, the tick and whether the scene is frozen;
- `digest`: a hash of the sorted `(id, visibility, occludedBy, position,
quaternion, scale, kind, state)` tuples (position, quaternion and scale
  rounded to 1e-3; `state` is the entity's served
  `enabled` and `values`, or none), the camera's position, quaternion, fov
  and zoom, the world tick, and the scene's `registrationIssues` (sorted, so
  the order they are listed in does not move it). Each quaternion is hashed
  with a canonical sign, since q and −q are one rotation: the sign that makes
  `w` positive or, when `w` is 0, makes the first non-zero of x, y and z
  positive. The camera's keeps the snapshot's 1e-6 grid. So disabling an
  entity or changing its values changes it, and so does a registration issue
  appearing, clearing or changing. A bare frame advance does not, nor does an
  app that only reorders its `values` keys (they are hashed sorted by key),
  nor a turn or a mirror made while the entity, or an ancestor its world
  matrix is derived from, is scaled to 0 on some axis, or while its world
  matrix's determinant computes to exactly 0 (as for an entity smaller than
  about 1e-108 on every axis), when it leaves the entity where it was, each
  of its local axes as long in the world as it was, its visibility and
  `occludedBy` as they were, and every other entity's tuple as it was (the
  snapshot serves the identity rotation and those lengths then; no ancestor
  above an object whose world matrix the app sets itself, with a
  `matrixWorldAutoUpdate` other than true, counts, nor one above such a
  flag on an object from an older second copy of three that derives the
  world matrix whatever the flag; beyond a size or a stretch of
  about 1e12, rounding noise in those lengths can move it, and near 1e-108,
  or in a matrix made singular by hand, a turn can itself move the
  determinant onto or off exactly 0, which changes whether the rotation is
  served; rounding noise can also move it with no change of pose
  for an entity served as three.js's `decompose` reads it, under an
  ancestor scaled close to 0, but not to 0, on some axis with a turn below
  that scale that tilts the axis, from a scale of about 1e-13, or in a
  matrix made singular some other way, such as by hand),
  nor an entity's occluder changing to another that gives the same
  `occludedBy` (see
  [Glass, foliage and other see-through surfaces](#glass-foliage-and-other-see-through-surfaces));
- `facts`: `sceneId`, `entities`, `disabled`, the count of each visibility,
  `frozen`, `worldTick`, `camera` (its position and quaternion; the
  quaternion's sign is canonical, so it can be the negation of
  `provenance.camera.quaternion`), `kind:<kind>` as `visible/total`,
  `registrationIssues` (the number of entries, `0` when there are none), and
  `issue:<code>` (that code's number of entries; one `entity_cap_exceeded`
  entry counts 1, whatever its `count`) for each code present.

`GET /ai/diff` lists `contributionChanges: [{ name, before, after, changedFacts }]`
when the digest changed since the route's newest snapshot (its last
`GET /ai/diff` or `GET /ai/snapshot`), or since the one `?since=` names (a
`snapshotId`, or a timestamp in ms). Every route computes it, the relay's
included, so a relay client reads `/ai/diff` like any other client. Over the
relay, each tab's page keeps its own `/ai/diff` history. An unpinned read goes
to one tab the relay picks, normally the primary, so it need not reach the tab
an earlier read reached. Two cases instead reach several tabs, each of which
can record a snapshot: while every connected tab is demoted after an
unanswered command, an unscoped read reaches every open SSE tab on its relay
instance (a connected WebSocket tab takes it alone); and with a relay bus, an
unscoped read served by an instance holding no tab reaches every tab on the
other instances. A caller scoped by
`X-Caller-User-Id` reaches only its own tabs. So pin `?tabId=` on a polling
diff, on a diff that passes `since`, and on the `GET /ai/snapshot` whose id
you pass. The snapshot contribution and its `contributionChanges` are both
built from the scene's snapshot entry, so inside a `data-bridge-redact` boundary kinds and state
values read `[REDACTED]` (a change to a redacted value does not move the
digest), no label is ever read, and a refusal carries only its `code` and
`count`, so the registration issues bring no refused node's `id` or `path`
into the summary, the facts or the digest. A three.js blocker that belongs to
no registered entity reads `[REDACTED]` in `occludedBy` (see
[Glass, foliage and other see-through surfaces](#glass-foliage-and-other-see-through-surfaces)),
so renaming it does not move the digest either. A DOM element over the canvas
is named as core names it (its tag, id and classes), which this boundary does
not redact.

An issue can change without one being added or cleared: an
`entity_cap_exceeded` entry's `count`, a `shared_object` issue's `ids`, or a
refusal's `id` or `path` where the host serves them. That moves the digest and
no issue fact, so `GET /ai/diff` lists `scene:<sceneId>` with the same issue
clause in both summaries; the scene entry's `registrationIssues` says what
changed.

### Expect and frame

`expect` asserts one entity in one call, against the scene's own entry:
`visibility`, `visibilityReason` (the element row's, `null` for none),
`occludedBy` (`null` for nothing in front), `kind`, `position`
(`{ value: [x, y, z], tolerance }`, world units) and `inViewport`. Name at
least one. It polls until every named predicate holds, with core's expect
semantics: `timeout` defaults to 5000 ms and is capped at 30000, `pollMs`
defaults to 100 with a floor of 10. A pass answers
`{ passed: true, frame, token }`, the scene's freshness token at the passing
reading, to pass on as `ifToken`.
An unknown parameter is refused `invalid_params`, so a misspelled predicate
never passes unread.
Past the timeout it refuses `expectation_failed`, and `failures` lists EVERY
predicate that did not hold as `{ predicate, expected, actual }`, beside the
`frame` they were read at; an entity that is not registered fails `present`.
Inside a redaction boundary `kind` reads `[REDACTED]`, as the entry serves it,
and so does `occludedBy` for a blocker of no registered entity: an
`occludedBy` predicate naming that blocker's asset name fails with `actual`
`[REDACTED]`.

```ts
import type { SceneExpectFailure, SceneExpectParams } from '@qontinui/ui-bridge-scene';
```

`camera.frame` points the camera at an entity: it keeps the view direction,
aims at the centre of the entity's world bounding sphere, and sets the
distance (a perspective camera) or the zoom (an orthographic one) so the
entity's projected bounds sit inside the canvas inset by `padding` (a fraction
of each side, 0 to 0.45, default 0.1) and touch that inset on at least one
side, never cropped by the near or far plane. It moves the camera through
`camera.set`'s own path, so it is a `read` and moves R3F's default controls'
target too. It answers the camera, the entity's `projectedBounds` and
`visibility` afterwards (framing does not move what stands in front of it),
and `fills`: `false` when the near plane stopped the camera before the bounds
reached the inset. It refuses `entity_not_found`, `entity_hidden`,
`entity_has_no_bounds` (nothing drawn to frame, or only the CPU geometry of
[`gpuDriven`](#gpu-driven-geometry) child entities, which does not count) and
`entity_exceeds_frustum`
(no distance between the near and far planes holds the entity).

```ts
import type { SceneCameraFrameParams } from '@qontinui/ui-bridge-scene';
```

### Waiting for the scene to settle

Each mounted scene registers an idle signal, `scene:<sceneId>`, on its
registry (core's `registerIdleSignal`). On the server handlers,
`GET /control/idle-status` lists it and an element action's `waitAfter` (an
entity's action on `scene:<sceneId>:<entityId>`) waits for it; the relay lists
it in its idle status and waits on it through `waitForSignalIdle` and
`waitForIdle`. Its weight is `0.8`, which makes it critical: while it is busy
the composite is not idle, whatever its score.

**A component action takes `waitAfter` too.** `camera.set` and `time.resume`
are actions on the scene's component, and core's component-action request
carries the same `waitAfter`, `waitAfterTimeout` and `waitAfterMinStable` as an
element action's. Send `{"waitAfter": "scene:<sceneId>"}` with the action, and
it answers once the frame it asked for has rendered and the scene has then
stayed idle for `waitAfterMinStable` (300 ms by default), or once
`waitAfterTimeout` (10 s by default) runs out while the scene is still busy.
Both answers are the same success: `idleWaitMs` says how long the wait took,
and `idleWaitOutcome` how it ended (`settled`, `timed_out`, `target_gone`,
`detector_disposed`, or `budget_exhausted` when the request's 29 s budget,
counted from when it arrived, ran out first). On a hidden page the
frame's mark can also expire unrendered (below). Core's server routes, its
WebSocket handler and the relay all read the three fields.
A door with no idle detector refuses `waitAfter` by name rather than run
without the wait, and so does `@qontinui/ui-bridge-native`, which has none.
For a change the client did not cause, wait explicitly:
`POST /control/wait-for-idle/scene:<sceneId>` (relay: `waitForSignalIdle`),
or the composite `POST /control/wait-for-idle`. A wait on the scene's signal
that is still running when the scene unmounts fails at once, saying the signal
was disposed. Under `waitAfter` that failure ends the wait, not the action: the
action still answers success, `idleWaitMs` says how long it waited, and
`idleWaitOutcome` is `target_gone`. That holds for the single-signal wait
(`"waitAfter": "scene:<sceneId>"`). A `waitAfter` of `"idle"` or an array
drops a disposed or unregistered signal from what it waits on, so the same
unmount can end it `settled` on the signals that remain.

It is busy while any of these holds:

- **A frame a bridge action asked for has not rendered yet.** `camera.set`,
  `camera.frame`, `time.resume`, every entity action and every pointer verb
  that found its point mark one, and so does any other path that gives a
  frozen loop back (disposing the time control, or rolling back a freeze the
  clock refused); a refused pointer verb dispatched nothing and marks none,
  and `pick`, `expect`, `readback`, `pointerTarget` and a `waitFor`
  `clickable` check only read, so they mark none. So does the wait an
  action's `waitOptions` runs before a pointer verb: unless it turns
  `visible` off, the wait asks the entity's `pointerTarget` reader on each
  poll (an entity with its own action of that name is read from its state
  instead, and that action marks like any other entity action), and the verb
  marks only when it dispatches. A pointer verb marks
  immediately before each event group it dispatches: the hover's enter
  events, and each press and each release of a click (so again after a
  `holdDuration` hold, between the presses of a `doubleClick`, and after a
  `hoverClick`'s hover has settled). So a `waitAfter: 'scene:<sceneId>'`
  answers after a frame that follows the last event (the release that carries
  `click`), never on a frame the hover's settle or a hold waited for. The mark is set
  only while
  the loop renders by itself (R3F's `frameloop` is not `never`): a frozen
  scene renders only the frames `time.step` and `time.setWorldTime` run before
  they answer, so a camera move on a frozen scene does not read busy.
  While the page is visible the mark holds until the frame renders, however
  long that takes. While the page is hidden (browsers commonly throttle or
  pause `requestAnimationFrame` in a background tab) a mark still unrendered
  at a 1 s check expires, and the status reads `pendingFrameExpired: true`
  until the next frame. A `waitAfter` that returns across an expiry does not
  say so: read `GET /control/idle-status/scene:<sceneId>` when it matters.
  A mark whose loop stops before its frame renders (a freeze, or the app
  setting `frameloop` to `never`) is dropped, since no frame will come.
- **The entity set changed in the last 100 ms** (an entity registered or
  unregistered). The window is wall time, so it settles on a frozen scene too.
- **The app holds it busy** with `useSceneBusy(active, reason)`. The bridge
  never watches three's loaders; report loading or tweening yourself:

```tsx
import { useProgress } from '@react-three/drei';
import { useSceneBusy } from '@qontinui/ui-bridge-scene';

function LoadingReporter() {
  const { active } = useProgress();
  useSceneBusy(active, 'loading assets');
  return null;
}
```

`GET /control/idle-status/scene:<sceneId>` serves the signal's status,
`SceneIdleStatus`: `{ idle, pendingFrame, pendingFrameExpired, entitySetSettled, holders: [{ reason }] }`.
A "step until" is a client loop of `time.step` and a read; the bridge has no
such action.

### Readback

`readback` answers whether an entity put pixels on screen, from the GPU
itself. It draws the scene three times into one offscreen render target the
size of the drawing buffer, with the scene's own camera: with the entity, with
only the entity hidden (the ablation), and with the entity again (the
stability control). Each render starts from a cleared target, and the entity's
region is read back right after it, before the next render; all three renders
and reads are issued in one synchronous block, so no frame the page shows ever
lacks the entity. It then hashes each region with core's `hashPixelRegion`
(SHA-256 of the RGBA rows, top to bottom). The region is the entity's
projected bounds relative to the canvas, scaled by the drawing buffer itself
(its width over the canvas's CSS width, and its height over the canvas's CSS
height) rather than by a pixel ratio a framework reports, which an app that
sets the renderer's pixel ratio itself leaves stale; then widened to whole
pixels and clipped to the target.

```json
{
  "entityId": "plot-3",
  "verdict": "differs",
  "differs": true,
  "sha256": "9f2c…",
  "backgroundSha256": "41d0…",
  "region": { "x": 590, "y": 352, "width": 128, "height": 96 },
  "target": { "width": 1280, "height": 800 },
  "renderer": "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)",
  "backend": "webgl2",
  "frame": 42,
  "stability": { "stable": true, "repeatSha256": "9f2c…" }
}
```

- `verdict: 'differs'`, `differs: true`: the entity drew in its region.
- `verdict: 'equal'`, `differs: false`: the region is the same with and without
  it, so it drew nothing there (an entity behind a wall).
- `verdict: 'unknown'`, `differs: null`, `unknownReason: 'unstable'`: the two
  renders with the entity differ, so the scene does not render the same state
  the same way twice (an animation, a shader on the clock) and no comparison
  means anything. Both with-entity hashes are answered. Freeze the world clock
  first (see [Time control](#time-control-development-only)).

The readback never asks the renderer for `preserveDrawingBuffer` and never
reads the canvas: what it reads is the scene, not the page. So a DOM element
over the canvas occludes the entity in the snapshot (`occluded`, naming the
element, with `domOcclusion: 'measured'`) while its readback still answers
`differs`.

`capabilities.readback` in the scene's snapshot entry is `true` where a three.js
`WebGLRenderer` or `WebGPURenderer` (on WebGPU, or fallen back to WebGL2) that
identifies itself is present. The refusals, in the order a caller can act on
them; a refusal never carries a hash:

| Code                         | When                                                                     |
| ---------------------------- | ------------------------------------------------------------------------ |
| `entity_not_found`           | no such entity in the scene                                              |
| `entity_offscreen`           | no screen region: no projected bounds, `offscreen`, `hidden`, no pixel   |
| `readback_redacted`          | the scene's host is inside a `data-bridge-redact` boundary               |
| `readback_requires_renderer` | no GPU renderer that identifies itself, or one the readback cannot drive |
| `readback_unavailable`       | the renderer cannot be read now; its `reason` says why (below)           |

`readback_unavailable`'s `reason` is `context-lost` (a lost WebGL context, or a
lost or destroyed WebGPU device, before or during the readback; a lost context
reads back zeros, which would hash as `differs: false`), `loss-unsettled` (a
WebGPU render or read failed and no device loss was reported by the end of the
wait below, so whether the device is lost is unknown), `render-failed` (a WebGL
renderer threw drawing a target, its context not lost), `read-failed` (a WebGL
read rejected, came back the wrong size, or read nothing, its context not
lost), `no-drawing-buffer`, `scale-mismatch` (the drawing buffer is not the
canvas at any one pixel ratio, so where the entity falls in it is not known),
or the hash's own refusal (`sha256_unavailable` where there is no
`crypto.subtle`). Its fields also name the `entityId` and the `renderer`.

A read on a WebGPU device being lost can fail before the device reads lost, and
how long the browser takes to report the loss depends on the host's load (a
starved host took 5125 ms). So after a WebGPU render or read failed, the
readback waits for the loss report until it comes (`context-lost`), the
action's caller abandons it (`timeoutMs`, or the caller's own signal), or
10 000 ms pass when there is no `timeoutMs`. A wait that ends with no report is
refused `loss-unsettled`, never as the failure's own name, with `failure`
(`'render'` or `'read'`), `waitedMs` (how long the report was waited for, in
milliseconds) and `ended` (`'ceiling'` or `'aborted'`). A WebGL context reads
lost at once, so a WebGL failure is never waited on and keeps its own name.

### Recording a scene

A human's click on the canvas is recorded against the entity drawn under the
pointer. At mount the scene registers a point resolver on its canvas
(`registry.registerPointResolver`), and core's interaction recorder asks it
for every click on the canvas, in a `RecordingSessionManager` session and in
passive capture's relayed interaction alike. When the app passes a wrapper as
`<SceneBridge host>`, a registered DOM control inside the wrapper (a HUD
button over the canvas) keeps its own attribution, and a pointer verb the SDK
dispatches on the wrapper (an entity's `click`, which lands on the row's host)
is attributed to that entity too. Such a host must contain the
canvas: entities of a host beside the canvas are never attributed. One wrapper
hosts one scene: two scenes sharing a wrapper over overlapping canvases would
have an SDK verb on one recorded as whatever the later scene picks there.

- The rule is `pick`'s, the nearest surface under the pointer, except that a
  surface [marked](#glass-foliage-and-other-see-through-surfaces)
  `occludes: false` is passed through, as a pointer verb's click passes
  through it. A click on `plot-3` records `targetElementId: 'scene:city:plot-3'`;
  a click on a wall standing in front of `plot-7` records the wall, never
  `plot-7` behind it; a click on an entity behind a marked pane records the
  entity. A click on a marked entity records the entity behind it when the
  nearest occluding surface is another entity's, and the marked entity when
  that surface is no entity's (the ground, an unregistered prop) or nothing
  under the pointer occludes. A [`gpuDriven`](#gpu-driven-geometry) entity's
  geometry is not a surface at all, so the ray passes through it: a click over
  its CPU place records what is behind it.
- A click a pointer verb dispatches at an entity records that entity wherever
  the verb's click reaches it, marked or not: the entity's reader remembers
  the aim for the event group core dispatches next, and the resolver answers
  it for a click within a pixel of that point (a browser may floor a
  dispatched click's coordinates, as Chromium does). So an entity's `click`
  on a marked pane in front of another entity records the pane, while a
  human's click at the same point records the entity behind it.
- The recorded interaction also carries `point`, the click in CSS px from the
  border box of the scene's host (the canvas, or the wrapper passed as
  `host`): the origin the entity's pointer verbs and `params.position` measure
  from, so a replay passes it back unchanged. An entity row has no fingerprint, so its
  `targetFingerprint` is `null` and `targetElementId` is its stable identifier.
- A click on no entity (the ground, the sky, including the ground or sky behind
  a `gpuDriven` entity's CPU place) falls back to today's attribution: the
  host's own registration or its nearest registered ancestor, with no `point`.
- A click whose resolver throws falls back the same way, and the throw never
  reaches the page. A `RecordingSessionManager` session counts it once in its
  result's `pointResolverErrors` (by error name in `pointResolverErrorsByName`),
  and in its status while it records; passive capture counts it in its mount's
  status.
- Passive capture still records only a human's input: a click the SDK
  dispatches on the same point is suppressed, as any SDK dispatch is.
- The resolver goes with the scene at unmount.

## Glass, foliage and other see-through surfaces

By default the first surface a ray meets in front of an entity occludes it,
whatever its material: behind a pane at `opacity: 0.3` an entity reads
`occluded`, with the pane's name in `occludedBy`. This is the DOM's rule, where
`elementFromPoint` returns a translucent overlay whatever its opacity.

To let what is behind a surface be seen, mark the surface, or a group above
it, with `userData.occludes = false`:

```tsx
<group name="window" userData={{ occludes: false }}>
  <mesh name="pane">
    <planeGeometry />
    <meshPhysicalMaterial transmission={1} />
  </mesh>
</group>
```

Only the boolean `false` opts out: a missing key, `true` or any other value
leaves the surface occluding. One mark on a group covers every mesh under it,
so a whole window assembly or a tree's foliage takes one mark.

In a glTF asset, put the mark in the node's `extras`, which GLTFLoader copies
into its `userData`:

```json
{ "name": "Glass", "mesh": 0, "extras": { "occludes": false } }
```

`occludedBy` names what the ray hit: the id of the entity it belongs to, else
its three.js `name`, else its `type`. For an unmarked glTF node outside every
entity, that `name` is not always the node's own. GLTFLoader turns white
space into `_` and drops `[`, `]`, `.`, `:` and `/`, so a node named
`Glass Pane` reads `Glass_Pane`, and to a name it has met before it appends
`_1`, `_2` and so on. It remembers the names it met, not the ones it gave, so
names can repeat: nodes named `Glass`, `Glass` and `Glass_1` read `Glass`,
`Glass_1` and `Glass_1`, and two occluders can give the same `occludedBy`. A
node whose mesh has several primitives, one per material say, becomes a group
over one mesh per primitive, each named after the glTF mesh (`mesh_<index>`
where it has no name), so it reads the name of the one the ray hit. The node's
original name is in its `userData.name`, which `occludedBy` does not read.

Inside a `data-bridge-redact` boundary a three.js occluder that belongs to no
registered entity reads `[REDACTED]`, neither its `name` nor its `type`: the
name comes from the asset, as a label does. One that belongs to a registered
entity still reads that entity's id, which rows serve inside the boundary. So
in a redacting host the hidden occluders share one name: when two of them each
cover fewer of an entity's points than a registered one but together more,
`occludedBy` reads `[REDACTED]`. The same name reaches every output that names
a blocker: the entity row and its element row, a pointer verb's
`entity_occluded` `by` and its `entity_intercepted` `by` and `through` (and
their messages), and `expect`'s `occludedBy` `actual`.

The marker affects visibility, and so the points a pointer verb may land on
(see [Clicking an entity](#clicking-an-entity)), and what a recorded click is
attributed to (see [Recording a scene](#recording-a-scene)), and nothing else. A marked
entity is still measured in its own right, and `pick` does not read the
marker: it answers the nearest surface under the point (a
[`gpuDriven`](#gpu-driven-geometry) entity's geometry is not a surface, so the
ray passes through it), so a marked pane is still picked, and an unregistered
one answers `entityId: null`. An entity behind a marked pane can therefore
read `visible` while `pick` at its centre answers the pane. The two disagree by
design.

A marked pane that carries R3F pointer handlers, or sits under an ancestor
that does, is not clicked through: R3F's own raycast still meets it and calls
those handlers first, so a pointer verb skips a point behind it, and is
refused `entity_intercepted` where no other point shows the entity (see
[GPU-driven geometry](#gpu-driven-geometry) for the rule and the opt-out).

[Readback](#readback) does not read the marker either: it draws the scene,
panes and all, with and without the entity, so it answers what a pane lets
through. Behind an unmarked pane with `transparent: true` and `opacity: 0.3`
an entity reads `occluded` while its readback answers `differs`, and
[health](#health)'s `drawn` then reads `unknown`, with `occlusion-is-sampled`;
behind a marked opaque pane it reads `visible` while its readback answers
`equal`, and `drawn` then reads `disagrees`.

## GPU-driven geometry

Visibility is measured by raycasting the CPU geometry, and each entity row
names how: `visibilityMethod` is `raycast-grid` (rays through a 5 x 5 grid over
its projected bounds), `raycast-centroids` (rays through its triangle
centroids, when no grid ray met it), or `none` (no ray measured it: `hidden`,
`offscreen`, `sub-pixel`, `unmeasured`).

A shader can draw an entity somewhere its CPU geometry is not: a TSL
`positionNode`, a vertex shader, or skinning or instance transforms computed on
the GPU. A ray then answers about geometry that is not drawn there. Measured by
`src/gpu-driven.smoke.test.ts` on both `WebGPURenderer` legs: a box whose
`positionNode` moves it 3 world units along x reads `visible` by raycast at its
undisplaced place, while a [readback](#readback) of that region reads
`differs: false`, and [health](#health)'s `drawn` reads `disagrees`.

Declare such an entity, and it is never raycast:

```tsx
const ref = useSceneEntity({ id: 'flag', kind: 'flag', label: 'Flag', gpuDriven: true });
```

Its row reads `visibility: 'unmeasured'`, `visibilityMethod: 'none'` and
`gpuDriven: true`, and its element row `visibilityReason: 'unmeasured'` with
`inViewport: false`. Its `projectedBounds` are the CPU geometry's, which the
`gpuDriven` flag warns are not the drawn extent. A pointer verb on it is
refused `entity_unmeasured` (see [Clicking an entity](#clicking-an-entity)).
`three.js`'s own `visible = false` still reads `hidden`. A changed declaration
re-registers the row. `registerEntity` takes the same `gpuDriven` option.

Its CPU geometry is not a surface for any other ray either. It occludes no
other entity, so an entity behind its CPU place reads by what else is in front
of it, and a pointer verb on that entity can land there, unless R3F would hand
the click to another object first. R3F's own event raycast still meets that CPU
geometry, as it meets a pane marked `occludes: false` and an invisible mesh,
and calls the handlers of the object hit and of each ancestor carrying them
(`onClick`, `onPointerDown` …), nearest hit first, with `e.object` the object
hit; any of them may stop the click before the entity behind sees it. So a
pointer verb skips a point where, before R3F's ray meets an object of the
entity's own that R3F calls a handler for, it meets another object whose first handler the verb fires is not
the entity's own (an object level with the entity's surface counts too, since
R3F's order at a tie is its own), and is refused
`entity_intercepted` (`by` that object, `through` the object its hit met, each
named as `occludedBy` names an occluder, so `[REDACTED]` for an unregistered
one in a redacting host) when no point is left. A shared ancestor counts: a `<group onClick>` around the
whole world is called first, with `e.object` a declared box in front of the
entity, and a handler such as `e.stopPropagation(); select(e.object)` selects
the box. The entity's own handler does not: its group's `onClick` around a
nested declared child. Nor does a handler R3F calls through the entity's own
object, such as its own invisible hit-area, since R3F then calls it with
`e.object` the entity's own; an own object whose chain carries no handler the
verb fires is passed over, since R3F calls nothing for it. To keep such geometry
out of R3F's raycast, and so out of the check, give it `raycast={() => null}`,
or put the handlers on the entities themselves. The check models R3F's default
raycaster (layer 0, `near` 0, `far` Infinity); an app that sets
`events.filter`, `events.priority` or its own `raycaster` may see R3F deliver
otherwise. `pick` and recorded clicks pass through it to the next
surface: the entity behind, the ground (`entityId: null` with a distance) or the
sky (`entityId: null`). The rule
follows the nearest registered entity owning a hit: an undeclared entity
registered inside a declared group is still measured and picked, and a declared
child of an undeclared group is not that group's surface, nor part of its
`projectedBounds` (or of what `camera.frame` frames). Where the entity is
actually drawn, a click is attributed to whatever the ray meets there, until the
id-buffer pass below. So an entity whose shader barely moves it (a waving flag)
is never picked at its CPU place either; leave `gpuDriven` off where raycast
picking is close enough.

**Readback is the arbiter of the region it reads.** It draws the scene with and
without the entity, shaders and all, and compares the pixels inside the
entity's `projectedBounds`: for a GPU-moved entity that is the CPU geometry's
region, so `differs: false` says the entity drew nothing there, not that it drew
nothing at all. Where a GPU-moved entity was drawn is not something any reading
answers today; that is the id-buffer pass below. A declared entity makes no
visibility claim, so `drawn` then reads `unknown` with `no-visibility-claim`
rather than `disagrees`.

**Why there is no id-buffer pass yet.** One render of every entity's id into
a buffer, read back once, would answer where every entity was drawn, GPU-moved
ones included, in a single readback. It is the scalable option only if the
per-entity ablation readback is too slow. That cost is measured by the
district-scale benchmark (F7), and the pass is declined until F7 reports
ablation too slow at district scale (plan
`2026-12-06-game-bridge-followups-scene-adapter` D15).

## Time control (development only)

```ts
import { enableDevControls } from '@qontinui/ui-bridge';
import { enableSceneTimeControl } from '@qontinui/ui-bridge-scene/dev';

let ticks = 0;
let frozen = false;
const clock = {
  tick: () => ticks,
  sunPosition: (): [number, number, number] => [ticks, 50, -ticks],
  freeze: () => {
    frozen = true;
  },
  resume: () => {
    frozen = false;
  },
  step: () => {
    ticks++;
  },
  setTime: (t: number) => {
    ticks = t;
  },
};

if (process.env.NODE_ENV === 'development') enableDevControls();
const control = enableSceneTimeControl('city', clock);
```

It adds `time.freeze`, `time.step({ n })`, `time.setWorldTime({ t })` and
`time.resume` to `scene:city`, each `effect: 'write'`. Without the dev-controls
opt-in it registers nothing and answers `capability_unavailable_in_build`; in a
production build its body is removed by your bundler.

Each of the clock's four controls may return a promise instead, for a clock
that answers later, such as a main-thread proxy for a simulation in a worker.
The time actions await each call. The read side, `tick()` and
`sunPosition()`, stays synchronous: it is read at every snapshot, so a proxy
serves its last acknowledged tick. Besides `invalid_params` and
`time_not_frozen` (a step while unfrozen), three refusals guard an
asynchronous clock:

- `time_control_busy`: one time action runs at a time on a clock. A second,
  sent while one is pending, is refused, naming the pending one (`pending`)
  and when it started (`startedAt`, epoch ms). The guard is per clock, so a
  remount or a re-enable over the same clock does not lift it. A step has no
  cancel of its own: disposing the control ends it at the clock's next
  answer. A clock that never answers (a dead worker) keeps the guard; give
  the time control a new clock object.
- `world_tick_mismatch`: `step()` is exactly one tick. After each awaited
  `step()`, `tick()` must read one more than before; otherwise the step stops
  and is refused with `expectedTick`, `actualTick` and `framesRun`, the
  frames it had already run.
- `time_control_detached`: the scene unmounted, or the control was disposed,
  while the clock was answering. The action runs no further frame (a step
  says how many it had run, `framesRun`).

`time.resume` asks the clock first and gives the loop back once it has
answered, so a resume the clock rejects answers its error and leaves the
scene frozen (`frozen: true`), and a retried `time.resume` asks the clock
again.

## Freezing

Every snapshot's `scenes[].provenance` says whether its capture was frozen,
and at what scene time:

- `frozen`: `true` while `time.freeze` holds the scene. R3F's frameloop is
  `never`, so no frame runs and no `useFrame` callback fires, and the world
  clock has been asked to freeze (an asynchronous clock may still be
  acknowledging while the freeze action is pending). `time.step` runs exactly the frames it is asked for.
- `sceneTime`: the render loop clock's elapsed seconds (R3F's
  `clock.elapsedTime`), what a `useFrame` reading the loop clock sees. It holds
  while frozen, and each stepped frame advances it by exactly 1/60. The
  freeze keeps it, where R3F's own `setFrameloop` would zero it.

A journey that compares captures treats one taken unfrozen as UNKNOWN under a
frozen-clock rule, rather than as a change.

**What `frozen` covers, and what it does not.** It certifies the bridge's
clock and R3F's frameloop. It does not certify your shaders. A material whose
animation reads an app-owned uniform, set in `useFrame` from the loop clock,
holds still while frozen and moves by exactly one frame per step. A material
that reads TSL `time` does not: three's `WebGPURenderer` advances `time` from
`performance.now()` on every render and on its own animation frame, which no
frameloop setting stops. So a frozen scene with such a material renders
differently from one readback to the next.

**The remedy is the shader rule:** drive shader animation from an app-owned
uniform fed by the scene clock, never from TSL `time` (the archipolis CP2
shader rule).

**Measured** by `src/freeze.smoke.test.ts` on every leg of
`test-support/render-lane.json` (2026-12-07, Chromium 158 headless shell,
three 0.187), with R3F's frameloop `always`:

- T-1: frozen, a uniform-driven entity reads back the same hash 300 ms apart,
  on all three legs.
- T-2, the control: unfrozen, the same two readbacks differ.
- T-3: one `time.step` changes the hash and advances `sceneTime` by exactly
  one frame.
- T-4: frozen, an entity coloured from TSL `time` reads back DIFFERENT hashes
  300 ms apart on both `WebGPURenderer` legs (`webgpu` and `webgpu-gl`), while
  `frozen` reads true. The leak is measured, not only derived.

## Health

Every snapshot's `scenes[]` entry carries `health` (`SceneHealth`): whether
the view can be trusted to show what the snapshot says.

- `gpu`: `ok`, `lost` or `unknown`, with `gpuReason`. `context-lost` means
  the canvas fired `webglcontextlost` (a `WebGLRenderer`, or a
  `WebGPURenderer` on its WebGL2 backend) and no `webglcontextrestored`
  since; `device-lost` means the WebGPU device's `lost` promise settled (a
  loss or a `destroy()`; a WebGPU device is never restored).
  `unwatched-renderer` means `unknown`: nothing watches this renderer. It is
  neither of three's renderers, it is a `WebGPURenderer` with no device yet
  (each health read retries the watch, so it binds once the device exists),
  its canvas takes no listener, or the scene is not mounted. `drawn` forgets
  an entity once it is unregistered, so a re-registered one reads
  `no-readback` until it is read back again.
- `drawn`: the last completed `readback`, for the entity it read
  (`entityId`, `frame`, `visibility`, `differs`), and its `agreement` with
  the snapshot:
  - `agrees`: the snapshot called the entity `visible` and it drew in its
    region, or `occluded` and it drew nothing there;
  - `disagrees`: the snapshot called it `visible`, and it drew nothing in its
    region (`differs: false`). The view does not show what the snapshot
    says: a journey can fail on it;
  - `unknown`, with `unknownReason`: `no-readback` (none since mount),
    `unstable` (the readback's stability control failed; an unstable reading
    is never `disagrees`), `occlusion-is-sampled` (an `occluded` entity that
    still drew: occlusion is measured at sample points, so a sliver between
    them may show; a see-through surface without the
    [mark](#glass-foliage-and-other-see-through-surfaces) occludes an entity
    that shows through it; and a DOM element over the canvas occludes an
    entity that the [readback](#readback), which never reads the page, still
    sees drawn) or `no-visibility-claim` (`unmeasured` or `sub-pixel`).

Health is passive. The GPU watchers are installed when the scene mounts, not
at the first readback, so a snapshot over a lost context or device says so
with no readback asked for. They are event listeners and the device's `lost`
promise: no error scope is put on your GPU calls, and health never renders or
reads a pixel. `drawn` keeps only the readbacks an agent asked for; a refused
readback leaves it as it was. A WebGPU device's loss reaches the page a little
after `destroy()` returns, so `gpu` reads `lost` once the browser has
reported it. `readback` refuses `readback_unavailable` from the same loss
record.

## Tests

`npm test` runs the unit suite: React Three Fiber's test renderer, and fake
GPU renderers for the readback. `npm run test:smoke` runs the real-browser
smokes: the ten-boxes fixture in R3F's `<Canvas>`, bundled from source and
opened in Playwright's Chromium under each render lane of
`test-support/render-lane.json`. That file holds each lane's Chromium flags and
environment, and the renderer string and backend every capture must report:

- lane `a`, WebGL2 on SwiftShader;
- lane `c`, WebGPU on SwiftShader-Vulkan, as two legs: `WebGPURenderer` on
  WebGPU, and `WebGPURenderer` forced onto WebGL2.

Spike S1's path `d`, WebGPU on lavapipe, is not a lane: it needs a lavapipe
Vulkan driver the hosted CI runner does not have, and in some of S1's runs,
under the headless shell, its WebGPU device was lost after the first presented
frame (whether it kept the device varied between runs, and between hosts in
one run). A future `d` lane captures by render-target readback only, and never
presents a frame first.

A smoke skips when no Playwright Chromium is installed
(`npx playwright install chromium`), unless `UI_BRIDGE_REQUIRE_CHROMIUM=1`,
which makes the missing browser a failure. `npm run test:smoke` fails on any
skipped test and below 150 passed (27 cases on each of the three legs, plus
the freeze smoke's 11: T-1 to T-3 on each leg, T-4 on the two
`WebGPURenderer` legs, plus the health smoke's 12: H-1 to H-4 on each leg,
plus the pointer smoke's 36: P-1 to P-12 on each leg, plus the recording
smoke's 6: R-1 and R-2 on each leg, plus the gpu-driven smoke's 4: G-1 and
G-2 on the two `WebGPURenderer` legs),
so a run that reached fewer legs or cases is never green. CI's `Scene Bridge`
workflow sets the variable on the hosted runner (plan D3), holds the smokes to
that floor, and runs `scripts/mutation-check.mjs readback-ablation`, which
shows they fail when the readback stops hiding the entity: a mutant counts as
killed only when a test it names in `scripts/mutants.mjs` fails, never on
another failure. ci.yml's `browser-smokes` job is the second place the smokes
run, under the same variable and the same 150-passed floor and inside ci.yml's
own verdict. It is routed: to the self-hosted pool only on a first attempt of
a push, dispatch or same-repo PR run when `UIBRIDGE_CI_LINUX_LANE` (or its
`auto` router) says so, else to the hosted floor.

## License

MIT
