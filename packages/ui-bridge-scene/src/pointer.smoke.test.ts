/**
 * Entity pointer verbs (plan 2026-12-06-game-bridge-followups-scene-adapter
 * Phase 1, F1) in a real Chromium, on every leg of every render lane in
 * `test-support/render-lane.json`: a pointer verb on a scene entity lands on a
 * point the visibility rule and the DOM probe both passed, and the game's own
 * React Three Fiber handlers receive it there. Every reading of what fired is
 * the fixture's recorder (`ten-boxes.tsx` `onPointerEvent`): R3F's own raycast
 * from the event, not the bridge's.
 *
 * - P-1: an executor `click` on `plot-3` fires `onClick(plot-3)` once, at a
 *   world point inside its bounds, with no earlier `onClick` on another object.
 * - P-2: the same through the relay.
 * - P-3, trusted parity: `page.mouse.click` at the response's `pointerTarget`
 *   client point fires `onClick` on the same mesh.
 * - P-4: with its centre behind the wall (`WALL_OVER_PLOT_5_CENTRE`), `plot-5`
 *   gets the `onClick`, and the wall never does. It has a page of its own.
 * - P-5: fully occluded `plot-7` is refused `entity_occluded`, naming
 *   `occluder-wall`, and no `onClick` fires.
 * - P-6: with a DOM panel over the centre half of `plot-3`, the click lands on
 *   an uncovered point, as `onClick(plot-3)`.
 * - P-7: with a panel over all of `plot-3`, the click is refused
 *   `entity_occluded`, naming `info-panel`, and nothing fires.
 * - P-8: `hover` fires `onPointerOver`, then `onPointerMove`, on `plot-3`.
 * - P-9: `doubleClick` fires `onDoubleClick` on `plot-3`.
 * - P-10: `rightClick` fires `onContextMenu` on `plot-3`.
 * - P-11: with the interceptor (a box declared `gpuDriven`, whose R3F
 *   `onClick` stops the event) over the half of `plot-3` that holds its
 *   centre, the click lands on a point clear of it, as `onClick(plot-3)`, and
 *   the interceptor's `onClick` never fires (plan
 *   2026-12-11-ui-bridge-scene-pointer-verb-skips-points-r3f-delivers-elsewhere-first).
 * - P-12: with the interceptor over all of `plot-3`, the click is refused
 *   `entity_intercepted`, `by: 'interceptor'`, and nothing fires.
 *
 * 36 executions: twelve cases on each of three legs. No case reads a pixel.
 * P-4, P-11 and P-12 each open a page of their own.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromiumAvailable } from '../../../test-support/chromium-gate.mjs';
import { WALL_OVER_PLOT_5_CENTRE } from './fixtures/poses';
import { startFixtureServer, type FixtureServer } from './test-support/smoke/fixture-server';
import { renderLanes } from './test-support/smoke/lanes';
import { launchLane, openLeg, type LaneBrowser, type LegPage } from './test-support/smoke/page';
import {
  INTERCEPTOR,
  type ElementActionAnswer,
  type MountOptions,
  type RecordedEvent,
} from './test-support/smoke/smoke-api';

const PLAYWRIGHT_AVAILABLE = chromiumAvailable();
const LANES = renderLanes();

/** `plot-3`'s world bounds: a unit box at (6, 0.5, 0) (`ten-boxes.tsx` `Plot`), with a hair of slack. */
const PLOT_3_BOUNDS = { min: [5.5, 0, -0.5], max: [6.5, 1, 0.5] } as const;
const SLACK = 1e-3;

function insidePlot3(point: [number, number, number]): boolean {
  return point.every(
    (v, i) => v >= PLOT_3_BOUNDS.min[i] - SLACK && v <= PLOT_3_BOUNDS.max[i] + SLACK
  );
}

const ofType = (events: RecordedEvent[], type: string) => events.filter((e) => e.type === type);

