/**
 * GPU-driven geometry (plan 2026-12-06-game-bridge-followups-scene-adapter
 * Phase 10, D15; README F15) in a real Chromium, on the two `WebGPURenderer`
 * legs of `test-support/render-lane.json` (`webgpu` and `webgpu-gl`): what the
 * raycast says about an entity a shader moves, measured by readback, and what
 * the entity reads once the app declares it.
 *
 * The page mounts the fixture with the gpu-driven probe (`app.tsx`
 * `GpuDrivenProbe`): a box whose TSL `positionNode` moves every vertex 3
 * world units along x. Its CPU geometry, which the raycast meets, stays where
 * it was placed.
 *
 * - G-1: undeclared, the probe reads `visible` by raycast (`raycast-grid`) at
 *   its undisplaced place, while a readback of that projected region reads
 *   `differs: false`, and health reads `disagrees`: the research's inferred
 *   disagreement, measured. Its control first sets the shift to 0, where the
 *   same readback reads `differs: true`, so the equality is earned (the probe
 *   draws, and the region is read).
 * - G-2: declared `gpuDriven`, the same probe reads `unmeasured`,
 *   `visibilityMethod: 'none'` and `gpuDriven: true`, keeps its CPU
 *   geometry's projected bounds, and its readback still reads `differs:
 *   false`: readback stays the arbiter, and health no longer reads a
 *   visibility claim to disagree with.
 *
 * 4 executions: G-1 and G-2 on each of the two legs. No case presents a frame
 * to read it: every pixel is read back from the readback's offscreen target.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromiumAvailable } from '../../../test-support/chromium-gate.mjs';
import { startFixtureServer, type FixtureServer } from './test-support/smoke/fixture-server';
import { renderLanes } from './test-support/smoke/lanes';
import { launchLane, openLeg, type LaneBrowser, type LegPage } from './test-support/smoke/page';
import { GPU_DRIVEN_PROBE } from './test-support/smoke/smoke-api';

const PLAYWRIGHT_AVAILABLE = chromiumAvailable();
const LANES = renderLanes();

const PROBE = GPU_DRIVEN_PROBE.id;

/** Where a failure sends its reader. */
const SECTION = 'README F15 ("GPU-driven geometry") and plan D15';

let server: FixtureServer | undefined;

beforeAll(async () => {
  if (!PLAYWRIGHT_AVAILABLE) return;
  server = await startFixtureServer();
}, 120_000);

afterAll(async () => {
  await server?.close();
});

for (const lane of LANES.lanes) {
  const legs = lane.legs.filter((leg) => leg.id === 'webgpu' || leg.id === 'webgpu-gl');
  if (legs.length === 0) continue;
  describe.skipIf(!PLAYWRIGHT_AVAILABLE)(`lane ${lane.id} (${lane.name})`, () => {
    let browser: LaneBrowser | undefined;

    beforeAll(async () => {
      browser = await launchLane(LANES, lane);
    }, 120_000);

    afterAll(async () => {
      await browser?.close();
    });

    for (const leg of legs) {
      describe(`leg ${leg.id}`, () => {
        // G-1 and G-2 share one page, in that order; each leaves the probe
        // undeclared and moved by its full shift, as the mount left it.
        let page: LegPage | undefined;
        const open = (): LegPage => {
          if (!page) throw new Error(`the ${leg.id} page did not open`);
          return page;
        };

        beforeAll(async () => {
          if (!browser || !server) throw new Error('the lane did not start');
          page = await openLeg(browser, lane, leg, server.origin, { gpuDrivenProbe: true });
        }, 120_000);

        afterAll(async () => {
          await page?.close();
        });

        it(`G-1 ${leg.id}: undeclared, the GPU-moved probe reads visible by raycast while its region reads back unchanged`, async ({
          task,
        }) => {
          // The control: unmoved, the probe draws in its region.
          await open().gpuProbe({ shift: 0 });
          try {
            const control = await open().reading(PROBE, task);
            expect(
              [control.verdict, (await open().city()).health.drawn.agreement],
              `precondition, not a refutation: the unmoved probe did not draw in its own region, so this run cannot measure ${SECTION}`
            ).toEqual(['differs', 'agrees']);
          } finally {
            await open().gpuProbe({ shift: GPU_DRIVEN_PROBE.shift });
          }

          const row = await open().entity(PROBE);
          expect(
            [row.visibility, row.visibilityMethod, 'gpuDriven' in row],
            `the undeclared probe was not read visible by the grid raycast at its CPU place (${SECTION})`
          ).toEqual(['visible', 'raycast-grid', false]);
          const reading = await open().reading(PROBE, task);
          expect(
            [reading.verdict, reading.differs, reading.stability.stable],
            `the probe its positionNode moves ${GPU_DRIVEN_PROBE.shift} units drew in its undisplaced region: the disagreement ${SECTION} infer between the raycast and what is drawn is not there, and that section must change with it`
          ).toEqual(['equal', false, true]);
          const city = await open().city();
          expect(city.entities.find((e) => e.id === PROBE)?.visibility).toBe('visible');
          expect(city.health, `health did not read the disagreement (${SECTION})`).toEqual({
            gpu: 'ok',
            drawn: {
              agreement: 'disagrees',
              entityId: PROBE,
              frame: reading.frame,
              visibility: 'visible',
              differs: false,
            },
          });
        });

        it(`G-2 ${leg.id}: declared gpuDriven, the same probe reads unmeasured, measured by no ray`, async ({
          task,
        }) => {
          const undeclared = await open().entity(PROBE);
          await open().gpuProbe({ declared: true });
          try {
            const row = await open().entity(PROBE);
            expect(
              [row.visibility, row.visibilityMethod, row.gpuDriven],
              `the declared gpuDriven probe was not read unmeasured by no ray (${SECTION})`
            ).toEqual(['unmeasured', 'none', true]);
            // Its bounds are the CPU geometry's, which the declaration does not move.
            expect(row.projectedBounds).toEqual(undeclared.projectedBounds);
            // Readback stays the arbiter: the region still reads back unchanged,
            // and health has no visibility claim to set against it.
            const reading = await open().reading(PROBE, task);
            expect([reading.verdict, reading.differs]).toEqual(['equal', false]);
            expect((await open().city()).health.drawn).toEqual({
              agreement: 'unknown',
              unknownReason: 'no-visibility-claim',
              entityId: PROBE,
              frame: reading.frame,
              visibility: 'unmeasured',
              differs: false,
            });
          } finally {
            await open().gpuProbe({ declared: false });
          }
        });
      });
    }
  });
}
