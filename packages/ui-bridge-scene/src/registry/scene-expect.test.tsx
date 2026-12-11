/**
 * The scene component's `expect` action (plan 2026-12-06 Phase 8): one case
 * per predicate passing and failing, every failing predicate listed, and a
 * timeout that polls until a moved entity matches.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useFrame } from '@react-three/fiber';
import type { Mesh } from 'three';
import { POSE_A, TenBoxes } from '../fixtures/ten-boxes';
import { SceneBridge } from '../react/SceneBridge';
import { useSceneEntity } from '../react/useSceneEntity';
import { invoke, mount, rectAt, type ActionAnswer, type Mounted } from '../test-support/mount';
import { Box, Cam } from '../test-support/scene-parts';
import { runExpectation, type SceneExpectContext } from './scene-expect';

let mounted: Mounted | null = null;

afterEach(async () => {
  vi.useRealTimers();
  await mounted?.renderer.unmount();
  mounted = null;
});

async function city(options: Parameters<typeof mount>[1] = {}): Promise<Mounted> {
  mounted = await mount((registry) => <TenBoxes registry={registry} pose={POSE_A} />, options);
  return mounted;
}

/** The canvas laid out at the viewport's origin, so `inViewport` is measured. */
const laidOut = {
  beforeReturn: (canvas: HTMLCanvasElement) => {
    canvas.getBoundingClientRect = () => rectAt(0, 0, 1280, 800);
  },
};

function expectOn(m: Mounted, body: Record<string, unknown>): Promise<ActionAnswer> {
  return invoke(m, 'scene:city', 'expect', { timeout: 0, ...body });
}

/** A box entity that moves one unit along x every frame. */
function Mover() {
  const ref = useSceneEntity<Mesh>({ id: 'mover', kind: 'box', label: 'Mover' });
  useFrame(() => {
    if (ref.current) ref.current.position.x += 1;
  });
  return (
    <mesh ref={ref}>
      <boxGeometry args={[1, 1, 1]} />
      <meshBasicMaterial />
    </mesh>
  );
}

function failures(answer: ActionAnswer): unknown {
  return answer.failureDetails?.context?.failures;
}

describe('scene expect: one predicate at a time', () => {
  const cases: Array<{
    predicate: string;
    pass: Record<string, unknown>;
    fail: Record<string, unknown>;
    expected: unknown;
    actual: unknown;
    options?: Parameters<typeof mount>[1];
  }> = [
    {
      predicate: 'visibility',
      pass: { entityId: 'plot-3', visibility: 'visible' },
      fail: { entityId: 'plot-7', visibility: 'visible' },
      expected: 'visible',
      actual: 'occluded',
    },
    {
      predicate: 'visibilityReason',
      pass: { entityId: 'plot-7', visibilityReason: 'occluded' },
      fail: { entityId: 'plot-3', visibilityReason: 'occluded' },
      expected: 'occluded',
      actual: null,
    },
    {
      predicate: 'occludedBy',
      pass: { entityId: 'plot-7', occludedBy: 'occluder-wall' },
      fail: { entityId: 'plot-3', occludedBy: 'occluder-wall' },
      expected: 'occluder-wall',
      actual: null,
    },
    {
      predicate: 'kind',
      pass: { entityId: 'plot-3', kind: 'plot' },
      fail: { entityId: 'plot-3', kind: 'wall' },
      expected: 'wall',
      actual: 'plot',
    },
    {
      predicate: 'position',
      pass: { entityId: 'plot-3', position: { value: [6, 0.5, 0], tolerance: 1e-6 } },
      fail: { entityId: 'plot-3', position: { value: [6.2, 0.5, 0], tolerance: 0.1 } },
      expected: { value: [6.2, 0.5, 0], tolerance: 0.1 },
      actual: [6, 0.5, 0],
    },
    {
      predicate: 'inViewport',
      pass: { entityId: 'plot-3', inViewport: true },
      fail: { entityId: 'plot-9', inViewport: true },
      expected: true,
      actual: false,
      options: laidOut,
    },
  ];

  for (const c of cases) {
    it(`${c.predicate}: passes on a matching entity`, async () => {
      const m = await city(c.options);
      const answer = await expectOn(m, c.pass);
      expect([answer.success, answer.result]).toEqual([
        true,
        { passed: true, frame: m.scene().provenance.frame, token: m.scene().provenance.token },
      ]);
    });

    it(`${c.predicate}: fails with expected and actual on a non-matching one`, async () => {
      const m = await city(c.options);
      const answer = await expectOn(m, c.fail);
      expect([answer.success, answer.code, failures(answer)]).toEqual([
        false,
        'expectation_failed',
        [{ predicate: c.predicate, expected: c.expected, actual: c.actual }],
      ]);
    });
  }
});

