/**
 * Readback at L0 (1), through the bridge's in-process handlers. The test
 * renderer's mock WebGL context names no renderer, so the readback refuses
 * `readback_requires_renderer` and the capability says so. Taught to name a
 * renderer, that same context still cannot draw the readback: the readback
 * must refuse `readback_unavailable` and answer no hash, and a lost context
 * is refused the same way, each naming its `reason`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { useThree } from '@react-three/fiber';
import { POSE_A, TenBoxes } from '../fixtures/ten-boxes';
import { invoke, mount, type Mounted } from '../test-support/mount';

let mounted: Mounted | null = null;

afterEach(async () => {
  await mounted?.renderer.unmount();
  mounted = null;
});

const UNMASKED_RENDERER_WEBGL = 0x9246;

interface MockContext {
  getExtension(name: string): unknown;
  getParameter(id: number): unknown;
  isContextLost(): boolean;
}

/**
 * Mount the fixture and teach the test renderer's mock context to name
 * `Fake GPU` (before anything reads the identity). `lose()` loses it.
 *
 * The mock still cannot draw a multisampled target: it answers `undefined`
 * for an extension it does not know, which three.js reads as present, and
 * makes no framebuffer. So an identified mock renderer that is not lost
 * refuses `render-failed` (the reads that come back empty are pinned against
 * a fake renderer in `readback-gpu.test.ts`).
 */
async function mountIdentified(): Promise<{ lose(): void }> {
  let context: MockContext | null = null;
  function Grab() {
    context = useThree((s) => s.gl.getContext()) as unknown as MockContext;
    return null;
  }
  mounted = await mount((registry) => (
    <TenBoxes registry={registry} pose={POSE_A}>
      <Grab />
    </TenBoxes>
  ));
  const ctx = context as MockContext | null;
  if (!ctx) throw new Error('the mock context was not reached');
  const getExtension = ctx.getExtension.bind(ctx);
  const getParameter = ctx.getParameter.bind(ctx);
  let lost = false;
  ctx.getExtension = (name) => {
    if (lost) return null;
    if (name === 'WEBGL_debug_renderer_info') return { UNMASKED_RENDERER_WEBGL };
    return getExtension(name);
  };
  ctx.getParameter = (id) =>
    lost ? null : id === UNMASKED_RENDERER_WEBGL ? 'Fake GPU' : getParameter(id);
  ctx.isContextLost = () => lost;
  return {
    lose: () => {
      lost = true;
    },
  };
}

describe('readback at L0', () => {
  it('refuses with readback_requires_renderer, and capabilities.readback reads false', async () => {
    mounted = await mount((registry) => <TenBoxes registry={registry} pose={POSE_A} />);
    const answer = await invoke(mounted, 'scene:city', 'readback', { entityId: 'plot-3' });
    expect([answer.success, answer.code]).toEqual([false, 'readback_requires_renderer']);
    expect(mounted.scene().capabilities.readback).toBe(false);
  });

  it('reads capabilities.readback true for an identified WebGL renderer', async () => {
    await mountIdentified();
    const entry = (mounted as Mounted).scene();
    expect([entry.provenance.renderer, entry.provenance.backend]).toEqual(['Fake GPU', 'webgl2']);
    expect(entry.capabilities.readback).toBe(true);
  });

  it('refuses readback_unavailable when the renderer cannot draw the readback, and answers no hash', async () => {
    await mountIdentified();
    const answer = await invoke(mounted as Mounted, 'scene:city', 'readback', {
      entityId: 'plot-3',
    });
    expect([answer.success, answer.code, answer.failureDetails?.context]).toEqual([
      false,
      'readback_unavailable',
      {
        action: 'readback',
        code: 'readback_unavailable',
        entityId: 'plot-3',
        renderer: 'Fake GPU',
        reason: 'render-failed',
      },
    ]);
    expect(answer.result).toBeUndefined();
    expect(JSON.stringify(answer)).not.toMatch(/[0-9a-f]{64}/);
  });

  it('refuses readback_unavailable for a lost context, and provenance still names the renderer', async () => {
    const gpu = await mountIdentified();
    const m = mounted as Mounted;
    expect(m.scene().provenance.renderer).toBe('Fake GPU');
    gpu.lose();
    const answer = await invoke(m, 'scene:city', 'readback', { entityId: 'plot-3' });
    expect([answer.success, answer.code, answer.failureDetails?.context]).toEqual([
      false,
      'readback_unavailable',
      {
        action: 'readback',
        code: 'readback_unavailable',
        entityId: 'plot-3',
        renderer: 'Fake GPU',
        reason: 'context-lost',
      },
    ]);
    expect(answer.error).toBe('the WebGL context is lost: its pixels cannot be read');
    const entry = m.scene();
    expect([entry.provenance.renderer, entry.capabilities.readback]).toEqual(['Fake GPU', true]);
  });

  it('refuses an entity the snapshot calls offscreen before it asks anything of the renderer', async () => {
    const gpu = await mountIdentified();
    gpu.lose();
    const answer = await invoke(mounted as Mounted, 'scene:city', 'readback', {
      entityId: 'plot-8',
    });
    expect([answer.success, answer.code]).toEqual([false, 'entity_offscreen']);
  });
});
