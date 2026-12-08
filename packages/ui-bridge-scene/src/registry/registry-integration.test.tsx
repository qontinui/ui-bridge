/**
 * Registry integration (7): entity rows, the scene component and the `scenes`
 * snapshot key, in the core registry and through the in-process handlers.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { POSE_A, TenBoxes } from '../fixtures/ten-boxes';
import { mount, type Mounted } from '../test-support/mount';
import { Box, Cam, CaptureCanvas } from '../test-support/scene-parts';
import { SceneBridge } from '../react/SceneBridge';
import type { SceneEntry } from '../types';

const NO_PARAMS = { type: 'object', properties: {}, additionalProperties: false };

let mounted: Mounted[] = [];

afterEach(async () => {
  for (const m of mounted) await m.renderer.unmount();
  mounted = [];
});

async function city(options: Parameters<typeof mount>[1] = {}, plots = 10) {
  const m = await mount(
    (registry) => <TenBoxes registry={registry} pose={POSE_A} plots={plots} />,
    options
  );
  mounted.push(m);
  return m;
}

function row(m: Mounted, id: string): Record<string, unknown> {
  const snapshot = m.registry.createSnapshot() as unknown as {
    elements: Array<Record<string, unknown>>;
  };
  const found = snapshot.elements.find((e) => e.id === id);
  if (!found) throw new Error(`no row ${id}`);
  return found;
}

describe('registry integration', () => {
  it("gives each entity row the entity's projectedBounds as its bbox, not the canvas rect", async () => {
    const m = await city();
    const bounds = m.scene().entities.find((e) => e.id === 'plot-3')?.projectedBounds;
    expect(bounds).toEqual({ x: 598.61, y: 354.83, width: 82.78, height: 93.29 });
    expect(row(m, 'scene:city:plot-3').bbox).toEqual({
      x: 598.61,
      y: 354.83,
      width: 82.78,
      height: 93.29,
    });
  });

  it('advertises the six pointer verbs, and no other DOM verb, on entity rows, and carries their declared custom effects', async () => {
    const m = await city({});
    await m.renderer.update(
      <TenBoxes
        registry={m.registry}
        pose={POSE_A}
        plotActions={[
          {
            id: 'inspect',
            label: 'Inspect',
            effect: 'read',
            paramSchema: NO_PARAMS,
            handler: () => 'ok',
          },
        ]}
      />
    );
    const r = row(m, 'scene:city:plot-2');
    expect([r.actions, r.customActions, r.tagName]).toEqual([
      ['click', 'doubleClick', 'rightClick', 'middleClick', 'hover', 'hoverClick'],
      [{ id: 'inspect', label: 'Inspect', effect: 'read', paramSchema: NO_PARAMS }],
      'geometry',
    ]);
  });

  it('removes both the row and the scene entry on unmount', async () => {
    const m = await city();
    await m.renderer.update(<TenBoxes registry={m.registry} pose={POSE_A} plots={9} />);
    expect(m.registry.getElement('scene:city:plot-9')).toBe(undefined);
    expect(
      m
        .scene()
        .entities.map((e) => e.id)
        .includes('plot-9')
    ).toBe(false);
    await m.renderer.unmount();
    mounted = [];
    const ids = m.registry
      .getAllElements()
      .filter((el) => el.id.startsWith('scene:city:'))
      .map((el) => el.id);
    expect([ids, (m.registry.createSnapshot() as unknown as { scenes?: unknown }).scenes]).toEqual([
      [],
      undefined,
    ]);
  });

  it("keeps the second scene's entry when the first of two scenes on one registry unmounts", async () => {
    const first = await mount((registry) => <TenBoxes sceneId="a" registry={registry} />);
    const second = await mount((registry) => <TenBoxes sceneId="b" registry={registry} />, {
      registry: first.registry,
    });
    mounted.push(second);
    const ids = () =>
      ((first.registry.createSnapshot() as unknown as { scenes?: SceneEntry[] }).scenes ?? []).map(
        (s) => s.sceneId
      );
    expect(ids()).toEqual(['a', 'b']);
    await first.renderer.unmount();
    expect(ids()).toEqual(['b']);
  });

  it("returns the canvas's own row from findByDOMElement(canvas)", async () => {
    const canvas: { current: HTMLElement | null } = { current: null };
    const m = await mount((registry) => (
      <>
        <CaptureCanvas into={canvas} />
        <TenBoxes registry={registry} pose={POSE_A} />
      </>
    ));
    mounted.push(m);
    if (!canvas.current) throw new Error('canvas not captured');
    m.registry.registerElement('world-canvas', canvas.current, { label: 'World canvas' });
    expect(m.registry.findByDOMElement(canvas.current)?.id).toBe('world-canvas');
  });

  it('scrubs the scenes entry label and kind by the host verdict, as the element row is', async () => {
    const host = document.createElement('div');
    host.setAttribute('data-bridge-redact', 'true');
    const m = await mount((registry) => (
      <>
        <Cam position={[0, 0, 6]} />
        <SceneBridge id="vault" registry={registry} host={host}>
          <Box id="secret" />
        </SceneBridge>
      </>
    ));
    mounted.push(m);
    const e = m.scene('vault').entities[0];
    expect([e.id, e.kind, e.label]).toEqual(['secret', '[REDACTED]', '[REDACTED]']);
    expect(row(m, 'scene:vault:secret').label).toBe('[REDACTED]');
  });

  it("declares every scene component action's effect read", async () => {
    const m = await city();
    const actions = m.registry.getComponent('scene:city')?.actions.map((a) => [a.id, a.effect]);
    expect(actions).toEqual([
      ['pick', 'read'],
      ['camera.set', 'read'],
      ['readback', 'read'],
      ['expect', 'read'],
      ['camera.frame', 'read'],
      ['pointerTarget', 'read'],
    ]);
  });

  it('serves scenes in GET /control/snapshot through createHandlers', async () => {
    const m = await city();
    const response = (await m.handlers.getControlSnapshot({ skipSettle: true })) as unknown as {
      success: boolean;
      data: { scenes: SceneEntry[] };
    };
    expect([
      response.success,
      response.data.scenes.map((s) => s.sceneId),
      response.data.scenes[0].entities.length,
    ]).toEqual([true, ['city'], 11]);
  });
});
