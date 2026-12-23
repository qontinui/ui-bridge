/**
 * `DefaultActionExecutor` on geometry-backed elements — plan
 * `2026-12-05-ui-bridge-scene-adapter-for-webgl-worlds`, Phase 1 (D1).
 *
 * A geometry element (a 3D entity drawn in a canvas) registers on the canvas
 * it is drawn in, which every entity of its scene shares. The executor must
 * treat the entity as its own target: built-in DOM verbs are the typed
 * element-kind refusal and never reach the canvas, its custom actions run
 * their handlers, and every precondition, wait and reported state comes from
 * the entity's reading, never from the canvas. The host fixture's own reads
 * are distinctive (`core/__fixtures__/geometry-scene.ts`), so a read that
 * falls through to the canvas fails a literal assertion here.
 *
 * Plan core test 12 ("the find pass returns every geometry element on a host,
 * each with its own state, and action-target resolution on a geometry element
 * does not resolve to the host canvas") is the `find()` test below.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UIBridgeRegistry } from '../core/registry';
import type { CustomAction, ElementState, GeometryReading } from '../core/types';
import { READING_STATE_RECT, makeSceneHost, reading } from '../core/__fixtures__/geometry-scene';
import { DefaultActionExecutor } from './action-executor';
import { GEOMETRY_POINTER_VERBS } from '../core/geometry-element';
import { __resetForcedPseudoStateForTest, getForcedPseudoState } from './forced-hover';
import {
  type HostRecord,
  buttonUpRecords,
  pressRecords,
  recordAt,
  CLASHING_FIELDS,
  MARKED_SEQUENCES,
  POINTER_SEQUENCES,
  POINTER_TARGET,
  expectedAtTarget,
  withMarks,
  makePointerHost,
  type HostEvent,
} from '../core/__fixtures__/geometry-pointer';
import type { FindRequest } from './types';

/** A custom action whose handler records its params and answers `answer`. */
function recordingAction(
  id: string,
  calls: unknown[],
  answer: unknown = { ok: id },
  onRun?: () => void
): CustomAction {
  return {
    id,
    handler: (params?: unknown) => {
      calls.push(params);
      onRun?.();
      return answer;
    },
  };
}

/** The state a default reading maps to, with `extra` on top. */
function readingState(extra: Partial<ElementState> = {}): ElementState {
  return {
    visible: true,
    enabled: true,
    disabled: false,
    ariaDisabled: false,
    focused: false,
    ariaBusy: false,
    rect: { ...READING_STATE_RECT },
    inViewport: true,
    ...extra,
  };
}

