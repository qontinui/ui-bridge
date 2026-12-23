/**
 * Every door that calls the ONE param gate (`core/param-gate.ts`) — plan
 * `2026-12-06-game-bridge-followups-scene-adapter`, Phase 3 (D8).
 *
 * Before this phase only the executor's COMPONENT path validated params
 * against a published `paramSchema`. An element custom action could not carry
 * one at all, so a scene entity's declared contract reached no agent and was
 * enforced by no door. These cases pin three properties:
 *
 * 1. the schema reaches the element's row (`GET /control/element/:id`) and an
 *    absent schema stays absent;
 * 2. under `enforce`, each door that dispatches an element custom action
 *    refuses invalid params BEFORE the handler runs (the spy is never called),
 *    and the component path, gated before this phase, still does;
 * 3. under `warn` the handler runs and the warning names the action, and a
 *    schema the validator cannot evaluate answers `UB-VALIDATION-ERROR`.
 *
 * This file deliberately does not import `./param-gate`: it observes the
 * doors, so it runs against a tree that has no gate and fails there by its
 * assertions rather than by an import error.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDefaultParamValidationMode, resetDefaultParamValidationMode } from './param-schema';
import { UIBridgeRegistry, getGlobalRegistry, resetGlobalRegistry } from './registry';
import type { CustomAction } from './types';
import { makeSceneHost, reading } from './__fixtures__/geometry-scene';
import { DefaultActionExecutor } from '../control/action-executor';
import { performAction } from '../control/executor-element-verbs';
import { createHandlers } from '../server/handlers';
import { executeCommand, type BridgeAccess } from '../react/commandHandlers';
import { DefaultNativeActionExecutor } from '../native/control/action-executor';
import { NativeUIBridgeRegistry } from '../native/core/registry';
import type { NativeElementRef } from '../native/core/types';
import type { RefObject } from 'react';

/** Takes exactly `{ amount: integer }` and nothing else. */
const AMOUNT_SCHEMA = {
  type: 'object',
  properties: { amount: { type: 'integer' } },
  required: ['amount'],
  additionalProperties: false,
} as const satisfies Record<string, unknown>;

/** Invalid against {@link AMOUNT_SCHEMA}: wrong type, plus an extra key. */
const BAD_PARAMS = { amount: 'lots', bogus: true };

/** A custom action carrying {@link AMOUNT_SCHEMA} whose handler records each call. */
function schemaAction(id: string, calls: unknown[]): CustomAction {
  return {
    id,
    effect: 'write',
    paramSchema: { ...AMOUNT_SCHEMA },
    handler: (params?: unknown) => {
      calls.push(params);
      return { ran: id };
    },
  };
}

/** A schema whose every read but `type` throws: forces the validator-fault arm. */
function explodingSchema(): Record<string, unknown> {
  return new Proxy(
    {},
    {
      get(_target, key) {
        if (key === 'type') return 'object';
        throw new Error('schema exploded');
      },
      ownKeys() {
        throw new Error('schema exploded');
      },
    }
  ) as Record<string, unknown>;
}

/** jsdom has no layout: stub `offsetParent` so the relay's render gate passes. */
function makeVisible(el: HTMLElement): void {
  Object.defineProperty(el, 'offsetParent', { configurable: true, get: () => document.body });
}

const emptyBridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

type Loose = Record<string, unknown> & {
  success?: boolean;
  error?: string;
  code?: string;
  failureDetails?: {
    errorCode?: string;
    invalidParams?: Array<{ path: string; keyword: string }>;
    context?: Record<string, unknown>;
  };
};

async function relay(id: string, request: Record<string, unknown>): Promise<Loose> {
  return (await executeCommand('executeElementAction', { id, request }, emptyBridge)) as Loose;
}

afterEach(() => {
  resetDefaultParamValidationMode();
  vi.restoreAllMocks();
  resetGlobalRegistry();
  document.body.innerHTML = '';
});

describe('the schema is published on the element row', () => {
  it('GET /control/element/:id serves a custom action with its paramSchema', async () => {
    const registry = new UIBridgeRegistry();
    const handlers = createHandlers(registry, new DefaultActionExecutor(registry));
    const el = document.createElement('div');
    document.body.appendChild(el);
    registry.registerElement('wallet', el, {
      type: 'custom',
      customActions: { pay: schemaAction('pay', []) },
    });

    const res = (await handlers.getElement('wallet')) as {
      success: boolean;
      data: { customActions?: Array<Record<string, unknown>> };
    };

    expect(res.success).toBe(true);
    expect(res.data.customActions).toEqual([
      { id: 'pay', effect: 'write', paramSchema: { ...AMOUNT_SCHEMA } },
    ]);
  });

  it('leaves paramSchema ABSENT on the row when the action declared none', async () => {
    const registry = new UIBridgeRegistry();
    const handlers = createHandlers(registry, new DefaultActionExecutor(registry));
    const el = document.createElement('div');
    document.body.appendChild(el);
    registry.registerElement('wallet', el, {
      type: 'custom',
      customActions: { pay: { id: 'pay', handler: () => 'ok' } },
    });

    const res = (await handlers.getElement('wallet')) as {
      data: { customActions?: Array<Record<string, unknown>> };
    };

    expect(res.data.customActions).toEqual([{ id: 'pay' }]);
    expect('paramSchema' in res.data.customActions![0]).toBe(false);
  });
});

