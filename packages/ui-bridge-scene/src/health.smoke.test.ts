/**
 * Scene health (plan 2026-12-06-game-bridge-followups-scene-adapter Phase 9,
 * D14) in a real Chromium, on every leg of every render lane in
 * `test-support/render-lane.json`: a snapshot over a lost context or device
 * says so with no readback asked for, and a readback that finds a visible
 * entity undrawn says so in health.
 *
 * - H-1: a fresh mount reads `gpu: 'ok'` and `drawn.agreement: 'unknown'`.
 * - H-2: after `loseGpu()` (a WebGL context lost through
 *   `WEBGL_lose_context`, or the WebGPU device destroyed), the next snapshot
 *   reads `gpu: 'lost'` with the leg's reason (`context-lost` on the two
 *   WebGL2 legs, `device-lost` on WebGPU), and no readback was requested:
 *   `drawn` still reads `no-readback`. It has a page of its own.
 * - H-3: a readback of `plot-3` reads `agrees`.
 * - H-4: after `suppressDraw('plot-mesh-3')` (its material's `colorWrite`
 *   and `depthWrite` off; its `visible` flags untouched, so it stays a
 *   surface to the raycast), the snapshot still calls `plot-3` visible, the
 *   readback of `plot-3` reads `differs: false` (`verdict: 'equal'`), and
 *   health reads `disagrees`, naming `plot-3`. Its first readback, before the
 *   suppression, reads `agrees` on the same mesh: the control, so the
 *   equality is earned. The readback's ablation hides the entity with
 *   `visible = false`, so with and without it the region renders the same.
 *
 * 12 executions: four cases on each of three legs. No case presents a frame
 * to read it: every pixel is read back from the readback's offscreen target.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromiumAvailable } from '../../../test-support/chromium-gate.mjs';
import { lossReportBudgetMs } from './test-support/loss-report-wait';
import { startFixtureServer, type FixtureServer } from './test-support/smoke/fixture-server';
import { renderLanes } from './test-support/smoke/lanes';
import { launchLane, openLeg, type LaneBrowser, type LegPage } from './test-support/smoke/page';

const PLAYWRIGHT_AVAILABLE = chromiumAvailable();
const LANES = renderLanes();

/** The undrawn entity, and the name of its mesh in the fixture (`ten-boxes.tsx` `Plot`). */
const ENTITY = 'plot-3';
const MESH = 'plot-mesh-3';

const NO_READBACK = { agreement: 'unknown', unknownReason: 'no-readback' };

let server: FixtureServer | undefined;

beforeAll(async () => {
  if (!PLAYWRIGHT_AVAILABLE) return;
  server = await startFixtureServer();
}, 120_000);

afterAll(async () => {
  await server?.close();
});

for (const lane of LANES.lanes) {
  describe.skipIf(!PLAYWRIGHT_AVAILABLE)(`lane ${lane.id} (${lane.name})`, () => {
    let browser: LaneBrowser | undefined;

    beforeAll(async () => {
      browser = await launchLane(LANES, lane);
    }, 120_000);

    afterAll(async () => {
      await browser?.close();
    });

    for (const leg of lane.legs) {
      describe(`leg ${leg.id}`, () => {
        // H-1, H-3 and H-4 share one page, in that order; H-2 loses the GPU
        // and opens its own.
        let page: LegPage | undefined;
        const open = (): LegPage => {
          if (!page) throw new Error(`the ${leg.id} page did not open`);
          return page;
        };

        beforeAll(async () => {
          if (!browser || !server) throw new Error('the lane did not start');
          page = await openLeg(browser, lane, leg, server.origin);
        }, 120_000);

        afterAll(async () => {
          await page?.suppressDraw(null).catch(() => {});
          await page?.close();
        });

        it(`H-1 ${leg.id}: a fresh mount reads gpu ok and drawn unknown`, async () => {
          const city = await open().city();
          expect([city.provenance.renderer, city.provenance.backend]).toEqual([
            leg.expect.renderer,
            leg.expect.backend,
          ]);
          expect(city.health).toEqual({ gpu: 'ok', drawn: NO_READBACK });
        });

        it(`H-2 ${leg.id}: after the GPU is lost, the next snapshot reads gpu lost with no readback`, async () => {
          // The loss-report wait spends what is left of this test's budget.
          const testStart = Date.now();
          if (!browser || !server) throw new Error('the lane did not start');
          const own = await openLeg(browser, lane, leg, server.origin);
          try {
            expect((await own.city()).health).toEqual({ gpu: 'ok', drawn: NO_READBACK });
            const lost = await own.loseGpu();
            expect(lost).toMatch(
              leg.expect.backend === 'webgpu' ? /destroyed/ : /isContextLost: true/
            );
            // The browser reports a loss after the call that caused it (the
            // WebGL event from a queued task; a WebGPU device's `lost` on the
            // content timeline): the bridge can know of it once reported. How
            // fast it reports depends on the host's load, so the wait is a
            // deadline (the time left in this test, less a margin for the
            // snapshot below), not an expectation of how fast.
            const budgetMs = lossReportBudgetMs(testStart, Date.now());
            expect(await own.gpuLossReported(budgetMs)).toBe(true);
            const city = await own.city();
            expect(city.health, `${lost} | ${own.errors.join(' | ')}`).toEqual({
              gpu: 'lost',
              gpuReason: leg.expect.backend === 'webgpu' ? 'device-lost' : 'context-lost',
              // This case asks for no readback, and none has completed.
              drawn: NO_READBACK,
            });
          } finally {
            await own.close();
          }
        });

        it(`H-3 ${leg.id}: a readback of ${ENTITY} reads agrees`, async ({ task }) => {
          const reading = await open().reading(ENTITY, task);
          expect([reading.verdict, reading.differs]).toEqual(['differs', true]);
          expect((await open().city()).health).toEqual({
            gpu: 'ok',
            drawn: {
              agreement: 'agrees',
              entityId: ENTITY,
              frame: reading.frame,
              visibility: 'visible',
              differs: true,
            },
          });
        });

        it(`H-4 ${leg.id}: ${ENTITY} drawing nothing while the snapshot calls it visible reads disagrees`, async ({
          task,
        }) => {
          // The control: the readback sees this mesh before the suppression.
          const control = await open().reading(ENTITY, task);
          expect([control.verdict, (await open().city()).health.drawn.agreement]).toEqual([
            'differs',
            'agrees',
          ]);
          await open().suppressDraw(MESH);
          try {
            expect((await open().entity(ENTITY)).visibility).toBe('visible');
            const reading = await open().reading(ENTITY, task);
            expect([reading.verdict, reading.differs, reading.stability.stable]).toEqual([
              'equal',
              false,
              true,
            ]);
            const city = await open().city();
            expect(city.entities.find((e) => e.id === ENTITY)?.visibility).toBe('visible');
            expect(city.health).toEqual({
              gpu: 'ok',
              drawn: {
                agreement: 'disagrees',
                entityId: ENTITY,
                frame: reading.frame,
                visibility: 'visible',
                differs: false,
              },
            });
          } finally {
            await open().suppressDraw(null);
          }
        });
      });
    }
  });
}