describe('DefaultActionExecutor — geometry-backed elements', () => {
  let registry: UIBridgeRegistry;
  let executor: DefaultActionExecutor;
  let host: HTMLCanvasElement;
  /** Every pointer, mouse and click event the host canvas received. */
  let hostEvents: string[];

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    executor = new DefaultActionExecutor(registry);
    host = makeSceneHost();
    hostEvents = [];
    for (const type of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'focus']) {
      host.addEventListener(type, () => hostEvents.push(type));
    }
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  describe('executeAction', () => {
    it('refuses a built-in verb with the typed element-kind refusal and never touches the canvas', async () => {
      const calls: unknown[] = [];
      registry.registerElement('plot-1', host, {
        geometry: () => reading(),
        customActions: { select: recordingAction('select', calls) },
      });

      const res = await executor.executeAction('plot-1', { action: 'click' });

      expect(res.success).toBe(false);
      expect(res.error).toBe(
        'click is not supported on a geometry element (a 3D entity drawn in a canvas) — ' +
          'it has no DOM node; only its custom actions dispatch (select).'
      );
      expect(res.failureDetails?.errorCode).toBe('UB-ACTION-FAILED');
      expect(res.failureDetails?.context?.refusal).toBe('element-kind');
      expect(res.elementResolution?.strategy).toBe('registry-id');
      expect(hostEvents).toEqual([]);
      expect(calls).toEqual([]);
    });

    it('names no custom actions when the entity declares none', async () => {
      registry.registerElement('plot-bare', host, { geometry: () => reading() });
      const res = await executor.executeAction('plot-bare', { action: 'focus' });
      expect(res.error).toBe(
        'focus is not supported on a geometry element (a 3D entity drawn in a canvas) — ' +
          'it has no DOM node; only its custom actions dispatch, and it declares none.'
      );
      expect(hostEvents).toEqual([]);
    });

    it("dispatches one of its own custom actions to its handler and reports the reading's state", async () => {
      const calls: unknown[] = [];
      registry.registerElement('plot-2', host, {
        geometry: () => reading(),
        customActions: { select: recordingAction('select', calls, { picked: 'plot-2' }) },
      });

      const res = await executor.executeAction('plot-2', {
        action: 'select',
        params: { additive: true },
      });

      expect(res.success).toBe(true);
      expect(res.result).toEqual({ picked: 'plot-2' });
      expect(calls).toEqual([{ additive: true }]);
      expect(res.elementState).toEqual(readingState());
      expect(hostEvents).toEqual([]);
    });

    it('refuses a custom action when the reading says hidden, and reports the reading as the failure state', async () => {
      const calls: unknown[] = [];
      registry.registerElement('plot-3', host, {
        geometry: () => reading({ visible: false, visibilityReason: 'hidden' }),
        customActions: { select: recordingAction('select', calls) },
      });

      const res = await executor.executeAction('plot-3', { action: 'select' });

      expect(res.success).toBe(false);
      expect(res.error).toBe('element is not visible (hidden); select was not dispatched');
      expect(res.failureDetails?.errorCode).toBe('UB-ELEM-NOT-VISIBLE');
      expect(res.failureDetails?.visibilityReason).toBe('hidden');
      expect(res.elementState).toEqual(
        readingState({ visible: false, visibilityReason: 'hidden' })
      );
      expect(calls).toEqual([]);
    });

    it('takes its preconditions from the reading: a display:none, aria-disabled canvas does not stop it', async () => {
      host.style.display = 'none';
      const calls: unknown[] = [];
      registry.registerElement('plot-4', host, {
        geometry: () => reading(),
        customActions: { select: recordingAction('select', calls) },
      });

      const res = await executor.executeAction('plot-4', { action: 'select' });

      expect(res.success).toBe(true);
      expect(calls).toEqual([undefined]);
    });

    it('still dispatches to an occluded or off-screen entity, as a DOM custom action does', async () => {
      const calls: unknown[] = [];
      registry.registerElement('plot-occ', host, {
        geometry: () =>
          reading({ visible: false, visibilityReason: 'occluded', occludedBy: 'div.hud' }),
        customActions: { select: recordingAction('select', calls) },
      });
      const res = await executor.executeAction('plot-occ', { action: 'select' });
      expect(res.success).toBe(true);
      expect(calls).toEqual([undefined]);
    });

    it('waits on the reading, not the canvas', async () => {
      // Not rendered by the reading (`hidden`) — the one reading the action
      // gate refuses — while the canvas itself is visible.
      registry.registerElement('plot-wait-off', host, {
        geometry: () => reading({ visible: false, visibilityReason: 'hidden' }),
        customActions: { select: recordingAction('select', []) },
      });
      const timedOut = await executor.executeAction('plot-wait-off', {
        action: 'select',
        waitOptions: { visible: true, timeout: 60, interval: 10 },
      });
      expect(timedOut.success).toBe(false);
      expect(timedOut.failureDetails?.errorCode).toBe('UB-ACTION-TIMEOUT');
      expect(timedOut.elementState).toEqual(
        readingState({ visible: false, visibilityReason: 'hidden' })
      );

      // The converse: the canvas is display:none and aria-disabled, the
      // reading is visible and enabled — the wait is met at once.
      host.style.display = 'none';
      const calls: unknown[] = [];
      registry.registerElement('plot-wait-on', host, {
        geometry: () => reading(),
        customActions: { select: recordingAction('select', calls) },
      });
      const met = await executor.executeAction('plot-wait-on', {
        action: 'select',
        waitOptions: { visible: true, enabled: true, timeout: 60, interval: 10 },
      });
      expect(met.success).toBe(true);
      expect(calls).toEqual([undefined]);
    });

    it('pins no state overlay after the action: the next read is the live reading', async () => {
      // `select` is a mutation verb, so a DOM row would get an overlay pinned
      // from the post-action read. A geometry row must not: its state is its
      // reader's, read live every time.
      let occluded = false;
      registry.registerElement('plot-6', host, {
        geometry: () =>
          occluded
            ? reading({ visible: false, visibilityReason: 'occluded', occludedBy: 'div.hud' })
            : reading(),
        customActions: {
          select: recordingAction('select', [], 'ok', () => {
            occluded = true;
          }),
        },
      });

      const res = await executor.executeAction('plot-6', { action: 'select' });
      expect(res.success).toBe(true);
      expect(res.elementState?.visible).toBe(false);

      occluded = false;
      expect(registry.getElement('plot-6')!.getState()).toEqual(readingState());
    });
  });

  describe('drag', () => {
    it('refuses a geometry drag source before anything is dispatched', async () => {
      registry.registerElement('plot-src', host, { geometry: () => reading() });
      const res = await executor.executeAction('plot-src', {
        action: 'drag',
        params: { targetPosition: { x: 5, y: 5 }, steps: 1, holdDelay: 0, releaseDelay: 0 },
      });
      expect(res.success).toBe(false);
      expect(res.failureDetails?.context?.refusal).toBe('element-kind');
      expect(hostEvents).toEqual([]);
    });

    it('refuses a geometry drop target before anything is dispatched', async () => {
      registry.registerElement('plot-drop', host, { geometry: () => reading() });
      const source = document.createElement('div');
      document.body.appendChild(source);
      registry.registerElement('drag-src', source, { type: 'button', label: 'Source' });
      const sourceEvents: string[] = [];
      for (const type of ['mousedown', 'pointerdown']) {
        source.addEventListener(type, () => sourceEvents.push(type));
      }

      const res = await executor.executeAction('drag-src', {
        action: 'drag',
        params: { target: { elementId: 'plot-drop' }, steps: 1, holdDelay: 0, releaseDelay: 0 },
      });

      expect(res.success).toBe(false);
      expect(res.error).toBe(
        'drag target plot-drop is a geometry element (a 3D entity drawn in a canvas): it has no DOM node to drop onto'
      );
      expect(res.failureDetails?.context?.refusal).toBe('element-kind');
      expect(sourceEvents).toEqual([]);
      expect(hostEvents).toEqual([]);
    });
  });

  describe('find', () => {
    it('12: returns every geometry element on a host, each with its own state; action-target resolution never resolves to the canvas', async () => {
      const rects = [
        { x: 10, y: 20, width: 30, height: 40 },
        { x: 200, y: 100, width: 50, height: 20 },
        { x: 400, y: 300, width: 12, height: 12 },
      ];
      rects.forEach((rect, i) => {
        registry.registerElement(`plot-${i}`, host, {
          geometry: () => reading({ rect }),
          label: `Plot ${i}`,
          role: 'button',
        });
      });

      const found = await executor.find();
      const rows = found.elements.filter((e) => e.tagName === 'geometry');

      expect(rows.map((e) => e.id)).toEqual(['plot-0', 'plot-1', 'plot-2']);
      expect(rows.map((e) => e.state.rect)).toEqual([
        { x: 10, y: 20, width: 30, height: 40, top: 20, right: 40, bottom: 60, left: 10 },
        { x: 200, y: 100, width: 50, height: 20, top: 100, right: 250, bottom: 120, left: 200 },
        { x: 400, y: 300, width: 12, height: 12, top: 300, right: 412, bottom: 312, left: 400 },
      ]);
      expect(rows.map((e) => e.accessibleName)).toEqual(['Plot 0', 'Plot 1', 'Plot 2']);
      expect(rows.map((e) => e.role)).toEqual(['button', 'button', 'button']);
      // The reader is internal: stripped before the row is returned.
      expect(rows.filter((e) => 'geometry' in e || 'element' in e)).toEqual([]);
      // The canvas keeps its own scanned row, read off the canvas itself.
      expect(
        found.elements.filter((e) => e.tagName === 'canvas').map((e) => e.state.rect.width)
      ).toEqual([800]);

      expect(executor.probeActionTarget('plot-1')).toBeNull();
    });

    it('projects nothing off the canvas for a geometry row: every requested name is unmeasured', async () => {
      registry.registerElement('plot-p', host, { geometry: () => reading() });
      const found = await executor.find({ attributes: ['aria-label'] });

      const row = found.elements.find((e) => e.id === 'plot-p');
      expect(row?.projection).toEqual({
        unmeasured: [
          {
            kind: 'attribute',
            name: 'aria-label',
            code: 'capability_unavailable_in_build',
            detail: 'this row carries no DOM node to read an attribute from',
          },
        ],
        attributes: {},
      });
      const canvasRow = found.elements.find((e) => e.tagName === 'canvas');
      expect(canvasRow?.projection?.attributes).toEqual({ 'aria-label': 'Scene' });
    });

    it("matches a geometry row's role, test id, selector and text against the entity, never the canvas", async () => {
      host.textContent = 'fallback text';
      const wrap = document.createElement('div');
      wrap.id = 'scene-wrap';
      document.body.appendChild(wrap);
      wrap.appendChild(host);
      const elsewhere = document.createElement('div');
      elsewhere.id = 'elsewhere';
      elsewhere.appendChild(document.createElement('button'));
      document.body.appendChild(elsewhere);
      registry.registerElement('plot-c', host, {
        geometry: () => reading(),
        label: 'Red cube',
        role: 'button',
      });

      const plots = async (criteria: FindRequest) =>
        (await executor.find(criteria)).elements
          .map((e) => e.id)
          .filter((id) => id.startsWith('plot-'));

      expect(await plots({ role: 'img' })).toEqual([]);
      expect(await plots({ role: 'button' })).toEqual(['plot-c']);
      expect(await plots({ testId: 'scene-canvas' })).toEqual([]);
      expect(await plots({ selector: 'canvas' })).toEqual([]);
      expect(await plots({ text: 'fallback' })).toEqual([]);
      expect(await plots({ text: 'Red cube' })).toEqual(['plot-c']);
      // Containment is the one host read a geometry row keeps: an entity
      // drawn in a canvas lies wherever its canvas lies.
      expect(await plots({ root: '#scene-wrap' })).toEqual(['plot-c']);
      expect(await plots({ root: '#elsewhere' })).toEqual([]);
    });
  });

  describe('waitFor', () => {
    it('waits on the reading, never on the canvas', async () => {
      registry.registerElement('plot-w', host, {
        geometry: () =>
          reading({ visible: false, inViewport: false, visibilityReason: 'off-screen' }),
      });
      const missed = await executor.waitFor('plot-w', { visible: true, timeout: 60, interval: 10 });
      expect(missed.met).toBe(false);
      expect(missed.state).toEqual(
        readingState({ visible: false, inViewport: false, visibilityReason: 'off-screen' })
      );

      host.style.display = 'none';
      registry.registerElement('plot-w2', host, { geometry: () => reading() });
      const met = await executor.waitFor('plot-w2', {
        visible: true,
        enabled: true,
        timeout: 60,
        interval: 10,
      });
      expect(met.met).toBe(true);
      expect(met.state).toEqual(readingState());
    });
  });

  describe('fillForm', () => {
    it('refuses a geometry field rather than typing into the canvas', async () => {
      registry.registerElement('plot-f', host, { geometry: () => reading() });
      const res = await executor.fillForm({ fields: { 'plot-f': 'typed' } });
      expect(res).toEqual({
        success: false,
        filledCount: 0,
        errorCount: 1,
        fields: {
          'plot-f': {
            success: false,
            error:
              'Element plot-f is a geometry element (a 3D entity drawn in a canvas) and has no form field to fill',
          },
        },
      });
      expect(hostEvents).toEqual([]);
    });
  });

  describe('error-impact snapshot', () => {
    it("never counts the canvas's disabled or error-boundary state as an entity's", () => {
      host.classList.add('error-boundary');
      registry.registerElement('scene-canvas', host, {});
      registry.registerElement('plot-s', host, { geometry: () => reading() });

      // Element access reaches the private reader without widening the executor's type.
      const snap = executor['captureUIStateSnapshot']();

      expect([...snap.elementIds].sort()).toEqual(['plot-s', 'scene-canvas']);
      expect([...snap.disabledIds]).toEqual(['scene-canvas']);
      expect([...snap.errorBoundaryElements]).toEqual(['scene-canvas']);
    });
  });
});