/** The client point an ok answer's `pointerTarget` carries (`detail.client`). */
function clientPoint(answer: ElementActionAnswer): { x: number; y: number } {
  const client = answer.pointerTarget?.detail?.client as { x: number; y: number } | undefined;
  if (!client)
    throw new Error(`the answer carries no pointerTarget client point: ${JSON.stringify(answer)}`);
  return client;
}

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
        // Every case but P-4, P-11 and P-12 shares one page; each clears the recorder first.
        let page: LegPage | undefined;
        const open = async (): Promise<LegPage> => {
          if (!page) throw new Error(`the ${leg.id} page did not open`);
          await page.closePanel();
          await page.clearEvents();
          return page;
        };

        beforeAll(async () => {
          if (!browser || !server) throw new Error('the lane did not start');
          page = await openLeg(browser, lane, leg, server.origin);
        }, 120_000);

        afterAll(async () => {
          await page?.close();
        });

        /** Asserts the P-1 / P-2 shape: one onClick on plot-3, inside its bounds, none earlier elsewhere. */
        const expectOneClickOnPlot3 = (events: RecordedEvent[], why: string) => {
          const clicks = ofType(events, 'onClick');
          expect(clicks.length, why).toBeGreaterThan(0);
          expect(clicks[0].object, why).toBe('plot-3');
          expect(
            clicks.filter((c) => c.object === 'plot-3'),
            why
          ).toHaveLength(1);
          expect(insidePlot3(clicks[0].point), `${why} at ${clicks[0].point.join(', ')}`).toBe(
            true
          );
        };

        it(`P-1 ${leg.id}: an executor click on plot-3 fires onClick(plot-3) once, inside its bounds`, async () => {
          const p = await open();
          const answer = await p.act('scene:city:plot-3', { action: 'click' });
          expect(answer, p.errors.join(' | ')).toMatchObject({ success: true });
          expect(answer.pointerTarget?.detail).toMatchObject({ verb: 'click', sample: 'centre' });
          expectOneClickOnPlot3(await p.events(), JSON.stringify(answer));
        });

        it(`P-2 ${leg.id}: a relay click on plot-3 fires onClick(plot-3) once, inside its bounds`, async () => {
          const p = await open();
          const answer = await p.relay('scene:city:plot-3', { action: 'click' });
          expect(answer, p.errors.join(' | ')).toMatchObject({ success: true });
          expect(answer.pointerTarget?.detail).toMatchObject({ verb: 'click' });
          expectOneClickOnPlot3(await p.events(), JSON.stringify(answer));
        });

        it(`P-3 ${leg.id}: a trusted click at the answer's pointerTarget fires onClick on the same mesh`, async () => {
          const p = await open();
          const answer = await p.act('scene:city:plot-3', { action: 'click' });
          expect(answer).toMatchObject({ success: true });
          const at = clientPoint(answer);
          await p.clearEvents();
          await p.page.mouse.click(at.x, at.y);
          const clicks = ofType(await p.events(), 'onClick');
          expect(clicks.map((c) => c.object)[0]).toBe('plot-3');
        });

        it(`P-4 ${leg.id}: with its centre behind the wall, plot-5 gets the onClick and the wall never does`, async () => {
          if (!browser || !server) throw new Error('the lane did not start');
          const own = await openLeg(browser, lane, leg, server.origin, {
            wallPosition: WALL_OVER_PLOT_5_CENTRE,
          });
          try {
            await own.clearEvents();
            const answer = await own.act('scene:city:plot-5', { action: 'click' });
            expect(answer, own.errors.join(' | ')).toMatchObject({ success: true });
            // The centre is behind the wall: the point is a grid point beside it.
            expect(answer.pointerTarget?.detail).toMatchObject({ sample: 'grid' });
            const events = await own.events();
            const clicks = ofType(events, 'onClick');
            expect(clicks[0]?.object, JSON.stringify(events)).toBe('plot-5');
            expect(events.filter((e) => e.object === 'occluder-wall')).toEqual([]);
          } finally {
            await own.close();
          }
        });

        it(`P-5 ${leg.id}: fully occluded plot-7 is refused entity_occluded, naming occluder-wall, and nothing fires`, async () => {
          const p = await open();
          const answer = await p.act('scene:city:plot-7', { action: 'click' });
          expect([answer.success, answer.code, answer.failureDetails?.context?.by]).toEqual([
            false,
            'entity_occluded',
            'occluder-wall',
          ]);
          expect(ofType(await p.events(), 'onClick')).toEqual([]);
        });

        it(`P-6 ${leg.id}: with a panel over the centre half of plot-3, the click lands on an uncovered point`, async () => {
          const p = await open();
          const b = (await p.entity('plot-3')).projectedBounds;
          if (!b) throw new Error('plot-3 has no projected bounds');
          // The right half and a bit, the centre included.
          const left = b.x + b.width / 2 - 3;
          await p.openPanel({
            x: left,
            y: b.y - 4,
            width: b.x + b.width + 4 - left,
            height: b.height + 8,
          });
          try {
            const answer = await p.act('scene:city:plot-3', { action: 'click' });
            expect(answer, p.errors.join(' | ')).toMatchObject({ success: true });
            expect(answer.pointerTarget?.detail).toMatchObject({ sample: 'grid', dom: 'clear' });
            expect(clientPoint(answer).x).toBeLessThan(left);
            expectOneClickOnPlot3(await p.events(), JSON.stringify(answer));
          } finally {
            await p.closePanel();
          }
        });

        it(`P-7 ${leg.id}: with a panel over all of plot-3, the click is refused entity_occluded, naming info-panel`, async () => {
          const p = await open();
          const b = (await p.entity('plot-3')).projectedBounds;
          if (!b) throw new Error('plot-3 has no projected bounds');
          await p.openPanel({ x: b.x - 4, y: b.y - 4, width: b.width + 8, height: b.height + 8 });
          try {
            const answer = await p.act('scene:city:plot-3', { action: 'click' });
            expect([answer.success, answer.code, answer.failureDetails?.context?.by]).toEqual([
              false,
              'entity_occluded',
              'info-panel',
            ]);
            expect(await p.events()).toEqual([]);
          } finally {
            await p.closePanel();
          }
        });

        it(`P-8 ${leg.id}: hover fires onPointerOver, then onPointerMove, on plot-3`, async () => {
          const p = await open();
          const answer = await p.act('scene:city:plot-3', { action: 'hover' });
          expect(answer, p.errors.join(' | ')).toMatchObject({ success: true });
          const onPlot3 = (await p.events())
            .filter((e) => e.object === 'plot-3')
            .map((e) => e.type)
            .filter((t) => t === 'onPointerOver' || t === 'onPointerMove');
          expect(onPlot3.slice(0, 2)).toEqual(['onPointerOver', 'onPointerMove']);
        });

        it(`P-9 ${leg.id}: doubleClick fires onDoubleClick on plot-3`, async () => {
          const p = await open();
          const answer = await p.act('scene:city:plot-3', { action: 'doubleClick' });
          expect(answer, p.errors.join(' | ')).toMatchObject({ success: true });
          const doubles = ofType(await p.events(), 'onDoubleClick');
          expect(doubles.map((e) => e.object)[0]).toBe('plot-3');
        });

        it(`P-10 ${leg.id}: rightClick fires onContextMenu on plot-3`, async () => {
          const p = await open();
          const answer = await p.act('scene:city:plot-3', { action: 'rightClick' });
          expect(answer, p.errors.join(' | ')).toMatchObject({ success: true });
          const menus = ofType(await p.events(), 'onContextMenu');
          expect(menus.map((e) => e.object)[0]).toBe('plot-3');
        });

        /** Runs `body` on a page of its own, mounted with `options`, its recorder cleared. */
        const onOwnPage = async (options: MountOptions, body: (own: LegPage) => Promise<void>) => {
          if (!browser || !server) throw new Error('the lane did not start');
          const own = await openLeg(browser, lane, leg, server.origin, options);
          try {
            await own.clearEvents();
            await body(own);
          } finally {
            await own.close();
          }
        };

        it(`P-11 ${leg.id}: with the interceptor over the centre half of plot-3, the click lands clear of it as onClick(plot-3), and the interceptor never sees it`, async () => {
          await onOwnPage({ interceptor: 'centre-half' }, async (own) => {
            const answer = await own.act('scene:city:plot-3', { action: 'click' });
            expect(answer, own.errors.join(' | ')).toMatchObject({ success: true });
            const events = await own.events();
            expect(
              events.filter((e) => e.object === INTERCEPTOR.id),
              JSON.stringify(answer)
            ).toEqual([]);
            expectOneClickOnPlot3(events, JSON.stringify(answer));
            // R3F would hand a click at the centre to the interceptor first.
            expect(answer.pointerTarget?.detail).toMatchObject({ sample: 'grid' });
          });
        });

        it(`P-12 ${leg.id}: with the interceptor over all of plot-3, the click is refused entity_intercepted by the interceptor, and nothing fires`, async () => {
          await onOwnPage({ interceptor: 'whole' }, async (own) => {
            const answer = await own.act('scene:city:plot-3', { action: 'click' });
            expect([answer.success, answer.code, answer.failureDetails?.context?.by]).toEqual([
              false,
              'entity_intercepted',
              INTERCEPTOR.id,
            ]);
            expect(await own.events()).toEqual([]);
          });
        });
      });
    }
  });
}