describe('under enforce, every door refuses invalid params before the handler runs', () => {
  let calls: unknown[];

  beforeEach(() => {
    calls = [];
    setDefaultParamValidationMode('enforce');
  });

  it('control — the executor component action, gated before this change, still refuses through the extracted gate', async () => {
    const registry = new UIBridgeRegistry();
    const executor = new DefaultActionExecutor(registry);
    registry.registerComponent('cmp', {
      name: 'Cmp',
      actions: [{ ...schemaAction('pay', calls) }],
    });

    const res = await executor.executeComponentAction('cmp', {
      action: 'pay',
      params: BAD_PARAMS,
    });

    expect(res.success).toBe(false);
    expect(res.failureDetails?.errorCode).toBe('UB-ACTION-REJECTED');
    expect(calls).toEqual([]);
  });

  it('the HTTP route refuses an invalid element action before the handler runs', async () => {
    // How an agent reaches an element action: POST /control/element/:id/action.
    const registry = new UIBridgeRegistry();
    const handlers = createHandlers(registry, new DefaultActionExecutor(registry));
    const el = document.createElement('div');
    document.body.appendChild(el);
    registry.registerElement('wallet', el, {
      type: 'custom',
      customActions: { pay: schemaAction('pay', calls) },
    });

    const res = (await handlers.executeElementAction('wallet', {
      action: 'pay',
      params: BAD_PARAMS,
    })) as {
      success: boolean;
      code?: string;
      data?: { failureDetails?: { errorCode?: string } };
    };

    expect(res.success).toBe(false);
    expect(res.code).toBe('UB-ACTION-REJECTED');
    expect(res.data?.failureDetails?.errorCode).toBe('UB-ACTION-REJECTED');
    expect(calls).toEqual([]);
  });

  it('door 1 — the executor element custom action, at the precedence seam', async () => {
    const registry = new UIBridgeRegistry();
    const executor = new DefaultActionExecutor(registry);
    const el = document.createElement('div');
    document.body.appendChild(el);
    registry.registerElement('wallet', el, {
      type: 'custom',
      customActions: { pay: schemaAction('pay', calls) },
    });

    const res = await executor.executeAction('wallet', { action: 'pay', params: BAD_PARAMS });

    expect(res.success).toBe(false);
    expect(res.failureDetails?.errorCode).toBe('UB-ACTION-REJECTED');
    // Hoisted like a handler's typed code, as both native executors do.
    expect(res.code).toBe('UB-ACTION-REJECTED');
    expect(res.failureDetails?.invalidParams?.map((i) => i.path).sort()).toEqual([
      'amount',
      'bogus',
    ]);
    expect(calls).toEqual([]);

    // The control: valid params reach the handler on the same door.
    const ok = await executor.executeAction('wallet', { action: 'pay', params: { amount: 2 } });
    expect(ok.success).toBe(true);
    expect(calls).toEqual([{ amount: 2 }]);
  });

  // The `default:` arm of `performAction`'s switch is defence in depth: from
  // `executeAction` the early verb gate and the precedence seam resolve the
  // same registration, and `action-executor.verbParity.test.ts` pins every
  // built-in verb to a case, so no public call reaches it. Its one entrance is
  // `performAction` handed a registration that lacks the action while the
  // node's FIRST registration (what `findByDOMElement` returns) carries it.
  it('door 2 — the executor default arm, entered directly since no public call reaches it', async () => {
    const registry = new UIBridgeRegistry();
    const executor = new DefaultActionExecutor(registry);
    const el = document.createElement('div');
    makeVisible(el);
    document.body.appendChild(el);
    registry.registerElement('wallet-owner', el, {
      type: 'custom',
      customActions: { pay: schemaAction('pay', calls) },
    });
    registry.registerElement('wallet-alias', el, { type: 'custom' });
    const alias = registry.getElement('wallet-alias');
    // The moved verb function, on the executor's own context (element access
    // reaches the private field without widening the executor's type).
    await expect(
      performAction(executor['ctx'], el, 'pay', BAD_PARAMS, alias, {}, () => {})
    ).rejects.toMatchObject({
      refusal: { errorCode: 'UB-ACTION-REJECTED' },
    });
    expect(calls).toEqual([]);
  });

  it('door 3 — the executor geometry element', async () => {
    const registry = new UIBridgeRegistry();
    const executor = new DefaultActionExecutor(registry);
    registry.registerElement('plot-1', makeSceneHost(), {
      geometry: () => reading(),
      customActions: { pay: schemaAction('pay', calls) },
    });

    const res = await executor.executeAction('plot-1', { action: 'pay', params: BAD_PARAMS });

    expect(res.success).toBe(false);
    expect(res.failureDetails?.errorCode).toBe('UB-ACTION-REJECTED');
    expect(calls).toEqual([]);
  });

  it('door 4 — the relay geometry element', async () => {
    getGlobalRegistry().registerElement('plot-1', makeSceneHost(), {
      geometry: () => reading(),
      customActions: { pay: schemaAction('pay', calls) },
    });

    const res = await relay('plot-1', { action: 'pay', params: BAD_PARAMS });

    expect(res.success).toBe(false);
    expect(res.failureDetails?.errorCode).toBe('UB-ACTION-REJECTED');
    expect(res.code).toBe('UB-ACTION-REJECTED');
    expect(res.failureDetails?.invalidParams?.map((i) => i.path).sort()).toEqual([
      'amount',
      'bogus',
    ]);
    expect(calls).toEqual([]);
  });

  it('door 5 — the relay DOM custom action', async () => {
    const el = document.createElement('div');
    makeVisible(el);
    document.body.appendChild(el);
    getGlobalRegistry().registerElement('wallet', el, {
      type: 'custom',
      customActions: { pay: schemaAction('pay', calls) },
    });

    const res = await relay('wallet', { action: 'pay', params: BAD_PARAMS });

    expect(res.success).toBe(false);
    expect(res.failureDetails?.errorCode).toBe('UB-ACTION-REJECTED');
    expect(res.code).toBe('UB-ACTION-REJECTED');
    expect(calls).toEqual([]);
  });

  it('door 6 — the in-core native executor element custom action', async () => {
    const registry = new NativeUIBridgeRegistry();
    const unmounted: RefObject<NativeElementRef> = { current: null };
    registry.registerElement('wallet', unmounted, {
      type: 'button',
      actions: ['press'],
      customActions: { pay: schemaAction('pay', calls) },
    });
    const nativeExecutor = new DefaultNativeActionExecutor(registry);

    const res = await nativeExecutor.executeAction('wallet', { action: 'pay', params: BAD_PARAMS });

    expect(res.success).toBe(false);
    expect(res.code).toBe('UB-ACTION-REJECTED');
    expect(calls).toEqual([]);
  });
});

