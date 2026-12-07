/**
 * Freezing (plan 2026-12-06-game-bridge-followups-scene-adapter Phase 2, D6)
 * in a real Chromium, on every leg of every render lane in
 * `test-support/render-lane.json`: what `time.freeze` holds still, measured
 * by readback, and what it does not.
 *
 * Each leg's page mounts the fixture with R3F's frameloop `always`, so the
 * scene renders every animation frame unless frozen, and with the freeze
 * probes (`app.tsx` `TimeProbes`):
 * - `uniform-probe`, coloured from an app-owned uniform set in `useFrame`
 *   from the loop clock's elapsed time: the pattern the archipolis CP2
 *   shader rule prescribes;
 * - `tsl-time-probe`, on the two `WebGPURenderer` legs, coloured from TSL
 *   `time`.
 *
 * - T-1: frozen, two readbacks of the uniform probe at least 300 ms apart
 *   hash the same, and both snapshots read `frozen: true` and one `sceneTime`.
 * - T-2, the control: unfrozen, the same two readbacks differ, so T-1's
 *   equality is earned rather than vacuous.
 * - T-3: frozen, `time.step({ n: 1 })` changes the hash and advances
 *   `sceneTime` by exactly one frame.
 * - T-4 (`webgpu`, `webgpu-gl`): frozen, the TSL `time` probe's two readbacks
 *   at least 300 ms apart DIFFER while `frozen` reads true: the leak the
 *   README's F2 derivation predicts, measured. It first checks that the
 *   page's requestAnimationFrame ticked between the readbacks (the plan's
 *   precondition: three's animation loop advances `time` each frame; each
 *   render, the readback's own included, advances it too).
 *
 * 11 executions: T-1 to T-3 on three legs, T-4 on two.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { chromiumAvailable } from '../../../test-support/chromium-gate.mjs';
import { startFixtureServer, type FixtureServer } from './test-support/smoke/fixture-server';
import { renderLanes } from './test-support/smoke/lanes';
import { launchLane, openLeg, type LaneBrowser, type LegPage } from './test-support/smoke/page';
import { TIME_PROBES } from './test-support/smoke/smoke-api';
import type { SceneProvenance, SceneReadback } from './types';

const PLAYWRIGHT_AVAILABLE = chromiumAvailable();
const LANES = renderLanes();

/** The least time between the two readbacks a case compares, in ms. */
const GAP_MS = 300;

/** One frame at 60 fps, the step `time.step` takes (`scene-runtime.ts` FRAME_SECONDS). */
const FRAME_SECONDS = 1 / 60;

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

let server: FixtureServer | undefined;

beforeAll(async () => {
  if (!PLAYWRIGHT_AVAILABLE) return;
  server = await startFixtureServer();
}, 120_000);

afterAll(async () => {
  await server?.close();
});

/** A readback of `entityId` and the snapshot's provenance taken right after it. */
async function capture(
  page: LegPage,
  entityId: string,
  task: Parameters<LegPage['reading']>[1]
): Promise<{ reading: SceneReadback; provenance: SceneProvenance }> {
  const reading = await page.reading(entityId, task);
  const { provenance } = await page.city();
  return { reading, provenance };
}