describe('geometry readings the executor reports are never defaults', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('a reader that throws is unmeasured in the failure state, not visible', async () => {
    const registry = new UIBridgeRegistry();
    const executor = new DefaultActionExecutor(registry);
    const host = makeSceneHost();
    const reader = (): GeometryReading => {
      throw new Error('scene torn down');
    };
    registry.registerElement('plot-x', host, {
      geometry: reader,
      customActions: { select: recordingAction('select', []) },
    });
    // `state: { visible: true }` asks the reading's own `visible`; the
    // `visible` condition alone asks the action gate, which an unmeasured
    // entity passes, as its custom action dispatches.
    const res = await executor.executeAction('plot-x', {
      action: 'select',
      waitOptions: { state: { visible: true }, timeout: 40, interval: 10 },
    });
    expect(res.success).toBe(false);
    expect(res.elementState).toEqual({
      visible: false,
      enabled: true,
      disabled: false,
      ariaDisabled: false,
      focused: false,
      ariaBusy: false,
      rect: { x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0 },
      visibilityReason: 'unmeasured',
    });
  });
});

/**
 * Pointer verbs on an entity row (plan
 * `2026-12-06-game-bridge-followups-scene-adapter` Phase 1, D4): a row whose
 * registration carries a `pointerTarget` reader takes the six pointer verbs on
 * its host canvas, at the point the reader answers, through the executor's own
 * DOM verb path; a reader refusal dispatches nothing.
 */
