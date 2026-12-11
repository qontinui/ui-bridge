/**
 * The readback (plan D2) in a real Chromium, on every leg of every render lane
 * in `test-support/render-lane.json`: the drawn truth it reports, the converse
 * control, its refusals, its stability control, DOM occlusion over the canvas
 * and the renderer identity it reports.
 *
 * Every case reads the page through the bridge's in-page routes only
 * (`window.SceneSmoke`, `test-support/smoke/app.tsx`). Every capture asserts
 * its renderer string AND backend against its leg's entry in
 * render-lane.json, and is recorded on its test (`task.meta.captures`) in the
 * smoke report.
 *
 * The entity lists come from the fixture's literals (`fixtures/poses.ts`), and
 * one case per pose first proves the snapshot's visible list EQUALS that
 * literal, so a case per listed entity is a case per entity the snapshot
 * calls visible.
 *
 * - S-2 pose A: each entity the snapshot calls visible drew in its region.
 * - S-3 pose B: the same, plot-7 among them.
 * - S-4 converse: plot-7 behind the wall in pose A hashes EQUAL to its ablation.
 * - S-5: an entity outside the frustum is refused `entity_offscreen`.
 * - S-6: the same state reads back the same hashes; a scene that never renders
 *   the same twice reads UNKNOWN with both hashes, never `differs`.
 * - S-7: a DOM panel over plot-3 occludes it (`domOcclusion: 'measured'`),
 *   naming the panel; the readback, which renders the scene and never reads
 *   the page, still sees plot-3 drawn, so health's `drawn` reads `unknown`,
 *   with `occlusion-is-sampled`.
 * - S-8: provenance names the renderer and backend render-lane.json expects.
 * - `readback_unavailable`: an identified renderer whose context or device is
 *   lost — before the request, or inside the readback's own first render —
 *   is refused, and the answer carries no hash.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromiumAvailable } from '../../../test-support/chromium-gate.mjs';
import { POSE_A, POSE_B } from './fixtures/poses';
import {
  DEVICE_SCALE_FACTOR,
  STAGE,
  startFixtureServer,
  type FixtureServer,
} from './test-support/smoke/fixture-server';
import { renderLanes, type LaneSpec, type LegSpec } from './test-support/smoke/lanes';
import { launchLane, openLeg, type LaneBrowser, type LegPage } from './test-support/smoke/page';
import type { ActionAnswer } from './test-support/smoke/smoke-api';
import type { SceneEntityEntry, SceneReadback } from './types';

const PLAYWRIGHT_AVAILABLE = chromiumAvailable();
const LANES = renderLanes();

/** Every leg's drawing buffer: the stage's CSS size at the page's device pixel ratio. */
const BUFFER = {
  width: STAGE.width * DEVICE_SCALE_FACTOR,
  height: STAGE.height * DEVICE_SCALE_FACTOR,
};

const SHA256 = /^[0-9a-f]{64}$/;
const sorted = (ids: readonly string[]) => [...ids].sort();

let server: FixtureServer | undefined;

beforeAll(async () => {
  if (!PLAYWRIGHT_AVAILABLE) return;
  server = await startFixtureServer();
}, 120_000);

afterAll(async () => {
  await server?.close();
});

/**
 * A reading's region lies on its entity's projected bounds: taken relative to
 * the canvas the page places at `STAGE` and scaled by the device pixel ratio,
 * each edge within one pixel.
 */
function expectRegionOnBounds(reading: SceneReadback, entity: SceneEntityEntry): void {
  const b = entity.projectedBounds;
  if (!b) throw new Error(`${entity.id} has no projected bounds`);
  const dpr = DEVICE_SCALE_FACTOR;
  const { x, y, width, height } = reading.region;
  const edges: Array<[string, number, number]> = [
    ['left', x, (b.x - STAGE.left) * dpr],
    ['top', y, (b.y - STAGE.top) * dpr],
    ['right', x + width, (b.x + b.width - STAGE.left) * dpr],
    ['bottom', y + height, (b.y + b.height - STAGE.top) * dpr],
  ];
  for (const [edge, got, want] of edges) {
    expect(Math.abs(got - want), `${entity.id} region ${edge}: ${got} vs ${want}`).toBeLessThan(1);
  }
  expect(reading.target).toEqual(BUFFER);
}

/** A refusal: no success, the code, and no hash anywhere in the answer. */
function expectRefusal(answer: ActionAnswer, code: string): void {
  expect([answer.success, answer.code]).toEqual([false, code]);
  expect(answer.result).toBeUndefined();
  expect(JSON.stringify(answer)).not.toMatch(/[0-9a-f]{64}/);
}