async function timeAction(
  page: LegPage,
  actionId: string,
  params: Record<string, unknown> = {}
): Promise<unknown> {
  const answer = await page.invoke('scene:city', actionId, params);
  expect(answer, `${actionId}: ${page.errors.join(' | ')}`).toMatchObject({ success: true });
  return answer.result;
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

    for (const leg of lane.legs) {
      describe(`leg ${leg.id}`, () => {
        let page: LegPage | undefined;
        const open = (): LegPage => {
          if (!page) throw new Error(`the ${leg.id} page did not open`);
          return page;
        };

        beforeAll(async () => {
          if (!browser || !server) throw new Error('the lane did not start');
          page = await openLeg(browser, lane, leg, server.origin, {
            frameloop: 'always',
            timeProbes: true,
          });
        }, 120_000);

        afterAll(async () => {
          await page?.close();
        });

        // Each case leaves the scene running, as it found it.
        afterEach(async () => {
          if (page) await timeAction(page, 'time.resume');
        });

        it(`T-1 ${leg.id}: frozen, the uniform-driven probe reads back the same ${GAP_MS} ms apart`, async ({
          task,
        }) => {
          expect(await timeAction(open(), 'time.freeze')).toMatchObject({ frozen: true });
          const first = await capture(open(), TIME_PROBES.uniform, task);
          await pause(GAP_MS);
          const second = await capture(open(), TIME_PROBES.uniform, task);
          // The probe drew: its region differs from its ablation, steadily.
          expect([first.reading.verdict, first.reading.stability.stable]).toEqual([
            'differs',
            true,
          ]);
          expect(second.reading.sha256).toBe(first.reading.sha256);
          expect([first.provenance.frozen, second.provenance.frozen]).toEqual([true, true]);
          expect(second.provenance.sceneTime).toBe(first.provenance.sceneTime);
          expect(second.provenance.frame).toBe(first.provenance.frame);
        });

        it(`T-2 ${leg.id}: unfrozen (the control), the same two readbacks differ`, async ({
          task,
        }) => {
          const first = await capture(open(), TIME_PROBES.uniform, task);
          await pause(GAP_MS);
          const second = await capture(open(), TIME_PROBES.uniform, task);
          expect([first.provenance.frozen, second.provenance.frozen]).toEqual([false, false]);
          expect(second.provenance.sceneTime).toBeGreaterThan(first.provenance.sceneTime);
          expect(second.reading.sha256).not.toBe(first.reading.sha256);
        });

        it(`T-3 ${leg.id}: frozen, time.step({ n: 1 }) changes the probe and advances sceneTime by one frame`, async ({
          task,
        }) => {
          await timeAction(open(), 'time.freeze');
          const before = await capture(open(), TIME_PROBES.uniform, task);
          expect(await timeAction(open(), 'time.step', { n: 1 })).toMatchObject({
            frozen: true,
            frame: before.provenance.frame + 1,
          });
          const after = await capture(open(), TIME_PROBES.uniform, task);
          expect(after.reading.sha256).not.toBe(before.reading.sha256);
          expect(after.provenance.frozen).toBe(true);
          expect(after.provenance.sceneTime).toBe(before.provenance.sceneTime + FRAME_SECONDS);
          expect(after.provenance.frame).toBe(before.provenance.frame + 1);
        });

        if (leg.id === 'webgpu' || leg.id === 'webgpu-gl') {
          it(`T-4 ${leg.id}: frozen, the TSL time probe still moves (the F2 leak, measured)`, async ({
            task,
          }) => {
            await timeAction(open(), 'time.freeze');
            const first = await capture(open(), TIME_PROBES.tslTime, task);
            const ticksAfterFirst = await open().rafTicks();
            await pause(GAP_MS);
            const ticksBeforeSecond = await open().rafTicks();
            const second = await capture(open(), TIME_PROBES.tslTime, task);
            expect(
              ticksBeforeSecond,
              `precondition, not a refutation: the page's requestAnimationFrame did not tick between the two readbacks (${ticksAfterFirst} -> ${ticksBeforeSecond}), so this run cannot measure the leak`
            ).toBeGreaterThan(ticksAfterFirst);
            expect([first.provenance.frozen, second.provenance.frozen]).toEqual([true, true]);
            expect(second.provenance.sceneTime).toBe(first.provenance.sceneTime);
            expect(
              second.reading.sha256,
              'the TSL time probe read back the same while frozen: the README\'s F2 derivation (TSL time leaks through a freeze) is refuted, and its "Freezing" section must change with it'
            ).not.toBe(first.reading.sha256);
          });
        }
      });
    }
  });
}
