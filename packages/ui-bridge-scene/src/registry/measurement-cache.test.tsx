/**
 * One measurement per entity per snapshot: within one snapshot the element
 * rows and the `scenes` entry share a reading, and every later read (another
 * snapshot, a read after a camera move or a frame) measures again. A readback
 * measures the one entity it reads back, never the whole scene.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POSE_A, POSE_B, TenBoxes } from '../fixtures/ten-boxes';
import { invoke, mount, type Mounted } from '../test-support/mount';

vi.mock('../geometry/visibility', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../geometry/visibility')>();
  return { ...actual, measureEntity: vi.fn(actual.measureEntity) };
});

const { measureEntity } = await import('../geometry/visibility');
const measured = vi.mocked(measureEntity);

let mounted: Mounted | null = null;

beforeEach(async () => {
  mounted = await mount((registry) => <TenBoxes registry={registry} pose={POSE_A} />);
  measured.mockClear();
});

afterEach(async () => {
  await mounted?.renderer.unmount();
  mounted = null;
});

describe('measurement cache', () => {
  it('measures each of the 11 entities exactly once per snapshot, and afresh for the next', () => {
    const m = mounted as Mounted;
    const snapshot = m.registry.createSnapshot() as unknown as { scenes: unknown[] };
    expect(snapshot.scenes.length).toBe(1);
    expect(measured.mock.calls.length).toBe(11);
    m.registry.createSnapshot();
    expect(measured.mock.calls.length).toBe(22);
  });

  it('shares one reading between the element rows read in one tick, and measures again after it', async () => {
    const m = mounted as Mounted;
    const ids = ['scene:city:plot-0', 'scene:city:plot-1', 'scene:city:plot-2'];
    // Each row read measures that entity alone; a second read in the same
    // tick reuses it.
    for (const id of ids) m.registry.getElement(id)?.getState();
    m.registry.getElement(ids[0])?.getState();
    expect(measured.mock.calls.length).toBe(3);
    await Promise.resolve();
    m.registry.getElement(ids[0])?.getState();
    expect(measured.mock.calls.length).toBe(4);
  });

  it('measures again after camera.set, and the new reading is the new pose', async () => {
    const m = mounted as Mounted;
    expect(m.scene().entities.find((e) => e.id === 'plot-7')?.visibility).toBe('occluded');
    expect(measured.mock.calls.length).toBe(11);
    await invoke(m, 'scene:city', 'camera.set', {
      position: [...POSE_B.position],
      target: [...POSE_B.target],
      fov: POSE_B.fov,
    });
    expect(m.scene().entities.find((e) => e.id === 'plot-7')?.visibility).toBe('visible');
    expect(measured.mock.calls.length).toBe(22);
  });

  it('measures again after a frame', async () => {
    const m = mounted as Mounted;
    m.scene();
    expect(measured.mock.calls.length).toBe(11);
    await m.renderer.advanceFrames(1, 1 / 60);
    m.scene();
    expect(measured.mock.calls.length).toBe(22);
  });

  it('measures only the entity a readback asks about', async () => {
    const m = mounted as Mounted;
    const answer = await invoke(m, 'scene:city', 'readback', { entityId: 'plot-3' });
    // At L0 the readback refuses after measuring: the test renderer names no GPU.
    expect([answer.success, answer.code]).toEqual([false, 'readback_requires_renderer']);
    expect(measured.mock.calls.map(([, root]) => root.name)).toEqual(['plot-mesh-3']);
  });

  it('measures 121 entities 221 times for one async snapshot of three 50-row batches', async () => {
    await mounted?.renderer.unmount();
    mounted = await mount((registry) => <TenBoxes registry={registry} pose={POSE_A} plots={120} />);
    measured.mockClear();
    const m = mounted;
    const snapshot = (await m.registry.createSnapshotAsync()) as unknown as {
      elements: unknown[];
      scenes: Array<{ entities: unknown[] }>;
    };
    expect([snapshot.elements.length, snapshot.scenes[0].entities.length]).toEqual([121, 121]);
    // 121 rows serialize in batches of 50, 50 and 21, with a task yield
    // between batches. Each row is measured once, in its own batch: 121.
    // The `scenes` enricher runs in the last batch's task, so it reuses those
    // 21 readings and measures only the 100 entities read in earlier tasks:
    // 121 + 100 = 221. (Measuring the whole scene on every batch's first
    // miss would cost 3 x 121 = 363.)
    expect(measured.mock.calls.length).toBe(221);
  });
});