describe('DefaultActionExecutor — geometry pointer verbs', () => {
  let registry: UIBridgeRegistry;
  let executor: DefaultActionExecutor;
  let host: HTMLCanvasElement;
  let events: HostEvent[];
  let records: HostRecord[];

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    executor = new DefaultActionExecutor(registry);
    ({ host, events, records } = makePointerHost());
  });

  afterEach(async () => {
    // Backstop: a held-click test installs fake timers at the press.
    vi.useRealTimers();
    await __resetForcedPseudoStateForTest();
    document.body.innerHTML = '';
  });

  for (const verb of GEOMETRY_POINTER_VERBS) {
    it(`${verb} delivers its sequence on the host at the reader's point and reports it`, async () => {
      const asked: string[] = [];
      registry.registerElement('plot-p', host, {
        geometry: () => reading(),
        pointerTarget: (v) => {
          asked.push(v);
          return { ok: true, ...POINTER_TARGET, detail: { sample: 'centre' } };
        },
      });

      const res = await executor.executeAction('plot-p', {
        action: verb,
        params: { holdMs: 1000 },
      });

      expect(res.success).toBe(true);
      expect(asked).toEqual([verb]);
      expect(events).toEqual(expectedAtTarget(verb));
      expect(res.pointerTarget).toEqual({ ...POINTER_TARGET, detail: { sample: 'centre' } });
    });
  }

  it.each(['click', 'hoverClick'])(
    '%s is judged by the reader alone, not refused for a cover over the canvas',
    async (verb) => {
      const cover = document.createElement('div');
      document.body.append(cover);
      const real = document.elementFromPoint;
      document.elementFromPoint = () => cover;
      try {
        registry.registerElement('plot-c', host, {
          geometry: () => reading(),
          pointerTarget: () => ({ ok: true, ...POINTER_TARGET }),
        });
        const res = await executor.executeAction('plot-c', { action: verb });
        expect(res.success, res.error).toBe(true);
        expect(events.map((e) => e.type)).toContain('click');
      } finally {
        document.elementFromPoint = real;
        cover.remove();
      }
    }
  );

  it("a reader refusal answers success: false with the reader's code, and dispatches nothing", async () => {
    registry.registerElement('plot-r', host, {
      geometry: () => reading(),
      pointerTarget: () => ({
        ok: false,
        code: 'entity_occluded',
        message: 'every candidate point is covered',
        fields: { by: 'occluder-wall' },
      }),
    });

    const res = await executor.executeAction('plot-r', { action: 'click' });

    expect(res.success).toBe(false);
    expect(res.code).toBe('entity_occluded');
    expect(res.error).toBe('every candidate point is covered');
    expect(res.failureDetails?.context).toMatchObject({
      refusal: 'geometry-pointer',
      code: 'entity_occluded',
      by: 'occluder-wall',
    });
    expect(res.pointerTarget).toBeUndefined();
    expect(events).toEqual([]);
  });

  it('a custom action named click still runs its handler, and the reader is never asked', async () => {
    const calls: unknown[] = [];
    let asked = 0;
    registry.registerElement('plot-c', host, {
      geometry: () => reading(),
      customActions: { click: recordingAction('click', calls, { handled: true }) },
      pointerTarget: () => {
        asked += 1;
        return { ok: true, ...POINTER_TARGET };
      },
    });

    const res = await executor.executeAction('plot-c', { action: 'click', params: { a: 1 } });

    expect(res.success).toBe(true);
    expect(res.result).toEqual({ handled: true });
    expect(calls).toEqual([{ a: 1 }]);
    expect(asked).toBe(0);
    expect(events).toEqual([]);
  });

  it('a row without a reader keeps the element-kind refusal', async () => {
    registry.registerElement('plot-n', host, { geometry: () => reading() });

    const res = await executor.executeAction('plot-n', { action: 'click' });

    expect(res.success).toBe(false);
    expect(res.failureDetails?.context?.refusal).toBe('element-kind');
    expect(events).toEqual([]);
  });

  it("a reader field named action, refusal or code never overwrites the door's own marker", async () => {
    registry.registerElement('plot-x', host, {
      geometry: () => reading(),
      pointerTarget: () => ({
        ok: false,
        code: 'entity_occluded',
        message: 'every candidate point is covered',
        fields: { ...CLASHING_FIELDS },
      }),
    });

    const res = await executor.executeAction('plot-x', { action: 'click' });

    expect(res.success).toBe(false);
    expect(res.code).toBe('entity_occluded');
    expect(res.failureDetails?.context).toMatchObject({
      action: 'click',
      refusal: 'geometry-pointer',
      code: 'entity_occluded',
      by: 'occluder-wall',
    });
    expect(events).toEqual([]);
  });

  for (const verb of GEOMETRY_POINTER_VERBS) {
    it(`a geometry ${verb} with params.modifiers carries them on every dispatched event, at the reader's point`, async () => {
      const seen: Array<{
        type: string;
        x: number;
        y: number;
        shift: boolean;
        ctrl: boolean;
        alt: boolean;
        meta: boolean;
      }> = [];
      // A type a verb repeats (doubleClick's two clicks) gets one listener.
      for (const type of new Set(POINTER_SEQUENCES[verb])) {
        host.addEventListener(type, (e) => {
          if (e.target !== host) return;
          const m = e as MouseEvent;
          seen.push({
            type,
            x: m.clientX,
            y: m.clientY,
            shift: m.shiftKey,
            ctrl: m.ctrlKey,
            alt: m.altKey,
            meta: m.metaKey,
          });
        });
      }
      registry.registerElement('plot-mod', host, {
        geometry: () => reading(),
        pointerTarget: () => ({ ok: true, ...POINTER_TARGET }),
      });

      const res = await executor.executeAction('plot-mod', {
        action: verb,
        params: { holdMs: 1000, modifiers: { shift: true } },
      });

      expect(res.success).toBe(true);
      expect(seen).toEqual(
        expectedAtTarget(verb).map((e) => ({
          ...e,
          shift: true,
          ctrl: false,
          alt: false,
          meta: false,
        }))
      );
    });
  }

  it("the reader's point overrides a caller-supplied position", async () => {
    registry.registerElement('plot-pos', host, {
      geometry: () => reading(),
      pointerTarget: () => ({ ok: true, ...POINTER_TARGET }),
    });

    const res = await executor.executeAction('plot-pos', {
      action: 'click',
      params: { position: { x: 1, y: 1 } },
    });

    expect(res.success).toBe(true);
    expect(events).toEqual(expectedAtTarget('click'));
  });

  it("the caller's other params are kept: click with clickCount 2 sends the dblclick", async () => {
    registry.registerElement('plot-cc', host, {
      geometry: () => reading(),
      pointerTarget: () => ({ ok: true, ...POINTER_TARGET }),
    });

    const res = await executor.executeAction('plot-cc', {
      action: 'click',
      params: { clickCount: 2 },
    });

    expect(res.success).toBe(true);
    expect(events).toEqual(expectedAtTarget('doubleClick'));
  });

  for (const verb of GEOMETRY_POINTER_VERBS) {
    it(`${verb} runs the reader's beforeDispatch immediately before each event group it dispatches`, async () => {
      const { mark, types } = withMarks(events);
      registry.registerElement('plot-m', host, {
        geometry: () => reading(),
        pointerTarget: () => ({ ok: true, ...POINTER_TARGET, beforeDispatch: mark }),
      });

      const res = await executor.executeAction('plot-m', {
        action: verb,
        params: { holdMs: 1000 },
      });

      expect(res.success).toBe(true);
      expect(types()).toEqual(MARKED_SEQUENCES[verb]);
    });
  }

  it('a held click runs the hook again only once the hold has elapsed, right before the release', async () => {
    // Fake timers installed at the press, so only the hold is virtual: the
    // hold is the `setTimeout` scheduled right after the press, and the order
    // is decided by advancing virtual time, never by wall-clock slack.
    try {
      const HOLD = 40;
      const at: string[] = [];
      registry.registerElement('plot-h', host, {
        geometry: () => reading(),
        pointerTarget: () => ({
          ok: true,
          ...POINTER_TARGET,
          beforeDispatch: () => at.push('mark'),
        }),
      });
      let pressed!: () => void;
      const press = new Promise<void>((resolve) => (pressed = resolve));
      host.addEventListener('pointerdown', () => {
        at.push('press');
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        pressed();
      });
      host.addEventListener('pointerup', () => at.push('release'));

      const pending = executor.executeAction('plot-h', {
        action: 'click',
        params: { holdDuration: HOLD },
      });
      await press;
      expect(at).toEqual(['mark', 'press']);

      await vi.advanceTimersByTimeAsync(HOLD - 1);
      expect(at).toEqual(['mark', 'press']);

      await vi.advanceTimersByTimeAsync(1);
      expect(at).toEqual(['mark', 'press', 'mark', 'release']);
      await vi.runAllTimersAsync();
      expect((await pending).success).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a hook that throws before the first release sends only its button-up pair, and the click fails', async () => {
    let calls = 0;
    registry.registerElement('plot-tr', host, {
      geometry: () => reading(),
      pointerTarget: () => ({
        ok: true,
        ...POINTER_TARGET,
        beforeDispatch: () => {
          calls += 1;
          if (calls === 2) throw new Error('scene gone');
        },
      }),
    });

    const res = await executor.executeAction('plot-tr', { action: 'doubleClick' });

    expect(res.success).toBe(false);
    // The press was not left down, nothing activated, no second press followed.
    expect(records).toEqual([...pressRecords(1), ...buttonUpRecords(1)]);
    expect(calls).toBe(2);
  });

  it('a hook that throws before the second release sends the first click whole, then the second press and only its button-up pair', async () => {
    let calls = 0;
    registry.registerElement('plot-tr4', host, {
      geometry: () => reading(),
      pointerTarget: () => ({
        ok: true,
        ...POINTER_TARGET,
        beforeDispatch: () => {
          calls += 1;
          if (calls === 4) throw new Error('scene gone');
        },
      }),
    });

    const res = await executor.executeAction('plot-tr4', { action: 'doubleClick' });

    expect(res.success).toBe(false);
    expect(records).toEqual([
      ...pressRecords(1),
      recordAt('pointerup', 0, 0),
      recordAt('mouseup', 0, 1),
      recordAt('click', 0, 1),
      ...pressRecords(2),
      ...buttonUpRecords(2),
    ]);
    expect(events.filter((e) => e.type === 'click')).toHaveLength(1);
    expect(events.some((e) => e.type === 'dblclick')).toBe(false);
    expect(calls).toBe(4);
  });

  // A regression pin for the pre-press path: a hook throwing before the
  // click's first press. It held before the release-path changes too.
  it('hoverClick with a hook that always throws sends the enter chain and no press, and fails', async () => {
    registry.registerElement('plot-ta', host, {
      geometry: () => reading(),
      pointerTarget: () => ({
        ok: true,
        ...POINTER_TARGET,
        beforeDispatch: () => {
          throw new Error('scene gone');
        },
      }),
    });

    const res = await executor.executeAction('plot-ta', {
      action: 'hoverClick',
      params: { holdMs: 1000 },
    });

    expect(res.success).toBe(false);
    expect(events).toEqual(expectedAtTarget('hover'));
  });

  for (const verb of ['hover', 'hoverClick'] as const) {
    it(`${verb} with a throwing beforeDispatch still sends the enter chain`, async () => {
      registry.registerElement('plot-t', host, {
        geometry: () => reading(),
        pointerTarget: () => ({
          ok: true,
          ...POINTER_TARGET,
          beforeDispatch: () => {
            throw new Error('scene gone');
          },
        }),
      });

      await executor.executeAction('plot-t', { action: verb, params: { holdMs: 1000 } });

      expect(events.slice(0, POINTER_SEQUENCES.hover.length)).toEqual(expectedAtTarget('hover'));
    });
  }

  it('a reader refusal keeps a held hover', async () => {
    registry.registerElement('plot-held', host, {
      geometry: () => reading(),
      pointerTarget: () => ({ ok: true, ...POINTER_TARGET }),
    });
    registry.registerElement('plot-refused', host, {
      geometry: () => reading(),
      pointerTarget: () => ({
        ok: false,
        code: 'entity_occluded',
        message: 'every candidate point is covered',
      }),
    });
    const hovered = await executor.executeAction('plot-held', {
      action: 'hover',
      params: { holdMs: 5000 },
    });
    expect(hovered.success).toBe(true);
    const held = getForcedPseudoState();
    expect(held).not.toBeNull();

    const res = await executor.executeAction('plot-refused', { action: 'click' });

    expect([res.success, res.code]).toEqual([false, 'entity_occluded']);
    expect(getForcedPseudoState()?.holdId).toBe(held?.holdId);
  });

  it('a row registered with a reader and no actions advertises the six pointer verbs', () => {
    const withReader = registry.registerElement('plot-a', host, {
      geometry: () => reading(),
      pointerTarget: () => ({ ok: true, ...POINTER_TARGET }),
    });
    const without = registry.registerElement('plot-b', host, { geometry: () => reading() });

    expect(withReader.actions).toEqual([
      'click',
      'doubleClick',
      'rightClick',
      'middleClick',
      'hover',
      'hoverClick',
    ]);
    expect(without.actions).toEqual([]);
    expect(() =>
      registry.registerElement('dom-x', document.createElement('div'), {
        pointerTarget: () => ({ ok: true, x: 0, y: 0 }),
      })
    ).toThrow(/pass it with geometry/);
  });
});
