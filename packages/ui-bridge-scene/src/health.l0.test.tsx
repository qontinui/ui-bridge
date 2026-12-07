/**
 * Scene health at L0 (plan 2026-12-06-game-bridge-followups-scene-adapter
 * Phase 9, D14), read the way a journey reads it: the snapshot route's
 * `scenes[].health` (`getControlSnapshot`). The fixture is rendered through
 * `<SceneBridge>` in the test renderer; the canvas's own `webglcontextlost`
 * event, dispatched with no readback asked for, must reach the snapshot.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { useThree } from '@react-three/fiber';
import { create } from '@react-three/test-renderer';
import { UIBridgeRegistry, createActionExecutor } from '@qontinui/ui-bridge';
import { createHandlers } from '@qontinui/ui-bridge/server/handlers';
import { CANVAS, POSE_A, TenBoxes } from './fixtures/ten-boxes';
import type { SceneEntry } from './types';

let rendered: Awaited<ReturnType<typeof create>> | null = null;

afterEach(async () => {
  await rendered?.unmount();
  rendered = null;
});

describe('scene health (L0)', () => {
  it('a lost WebGL context reads gpu lost in the snapshot route, with no readback, and a restore reads ok', async () => {
    let canvas: HTMLCanvasElement | null = null;
    function Grab() {
      canvas = useThree((s) => s.gl.domElement);
      return null;
    }
    const registry = new UIBridgeRegistry();
    rendered = await create(
      <TenBoxes registry={registry} pose={POSE_A}>
        <Grab />
      </TenBoxes>,
      { width: CANVAS.width, height: CANVAS.height }
    );
    const handlers = createHandlers(registry, createActionExecutor(registry));
    const health = async () => {
      const response = (await handlers.getControlSnapshot({ skipSettle: true })) as unknown as {
        data?: { scenes?: SceneEntry[] };
      };
      return response.data?.scenes?.find((s) => s.sceneId === 'city')?.health;
    };
    const target = canvas as HTMLCanvasElement | null;
    if (!target) throw new Error('the canvas was not reached');
    const noReadback = { agreement: 'unknown', unknownReason: 'no-readback' };
    expect(await health()).toEqual({ gpu: 'ok', drawn: noReadback });
    target.dispatchEvent(new Event('webglcontextlost'));
    expect(await health()).toEqual({ gpu: 'lost', gpuReason: 'context-lost', drawn: noReadback });
    target.dispatchEvent(new Event('webglcontextrestored'));
    expect(await health()).toEqual({ gpu: 'ok', drawn: noReadback });
  });
});
