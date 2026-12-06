/**
 * S-1: the L0 journey (`journey.l0.test.tsx`) in a real Chromium, on every
 * leg of every render lane in `test-support/render-lane.json`. Driven ONLY
 * through the bridge's in-page handlers (the snapshot route, the element state
 * read and the component action route); no screenshot, no locator, and no
 * three.js object is read in an assertion.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromiumAvailable } from '../../../test-support/chromium-gate.mjs';
import { POSE_B } from './fixtures/poses';
import { startFixtureServer, type FixtureServer } from './test-support/smoke/fixture-server';
import { renderLanes } from './test-support/smoke/lanes';
import { launchLane, openLeg, type LaneBrowser, type LegPage } from './test-support/smoke/page';

const PLAYWRIGHT_AVAILABLE = chromiumAvailable();
const LANES = renderLanes();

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
      it(`S-1 ${leg.id}: finds plot-7 behind the wall, moves the camera, sees it, and picks it`, async () => {
        if (!browser || !server) throw new Error('the lane did not start');
        const page: LegPage = await openLeg(browser, lane, leg, server.origin);
        try {
          // 1. Read the snapshot; find plot-7 and its element id.
          const before = await page.entity('plot-7');
          expect([before.elementId, before.visibility]).toEqual(['scene:city:plot-7', 'occluded']);

          // 2. Read that element's state: occluded, by occluder-wall.
          const state = await page.elementState(before.elementId);
          expect([
            state.success,
            state.data?.visible,
            state.data?.visibilityReason,
            state.data?.occludedBy,
          ]).toEqual([true, false, 'occluded', 'occluder-wall']);

          // 3. Invoke camera.set with pose B.
          const moved = await page.invoke('scene:city', 'camera.set', {
            position: [...POSE_B.position],
            target: [...POSE_B.target],
            fov: POSE_B.fov,
          });
          expect(moved.success).toBe(true);

          // 4. Read the snapshot again: plot-7 is visible.
          const after = await page.entity('plot-7');
          expect([after.visibility, after.occludedBy]).toEqual(['visible', undefined]);
          if (!after.projectedBounds) throw new Error('plot-7 has no projected bounds in pose B');

          // 5. Pick at the centre of its new projected bounds: plot-7.
          const picked = await page.invoke('scene:city', 'pick', {
            x: after.projectedBounds.x + after.projectedBounds.width / 2,
            y: after.projectedBounds.y + after.projectedBounds.height / 2,
          });
          expect([picked.success, (picked.result as { entityId?: string })?.entityId]).toEqual([
            true,
            'plot-7',
          ]);
          expect(page.errors.filter((e) => e.startsWith('pageerror'))).toEqual([]);
        } finally {
          await page.close();
        }
      });
    }
  });
}
