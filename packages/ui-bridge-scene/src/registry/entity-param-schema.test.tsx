/**
 * Entity actions publish and enforce a parameter schema — plan
 * `2026-12-06-game-bridge-followups-scene-adapter`, Phase 3 (F3, D8).
 *
 * `SceneEntityAction.paramSchema` is required by the type, reaches the
 * entity's row (`GET /control/element/scene:<sceneId>:<entityId>`) verbatim,
 * and is enforced by core's one param gate before the handler runs. The
 * type-level half is the `@ts-expect-error` below: `npm run typecheck`
 * compiles this file, so making the field optional leaves the directive
 * unused and fails the typecheck.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  setDefaultParamValidationMode,
  resetDefaultParamValidationMode,
} from '@qontinui/ui-bridge';
import { POSE_A, TenBoxes } from '../fixtures/ten-boxes';
import { mount, type Mounted } from '../test-support/mount';
import type { SceneEntityAction } from '../types';

/** `select` takes `{ additive?: boolean }` and nothing else. */
const SELECT_SCHEMA = {
  type: 'object',
  properties: { additive: { type: 'boolean' } },
  additionalProperties: false,
};

// The type test: an entity action without a schema does not compile.
// @ts-expect-error -- `paramSchema` is required on SceneEntityAction.
const missingSchema: SceneEntityAction = { id: 'x', effect: 'read', handler: () => undefined };
void missingSchema;

let mounted: Mounted[] = [];

afterEach(async () => {
  for (const m of mounted) await m.renderer.unmount();
  mounted = [];
  resetDefaultParamValidationMode();
});

async function city(actions: SceneEntityAction[]): Promise<Mounted> {
  const m = await mount((registry) => (
    <TenBoxes registry={registry} pose={POSE_A} plotActions={actions} />
  ));
  mounted.push(m);
  return m;
}

function selectAction(calls: unknown[], paramSchema = SELECT_SCHEMA): SceneEntityAction {
  return {
    id: 'select',
    label: 'Select',
    effect: 'write',
    paramSchema,
    handler: (params) => {
      calls.push(params);
      return 'selected';
    },
  };
}

type ElementAnswer = {
  success: boolean;
  data?: { customActions?: Array<Record<string, unknown>> };
};

/** The route's answer: a refusal is wrapped, with the executor's failure under `data`. */
type ActionAnswer = {
  success: boolean;
  code?: string;
  data?: {
    failureDetails?: { errorCode?: string; invalidParams?: Array<{ path: string }> };
  };
};

describe('entity actions publish and enforce a paramSchema', () => {
  it("GET /control/element/scene:city:plot-3 lists the plot's action with its schema", async () => {
    const m = await city([selectAction([])]);

    const res = (await m.handlers.getElement('scene:city:plot-3')) as ElementAnswer;

    expect(res.success).toBe(true);
    expect(res.data?.customActions).toEqual([
      { id: 'select', label: 'Select', effect: 'write', paramSchema: SELECT_SCHEMA },
    ]);
    // Verbatim: the author's own object reaches core, not a JSON copy of it.
    expect(m.registry.getElement('scene:city:plot-3')?.customActions?.select?.paramSchema).toBe(
      SELECT_SCHEMA
    );
  });

  it('re-registers the row when the declared schema changes', async () => {
    const m = await city([selectAction([])]);
    const wider = { ...SELECT_SCHEMA, properties: { ...SELECT_SCHEMA.properties, n: {} } };

    await m.renderer.update(
      <TenBoxes registry={m.registry} pose={POSE_A} plotActions={[selectAction([], wider)]} />
    );

    const res = (await m.handlers.getElement('scene:city:plot-3')) as ElementAnswer;
    expect(res.data?.customActions?.[0]?.paramSchema).toEqual(wider);
  });

  it('leaves paramSchema ABSENT on the row when an untyped caller omits it, never null', async () => {
    // A JavaScript caller the type cannot reach: the row must not publish `null`.
    const { paramSchema: _omitted, ...untyped } = selectAction([]);
    const m = await city([untyped as SceneEntityAction]);

    const res = (await m.handlers.getElement('scene:city:plot-3')) as ElementAnswer;

    expect(res.data?.customActions).toEqual([{ id: 'select', label: 'Select', effect: 'write' }]);
    expect(res.data?.customActions?.[0]).not.toHaveProperty('paramSchema');
  });

  it('mounts and registers a schema JSON cannot write, instead of throwing in render', async () => {
    setDefaultParamValidationMode('enforce');
    const calls: unknown[] = [];
    const cyclic: Record<string, unknown> = { type: 'object' };
    cyclic.self = cyclic;
    const m = await city([selectAction(calls, cyclic as typeof SELECT_SCHEMA)]);

    // The row carries the author's object, and the gate evaluates it.
    expect(m.registry.getElement('scene:city:plot-3')?.customActions?.select?.paramSchema).toBe(
      cyclic
    );
    const ok = (await m.handlers.executeElementAction('scene:city:plot-3', {
      action: 'select',
      params: {},
    })) as ActionAnswer;
    expect(ok.success).toBe(true);
    expect(calls).toEqual([{}]);
  });

  it('under enforce, refuses an invalid call before the handler runs', async () => {
    setDefaultParamValidationMode('enforce');
    const calls: unknown[] = [];
    const m = await city([selectAction(calls)]);

    const refused = (await m.handlers.executeElementAction('scene:city:plot-3', {
      action: 'select',
      params: { additive: 'yes', extra: 1 },
    })) as ActionAnswer;

    expect(refused.success).toBe(false);
    expect(refused.code).toBe('UB-ACTION-REJECTED');
    expect(refused.data?.failureDetails?.errorCode).toBe('UB-ACTION-REJECTED');
    expect(refused.data?.failureDetails?.invalidParams?.map((i) => i.path).sort()).toEqual([
      'additive',
      'extra',
    ]);
    expect(calls).toEqual([]);

    // The control: a conforming call on the same door reaches the handler.
    const ok = (await m.handlers.executeElementAction('scene:city:plot-3', {
      action: 'select',
      params: { additive: true },
    })) as ActionAnswer;
    expect(ok.success).toBe(true);
    expect(calls).toEqual([{ additive: true }]);
  });
});
