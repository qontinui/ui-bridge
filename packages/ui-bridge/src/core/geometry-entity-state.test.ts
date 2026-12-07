/**
 * Geometry rows carry an `entityKind` and honour a disabled overlay — plan
 * `2026-12-06-game-bridge-followups-scene-adapter`, Phase 7 (F14, D12).
 *
 * - `registerElement(…, { geometry, entityKind })` stores the kind raw and
 *   serves it as the row's `entityKind`, scrubbed by the host's §4.6 verdict
 *   exactly where `label` is: the row and the `element:registered` event.
 * - `POST /control/find` with `entityKind` keeps only rows whose served kind
 *   equals it, on every find path (the direct server, the executor, the
 *   relay). A DOM row never matches, and neither does a redacted one.
 * - A geometry entry whose overlay reads `enabled: false` is refused its custom
 *   actions and pointer verbs before any handler runs, at both doors.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getGlobalRegistry, resetGlobalRegistry } from './registry';
import { REDACTED_VALUE } from './redaction';
import type { BridgeEvent, CustomAction } from './types';
import { makeSceneHost, reading } from './__fixtures__/geometry-scene';
import { createHandlers, type RegistryLike } from '../server/handlers';
import { createActionExecutor, DefaultActionExecutor } from '../control/action-executor';
import { executeCommand, type BridgeAccess } from '../react/commandHandlers';

function registryLike(): RegistryLike {
  const reg = getGlobalRegistry();
  return {
    getAllElements: () => reg.getAllElements(),
    getElement: (id) => reg.getElement(id),
    getAllComponents: () => reg.getAllComponents(),
    getComponent: (id) => reg.getComponent(id),
    createSnapshot: () => reg.createSnapshot() as ReturnType<RegistryLike['createSnapshot']>,
  };
}

function makeHandlers() {
  return createHandlers(registryLike(), createActionExecutor(getGlobalRegistry()), {
    consoleCapture: null as never,
  });
}

const emptyBridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

type Row = { id: string; entityKind?: string };

function recordingAction(id: string, calls: unknown[]): CustomAction {
  return {
    id,
    handler: (params?: unknown) => {
      calls.push(params ?? null);
      return { ok: id };
    },
  };
}

/** Rows a find path returned, by id. */
const ids = (rows: Row[]) => rows.map((r) => r.id).sort();

describe('geometry rows — entityKind', () => {
  let host: HTMLCanvasElement;

  beforeEach(() => {
    resetGlobalRegistry();
    host = makeSceneHost();
  });

  afterEach(() => {
    resetGlobalRegistry();
    document.body.innerHTML = '';
  });

  /** Two plots, one road, one geometry row with no kind, and a DOM button. */
  function populate(on: HTMLElement = host): void {
    const reg = getGlobalRegistry();
    reg.registerElement('scene:city:plot-1', on, {
      geometry: () => reading(),
      label: 'Plot 1',
      entityKind: 'plot',
    });
    reg.registerElement('scene:city:plot-2', on, {
      geometry: () => reading(),
      label: 'Plot 2',
      entityKind: 'plot',
    });
    reg.registerElement('scene:city:road-1', on, {
      geometry: () => reading(),
      label: 'Road 1',
      entityKind: 'road',
    });
    reg.registerElement('scene:city:untyped', on, { geometry: () => reading() });
    const button = document.createElement('button');
    button.textContent = 'plot';
    document.body.appendChild(button);
    reg.registerElement('dom-plot', button, { label: 'plot' });
  }

  it('POST /control/find with { entityKind: "plot" } returns only the plot rows', async () => {
    populate();

    const res = await makeHandlers().find({ entityKind: 'plot', skipSettle: true });
    const rows = (res.data as { elements: Row[] }).elements;

    expect(res.success).toBe(true);
    expect(ids(rows)).toEqual(['scene:city:plot-1', 'scene:city:plot-2']);
    expect(rows.map((r) => r.entityKind)).toEqual(['plot', 'plot']);
  });

  it('matches exactly: a case or a prefix difference is no match', async () => {
    populate();
    for (const entityKind of ['Plot', 'plo', 'plots']) {
      const res = await makeHandlers().find({ entityKind, skipSettle: true });
      expect((res.data as { elements: Row[] }).elements).toEqual([]);
    }
  });

  it('filters the same way on the executor and the relay find paths', async () => {
    populate();

    const executor = new DefaultActionExecutor(getGlobalRegistry());
    const viaExecutor = await executor.find({ entityKind: 'road' });
    expect(ids(viaExecutor.elements as Row[])).toEqual(['scene:city:road-1']);
    expect((viaExecutor.elements as Row[])[0]?.entityKind).toBe('road');

    const viaRelay = (await executeCommand(
      'find',
      { entityKind: 'road', skipSettle: true },
      emptyBridge
    )) as { elements: Row[] };
    expect(ids(viaRelay.elements)).toEqual(['scene:city:road-1']);
    expect(viaRelay.elements[0]?.entityKind).toBe('road');
  });

  it('serves the row field on a geometry row only', () => {
    populate();
    const rows = getGlobalRegistry().createSnapshot().elements as unknown as Row[];
    const byId = new Map(rows.map((r) => [r.id, r]));

    expect(byId.get('scene:city:plot-1')?.entityKind).toBe('plot');
    expect(byId.get('scene:city:untyped')).not.toHaveProperty('entityKind');
    expect(byId.get('dom-plot')).not.toHaveProperty('entityKind');
  });

  it('ignores entityKind on a DOM registration', () => {
    const button = document.createElement('button');
    document.body.appendChild(button);
    const entry = getGlobalRegistry().registerElement('dom', button, { entityKind: 'plot' });
    expect(entry).not.toHaveProperty('entityKind');
  });

  describe('under a data-bridge-redact host', () => {
    let redacted: HTMLCanvasElement;

    beforeEach(() => {
      const boundary = document.createElement('div');
      boundary.setAttribute('data-bridge-redact', 'true');
      document.body.appendChild(boundary);
      redacted = makeSceneHost(boundary);
    });

    it('serves [REDACTED] in the row and in the element:registered event', () => {
      const events: BridgeEvent[] = [];
      getGlobalRegistry().on('element:registered', (e) => events.push(e));

      populate(redacted);

      const rows = getGlobalRegistry().createSnapshot().elements as unknown as Row[];
      expect(rows.find((r) => r.id === 'scene:city:plot-1')?.entityKind).toBe(REDACTED_VALUE);
      const registered = events.find((e) => (e.data as { id?: string }).id === 'scene:city:plot-1');
      expect((registered?.data as { entityKind?: string }).entityKind).toBe(REDACTED_VALUE);
      // The stored value stays raw: only what leaves the registry is scrubbed.
      expect(getGlobalRegistry().getElement('scene:city:plot-1')?.entityKind).toBe('plot');
    });

    it('a find by kind matches no redacted row, on any path, the sentinel included', async () => {
      populate(redacted);

      for (const entityKind of ['plot', REDACTED_VALUE]) {
        const direct = await makeHandlers().find({ entityKind, skipSettle: true });
        expect((direct.data as { elements: Row[] }).elements).toEqual([]);

        const viaExecutor = await new DefaultActionExecutor(getGlobalRegistry()).find({
          entityKind,
        });
        expect(viaExecutor.elements).toEqual([]);

        const viaRelay = (await executeCommand(
          'find',
          { entityKind, skipSettle: true },
          emptyBridge
        )) as { elements: Row[] };
        expect(viaRelay.elements).toEqual([]);
      }
    });

    it('serves [REDACTED] on every find row', async () => {
      populate(redacted);
      const res = await makeHandlers().find({ skipSettle: true });
      const plot = (res.data as { elements: Row[] }).elements.find(
        (r) => r.id === 'scene:city:plot-1'
      );
      expect(plot?.entityKind).toBe(REDACTED_VALUE);
    });
  });
});

