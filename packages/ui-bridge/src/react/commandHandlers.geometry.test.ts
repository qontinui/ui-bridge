/**
 * The relay command handlers on geometry-backed elements — plan
 * `2026-12-05-ui-bridge-scene-adapter-for-webgl-worlds`, Phase 1 (D1).
 *
 * The relay (`executeCommand`, the path qontinui-web and the runner's WS route
 * drive) is a second, separate implementation of every element read and
 * action. A geometry element (a 3D entity drawn in a canvas) registers on the
 * canvas every entity of its scene shares, so each relay read must take the
 * entity's identity from its registration and its state from its reading, and
 * no action may land on the canvas. The host fixture's own reads are
 * distinctive (`core/__fixtures__/geometry-scene.ts`), so a read that falls
 * through to the canvas fails a literal assertion here.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executeCommand, type BridgeAccess } from './commandHandlers';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import { enableDevControls, resetDevControlsForTest } from '../core/dev-controls';
import type { CustomAction } from '../core/types';
import { READING_STATE_RECT, makeSceneHost, reading } from '../core/__fixtures__/geometry-scene';
import { GEOMETRY_POINTER_VERBS } from '../core/geometry-element';
import { __resetForcedPseudoStateForTest, getForcedPseudoState } from '../control/forced-hover';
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

/** What `getPageSummary` handed the summary generator, per call: id and tag. */
const { summaryInputs } = vi.hoisted(() => ({
  summaryInputs: [] as Array<Array<{ id: string; tagName: string }>>,
}));

// A pass-through wrapper: the summary is generated as before, and the rows it
// was generated from are recorded, because the summary itself reads `tagName`
// only to detect a table.
vi.mock('../ai/summary-generator', async (importOriginal) => {
  const original = await importOriginal<typeof import('../ai/summary-generator')>();
  return {
    ...original,
    generatePageSummary: (...args: Parameters<typeof original.generatePageSummary>) => {
      summaryInputs.push(args[0].map((e) => ({ id: e.id, tagName: e.tagName })));
      return original.generatePageSummary(...args);
    },
  };
});

const emptyBridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

/** The no-DOM-node message every own-node read answers with (`geometryNoNodeMessage`). */
function noNode(id: string): string {
  return `Element ${id} is a geometry element (a 3D entity drawn in a canvas): it has no DOM node of its own to read`;
}

const UNMEASURED_ARIA_LABEL = {
  unmeasured: [
    {
      kind: 'attribute',
      name: 'aria-label',
      code: 'capability_unavailable_in_build',
      detail: 'this row carries no DOM node to read an attribute from',
    },
  ],
  attributes: {},
};

function recordingAction(id: string, calls: unknown[], answer: unknown = { ok: id }): CustomAction {
  return {
    id,
    handler: (params?: unknown) => {
      calls.push(params);
      return answer;
    },
  };
}

type Loose = Record<string, unknown> & {
  success?: boolean;
  error?: string;
  code?: string;
  failureDetails?: { errorCode?: string; context?: Record<string, unknown> };
};

async function run(action: string, payload: Record<string, unknown>): Promise<Loose> {
  return (await executeCommand(action, payload, emptyBridge)) as Loose;
}

