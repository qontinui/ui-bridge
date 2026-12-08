/**
 * Entity rows carry domain state and an `entityKind` — plan
 * `2026-12-06-game-bridge-followups-scene-adapter`, Phase 7 (F14, D12).
 *
 * `useSceneEntity({ state })` is a value read from the app's own state: its
 * `values` reach `scenes[].entities[].state`, its `enabled` reaches the row
 * through core's state overlay, and a change updates the row in place. A
 * disabled entity's custom action and pointer verbs are refused before any
 * handler runs. A redacting host serves `[REDACTED]` for the values.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SemanticContribution, SemanticSnapshot } from '@qontinui/ui-bridge';
import { REDACTED_VALUE } from '@qontinui/ui-bridge';
import { SceneBridge } from '../react/SceneBridge';
import { mount, type Mounted } from '../test-support/mount';
import { Box, Cam } from '../test-support/scene-parts';
import {
  SCENE_ENTITY_STATE_MAX_KEYS,
  SCENE_ENTITY_STATE_MAX_STRING,
  type SceneEntityAction,
  type SceneEntityState,
  type SceneEntityStateEntry,
} from '../types';
import type { UIBridgeRegistry } from '@qontinui/ui-bridge';

const NO_PARAMS = { type: 'object', properties: {}, additionalProperties: false };

let mounted: Mounted[] = [];

afterEach(async () => {
  for (const m of mounted) await m.renderer.unmount();
  mounted = [];
});

function World({
  registry,
  state,
  actions,
  host,
}: {
  registry: UIBridgeRegistry;
  state?: SceneEntityState;
  actions?: SceneEntityAction[];
  host?: HTMLElement;
}) {
  return (
    <>
      <Cam position={[0, 0, 6]} />
      <SceneBridge id="city" registry={registry} host={host}>
        <Box id="plot-3" state={state} actions={actions} />
      </SceneBridge>
    </>
  );
}

async function world(
  state?: SceneEntityState,
  actions?: SceneEntityAction[],
  host?: HTMLElement
): Promise<Mounted> {
  const m = await mount((registry) => (
    <World registry={registry} state={state} actions={actions} host={host} />
  ));
  mounted.push(m);
  return m;
}

const entityState = (m: Mounted): SceneEntityStateEntry | undefined =>
  m.scene().entities.find((e) => e.id === 'plot-3')?.state;

function rowState(m: Mounted): Record<string, unknown> {
  const snapshot = m.registry.createSnapshot() as unknown as {
    elements: Array<{ id: string; state: Record<string, unknown> }>;
  };
  const found = snapshot.elements.find((e) => e.id === 'scene:city:plot-3');
  if (!found) throw new Error('no row scene:city:plot-3');
  return found.state;
}

async function digest(m: Mounted): Promise<SemanticContribution> {
  const response = (await m.handlers.getSemanticSnapshot()) as { data?: SemanticSnapshot };
  const c = response.data?.contributions?.['scene:city'];
  if (!c) throw new Error('no scene:city contribution');
  return c;
}

/** An action that records each call, so "before the handler" is observable. */
function recorded(calls: unknown[]): SceneEntityAction {
  return {
    id: 'select',
    effect: 'write',
    paramSchema: NO_PARAMS,
    handler: (params) => {
      calls.push(params ?? null);
      return 'selected';
    },
  };
}

type ActionAnswer = {
  success: boolean;
  code?: string;
  data?: { failureDetails?: { errorCode?: string; context?: Record<string, unknown> } };
};

