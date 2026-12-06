# @qontinui/ui-bridge-scene

UI Bridge for React Three Fiber worlds. Every 3D entity you mark becomes a
UI Bridge element: a geometry-backed row in `GET /control/snapshot` with its
projected screen bounds and a raycast visibility verdict (`visible`,
`occluded` with the occluder's name, `offscreen`, or `unmeasured` when nothing
could be measured). The scene itself gets a component, `scene:<id>`, with
`pick`, `camera.set` and `readback` actions, and an entry under the snapshot's
`scenes` key carrying provenance: the frame, the camera, the world clock and
the renderer's identity.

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
    actions: [{ id: 'inspect', effect: 'read', handler: () => ({ id }) }],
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

Each entity is the element `scene:<sceneId>:<entityId>`. Every action's
`effect` (`read`, `write` or `destructive`) is required.

### Scene component actions

| Action       | Effect | Params                       | Answer                                                                    |
| ------------ | ------ | ---------------------------- | ------------------------------------------------------------------------- |
| `pick`       | `read` | `{ x, y }` viewport CSS px   | `{ entityId \| null, distance?, point? }`; refuses `point_outside_canvas` |
| `camera.set` | `read` | `{ position, target, fov? }` | `{ camera }`; also moves R3F's default controls' target                   |
| `readback`   | `read` | `{ entityId }`               | `{ sha256, backgroundSha256, differs, … }`; see [Readback](#readback)     |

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
| `entity_offscreen`           | the entity has no region on screen (`offscreen`, `hidden`, no pixel)     |
| `readback_redacted`          | the scene's host is inside a `data-bridge-redact` boundary               |
| `readback_requires_renderer` | no GPU renderer that identifies itself, or one the readback cannot drive |
| `readback_unavailable`       | the renderer cannot be read now; its `reason` says why (below)           |

`readback_unavailable`'s `reason` is `context-lost` (a lost WebGL context, or a
lost or destroyed WebGPU device, before or during the readback; a lost context
reads back zeros, which would hash as `differs: false`), `render-failed` (the
renderer threw drawing a target), `read-failed` (a read rejected, came back the
wrong size, or read nothing), `no-drawing-buffer`, `scale-mismatch` (the
drawing buffer is not the canvas at any one pixel ratio, so where the entity
falls in it is not known), or the hash's own refusal (`sha256_unavailable`
where there is no `crypto.subtle`). Its fields also name the `entityId` and
the `renderer`. A read on a WebGPU device being lost can fail before the device
reads lost, so after a render or read failed the readback waits for the loss,
up to one second: a loss inside that bound reads `context-lost`, and
`render-failed` or `read-failed` means no loss was seen by then.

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
skipped test and below 81 passed (27 cases on each of the three legs), so a
run that reached fewer legs or cases is never green. CI's `Scene Bridge`
workflow sets the variable on the hosted runner (plan D3), holds the smokes to
that floor, and runs `scripts/mutation-check.mjs readback-ablation`, which
shows they fail when the readback stops hiding the entity: a mutant counts as
killed only when a test it names in `scripts/mutants.mjs` fails, never on
another failure. ci.yml's `browser-smokes` job is the second place the smokes
run, under the same variable and the same 81-passed floor and inside ci.yml's
own verdict. It is routed: to the self-hosted pool only on a first attempt of
a push, dispatch or same-repo PR run when `UIBRIDGE_CI_LINUX_LANE` (or its
`auto` router) says so, else to the hosted floor.

## License

MIT