describe('relay executeCommand — geometry-backed elements', () => {
  let host: HTMLCanvasElement;
  /** Every pointer, mouse, click and focus event the host canvas received. */
  let hostEvents: string[];

  beforeEach(() => {
    resetGlobalRegistry();
    host = makeSceneHost();
    hostEvents = [];
    for (const type of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'focus']) {
      host.addEventListener(type, () => hostEvents.push(type));
    }
  });

  afterEach(() => {
    resetDevControlsForTest();
    resetGlobalRegistry();
    document.body.innerHTML = '';
  });

  describe('executeElementAction', () => {
    it('refuses a built-in verb with the typed element-kind refusal and never touches the canvas', async () => {
      const calls: unknown[] = [];
      getGlobalRegistry().registerElement('plot-1', host, {
        geometry: () => reading(),
        customActions: { select: recordingAction('select', calls) },
      });

      const res = await run('executeElementAction', { id: 'plot-1', request: { action: 'click' } });

      expect(res.success).toBe(false);
      expect(res.error).toBe(
        'click is not supported on a geometry element (a 3D entity drawn in a canvas) — ' +
          'it has no DOM node; only its custom actions dispatch (select).'
      );
      expect(res.failureDetails?.errorCode).toBe('UNSUPPORTED_ACTION');
      expect(res.failureDetails?.context).toEqual({ action: 'click', refusal: 'element-kind' });
      expect(hostEvents).toEqual([]);
      expect(calls).toEqual([]);
    });

    it('dispatches one of its own custom actions to its handler', async () => {
      const calls: unknown[] = [];
      getGlobalRegistry().registerElement('plot-2', host, {
        geometry: () => reading(),
        customActions: { select: recordingAction('select', calls, { picked: 'plot-2' }) },
      });

      const res = await run('executeElementAction', {
        id: 'plot-2',
        request: { action: 'select', params: { additive: true } },
      });

      expect(res.success).toBe(true);
      expect(res.action).toBe('select');
      expect(res.elementId).toBe('plot-2');
      expect(res.result).toEqual({ picked: 'plot-2' });
      expect(calls).toEqual([{ additive: true }]);
      expect(hostEvents).toEqual([]);
    });

    it('refuses a custom action when the reading says hidden, though the canvas is visible', async () => {
      const calls: unknown[] = [];
      getGlobalRegistry().registerElement('plot-3', host, {
        geometry: () => reading({ visible: false, visibilityReason: 'hidden' }),
        customActions: { select: recordingAction('select', calls) },
      });

      const res = await run('executeElementAction', {
        id: 'plot-3',
        request: { action: 'select' },
      });

      expect(res.success).toBe(false);
      expect(res.error).toBe('Element plot-3 exists but is not visible');
      expect(res.failureDetails?.errorCode).toBe('ELEMENT_NOT_VISIBLE');
      expect(calls).toEqual([]);
    });

    it('takes its preconditions from the reading: a display:none canvas does not stop it', async () => {
      host.style.display = 'none';
      const calls: unknown[] = [];
      getGlobalRegistry().registerElement('plot-4', host, {
        geometry: () => reading(),
        customActions: { select: recordingAction('select', calls) },
      });

      const res = await run('executeElementAction', {
        id: 'plot-4',
        request: { action: 'select' },
      });

      expect(res.success).toBe(true);
      expect(calls).toEqual([undefined]);
    });

    it("keeps a handler's typed error code, as the executor does", async () => {
      getGlobalRegistry().registerElement('plot-err', host, {
        geometry: () => reading(),
        customActions: {
          select: {
            id: 'select',
            handler: () => {
              throw Object.assign(new Error('entity gone'), { code: 'ENTITY_GONE', entity: 7 });
            },
          },
        },
      });

      const res = await run('executeElementAction', {
        id: 'plot-err',
        request: { action: 'select' },
      });

      expect(res.success).toBe(false);
      expect(res.error).toBe('Action failed: entity gone');
      expect(res.code).toBe('ENTITY_GONE');
      expect(res.failureDetails?.context).toEqual({
        action: 'select',
        code: 'ENTITY_GONE',
        entity: 7,
      });
    });

    it('refuses a geometry drop target before anything is dispatched', async () => {
      getGlobalRegistry().registerElement('plot-dt', host, { geometry: () => reading() });
      const handle = document.createElement('div');
      Object.defineProperty(handle, 'offsetParent', {
        configurable: true,
        get: () => document.body,
      });
      document.body.appendChild(handle);
      getGlobalRegistry().registerElement('el-handle', handle, { type: 'generic' });
      const handleEvents: string[] = [];
      for (const type of ['pointerdown', 'mousedown']) {
        handle.addEventListener(type, () => handleEvents.push(type));
      }

      const quick = { steps: 1, holdDelay: 0, releaseDelay: 0 };
      for (const request of [
        { action: 'drag', params: { target: { elementId: 'plot-dt' }, ...quick } },
        // The flat spelling: a `target` at the request root is a param too.
        { action: 'drag', target: { elementId: 'plot-dt' }, params: quick },
      ]) {
        const res = await run('executeElementAction', { id: 'el-handle', request });
        expect(res.success).toBe(false);
        expect(res.error).toBe(
          'drag target plot-dt is a geometry element (a 3D entity drawn in a canvas): it has no DOM node to drop onto'
        );
        expect(res.failureDetails?.context).toEqual({ action: 'drag', refusal: 'element-kind' });
      }
      expect(handleEvents).toEqual([]);
      expect(hostEvents).toEqual([]);
    });
  });

  describe('reads', () => {
    it('getElementState answers the reading and projects nothing off the canvas', async () => {
      getGlobalRegistry().registerElement('plot-s', host, { geometry: () => reading() });

      const res = await run('getElementState', { id: 'plot-s', attributes: ['aria-label'] });

      expect(res.id).toBe('plot-s');
      expect(res.rect).toEqual(READING_STATE_RECT);
      expect(res.isVisible).toBe(true);
      expect(res.isEnabled).toBe(true);
      expect(res.projection).toEqual(UNMEASURED_ARIA_LABEL);
    });

    it("getElementReactState never reads the canvas's React internals", async () => {
      (host as unknown as Record<string, unknown>)['__reactProps$scene'] = { 'data-world': 'city' };
      getGlobalRegistry().registerElement('plot-r', host, { geometry: () => reading() });

      const res = await run('getElementReactState', { id: 'plot-r' });

      expect(res).toEqual({
        props: {},
        fiberState: [],
        componentName: undefined,
        note: 'Geometry element (a 3D entity drawn in a canvas): it has no DOM node, so no React internals are reachable from it',
      });
    });

    it('find/discover rows take tag, role and name from the registration; projections are unmeasured', async () => {
      getGlobalRegistry().registerElement('plot-d', host, {
        geometry: () => reading(),
        label: 'Red cube',
        role: 'button',
      });

      const res = await run('discover', { attributes: ['aria-label'], skipSettle: true });
      const rows = res.elements as Array<Record<string, unknown>>;
      const row = rows.find((e) => e.id === 'plot-d');

      expect(row?.tagName).toBe('geometry');
      expect(row?.role).toBe('button');
      expect(row?.accessibleName).toBe('Red cube');
      expect(row?.projection).toEqual(UNMEASURED_ARIA_LABEL);

      const byRole = await run('find', { role: 'img', skipSettle: true });
      expect((byRole.elements as Array<{ id: string }>).map((e) => e.id)).toEqual([]);
    });

    it('getElementTree takes tag and text from the registration, never the canvas', async () => {
      host.textContent = 'fallback text';
      getGlobalRegistry().registerElement('plot-t', host, {
        geometry: () => reading(),
        label: 'Red cube',
      });
      getGlobalRegistry().registerElement('plot-u', host, { geometry: () => reading() });

      const res = await run('getElementTree', {});

      expect(res.tree).toEqual([
        { id: 'plot-t', tag: 'geometry', text: 'Red cube' },
        { id: 'plot-u', tag: 'geometry', text: 'plot-u' },
      ]);
    });

    it('getPageSummary hands the summary a row tagged geometry, not canvas', async () => {
      getGlobalRegistry().registerElement('plot-sum', host, {
        geometry: () => reading(),
        label: 'Red cube',
      });
      summaryInputs.length = 0;

      await run('getPageSummary', { skipSettle: true });

      expect(summaryInputs).toEqual([[{ id: 'plot-sum', tagName: 'geometry' }]]);
    });

    it('getElementStyles and getElementStateStyles refuse: there is no node to read', async () => {
      getGlobalRegistry().registerElement('plot-st', host, { geometry: () => reading() });

      const styles = await run('getElementStyles', { id: 'plot-st' });
      expect(styles).toEqual({
        success: false,
        error: noNode('plot-st'),
        code: 'UB-UNKNOWN-ERROR',
      });

      const stateStyles = await run('getElementStateStyles', { id: 'plot-st' });
      expect(stateStyles).toEqual({
        success: false,
        error: noNode('plot-st'),
        code: 'UB-UNKNOWN-ERROR',
      });
    });

    it('assert_element reads no attribute, class or text off the canvas', async () => {
      host.textContent = 'fallback text';
      getGlobalRegistry().registerElement('plot-as', host, { geometry: () => reading() });

      const res = await run('assert_element', {
        elementId: 'plot-as',
        spec: {
          visible: true,
          text: 'fallback text',
          attributes: { 'aria-label': 'Scene' },
          classList: { has: ['play-area'] },
        },
      });

      expect(res.passed).toBe(false);
      expect(res.checked).toBe(4);
      expect(res.failures).toEqual([
        { field: 'text', expected: 'fallback text', actual: '', kind: 'exact' },
        { field: 'attributes.aria-label', expected: 'Scene', actual: null, kind: 'exact' },
        { field: 'classList.has', expected: 'play-area', actual: '', kind: 'contains' },
      ]);
    });
  });

  describe('commands that would act on the canvas', () => {
    it('highlightElement refuses rather than outlining the canvas', async () => {
      getGlobalRegistry().registerElement('plot-h', host, { geometry: () => reading() });

      const res = await run('highlightElement', { id: 'plot-h' });

      expect(res).toEqual({
        success: false,
        error:
          'Element plot-h is a geometry element (a 3D entity drawn in a canvas): it has no DOM node to outline',
      });
      expect(host.style.outline).toBe('');
    });

    it('aiExecute refuses a built-in verb on a geometry best match and never clicks the canvas', async () => {
      getGlobalRegistry().registerElement('plot-ai', host, {
        geometry: () => reading(),
        label: 'Red cube',
        role: 'button',
      });

      const res = await run('aiExecute', { instruction: 'click Red cube', skipSettle: true });

      expect(res.success).toBe(false);
      expect(res.errorCode).toBe('UNSUPPORTED_ACTION');
      expect(res.error).toBe(
        'click is not supported on geometry element plot-ai (a 3D entity drawn in a canvas): ' +
          'it has no DOM node; invoke one of its custom actions instead'
      );
      expect(hostEvents).toEqual([]);
    });

    it('pageScroll names no container for a geometry element', async () => {
      const scrolls: unknown[] = [];
      host.scrollBy = ((options: ScrollToOptions) => {
        scrolls.push(options);
      }) as typeof host.scrollBy;
      getGlobalRegistry().registerElement('plot-sc', host, { geometry: () => reading() });

      const res = await run('pageScroll', { elementId: 'plot-sc', top: 40 });

      expect(res.success).toBe(false);
      expect(res.error).toBe('pageScroll container not found: plot-sc');
      expect(res.code).toBe('ELEMENT_NOT_FOUND');
      expect(scrolls).toEqual([]);
    });

    it('mediaOverride finds no media node behind a geometry element', async () => {
      enableDevControls('explicit');
      getGlobalRegistry().registerElement('plot-m', host, { geometry: () => reading() });

      const res = await run('mediaOverride', { elementId: 'plot-m', src: '/c.png' });

      expect(res.success).toBe(false);
      expect(res.code).toBe('TARGET_NOT_FOUND');
      expect(res.error).toBe('no registered element plot-m');
    });
  });

  describe('waits', () => {
    it('waitForElementRegistered matches the entity, never the canvas', async () => {
      host.style.display = 'none';
      getGlobalRegistry().registerElement('plot-v', host, { geometry: () => reading() });
      getGlobalRegistry().registerElement('plot-null', host, {
        geometry: () => reading({ rect: null, visible: false, inViewport: false }),
      });
      const wait = (payload: Record<string, unknown>) =>
        run('waitForElementRegistered', { pollMs: 50, timeoutMs: 100, ...payload });

      // The canvas's test id and aria-label are not the entity's.
      expect((await wait({ predicate: { testId: 'scene-canvas' } })).reason).toBe('timeout');
      expect((await wait({ predicate: { label: 'scene' } })).reason).toBe('timeout');
      // Nor do they make the entity the closest match of a wait that times out.
      const byCanvas = await wait({
        predicate: { testId: 'scene-canvas' },
        requirement: 'visible',
      });
      expect([byCanvas.reason, byCanvas.closestMatch]).toEqual(['timeout', undefined]);
      // Visible and laid out by the READING, although the canvas is display:none.
      const visible = await wait({ predicate: { id: 'plot-v' }, requirement: 'visible' });
      expect((visible.element as { id: string }).id).toBe('plot-v');
      const laidOut = await wait({ predicate: { id: 'plot-v' }, requirement: 'has-layout' });
      expect((laidOut.element as { id: string }).id).toBe('plot-v');
      // A null reading rect has no layout, whatever the canvas's 800x600.
      host.style.display = '';
      const noLayout = await wait({ predicate: { id: 'plot-null' }, requirement: 'has-layout' });
      expect(noLayout.reason).toBe('timeout');
      expect((noLayout.closestMatch as { id: string }).id).toBe('plot-null');
    });

    it('waitForElementByCondition matches tag, title and text against the entity', async () => {
      host.style.display = 'none';
      getGlobalRegistry().registerElement('plot-w', host, {
        geometry: () => reading(),
        customActions: { click: recordingAction('click', []) },
      });
      getGlobalRegistry().registerElement('plot-hidden', host, {
        geometry: () => reading({ visible: false, visibilityReason: 'hidden' }),
        customActions: { click: recordingAction('click', []) },
      });
      getGlobalRegistry().registerElement('plot-noclick', host, { geometry: () => reading() });
      const wait = (payload: Record<string, unknown>) =>
        run('waitForElementByCondition', { timeout_ms: 100, ...payload });
      const matchedId = (res: Loose) =>
        res.matched === true ? (res.element as { id: string }).id : null;

      expect(matchedId(await wait({ selector: { type: 'geometry', id: 'plot-w' } }))).toBe(
        'plot-w'
      );
      expect(matchedId(await wait({ selector: { type: 'canvas' } }))).toBeNull();
      expect(matchedId(await wait({ selector: { title: 'scene title' } }))).toBeNull();
      expect(
        matchedId(
          await wait({ selector: { id: 'plot-w' }, condition: 'text-matches', text_match: 'scene' })
        )
      ).toBeNull();
      // Visible by the reading although the canvas is display:none; hidden by
      // the reading whatever the canvas says.
      expect(matchedId(await wait({ selector: { id: 'plot-w' }, condition: 'visible' }))).toBe(
        'plot-w'
      );
      expect(
        matchedId(await wait({ selector: { id: 'plot-hidden' }, condition: 'visible' }))
      ).toBeNull();
      // Clickable exactly when its own `click` custom action would dispatch.
      expect(matchedId(await wait({ selector: { id: 'plot-w' }, condition: 'clickable' }))).toBe(
        'plot-w'
      );
      expect(
        matchedId(await wait({ selector: { id: 'plot-hidden' }, condition: 'clickable' }))
      ).toBeNull();
      expect(
        matchedId(await wait({ selector: { id: 'plot-noclick' }, condition: 'clickable' }))
      ).toBeNull();
    });
  });
});