describe('under warn, and on a schema fault', () => {
  it('runs the handler under warn, and the warning names the action', async () => {
    setDefaultParamValidationMode('warn');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const calls: unknown[] = [];
    const registry = new UIBridgeRegistry();
    const executor = new DefaultActionExecutor(registry);
    registry.registerElement('plot-1', makeSceneHost(), {
      geometry: () => reading(),
      customActions: { pay: schemaAction('pay', calls) },
    });

    const res = await executor.executeAction('plot-1', { action: 'pay', params: BAD_PARAMS });

    expect(res.success).toBe(true);
    expect(calls).toEqual([BAD_PARAMS]);
    const lines = warn.mock.calls.map((c) => String(c[0]));
    expect(lines.some((l) => l.startsWith('[ui-bridge] Action "pay" on element "plot-1"'))).toBe(
      true
    );
  });

  it('answers UB-VALIDATION-ERROR for a schema it cannot evaluate, under enforce', async () => {
    setDefaultParamValidationMode('enforce');
    const calls: unknown[] = [];
    const registry = new UIBridgeRegistry();
    const executor = new DefaultActionExecutor(registry);
    const el = document.createElement('div');
    document.body.appendChild(el);
    registry.registerElement('wallet', el, {
      type: 'custom',
      customActions: {
        pay: {
          ...schemaAction('pay', calls),
          paramSchema: explodingSchema(),
        },
      },
    });

    const res = await executor.executeAction('wallet', { action: 'pay', params: { amount: 1 } });

    expect(res.success).toBe(false);
    expect(res.failureDetails?.errorCode).toBe('UB-VALIDATION-ERROR');
    expect(res.error).toBe(
      'Action "pay" on element "wallet": its declared paramSchema could not be evaluated (schema exploded).'
    );
    expect(calls).toEqual([]);
  });

  it('answers UB-VALIDATION-ERROR on the relay too, for a schema it cannot evaluate', async () => {
    setDefaultParamValidationMode('enforce');
    const calls: unknown[] = [];
    const el = document.createElement('div');
    makeVisible(el);
    document.body.appendChild(el);
    getGlobalRegistry().registerElement('wallet', el, {
      type: 'custom',
      customActions: { pay: { ...schemaAction('pay', calls), paramSchema: explodingSchema() } },
    });

    const res = await relay('wallet', { action: 'pay', params: { amount: 1 } });

    expect(res.success).toBe(false);
    expect(res.failureDetails?.errorCode).toBe('UB-VALIDATION-ERROR');
    expect(res.failureDetails?.context).toEqual({
      action: 'pay',
      paramSchemaFault: 'schema exploded',
    });
    expect(calls).toEqual([]);
  });
});