describe('scene expect', () => {
  it('lists every failing predicate, not only the first, with the frame', async () => {
    const m = await city();
    // Through the route handler itself, the door every transport reaches.
    const response = (await m.handlers.invokeComponentAction('scene:city', 'expect', {
      timeout: 0,
      entityId: 'plot-7',
      visibility: 'visible',
      occludedBy: null,
      kind: 'wall',
      position: { value: [0, 0, 0], tolerance: 0.5 },
      // This one holds, so it is not listed.
      visibilityReason: 'occluded',
    })) as { data: ActionAnswer };
    const answer = response.data;
    expect([answer.code, failures(answer), answer.failureDetails?.context?.frame]).toEqual([
      'expectation_failed',
      [
        { predicate: 'visibility', expected: 'visible', actual: 'occluded' },
        { predicate: 'occludedBy', expected: null, actual: 'occluder-wall' },
        { predicate: 'kind', expected: 'wall', actual: 'plot' },
        {
          predicate: 'position',
          expected: { value: [0, 0, 0], tolerance: 0.5 },
          actual: [14, 0.5, 0],
        },
      ],
      m.scene().provenance.frame,
    ]);
  });

  it('polls until a moved entity matches, under fake timers driving frames', async () => {
    // Each frame moves the box one unit along x; the expectation holds at x = 3.
    mounted = await mount((registry) => (
      <>
        <Cam position={[0, 0, 20]} />
        <SceneBridge id="city" registry={registry}>
          <Mover />
        </SceneBridge>
      </>
    ));
    const m = mounted;
    vi.useFakeTimers();
    let settled: ActionAnswer | null = null;
    const pending = invoke(m, 'scene:city', 'expect', {
      entityId: 'mover',
      position: { value: [3, 0, 0], tolerance: 1e-6 },
      timeout: 1000,
      pollMs: 50,
    }).then((a) => (settled = a));
    for (let frame = 1; frame <= 3; frame++) {
      await vi.advanceTimersByTimeAsync(50);
      expect(settled).toBe(null);
      await m.renderer.advanceFrames(1, 1 / 60);
    }
    await vi.advanceTimersByTimeAsync(50);
    const answer = await pending;
    expect([answer.success, answer.result]).toEqual([
      true,
      { passed: true, frame: 3, token: m.scene().provenance.token },
    ]);
  });

  it('refuses expectation_failed only once the timeout has passed', async () => {
    const m = await city();
    vi.useFakeTimers();
    let settled: ActionAnswer | null = null;
    const pending = invoke(m, 'scene:city', 'expect', {
      entityId: 'plot-7',
      visibility: 'visible',
      timeout: 300,
    }).then((a) => (settled = a));
    await vi.advanceTimersByTimeAsync(299);
    expect(settled).toBe(null);
    await vi.advanceTimersByTimeAsync(1);
    const answer = await pending;
    expect([answer.code, failures(answer)]).toEqual([
      'expectation_failed',
      [{ predicate: 'visibility', expected: 'visible', actual: 'occluded' }],
    ]);
  });

  it('fails an unregistered entity on present', async () => {
    const m = await city();
    const answer = await expectOn(m, { entityId: 'plot-42', visibility: 'visible' });
    expect([answer.code, failures(answer)]).toEqual([
      'expectation_failed',
      [{ predicate: 'present', expected: true, actual: false }],
    ]);
  });

  it('refuses invalid_params when no predicate is named', async () => {
    const m = await city();
    const answer = await expectOn(m, { entityId: 'plot-3' });
    expect([answer.success, answer.code, answer.failureDetails?.context?.param]).toEqual([
      false,
      'invalid_params',
      'predicates',
    ]);
  });

  it('reads a redacted kind as [REDACTED], so the failure does not leak it', async () => {
    const host = document.createElement('div');
    host.setAttribute('data-bridge-redact', 'true');
    mounted = await mount((registry) => (
      <>
        <Cam position={[0, 0, 6]} />
        <SceneBridge id="city" registry={registry} host={host}>
          <Box id="secret" />
        </SceneBridge>
      </>
    ));
    const answer = await expectOn(mounted, { entityId: 'secret', kind: 'box' });
    expect(failures(answer)).toEqual([
      { predicate: 'kind', expected: 'box', actual: '[REDACTED]' },
    ]);
  });

  it("reads an unregistered blocker's name as [REDACTED] inside a redacting host, so an occludedBy guess fails without leaking it", async () => {
    const panelScene = (redact: boolean) => {
      const host = document.createElement('div');
      if (redact) host.setAttribute('data-bridge-redact', 'true');
      return (registry: Parameters<Parameters<typeof mount>[0]>[0]) => (
        <>
          <Cam position={[0, 0, 6]} />
          <SceneBridge id="city" registry={registry} host={host}>
            <Box id="behind" />
            <mesh name="Secret Panel" position={[0, 0, 3]}>
              <boxGeometry args={[4, 4, 0.1]} />
              <meshBasicMaterial />
            </mesh>
          </SceneBridge>
        </>
      );
    };
    mounted = await mount(panelScene(true));
    const answer = await expectOn(mounted, { entityId: 'behind', occludedBy: 'Secret Panel' });
    expect([answer.code, failures(answer)]).toEqual([
      'expectation_failed',
      [{ predicate: 'occludedBy', expected: 'Secret Panel', actual: '[REDACTED]' }],
    ]);
    await mounted.renderer.unmount();

    // The control, which fails if the blocker is redacted outside a boundary:
    // there the same guess passes.
    mounted = await mount(panelScene(false));
    const open = await expectOn(mounted, { entityId: 'behind', occludedBy: 'Secret Panel' });
    expect(open.success).toBe(true);
  });

  it('stops polling and rejects with the reason when the signal aborts', async () => {
    const ctx: SceneExpectContext = {
      entity: () => undefined,
      measure: () => null,
      reading: () => ({ rect: null, visible: false, inViewport: false }),
      frame: () => 0,
      token: () => '0000000000000000',
      redacted: () => false,
    };
    const controller = new AbortController();
    const pending = runExpectation(
      ctx,
      { entityId: 'nowhere', visibility: 'visible', timeout: 30_000 },
      controller.signal
    );
    const reason = new Error('cancelled by the caller');
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
  });

  for (const [param, body] of [
    ['entityId', { visibility: 'visible' }],
    ['visibility', { entityId: 'plot-3', visibility: 'seen' }],
    ['visibilityReason', { entityId: 'plot-3', visibilityReason: 3 }],
    ['occludedBy', { entityId: 'plot-3', occludedBy: false }],
    ['kind', { entityId: 'plot-3', kind: 7 }],
    ['position', { entityId: 'plot-3', position: { value: [1, 2], tolerance: 0 } }],
    ['position', { entityId: 'plot-3', position: { value: [1, 2, 3], tolerance: -1 } }],
    ['inViewport', { entityId: 'plot-3', inViewport: 'yes' }],
    ['timeout', { entityId: 'plot-3', kind: 'plot', timeout: 'soon' }],
    ['pollMs', { entityId: 'plot-3', kind: 'plot', pollMs: Number.NaN }],
    ['occluded_by', { entityId: 'plot-3', kind: 'plot', occluded_by: 'wall' }],
  ] as const) {
    it(`refuses invalid_params naming ${param} for ${JSON.stringify(body)}`, async () => {
      const m = await city();
      const answer = await invoke(m, 'scene:city', 'expect', body as Record<string, unknown>);
      expect([answer.success, answer.code, answer.failureDetails?.context?.param]).toEqual([
        false,
        'invalid_params',
        param,
      ]);
    });
  }
});