/** The readback_unavailable cases: each loses the GPU, so each has a page of its own. */
function unavailableCases(
  lane: LaneSpec,
  leg: LegSpec,
  start: () => { browser: LaneBrowser; origin: string }
): void {
  async function withFreshPage(run: (page: LegPage) => Promise<void>): Promise<void> {
    const { browser, origin } = start();
    const page = await openLeg(browser, lane, leg, origin);
    try {
      const before = await page.city();
      expect([before.provenance.renderer, before.provenance.backend]).toEqual([
        leg.expect.renderer,
        leg.expect.backend,
      ]);
      expect(before.capabilities.readback).toBe(true);
      await run(page);
      // A lost context still identifies its renderer: provenance keeps naming it.
      const after = await page.city();
      expect([after.provenance.renderer, after.provenance.backend]).toEqual([
        leg.expect.renderer,
        leg.expect.backend,
      ]);
    } finally {
      await page.close();
    }
  }

  it(`readback_unavailable ${leg.id}: the GPU lost before the request is refused, with no hash`, async ({
    task,
  }) => {
    await withFreshPage(async (page) => {
      const lost = await page.loseGpu();
      expect(lost).toMatch(leg.expect.backend === 'webgpu' ? /destroyed/ : /isContextLost: true/);
      const answer = await page.readback('plot-0');
      expectRefusal(answer, 'readback_unavailable');
      expect(answer.failureDetails?.context).toEqual({
        action: 'readback',
        code: 'readback_unavailable',
        entityId: 'plot-0',
        renderer: leg.expect.renderer,
        reason: 'context-lost',
      });
      task.meta.unavailableReason = String(answer.failureDetails?.context?.reason);
    });
  });

  it(`readback_unavailable ${leg.id}: the GPU lost inside the readback's own render is refused, with no hash`, async ({
    task,
  }) => {
    await withFreshPage(async (page) => {
      const { lost, during, answer } = await page.loseGpuDuringReadback('plot-0');
      // The loss happened while the readback drew into its offscreen target:
      // the context was readable when the readback started.
      expect(during).toBe('render-target');
      expect(lost).not.toBe('');
      expectRefusal(answer, 'readback_unavailable');
      const context = answer.failureDetails?.context ?? {};
      expect(context).toMatchObject({
        action: 'readback',
        code: 'readback_unavailable',
        entityId: 'plot-0',
        renderer: leg.expect.renderer,
      });
      // Every leg names the loss. A WebGL context reads lost the moment
      // `loseContext()` returns. A WebGPU device's `lost` promise resolves on
      // the content timeline, after `destroy()` returns, so a read can fail
      // before the loss is visible; after a failure the readback waits for the
      // loss report until it comes, the caller aborts, or the 10 000 ms
      // ceiling (`readback/gpu.ts`, LOSS_REPORT_CEILING_MS), past which it
      // answers `loss-unsettled`. That is kept a failure here, never accepted:
      // a report slower than 10 s on CI is itself worth seeing. The report
      // records the reason each leg answered.
      expect(context.reason).toBe('context-lost');
      task.meta.unavailableReason = String(context.reason);
    });
  });
}