describe('entity domain state', () => {
  it('serves the state values in the scenes block, and no state for an entity given none', async () => {
    const m = await world({ enabled: true, values: { owner: 'ada', price: 120, listed: true } });
    expect(entityState(m)).toEqual({
      enabled: true,
      values: { owner: 'ada', price: 120, listed: true },
    });

    const bare = await world();
    expect(bare.scene().entities[0]).not.toHaveProperty('state');
  });

  it('updates the row and the scenes block on a changed state without re-registering the row', async () => {
    const m = await world({ values: { price: 120 } });
    const register = vi.spyOn(m.registry, 'registerElement');

    await m.renderer.update(<World registry={m.registry} state={{ values: { price: 99 } }} />);
    expect(entityState(m)?.values).toEqual({ price: 99 });

    await m.renderer.update(
      <World registry={m.registry} state={{ enabled: false, values: { price: 99 } }} />
    );
    expect(entityState(m)?.enabled).toBe(false);
    expect([rowState(m).enabled, rowState(m).disabled]).toEqual([false, true]);

    expect(register).not.toHaveBeenCalled();
  });

  it('reads enabled again once the app passes no state', async () => {
    const m = await world({ enabled: false });
    expect(rowState(m).enabled).toBe(false);
    await m.renderer.update(<World registry={m.registry} />);
    expect([rowState(m).enabled, rowState(m).disabled]).toEqual([true, false]);
    expect(m.scene().entities[0]).not.toHaveProperty('state');
  });

  it('keeps enabled: false across a re-registration of the row', async () => {
    const m = await world({ enabled: false }, [recorded([])]);
    // A changed action shape re-registers the row with a fresh overlay.
    await m.renderer.update(
      <World
        registry={m.registry}
        state={{ enabled: false }}
        actions={[{ ...recorded([]), id: 'inspect', effect: 'read' }]}
      />
    );
    expect(rowState(m).enabled).toBe(false);
  });

  it('refuses a custom action on a disabled entity before its handler runs', async () => {
    const calls: unknown[] = [];
    const m = await world({ enabled: false }, [recorded(calls)]);

    const refused = (await m.handlers.executeElementAction('scene:city:plot-3', {
      action: 'select',
    })) as ActionAnswer;

    expect(refused.success).toBe(false);
    expect(refused.data?.failureDetails?.errorCode).toBe('UB-ELEM-DISABLED');
    expect(refused.data?.failureDetails?.context?.entityDisabled).toBe(true);
    expect(calls).toEqual([]);

    // The control: enabled, the same call reaches the handler.
    await m.renderer.update(
      <World registry={m.registry} state={{ enabled: true }} actions={[recorded(calls)]} />
    );
    const ok = (await m.handlers.executeElementAction('scene:city:plot-3', {
      action: 'select',
    })) as ActionAnswer;
    expect(ok.success).toBe(true);
    expect(calls).toEqual([null]);
  });

  it('refuses a pointer verb on a disabled entity as disabled', async () => {
    const m = await world({ enabled: false }, [recorded([])]);

    const refused = (await m.handlers.executeElementAction('scene:city:plot-3', {
      action: 'click',
    })) as ActionAnswer;

    expect(refused.success).toBe(false);
    expect(refused.data?.failureDetails?.errorCode).toBe('UB-ELEM-DISABLED');
  });

  it('serves [REDACTED] for the values under a redacting host, and keeps enabled', async () => {
    const host = document.createElement('div');
    host.setAttribute('data-bridge-redact', 'true');
    const m = await world({ enabled: false, values: { owner: 'ada' } }, undefined, host);

    expect(entityState(m)).toEqual({ enabled: false, values: REDACTED_VALUE });
    const c = await digest(m);
    expect(JSON.stringify(c)).not.toContain('ada');
  });

  it('serves the values under a host that does not redact (the control)', async () => {
    const host = document.createElement('div');
    const m = await world({ values: { owner: 'ada' } }, undefined, host);
    expect(entityState(m)?.values).toEqual({ owner: 'ada' });
  });

  it(`caps the values at ${SCENE_ENTITY_STATE_MAX_KEYS} keys and ${SCENE_ENTITY_STATE_MAX_STRING}-character strings`, async () => {
    const values: Record<string, string | number> = {};
    for (let i = 0; i < SCENE_ENTITY_STATE_MAX_KEYS + 1; i++) values[`k${i}`] = i;
    values.k0 = 'x'.repeat(SCENE_ENTITY_STATE_MAX_STRING + 10);
    const m = await world({ values });

    const served = entityState(m);
    expect(Object.keys(served?.values as object)).toHaveLength(SCENE_ENTITY_STATE_MAX_KEYS);
    expect((served?.values as Record<string, string>).k0).toHaveLength(
      SCENE_ENTITY_STATE_MAX_STRING
    );
    expect(served?.truncated).toBe(true);
  });

  it('moves the scene digest when an entity is disabled or its values change, and not otherwise', async () => {
    const m = await world({ enabled: true, values: { price: 1 } });
    const first = await digest(m);
    expect((await digest(m)).digest).toBe(first.digest);

    await m.renderer.update(
      <World registry={m.registry} state={{ enabled: false, values: { price: 1 } }} />
    );
    const disabled = await digest(m);
    expect(disabled.digest).not.toBe(first.digest);
    expect(disabled.facts.disabled).toBe(1);

    await m.renderer.update(
      <World registry={m.registry} state={{ enabled: false, values: { price: 2 } }} />
    );
    expect((await digest(m)).digest).not.toBe(disabled.digest);
  });

  it("registers the entity's kind as the row's entityKind, scrubbed under a redacting host", async () => {
    const m = await world();
    const row = (id: string, mm: Mounted) =>
      (
        mm.registry.createSnapshot() as unknown as {
          elements: Array<{ id: string; entityKind?: string }>;
        }
      ).elements.find((e) => e.id === id);
    expect(row('scene:city:plot-3', m)?.entityKind).toBe('box');

    const host = document.createElement('div');
    host.setAttribute('data-bridge-redact', 'true');
    const redacted = await world(undefined, undefined, host);
    expect(row('scene:city:plot-3', redacted)?.entityKind).toBe(REDACTED_VALUE);
  });

  it('keeps a value keyed __proto__ as a value, not lost to the prototype setter', async () => {
    const values = JSON.parse('{"__proto__":"a","b":1}') as Record<string, string | number>;
    const m = await world({ values });
    expect(Object.keys(entityState(m)?.values as object).sort()).toEqual(['__proto__', 'b']);
    expect(entityState(m)?.truncated).toBeUndefined();
  });

  it('does not move the digest when the app only reorders its value keys', async () => {
    const m = await world({ values: { a: 1, b: 2 } });
    const first = await digest(m);
    await m.renderer.update(<World registry={m.registry} state={{ values: { b: 2, a: 1 } }} />);
    // The update landed: the entry serves the app's new key order.
    expect(Object.keys(entityState(m)?.values as object)).toEqual(['b', 'a']);
    expect((await digest(m)).digest).toBe(first.digest);
  });

  it('hands out values that in-process code cannot change', async () => {
    const m = await world({ values: { owner: 'ada' } });
    const served = entityState(m)?.values as Record<string, unknown>;
    try {
      served.owner = 'mallory';
    } catch {
      // A frozen object refuses the write in strict code: that is the point.
    }
    expect(entityState(m)?.values).toEqual({ owner: 'ada' });
  });
});