describe('geometry rows — disabled', () => {
  let host: HTMLCanvasElement;

  beforeEach(() => {
    resetGlobalRegistry();
    host = makeSceneHost();
  });

  afterEach(() => {
    resetGlobalRegistry();
    document.body.innerHTML = '';
  });

  function disabledPlot(calls: unknown[]): void {
    getGlobalRegistry().registerElement('plot-d', host, {
      geometry: () => reading(),
      entityKind: 'plot',
      customActions: { select: recordingAction('select', calls) },
    });
    getGlobalRegistry().refreshElement('plot-d', { enabled: false, disabled: true });
  }

  it('reads enabled: false through the overlay', () => {
    disabledPlot([]);
    const state = getGlobalRegistry().getElement('plot-d')?.getState();
    expect([state?.enabled, state?.disabled]).toEqual([false, true]);
  });

  it('is refused at the executor door before the handler runs: a custom action and a pointer verb', async () => {
    const calls: unknown[] = [];
    disabledPlot(calls);

    for (const action of ['select', 'click', 'hover']) {
      const res = await makeHandlers().executeElementAction('plot-d', { action });
      const failure = res.data as unknown as {
        success: boolean;
        failureDetails?: { errorCode?: string; context?: Record<string, unknown> };
      };
      expect(res.success, action).toBe(false);
      expect(failure.failureDetails?.errorCode, action).toBe('UB-ELEM-DISABLED');
      expect(failure.failureDetails?.context?.entityDisabled, action).toBe(true);
    }
    expect(calls).toEqual([]);

    // The control: enabled again, the same custom action runs.
    getGlobalRegistry().refreshElement('plot-d', { enabled: true, disabled: false });
    const ok = await makeHandlers().executeElementAction('plot-d', { action: 'select' });
    expect(ok.success).toBe(true);
    expect(calls).toEqual([null]);
  });

  it('is refused at the relay door before the handler runs: a custom action and a pointer verb', async () => {
    const calls: unknown[] = [];
    disabledPlot(calls);

    for (const action of ['select', 'click', 'doubleClick']) {
      const res = (await executeCommand(
        'executeElementAction',
        { id: 'plot-d', request: { action } },
        emptyBridge
      )) as { success: boolean; failureDetails?: { errorCode?: string } };
      expect(res.success, action).toBe(false);
      expect(res.failureDetails?.errorCode, action).toBe('ELEMENT_NOT_ENABLED');
    }
    expect(calls).toEqual([]);

    getGlobalRegistry().refreshElement('plot-d', { enabled: true, disabled: false });
    const ok = (await executeCommand(
      'executeElementAction',
      { id: 'plot-d', request: { action: 'select' } },
      emptyBridge
    )) as { success: boolean };
    expect(ok.success).toBe(true);
    expect(calls).toEqual([null]);
  });

  it('keeps the element-kind refusal for a non-pointer built-in verb on a disabled entity', async () => {
    disabledPlot([]);
    const res = (await executeCommand(
      'executeElementAction',
      { id: 'plot-d', request: { action: 'focus' } },
      emptyBridge
    )) as { success: boolean; failureDetails?: { errorCode?: string } };
    expect(res.failureDetails?.errorCode).toBe('UNSUPPORTED_ACTION');
  });
});
