/**
 * The direct server handlers (`createHandlers`, the in-process HTTP door) on
 * geometry-backed elements — plan
 * `2026-12-05-ui-bridge-scene-adapter-for-webgl-worlds`, Phase 1 (D1).
 *
 * The server materializes registry rows itself (`materializeElements`) and
 * reads `RegisteredElement.element` in its find projection, its element-state
 * projection, its React-state and state-styles reads, its semantic-search role,
 * its form discovery (`getForms`) and both wait routes. A geometry element (a
 * 3D entity drawn in a canvas) shares its host canvas with every entity of its
 * scene, so each of those reads must take nothing about the entity off the
 * canvas. The host fixture's own reads are distinctive
 * (`core/__fixtures__/geometry-scene.ts`), so a read that falls through to the
 * canvas fails a literal assertion here.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHandlers, type RegistryLike } from './handlers';
import type { WaitForElementByConditionRequest, WaitForElementRequest } from './types';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import { createActionExecutor } from '../control/action-executor';
import type { CustomAction } from '../core/types';
import { READING_STATE_RECT, makeSceneHost, reading } from '../core/__fixtures__/geometry-scene';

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

const click: CustomAction = { id: 'click', handler: () => 'clicked' };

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

describe('server handlers — geometry-backed elements', () => {
  let host: HTMLCanvasElement;

  beforeEach(() => {
    resetGlobalRegistry();
    host = makeSceneHost();
    host.textContent = 'fallback text';
  });

  afterEach(() => {
    resetGlobalRegistry();
    document.body.innerHTML = '';
  });

  it('materializes a geometry row from its registration and reading, never from the canvas', async () => {
    getGlobalRegistry().registerElement('plot-1', host, {
      geometry: () => reading(),
      label: 'Red cube',
      role: 'button',
    });
    getGlobalRegistry().registerElement('plot-off', host, {
      geometry: () => reading({ rect: null, visible: false, inViewport: false }),
    });

    const res = await makeHandlers().getElement('plot-1');
    const row = res.data as unknown as Record<string, unknown>;

    expect(res.success).toBe(true);
    expect(row.tagName).toBe('geometry');
    expect(row.role).toBe('button');
    expect(row.accessibleName).toBe('Red cube');
    expect(row.ariaLabel).toBeUndefined();
    expect(row.title).toBeUndefined();
    expect(row.text).toBeUndefined();
    expect(row.bbox).toEqual({ x: 100, y: 50, width: 40, height: 30 });
    expect(row.visible).toBe(true);
    expect((row.state as { rect: unknown }).rect).toEqual(READING_STATE_RECT);

    const off = (await makeHandlers().getElement('plot-off')).data as unknown as Record<
      string,
      unknown
    >;
    expect(off.bbox).toBeUndefined();
    expect(off.visible).toBe(false);
  });

  it('materializes a geometry row without measuring the host canvas', async () => {
    getGlobalRegistry().registerElement('plot-m', host, { geometry: () => reading() });
    const hostLayoutReads = vi.spyOn(host, 'getBoundingClientRect');

    const row = (await makeHandlers().getElement('plot-m')).data as unknown as { bbox: unknown };

    expect(row.bbox).toEqual({ x: 100, y: 50, width: 40, height: 30 });
    expect(hostLayoutReads).toHaveBeenCalledTimes(0);
  });

  it('find projects nothing off the canvas for a geometry row', async () => {
    getGlobalRegistry().registerElement('plot-f', host, { geometry: () => reading() });

    const res = await makeHandlers().find({ attributes: ['aria-label'], skipSettle: true });
    const rows = res.data?.elements ?? [];
    const row = rows.find((e) => e.id === 'plot-f');

    expect(row?.tagName).toBe('geometry');
    expect(row?.projection).toEqual(UNMEASURED_ARIA_LABEL);
  });

  it('getElementState answers the reading and projects nothing off the canvas', async () => {
    getGlobalRegistry().registerElement('plot-s', host, { geometry: () => reading() });

    const res = await makeHandlers().getElementState('plot-s', undefined, {
      attributes: 'aria-label',
    });
    const data = res.data as Record<string, unknown>;

    expect(res.success).toBe(true);
    expect(data.rect).toEqual(READING_STATE_RECT);
    expect(data.projection).toEqual(UNMEASURED_ARIA_LABEL);
  });

  it("getElementReactState never reads the canvas's React internals", async () => {
    (host as unknown as Record<string, unknown>)['__reactProps$scene'] = { 'data-world': 'city' };
    getGlobalRegistry().registerElement('plot-r', host, { geometry: () => reading() });

    const res = await makeHandlers().getElementReactState('plot-r');

    expect(res.success).toBe(true);
    expect(res.data).toEqual({
      props: {},
      fiberState: [],
      componentName: undefined,
      note: 'Geometry element (a 3D entity drawn in a canvas): it has no DOM node, so no React internals are reachable from it',
    });
  });

  it('getElementStateStyles refuses: there is no node to force a state on', async () => {
    getGlobalRegistry().registerElement('plot-ss', host, { geometry: () => reading() });

    const res = await makeHandlers().getElementStateStyles('plot-ss', { states: ['hover'] });

    expect(res.success).toBe(false);
    expect(res.error).toBe(
      'Element plot-ss is a geometry element (a 3D entity drawn in a canvas): it has no DOM node of its own to read'
    );
  });

  it("aiSemanticSearch filters and reports a geometry row's registered role, never the canvas's", async () => {
    getGlobalRegistry().registerElement('plot-q', host, {
      geometry: () => reading(),
      label: 'Red cube',
      role: 'button',
    });
    const handlers = makeHandlers();
    const ids = async (role: string) =>
      (await handlers.aiSemanticSearch({ query: 'Red cube', role })).data!.results.map(
        (r) => r.element.id
      );

    expect(await ids('button')).toEqual(['plot-q']);
    expect(await ids('img')).toEqual([]);
  });

  it("getForms lists a form's own DOM field and submit button, never a geometry row drawn inside it", async () => {
    const form = document.createElement('form');
    const email = document.createElement('input');
    email.type = 'email';
    const send = document.createElement('button');
    send.type = 'submit';
    send.textContent = 'Send';
    form.append(email, send);
    document.body.appendChild(form);
    // The scene is drawn inside the form; its fallback text reads like a submit button's.
    form.appendChild(host);
    host.textContent = 'Submit order';
    const reg = getGlobalRegistry();
    reg.registerElement('order-form', form, { type: 'form', label: 'Order' });
    reg.registerElement('email-field', email, { type: 'input', label: 'Email' });
    reg.registerElement('plot-field', host, { type: 'input', geometry: () => reading() });
    // Registered before the DOM button, so a host read would pick it first.
    reg.registerElement('plot-submit', host, { type: 'button', geometry: () => reading() });
    reg.registerElement('send-button', send, { type: 'button', label: 'Send' });

    const res = await makeHandlers().getForms();

    expect(res.success).toBe(true);
    const forms = res.data!.forms;
    expect(forms.map((f) => [f.id, f.fields.map((field) => field.id), f.submitButton])).toEqual([
      ['order-form', ['email-field'], 'send-button'],
    ]);
  });

  describe('waitForElementByCondition', () => {
    beforeEach(() => {
      host.style.display = 'none';
      getGlobalRegistry().registerElement('plot-w', host, {
        geometry: () => reading(),
        customActions: { click },
      });
      getGlobalRegistry().registerElement('plot-hidden', host, {
        geometry: () => reading({ visible: false, visibilityReason: 'hidden' }),
        customActions: { click },
      });
    });

    const matched = async (request: Omit<WaitForElementByConditionRequest, 'timeout_ms'>) => {
      const res = await makeHandlers().waitForElementByCondition({
        timeout_ms: 100,
        ...request,
      });
      const data = res.data as { matched: boolean; element?: { id: string } };
      return data.matched ? data.element!.id : null;
    };

    it('matches tag and title against the entity, never the canvas', async () => {
      expect(await matched({ selector: { type: 'geometry', id: 'plot-w' } })).toBe('plot-w');
      expect(await matched({ selector: { type: 'canvas' } })).toBeNull();
      expect(await matched({ selector: { title: 'scene title' } })).toBeNull();
    });

    it('decides visible, clickable and text-matches from the reading, never the canvas', async () => {
      // The canvas is display:none; the reading is visible.
      expect(await matched({ selector: { id: 'plot-w' }, condition: 'visible' })).toBe('plot-w');
      expect(await matched({ selector: { id: 'plot-hidden' }, condition: 'visible' })).toBeNull();
      expect(await matched({ selector: { id: 'plot-w' }, condition: 'clickable' })).toBe('plot-w');
      expect(await matched({ selector: { id: 'plot-hidden' }, condition: 'clickable' })).toBeNull();
      expect(
        await matched({
          selector: { id: 'plot-w' },
          condition: 'text-matches',
          text_match: 'fallback',
        })
      ).toBeNull();
    });
  });

  describe('waitForElementRegistered', () => {
    const wait = async (request: Omit<WaitForElementRequest, 'pollMs' | 'timeoutMs'>) =>
      (await makeHandlers().waitForElementRegistered({ pollMs: 50, timeoutMs: 100, ...request }))
        .data as { element?: { id: string }; reason?: string; closestMatch?: { id: string } };

    it("reports a closest match by the entity's own identity, never the canvas's", async () => {
      getGlobalRegistry().registerElement('plot-cm', host, {
        geometry: () => reading({ rect: null, visible: false, inViewport: false }),
      });

      const byCanvas = await wait({
        predicate: { testId: 'scene-canvas' },
        requirement: 'visible',
      });
      expect([byCanvas.reason, byCanvas.closestMatch]).toEqual(['timeout', undefined]);
      const byId = await wait({ predicate: { id: 'plot-cm' }, requirement: 'has-layout' });
      expect([byId.reason, byId.closestMatch?.id]).toEqual(['timeout', 'plot-cm']);
    });

    it("matches the entity's own identity and reading, never the canvas", async () => {
      host.style.display = 'none';
      getGlobalRegistry().registerElement('plot-v', host, {
        geometry: () => reading(),
        label: 'Red cube',
      });
      getGlobalRegistry().registerElement('plot-null', host, {
        geometry: () => reading({ rect: null, visible: false, inViewport: false }),
      });

      expect((await wait({ predicate: { testId: 'scene-canvas' } })).reason).toBe('timeout');
      expect((await wait({ predicate: { label: 'scene' } })).reason).toBe('timeout');
      expect((await wait({ predicate: { label: 'red cube' } })).element?.id).toBe('plot-v');
      expect(
        (await wait({ predicate: { id: 'plot-v' }, requirement: 'visible' })).element?.id
      ).toBe('plot-v');
      host.style.display = '';
      expect(
        (await wait({ predicate: { id: 'plot-null' }, requirement: 'has-layout' })).reason
      ).toBe('timeout');
    });
  });
});