/**
 * Pointer verbs on an entity row through the relay (plan
 * `2026-12-06-game-bridge-followups-scene-adapter` Phase 1, D4): the relay's own
 * pointer verbs on the host canvas at the reader's point.
 */
describe('relay executeCommand — geometry pointer verbs', () => {
  let host: HTMLCanvasElement;
  let events: HostEvent[];
  let records: HostRecord[];

  beforeEach(() => {
    resetGlobalRegistry();
    ({ host, events, records } = makePointerHost());
  });

  afterEach(async () => {
    // Backstop: a held-click test installs fake timers at the press.
    vi.useRealTimers();
    await __resetForcedPseudoStateForTest();
    resetGlobalRegistry();
    document.body.innerHTML = '';
  });

  for (const verb of GEOMETRY_POINTER_VERBS) {
    it(`${verb} delivers its sequence on the host at the reader's point and reports it`, async () => {
      const asked: string[] = [];
      getGlobalRegistry().registerElement('plot-p', host, {
        geometry: () => reading(),
        pointerTarget: (v) => {
          asked.push(v);
          return { ok: true, ...POINTER_TARGET, detail: { sample: 'grid', index: 3 } };
        },
      });

      const res = await run('executeElementAction', {
        id: 'plot-p',
        request: { action: verb, params: { holdMs: 1000 } },
      });

      expect(res.success).toBe(true);
      expect(asked).toEqual([verb]);
      expect(events).toEqual(expectedAtTarget(verb));
      expect(res.pointerTarget).toEqual({
        ...POINTER_TARGET,
        detail: { sample: 'grid', index: 3 },
      });
    });
  }

  it("a reader refusal answers success: false with the reader's code, and dispatches nothing", async () => {
    getGlobalRegistry().registerElement('plot-r', host, {
      geometry: () => reading(),
      pointerTarget: () => ({
        ok: false,
        code: 'entity_offscreen',
        message: 'the entity is outside the camera frustum',
      }),
    });

    const res = await run('executeElementAction', { id: 'plot-r', request: { action: 'click' } });

    expect(res.success).toBe(false);
    expect(res.code).toBe('entity_offscreen');
    expect(res.error).toBe('the entity is outside the camera frustum');
    expect(res.failureDetails?.context).toMatchObject({
      refusal: 'geometry-pointer',
      code: 'entity_offscreen',
    });
    expect(res.pointerTarget).toBeUndefined();
    expect(events).toEqual([]);
  });

  it('a custom action named click still runs its handler, and the reader is never asked', async () => {
    const calls: unknown[] = [];
    let asked = 0;
    getGlobalRegistry().registerElement('plot-c', host, {
      geometry: () => reading(),
      customActions: { click: recordingAction('click', calls, { handled: true }) },
      pointerTarget: () => {
        asked += 1;
        return { ok: true, ...POINTER_TARGET };
      },
    });

    const res = await run('executeElementAction', {
      id: 'plot-c',
      request: { action: 'click', params: { a: 1 } },
    });

    expect(res.success).toBe(true);
    expect(res.result).toEqual({ handled: true });
    expect(calls).toEqual([{ a: 1 }]);
    expect(asked).toBe(0);
    expect(events).toEqual([]);
  });

  it("a reader field named action, refusal or code never overwrites the door's own marker", async () => {
    getGlobalRegistry().registerElement('plot-x', host, {
      geometry: () => reading(),
      pointerTarget: () => ({
        ok: false,
        code: 'entity_occluded',
        message: 'every candidate point is covered',
        fields: { ...CLASHING_FIELDS },
      }),
    });

    const res = await run('executeElementAction', { id: 'plot-x', request: { action: 'click' } });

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
      getGlobalRegistry().registerElement('plot-mod', host, {
        geometry: () => reading(),
        pointerTarget: () => ({ ok: true, ...POINTER_TARGET }),
      });

      const res = await run('executeElementAction', {
        id: 'plot-mod',
        request: { action: verb, params: { holdMs: 1000, modifiers: { shift: true } } },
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
    getGlobalRegistry().registerElement('plot-pos', host, {
      geometry: () => reading(),
      pointerTarget: () => ({ ok: true, ...POINTER_TARGET }),
    });

    const res = await run('executeElementAction', {
      id: 'plot-pos',
      request: { action: 'click', params: { position: { x: 1, y: 1 } } },
    });

    expect(res.success).toBe(true);
    expect(events).toEqual(expectedAtTarget('click'));
  });

  it("the caller's other params are kept: click with clickCount 2 sends the dblclick", async () => {
    getGlobalRegistry().registerElement('plot-cc', host, {
      geometry: () => reading(),
      pointerTarget: () => ({ ok: true, ...POINTER_TARGET }),
    });

    const res = await run('executeElementAction', {
      id: 'plot-cc',
      request: { action: 'click', params: { clickCount: 2 } },
    });

    expect(res.success).toBe(true);
    expect(events).toEqual(expectedAtTarget('doubleClick'));
  });

  for (const verb of GEOMETRY_POINTER_VERBS) {
    it(`${verb} runs the reader's beforeDispatch immediately before each event group it dispatches`, async () => {
      const { mark, types } = withMarks(events);
      getGlobalRegistry().registerElement('plot-m', host, {
        geometry: () => reading(),
        pointerTarget: () => ({ ok: true, ...POINTER_TARGET, beforeDispatch: mark }),
      });

      const res = await run('executeElementAction', {
        id: 'plot-m',
        request: { action: verb, params: { holdMs: 1000 } },
      });

      expect(res.success).toBe(true);
      expect(types()).toEqual(MARKED_SEQUENCES[verb]);
    });
  }

  it('a held click runs the hook again only once the hold has elapsed, right before the release', async () => {
    // Fake timers installed at the press, so only the hold is virtual: the
    // hold is the `setTimeout` scheduled right after the press, and the order
    // is decided by advancing virtual time, never by wall-clock slack. (On
    // this door, fake timers installed before the action did not reach the
    // press within 50 zero-length timer advances: observed while writing
    // this test.)
    try {
      const HOLD = 40;
      const at: string[] = [];
      getGlobalRegistry().registerElement('plot-h', host, {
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

      const pending = run('executeElementAction', {
        id: 'plot-h',
        request: { action: 'click', params: { holdDuration: HOLD } },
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
    getGlobalRegistry().registerElement('plot-tr', host, {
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

    const res = await run('executeElementAction', {
      id: 'plot-tr',
      request: { action: 'doubleClick' },
    });

    expect(res.success).toBe(false);
    // The press was not left down, nothing activated, no second press followed.
    expect(records).toEqual([...pressRecords(1), ...buttonUpRecords(1)]);
    expect(calls).toBe(2);
  });

  it('a hook that throws before the second release sends the first click whole, then the second press and only its button-up pair', async () => {
    let calls = 0;
    getGlobalRegistry().registerElement('plot-tr4', host, {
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

    const res = await run('executeElementAction', {
      id: 'plot-tr4',
      request: { action: 'doubleClick' },
    });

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
    getGlobalRegistry().registerElement('plot-ta', host, {
      geometry: () => reading(),
      pointerTarget: () => ({
        ok: true,
        ...POINTER_TARGET,
        beforeDispatch: () => {
          throw new Error('scene gone');
        },
      }),
    });

    const res = await run('executeElementAction', {
      id: 'plot-ta',
      request: { action: 'hoverClick', params: { holdMs: 1000 } },
    });

    expect(res.success).toBe(false);
    expect(events).toEqual(expectedAtTarget('hover'));
  });

  for (const verb of ['hover', 'hoverClick'] as const) {
    it(`${verb} with a throwing beforeDispatch still sends the enter chain`, async () => {
      getGlobalRegistry().registerElement('plot-t', host, {
        geometry: () => reading(),
        pointerTarget: () => ({
          ok: true,
          ...POINTER_TARGET,
          beforeDispatch: () => {
            throw new Error('scene gone');
          },
        }),
      });

      await run('executeElementAction', {
        id: 'plot-t',
        request: { action: verb, params: { holdMs: 1000 } },
      });

      expect(events.slice(0, POINTER_SEQUENCES.hover.length)).toEqual(expectedAtTarget('hover'));
    });
  }

  it('a reader refusal keeps a held hover', async () => {
    getGlobalRegistry().registerElement('plot-held', host, {
      geometry: () => reading(),
      pointerTarget: () => ({ ok: true, ...POINTER_TARGET }),
    });
    getGlobalRegistry().registerElement('plot-refused', host, {
      geometry: () => reading(),
      pointerTarget: () => ({
        ok: false,
        code: 'entity_occluded',
        message: 'every candidate point is covered',
      }),
    });
    const hovered = await run('executeElementAction', {
      id: 'plot-held',
      request: { action: 'hover', params: { holdMs: 5000 } },
    });
    expect(hovered.success).toBe(true);
    const held = getForcedPseudoState();
    expect(held).not.toBeNull();

    const res = await run('executeElementAction', {
      id: 'plot-refused',
      request: { action: 'click' },
    });

    expect([res.success, res.code]).toEqual([false, 'entity_occluded']);
    expect(getForcedPseudoState()?.holdId).toBe(held?.holdId);
  });

  it('a clickable wait asks the reader and never runs its beforeDispatch', async () => {
    let asked = 0;
    let marks = 0;
    getGlobalRegistry().registerElement('plot-w', host, {
      geometry: () => reading(),
      pointerTarget: () => {
        asked += 1;
        return {
          ok: true,
          ...POINTER_TARGET,
          beforeDispatch: () => {
            marks += 1;
          },
        };
      },
    });

    const res = await run('waitForElementByCondition', {
      selector: { id: 'plot-w' },
      condition: 'clickable',
      timeout_ms: 100,
    });

    expect(res.matched).toBe(true);
    expect(asked).toBeGreaterThan(0);
    expect(marks).toBe(0);
    expect(events).toEqual([]);
  });

  it('a row without a reader keeps the element-kind refusal', async () => {
    getGlobalRegistry().registerElement('plot-n', host, { geometry: () => reading() });

    const res = await run('executeElementAction', { id: 'plot-n', request: { action: 'click' } });

    expect(res.success).toBe(false);
    expect(res.failureDetails?.context?.refusal).toBe('element-kind');
    expect(events).toEqual([]);
  });
});
