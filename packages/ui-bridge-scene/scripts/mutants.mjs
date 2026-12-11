/**
 * The mutants scripts/mutation-check.mjs runs. Each names the sites it swaps
 * (a file, its `MUTATION-SITE` name, and the original and mutant expressions
 * on that line), the suite it runs, and the tests it must fail: its required
 * file, and `kills`, the full names (vitest's JSON-reporter `fullName`) of the
 * tests in that file it must fail, matched exactly
 * (scripts/mutation-verdict.mjs). Apart from the script, which runs on import,
 * so the unit suite can check the names (src/mutation-verdict.test.ts).
 *
 * Each mutant's `kills` are exactly the tests it was measured to fail, on
 * every leg the smokes run: on 2026-12-06, occluder-filter's again on
 * 2026-12-07, when its last kill was renamed, and the three pointer-interceptor
 * mutants' and readback-loss-unsettled's on 2026-12-11, when they were added,
 * and readback-loss's again that day, when its site's call changed, under
 * each mutant every test
 * named here failed and no other test of its required file did
 * (`node scripts/mutation-check.mjs <mutant>` lists each counted kill, each
 * named test that did not fail, and every other failure). Between
 * measurements, src/mutation-verdict.test.ts holds every name to the tests
 * vitest collects from the required file, in both directions: the names a
 * mutant's `kills` reach there are exactly its `kills`, so a renamed or
 * removed test fails there, not at the next mutation run.
 */

/** Every leg the smokes run, as each of its tests' full names begins: lane, then leg. */
const LEGS = [
  ['lane a (WebGL2 on SwiftShader)', 'webgl'],
  ['lane c (WebGPU on SwiftShader-Vulkan)', 'webgpu'],
  ['lane c (WebGPU on SwiftShader-Vulkan)', 'webgpu-gl'],
];

/** One smoke case's full name on every leg: `title(leg)` after the lane and leg. */
const onEveryLeg = (title) => LEGS.map(([lane, leg]) => `${lane} leg ${leg} ${title(leg)}`);

/**
 * The entities S-2 (pose A) and S-3 (pose B) check drew in their regions:
 * src/fixtures/poses.ts's `expected.visible` for each pose.
 */
const POSE_A_VISIBLE = [
  'occluder-wall',
  'plot-0',
  'plot-1',
  'plot-2',
  'plot-3',
  'plot-4',
  'plot-5',
  'plot-6',
];
const POSE_B_VISIBLE = [
  'occluder-wall',
  'plot-4',
  'plot-5',
  'plot-6',
  'plot-7',
  'plot-8',
  'plot-9',
];

/** S-2 and S-3: every entity the snapshot calls visible drew in its region. */
const DREW_IN_ITS_REGION = [
  ...POSE_A_VISIBLE.flatMap((id) =>
    onEveryLeg((leg) => `S-2 ${leg}: pose A, ${id} drew in its region`)
  ),
  ...POSE_B_VISIBLE.flatMap((id) =>
    onEveryLeg((leg) => `S-3 ${leg}: pose B, ${id} drew in its region`)
  ),
];
/** S-6's flicker case: a scene that never renders the same twice reads UNKNOWN. */
const FLICKER = onEveryLeg(
  (leg) => `S-6 ${leg}: a scene that never renders the same twice reads UNKNOWN, with both hashes`
);
/** S-7: a DOM panel over plot-3 occludes it, and the readback still sees it drawn. */
const DOM_PANEL = onEveryLeg(
  (leg) =>
    `S-7 ${leg}: a DOM panel over plot-3 occludes it by name, and the readback still sees it drawn`
);
/** The readback_unavailable cases: the GPU lost before the request, and inside its render. */
const GPU_LOST = [
  ...onEveryLeg(
    (leg) => `readback_unavailable ${leg}: the GPU lost before the request is refused, with no hash`
  ),
  ...onEveryLeg(
    (leg) =>
      `readback_unavailable ${leg}: the GPU lost inside the readback's own render is refused, with no hash`
  ),
];

