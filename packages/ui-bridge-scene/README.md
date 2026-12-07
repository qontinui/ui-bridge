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
| `readback`   | `read` | `{ entityId }`               | refuses `readback_requires_renderer` without a GPU renderer               |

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

## License

MIT
