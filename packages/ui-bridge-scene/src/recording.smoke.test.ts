/**
 * The recording smoke (plan 2026-12-06-game-bridge-followups-scene-adapter,
 * Phase 11), on every leg of every render lane: a TRUSTED click — Playwright's
 * `page.mouse.click`, which the browser delivers as a human's input — on the
 * canvas, under a recording session (core's `RecordingSessionManager`, reached
 * through the WebSocket handler's `recording:start` / `recording:stop`).
 *
 * - R-1: a click at `plot-3`'s projected centre records `scene:city:plot-3`,
 *   with no fingerprint and the click's canvas-relative point.
 * - R-2 (control): the same click on a sky point records no entity.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromiumAvailable } from '../../../test-support/chromium-gate.mjs';
import { STAGE, startFixtureServer, type FixtureServer } from './test-support/smoke/fixture-server';
import { renderLanes } from './test-support/smoke/lanes';
import { launchLane, openLeg, type LaneBrowser } from './test-support/smoke/page';

const PLAYWRIGHT_AVAILABLE = chromiumAvailable();
const LANES = renderLanes();

/** A sky point in pose A: above every entity, inside the canvas. */
const SKY = { x: STAGE.left + STAGE.width / 2, y: STAGE.top + 5 };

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
      it(`R-1 ${leg.id}: a trusted click at plot-3's centre records scene:city:plot-3`, async () => {
        if (!browser || !server) throw new Error('the lane did not start');
        const page = await openLeg(browser, lane, leg, server.origin);
        try {
          const bounds = (await page.entity('plot-3')).projectedBounds;
          if (!bounds) throw new Error('plot-3 has no projected bounds in pose A');
          const at = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };

          await page.startRecording();
          await page.page.mouse.click(at.x, at.y);
          const recorded = await page.stopRecording();

          expect(
            recorded.map((r) => [r.actionType, r.targetElementId, r.targetFingerprint]),
            page.errors.join(' | ')
          ).toEqual([['click', 'scene:city:plot-3', null]]);
          // The canvas-relative point: the client point less the canvas's
          // offset, within the 1 px a MouseEvent's whole-pixel clientX/Y drops.
          const point = recorded[0].point;
          if (!point) throw new Error('the recorded click carries no point');
          expect(Math.abs(point.x - (at.x - STAGE.left))).toBeLessThanOrEqual(1);
          expect(Math.abs(point.y - (at.y - STAGE.top))).toBeLessThanOrEqual(1);
          expect(page.errors.filter((e) => e.startsWith('pageerror'))).toEqual([]);
        } finally {
          await page.close();
        }
      });

      it(`R-2 ${leg.id}: the same click on a sky point records no entity`, async () => {
        if (!browser || !server) throw new Error('the lane did not start');
        const page = await openLeg(browser, lane, leg, server.origin);
        try {
          const picked = await page.invoke('scene:city', 'pick', SKY);
          expect([picked.success, picked.result]).toEqual([true, { entityId: null }]);

          await page.startRecording();
          await page.page.mouse.click(SKY.x, SKY.y);
          const recorded = await page.stopRecording();

          expect(
            recorded.filter((r) => r.targetElementId?.startsWith('scene:') || r.point),
            page.errors.join(' | ')
          ).toEqual([]);
          expect(page.errors.filter((e) => e.startsWith('pageerror'))).toEqual([]);
        } finally {
          await page.close();
        }
      });
    }
  });
}