for (const lane of LANES.lanes) {
  describe.skipIf(!PLAYWRIGHT_AVAILABLE)(`lane ${lane.id} (${lane.name})`, () => {
    let browser: LaneBrowser | undefined;

    beforeAll(async () => {
      browser = await launchLane(LANES, lane);
    }, 120_000);

    afterAll(async () => {
      await browser?.close();
    });

    const started = () => {
      if (!browser || !server) throw new Error('the lane did not start');
      return { browser, origin: server.origin };
    };

    for (const leg of lane.legs) {
      describe(`leg ${leg.id}`, () => {
        let page: LegPage | undefined;
        const open = (): LegPage => {
          if (!page) throw new Error(`the ${leg.id} page did not open`);
          return page;
        };

        beforeAll(async () => {
          const { browser: b, origin } = started();
          page = await openLeg(b, lane, leg, origin);
        }, 120_000);

        afterAll(async () => {
          await page?.close();
        });

        it(`S-8 ${leg.id}: provenance names the renderer and backend render-lane.json expects`, async ({
          task,
        }) => {
          const city = await open().city();
          expect([city.provenance.renderer, city.provenance.backend]).toEqual([
            leg.expect.renderer,
            leg.expect.backend,
          ]);
          expect(city.capabilities.readback).toBe(true);
          expect(city.viewport).toEqual({
            width: STAGE.width,
            height: STAGE.height,
            dpr: DEVICE_SCALE_FACTOR,
          });
          task.meta.identity = {
            lane: lane.id,
            leg: leg.id,
            browser: started().browser.version,
            renderer: String(city.provenance.renderer),
            backend: city.provenance.backend,
          };
        });

        it(`S-2 ${leg.id}: in pose A the snapshot calls visible exactly the fixture's list`, async () => {
          expect(await open().visibleIds()).toEqual(sorted(POSE_A.expected.visible));
        });

        for (const id of POSE_A.expected.visible) {
          it(`S-2 ${leg.id}: pose A, ${id} drew in its region`, async ({ task }) => {
            const entity = await open().entity(id);
            expect(entity.visibility).toBe('visible');
            const reading = await open().reading(id, task);
            expect([reading.verdict, reading.differs, reading.stability.stable]).toEqual([
              'differs',
              true,
              true,
            ]);
            expect(reading.sha256).not.toBe(reading.backgroundSha256);
            expectRegionOnBounds(reading, entity);
          });
        }

        it(`S-4 ${leg.id}: pose A, plot-7 behind the wall hashes equal to its ablation`, async ({
          task,
        }) => {
          const entity = await open().entity('plot-7');
          expect([entity.visibility, entity.occludedBy]).toEqual(['occluded', 'occluder-wall']);
          const reading = await open().reading('plot-7', task);
          expect([reading.verdict, reading.differs, reading.stability.stable]).toEqual([
            'equal',
            false,
            true,
          ]);
          expect(reading.sha256).toBe(reading.backgroundSha256);
          expectRegionOnBounds(reading, entity);
        });

        for (const id of POSE_A.expected.offscreen) {
          it(`S-5 ${leg.id}: pose A, ${id} outside the frustum is refused entity_offscreen`, async () => {
            const answer = await open().readback(id);
            expectRefusal(answer, 'entity_offscreen');
            expect(answer.failureDetails?.context).toEqual({
              action: 'readback',
              code: 'entity_offscreen',
              entityId: id,
              visibility: 'offscreen',
            });
          });
        }

        it(`S-6 ${leg.id}: the same state reads back the same hashes twice`, async ({ task }) => {
          const first = await open().reading('plot-1', task);
          const second = await open().reading('plot-1', task);
          expect(first.stability).toEqual({ stable: true, repeatSha256: first.sha256 });
          expect([second.sha256, second.backgroundSha256, second.region]).toEqual([
            first.sha256,
            first.backgroundSha256,
            first.region,
          ]);
        });

        it(`S-6 ${leg.id}: a scene that never renders the same twice reads UNKNOWN, with both hashes`, async ({
          task,
        }) => {
          await open().flicker('plot-mesh-2');
          try {
            const reading = await open().reading('plot-2', task);
            expect([reading.verdict, reading.differs, reading.stability.stable]).toEqual([
              'unknown',
              null,
              false,
            ]);
            expect(reading.verdict === 'unknown' && reading.unknownReason).toBe('unstable');
            expect([reading.sha256, reading.stability.repeatSha256]).toEqual([
              expect.stringMatching(SHA256),
              expect.stringMatching(SHA256),
            ]);
            expect(reading.stability.repeatSha256).not.toBe(reading.sha256);
          } finally {
            await open().flicker(null);
          }
          // Steady again, the same entity reads as drawn.
          const steady = await open().reading('plot-2', task);
          expect([steady.verdict, steady.stability.stable]).toEqual(['differs', true]);
        });

        it(`S-7 ${leg.id}: a DOM panel over plot-3 occludes it by name, and the readback still sees it drawn`, async ({
          task,
        }) => {
          const clear = await open().entity('plot-3');
          expect([clear.visibility, clear.domOcclusion]).toEqual(['visible', 'measured']);
          const b = clear.projectedBounds;
          if (!b) throw new Error('plot-3 has no projected bounds');
          await open().openPanel({
            x: b.x - 4,
            y: b.y - 4,
            width: b.width + 8,
            height: b.height + 8,
          });
          try {
            const covered = await open().entity('plot-3');
            expect([covered.visibility, covered.occludedBy, covered.domOcclusion]).toEqual([
              'occluded',
              'info-panel',
              'measured',
            ]);
            const state = await open().elementState('scene:city:plot-3');
            expect([
              state.success,
              state.data?.visible,
              state.data?.visibilityReason,
              state.data?.occludedBy,
            ]).toEqual([true, false, 'occluded', 'info-panel']);
            // The readback renders the scene into its own target and never
            // reads the page: the panel is not in what it hashes.
            const reading = await open().reading('plot-3', task);
            expect([reading.verdict, reading.differs]).toEqual(['differs', true]);
            // The snapshot calls plot-3 occluded and the readback saw it drawn:
            // health cannot tell which is right.
            expect((await open().city()).health.drawn).toEqual({
              agreement: 'unknown',
              unknownReason: 'occlusion-is-sampled',
              entityId: 'plot-3',
              frame: reading.frame,
              visibility: 'occluded',
              differs: true,
            });
          } finally {
            await open().closePanel();
          }
          const after = await open().entity('plot-3');
          expect([after.visibility, after.domOcclusion]).toEqual(['visible', 'measured']);
        });

        it(`S-3 ${leg.id}: in pose B the snapshot calls visible exactly the fixture's list`, async () => {
          await open().setPose(POSE_B);
          expect(await open().visibleIds()).toEqual(sorted(POSE_B.expected.visible));
        });

        for (const id of POSE_B.expected.visible) {
          it(`S-3 ${leg.id}: pose B, ${id} drew in its region`, async ({ task }) => {
            // Setting the pose again is idempotent: each case stands alone.
            await open().setPose(POSE_B);
            const entity = await open().entity(id);
            expect(entity.visibility).toBe('visible');
            const reading = await open().reading(id, task);
            expect([reading.verdict, reading.differs, reading.stability.stable]).toEqual([
              'differs',
              true,
              true,
            ]);
            expect(reading.sha256).not.toBe(reading.backgroundSha256);
            expectRegionOnBounds(reading, entity);
          });
        }

        unavailableCases(lane, leg, started);
      });
    }
  });
}