export const MUTANTS = {
  'occluder-filter': {
    sites: [
      {
        file: 'src/geometry/visibility.ts',
        site: 'occluder-filter',
        original: 'otherHit !== undefined && otherHit.distance < ownHit.distance',
        mutant: 'false /* MUTANT: occluder-filter */',
      },
    ],
    suite: 'unit',
    requiredFile: 'src/geometry/visibility.test.tsx',
    // The visibility cases that read an occluder: the visible list beside the
    // wall, plot-7 behind it, the half-covered entity, the occluder named, and
    // an unmarked transparent pane, which occludes whatever its opacity. Not
    // the panes marked userData.occludes = false, which must never occlude:
    // with no occluder at all they still pass.
    kills: [
      'visibility pose A: plot-0 to plot-6 visible, with no occluder (the ground behind them is none)',
      'visibility pose A: plot-7 is occluded by occluder-wall at 100%',
      'visibility reads a half-covered entity visible, with occludedPct strictly between 0 and 100',
      'visibility names an unregistered occluder by its three.js name',
      "visibility names an unregistered occluder whose name is '' by its type",
      'visibility lets an unmarked transparent pane occlude, whatever its opacity, and names it',
    ],
  },
  'pointer-interceptor': {
    sites: [
      {
        file: 'src/geometry/r3f-delivery.ts',
        site: 'pointer-interceptor',
        original: 'isWithin(receiver, root)',
        mutant: 'false /* MUTANT: pointer-interceptor */',
      },
    ],
    suite: 'unit',
    requiredFile: 'src/geometry/pointer-target.test.tsx',
    // The case whose first R3F receiver in front of the entity's surface is
    // the entity's own, met through another object: its handler-bearing group
    // around a nested gpuDriven child. Read as anyone's, it would be refused.
    kills: [
      "pointerTargetFor — R3F would deliver the click elsewhere first 18 control: takes the centre of a group carrying onClick around a nested declared entity in front of the group's own surface",
    ],
  },
  'pointer-interceptor-gpu-owned': {
    sites: [
      {
        file: 'src/geometry/r3f-delivery.ts',
        site: 'pointer-interceptor-gpu-owned',
        original: '!ctx.drawnElsewhere(receiver)',
        mutant: 'true /* MUTANT: pointer-interceptor-gpu-owned */',
      },
    ],
    suite: 'unit',
    requiredFile: 'src/geometry/pointer-target.test.tsx',
    // The case whose first receiver is inside the entity but drawn
    // elsewhere: a nested gpuDriven child's own onClick. Read as the
    // entity's, it would be taken.
    kills: [
      'pointerTargetFor — R3F would deliver the click elsewhere first 23: refuses an entity whose nested declared child carrying onClick stands in front of its surface, naming the child',
    ],
  },
  'pointer-interceptor-own-hit': {
    sites: [
      {
        file: 'src/geometry/r3f-delivery.ts',
        site: 'pointer-interceptor-own-hit',
        original: 'isWithin(hit.object, root) && !ctx.drawnElsewhere(hit.object)',
        mutant: 'false /* MUTANT: pointer-interceptor-own-hit */',
      },
    ],
    suite: 'unit',
    requiredFile: 'src/geometry/pointer-target.test.tsx',
    // The case where R3F calls a shared ancestor's handler through the
    // entity's own object in front of its surface (a handler-less hit-box):
    // walked past as another object's, it would be refused.
    kills: [
      "pointerTargetFor — R3F would deliver the click elsewhere first 22 control: takes the centre when the entity's own handler-less invisible hit-box is in front of its surface, under a root group carrying onClick",
    ],
  },
  'readback-ablation': {
    sites: [
      {
        file: 'src/readback/gpu.ts',
        site: 'readback-ablation',
        original: 'entity.visible = false;',
        mutant: 'entity.visible = wasVisible; /* MUTANT: readback-ablation */',
      },
    ],
    suite: 'smoke',
    requiredFile: 'src/readback.smoke.test.ts',
    kills: [...DREW_IN_ITS_REGION, ...FLICKER, ...DOM_PANEL],
  },
  'readback-loss': {
    sites: [
      {
        file: 'src/readback/readback.ts',
        site: 'readback-loss-before',
        original: 'driver.unreadable()',
        mutant: 'null /* MUTANT: readback-loss */',
      },
      {
        file: 'src/readback/readback.ts',
        site: 'readback-loss-after',
        original: 'await driver.settledLoss(afterFailure, request.signal)',
        mutant: "({ state: 'readable' }) /* MUTANT: readback-loss */",
      },
    ],
    suite: 'smoke',
    requiredFile: 'src/readback.smoke.test.ts',
    kills: GPU_LOST,
  },
  'readback-loss-unsettled': {
    sites: [
      {
        file: 'src/readback/readback.ts',
        site: 'readback-loss-unsettled',
        original: "refuse('loss-unsettled', why, fields)",
        mutant:
          "refuse(failure ? 'render-failed' : 'read-failed', why) /* MUTANT: readback-loss-unsettled */",
      },
    ],
    suite: 'unit',
    requiredFile: 'src/readback/readback-gpu.test.ts',
    // Every WebGPU failure whose wait for the loss report ended with none
    // (the 10 000 ms ceiling, or the caller's abort): named back as the
    // failure's own reason, the misnaming the deadline removed, each reads
    // render-failed / read-failed instead of loss-unsettled. Measured
    // 2026-12-11: these failed under the mutant, and no other test did.
    kills: [
      'a WebGPU render or read that fails before its device reads lost (c) refuses loss-unsettled at 10000 ms when, after a read that rejects, the device never reports lost',
      'a WebGPU render or read that fails before its device reads lost (c) refuses loss-unsettled at 10000 ms when, after a render that throws, the device never reports lost',
      'readback on a WebGPURenderer (WebGPU) refuses render-failed (on WebGPU, loss-unsettled at the ceiling) when a render throws, restoring the entity and the renderer',
      'the offscreen target is disposed exactly once, after every read issued settled: WebGPURenderer (WebGPU), loss-unsettled: a render that throws',
      'the offscreen target is disposed exactly once, after every read issued settled: WebGPURenderer (WebGPU), loss-unsettled: a read that rejects',
      'reads that come back empty or wrong refuses a WebGPU read that rejects (loss-unsettled at the ceiling, failure read)',
      'reads that come back empty or wrong refuses a WebGPU read of the wrong length (loss-unsettled at the ceiling, failure read)',
      'a WebGPU render or read that fails before its device reads lost (d) ends the wait at once with ended aborted when the caller aborts at 3000 ms after a read that rejects',
      'a WebGPU render or read that fails before its device reads lost (d) ends the wait at once with ended aborted when the caller aborts at 3000 ms after a render that throws',
      "a WebGPU render or read that fails before its device reads lost (d') ends at once with ended aborted and waitedMs 0 when the caller aborted before a read that rejects was seen",
      "a WebGPU render or read that fails before its device reads lost (d') ends at once with ended aborted and waitedMs 0 when the caller aborted before a render that throws was seen",
    ],
  },
  'readback-stability': {
    sites: [
      {
        file: 'src/readback/readback.ts',
        site: 'readback-stability',
        original: 'withEntity === repeat',
        mutant: 'true /* MUTANT: readback-stability */',
      },
    ],
    suite: 'smoke',
    requiredFile: 'src/readback.smoke.test.ts',
    kills: FLICKER,
  },
  'readback-read-order': {
    // Each read deferred to a microtask, so all three run after the block has
    // restored the renderer, and read the one target's LAST render: the
    // repeat. So every region reads as its repeat: S-2 and S-3 see no entity
    // drawn, S-6's flicker case reads stable, and S-7 sees plot-3 undrawn.
    sites: [
      {
        file: 'src/readback/gpu.ts',
        site: 'readback-read-order',
        original: 'reads.push(driver.read(target, region));',
        mutant:
          'reads.push(Promise.resolve().then(() => driver.read(target, region))); /* MUTANT: readback-read-order */',
      },
    ],
    suite: 'smoke',
    requiredFile: 'src/readback.smoke.test.ts',
    kills: [...DREW_IN_ITS_REGION, ...FLICKER, ...DOM_PANEL],
  },
};
