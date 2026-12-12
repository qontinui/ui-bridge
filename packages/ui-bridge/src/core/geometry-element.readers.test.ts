/**
 * The readers of `RegisteredElement.element` outside the registry and the
 * three transports, on geometry-backed elements — plan
 * `2026-12-05-ui-bridge-scene-adapter-for-webgl-worlds`, Phase 1 (D1).
 *
 * Each module here reads a row's `element`, which for a geometry element (a 3D
 * entity drawn in a canvas) is the host canvas its whole scene shares. Every
 * case pins the entity's own answer with a literal the host's distinctive
 * reads (`./__fixtures__/geometry-scene`) cannot produce, so a read that falls
 * through to the canvas fails here.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UIBridgeRegistry } from './registry';
import { applyCanonicalFindFilter, type CanonicalFindCriteria } from './find-filter';
import { UIQuery } from './query-builder';
import { isGeometryRow } from './geometry-element';
import { createSearchEngine } from '../ai/search-engine';
import type { AIDiscoveredElement, SearchCriteria } from '../ai/types';
import type { DiscoveredElement } from '../control/types';
import { AssertionExecutor } from '../ai/assertions';
import { captureResponsiveSnapshots } from '../ai/design-inspector';
import { DesignRequestError, designSnapshotOf, elementStylesOf } from '../specs/design-request';
import { collectDesignBatch } from '../specs/quality-request';
import { inferRegisteredStyleGuide } from '../specs/style-inference-request';
import { evaluateVisionAssertions } from '../vision/dom-assertions';
import { CentralTargetRegistry } from '../ctr/registry';
import { autoPopulateCtr } from '../ctr/auto-populate';
import {
  __resetForcedPseudoStateForTest,
  forcePseudoState,
  releaseForcedPseudoState,
  revealSourceOf,
} from '../control/forced-hover';
import { captureComponent } from '../control/component-capture';
import { registerMediaInRegistry } from '../react/media-discovery';
import { generateContentId, registerContentInRegistry } from '../react/content-discovery';
import { trackElementBbox } from '../react/bbox-tracker';
import { discoverForms } from '../ai/form-discovery';
import { makeSceneHost, reading } from './__fixtures__/geometry-scene';
import { makeRegisteredElement } from './__fixtures__/element-builders';
import { makeDOMRectList } from '../server/__fixtures__/dom-rect-list';
import type { RegisteredElement } from './types';

describe('geometry-backed elements — the readers outside the registry and transports', () => {
  let registry: UIBridgeRegistry;
  let host: HTMLCanvasElement;

  /** A `div#scene-wrap` holding the host canvas. */
  const wrapHost = (): HTMLDivElement => {
    const wrap = document.createElement('div');
    wrap.id = 'scene-wrap';
    document.body.appendChild(wrap);
    wrap.appendChild(host);
    return wrap;
  };

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    host = makeSceneHost();
    host.textContent = 'fallback text';
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  describe('the canonical find filter', () => {
    beforeEach(() => {
      registry.registerElement('plot-ff', host, {
        geometry: () => reading(),
        label: 'Red cube',
        role: 'button',
      });
    });

    const ids = (criteria: CanonicalFindCriteria) =>
      applyCanonicalFindFilter(registry.getAllElements(), criteria).map((r) => r.id);

    it('matches role, test id and selector against the entity, never the canvas', () => {
      expect(ids({ role: 'button' })).toEqual(['plot-ff']);
      expect(ids({ role: 'img' })).toEqual([]);
      expect(ids({ testId: 'scene-canvas' })).toEqual([]);
      expect(ids({ selector: 'canvas' })).toEqual([]);
    });

    it("matches text against the entity's own name, never the canvas's text", () => {
      expect(ids({ text: 'fallback' })).toEqual([]);
      expect(ids({ text: 'red cube' })).toEqual(['plot-ff']);
      // Root containment reads where the host lies: an entity is drawn there.
      expect(ids({ root: 'body' })).toEqual(['plot-ff']);
    });
  });

  describe('the search engine', () => {
    it("scores and reports an entity by its registration, never the canvas's tag, role or label", () => {
      registry.registerElement('plot-se', host, {
        geometry: () => reading(),
        label: 'Red cube',
        role: 'button',
      });
      const engine = createSearchEngine();
      engine.updateElements(registry.getAllElements());
      const hits = (criteria: SearchCriteria) =>
        engine.search(criteria).results.map((r) => r.element.id);

      expect(hits({ text: 'Red cube' })).toEqual(['plot-se']);
      expect(hits({ text: 'Scene' })).toEqual([]);
      expect(hits({ role: 'img' })).toEqual([]);
      const best = engine.search({ text: 'Red cube' }).results[0];
      expect(best?.element.tagName).toBe('geometry');
      expect(best?.element.role).toBe('button');
      expect(best?.element.accessibleName).toBe('Red cube');
    });

    it('decides containment in a geometry container by reader rects, never by the shared canvas', () => {
      registry.registerElement('plot-board', host, {
        geometry: () => reading({ rect: { x: 0, y: 0, width: 300, height: 300 } }),
        label: 'Board',
      });
      registry.registerElement('plot-in', host, {
        geometry: () => reading({ rect: { x: 10, y: 10, width: 20, height: 20 } }),
        label: 'Piece in',
      });
      registry.registerElement('plot-out', host, {
        geometry: () => reading({ rect: { x: 500, y: 500, width: 10, height: 10 } }),
        label: 'Piece out',
      });
      const engine = createSearchEngine();
      engine.updateElements(registry.getAllElements());

      const within = engine.search({ textContains: 'Piece', within: 'plot-board' });
      expect(within.results.map((r) => r.element.id)).toEqual(['plot-in']);
    });

    it('places an entity in the container its canvas is, like a node inside that canvas', () => {
      const page = document.createElement('section');
      page.setAttribute('aria-label', 'Page');
      document.body.appendChild(page);
      page.appendChild(host);
      host.setAttribute('role', 'region');
      host.setAttribute('aria-label', 'Map');
      // Fallback content inside the canvas: a DOM node drawn in the same region.
      const fallback = document.createElement('button');
      fallback.textContent = 'Zoom';
      host.appendChild(fallback);
      registry.registerElement('fallback-zoom', fallback, { type: 'button', label: 'Zoom' });
      registry.registerElement('plot-ctx', host, { geometry: () => reading(), label: 'Red cube' });
      // jsdom lays nothing out: without `includeHidden` the DOM node is filtered out.
      const engine = createSearchEngine({ includeHidden: true });
      engine.updateElements(registry.getAllElements());
      const contextOf = (id: string) =>
        engine.search({ idPattern: id }).results.find((r) => r.element.id === id)?.element
          .parentContext;

      expect(contextOf('fallback-zoom')).toBe('region[Map]');
      expect(contextOf('plot-ctx')).toBe('region[Map]');
    });

    it("never infers icon aliases off the canvas's classes", () => {
      host.classList.add('icon-close');
      const own = registry.registerElement('scene-canvas', host, {});
      const entity = registry.registerElement('plot-icon', host, { geometry: () => reading() });
      const engine = createSearchEngine();

      // Element access reaches the private reader without widening the engine's type.
      expect(engine['inferIconAliases'](own)).toContain('close');
      expect(engine['inferIconAliases'](entity)).toEqual([]);
    });
  });

  describe('the assertion executor', () => {
    it("reads a geometry target's attributes and classes as unmeasured, never the canvas's", async () => {
      registry.registerElement('plot-as', host, { geometry: () => reading(), label: 'Red cube' });
      const executor = new AssertionExecutor();
      // type-boundary: the subject is raw registry rows as the server hands them — read through `RegistryLike.getAllElements(): unknown[]`, then asserted to the executor's row types (`createHandlers`' `refreshElements`), which do not describe a registered element
      const rows = registry.getAllElements() as unknown as Array<
        DiscoveredElement | AIDiscoveredElement
      >;
      executor.updateElements(rows);

      const attribute = await executor.assert({
        target: 'Red cube',
        type: 'attribute',
        attributeName: 'aria-label',
        expected: 'Scene',
      });
      expect(attribute.outcome).toBe('unknown');
      expect(attribute).toMatchObject({
        code: 'capability_unavailable_in_build',
        unknownDetail:
          'attribute `aria-label` not available: this element has no live DOM node to read it from',
      });

      const cls = await executor.assert({
        target: 'Red cube',
        type: 'hasClass',
        expected: 'play-area',
      });
      expect(cls.outcome).toBe('unknown');
      expect(cls).toMatchObject({
        code: 'capability_unavailable_in_build',
        unknownDetail:
          'class list not available: this element has no live DOM node to read it from',
      });
    });
  });

  describe('design reads', () => {
    beforeEach(() => {
      registry.registerElement('scene-canvas', host, {});
      registry.registerElement('plot-d', host, { geometry: () => reading() });
    });

    it('/design/snapshot reports a geometry element unreadable, never as a copy of the canvas', () => {
      const res = designSnapshotOf(registry.getAllElements(), {});
      expect(res.elements.map((e) => e.elementId)).toEqual(['scene-canvas']);
      expect(res.unreadableElementIds).toEqual(['plot-d']);
      expect(res.totalElements).toBe(1);
    });

    it("the element-styles read refuses a geometry element, typed, rather than reading the canvas's", () => {
      let thrown: unknown;
      try {
        elementStylesOf('plot-d', registry.getElement('plot-d'));
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(DesignRequestError);
      expect((thrown as DesignRequestError).code).toBe('NO_DOM_REFERENCE');
      expect((thrown as DesignRequestError).message).toBe(
        'Element plot-d is a geometry element (a 3D entity drawn in a canvas): it has no DOM node of its own to read'
      );
    });

    it('the quality batch measures the canvas once, under its own registration', () => {
      const all = collectDesignBatch(registry.getAllElements(), undefined, {});
      expect(all.elements.map((e) => e.elementId)).toEqual(['scene-canvas']);
      const entityOnly = collectDesignBatch(registry.getAllElements(), ['plot-d'], {});
      expect(entityOnly.elements).toEqual([]);
    });

    it('style inference skips a geometry element rather than sampling the canvas again', () => {
      const { capture } = inferRegisteredStyleGuide(registry.getAllElements(), {});
      expect([capture.elementsAvailable, capture.elementsSampled, capture.elementsSkipped]).toEqual(
        [1, 1, 1]
      );
    });

    it('responsive snapshots read the canvas once per width, under its own registration', async () => {
      const capture = await captureResponsiveSnapshots(registry, [800]);
      expect(capture.snapshots.map((s) => s.elements.map((e) => e.elementId))).toEqual([
        ['scene-canvas'],
      ]);
    });
  });

  describe('vision assertions in the tab', () => {
    it('measures no box for a geometry operand: its canvas box is not the entity', () => {
      // jsdom lays nothing out: give the canvas a client rect, as a browser would.
      host.getClientRects = () => makeDOMRectList([host.getBoundingClientRect()]);
      registry.registerElement('plot-va', host, { geometry: () => reading() });
      registry.registerElement('plot-vb', host, { geometry: () => reading() });

      const res = evaluateVisionAssertions(registry, {
        assertions: [{ type: 'no_overlap', elements: ['plot-va', 'plot-vb'] }],
      });
      expect(res.results.map((r) => [r.outcome, r.code, r.detail])).toEqual([
        [
          'unknown',
          'input_missing',
          "element 'plot-va' carries no geometry (bbox), so overlap was never measured",
        ],
      ]);
    });
  });

  describe('UIQuery', () => {
    it('walks only nodes with a registration of their own: an entity never enters as its canvas', () => {
      const wrap = wrapHost();
      registry.registerElement('wrap-row', wrap, {});
      registry.registerElement('scene-canvas', host, { type: 'generic' });
      registry.registerElement('plot-qb', host, { geometry: () => reading() });

      expect(UIQuery.from(registry).countDom()).toBe(2);
      expect(
        UIQuery.from(registry)
          .select('#scene-wrap')
          .children()
          .all()
          .map((r) => r.element.id)
      ).toEqual(['scene-canvas']);
      expect(
        UIQuery.from(registry)
          .withType('custom')
          .all()
          .map((r) => r.element.id)
      ).toEqual([]);
    });
  });

  describe('CTR auto-populate', () => {
    it("builds a geometry entity's selectors from its id alone, never the canvas's test id or html id", () => {
      const ctr = new CentralTargetRegistry();
      const stop = autoPopulateCtr(registry, ctr);
      registry.registerElement('plot-ctr', host, { geometry: () => reading(), label: 'Red cube' });
      stop();

      const selectors = ctr.get('plot-ctr')?.selectors ?? [];
      expect(selectors.map((s) => s.strategy)).toEqual(['search']);
      expect(selectors[0]?.value).toEqual({ idPattern: 'plot-ctr', fuzzy: false });
      expect(selectors[0]?.priority).toBe(0);
    });
  });

  describe('forced hover', () => {
    let style: HTMLStyleElement | null = null;

    afterEach(async () => {
      await __resetForcedPseudoStateForTest();
      style?.remove();
      style = null;
    });

    it('reports a revealed canvas once, under its own registration', async () => {
      style = document.createElement('style');
      style.textContent =
        '.play-area { pointer-events: none; } .wrap:hover .play-area { pointer-events: auto; }';
      document.head.appendChild(style);
      const wrap = wrapHost();
      wrap.className = 'wrap';
      const trigger = document.createElement('span');
      wrap.prepend(trigger);
      registry.registerElement('scene-canvas', host, {});
      registry.registerElement('plot-h1', host, { geometry: () => reading() });
      registry.registerElement('plot-h2', host, { geometry: () => reading() });

      const report = await forcePseudoState(trigger, 'hover', {
        registry: revealSourceOf(registry),
      });
      expect(report.revealed.map((r) => [r.id, r.rect])).toEqual([
        ['scene-canvas', { x: 0, y: 0, width: 800, height: 600 }],
      ]);
      await releaseForcedPseudoState('explicit');
    });
  });

  describe('component capture', () => {
    it('refuses an element target that is a geometry element: there is no subtree of its own', () => {
      registry.registerElement('plot-cc', host, { geometry: () => reading() });
      expect(captureComponent(registry, { kind: 'element', id: 'plot-cc' })).toEqual({
        ok: false,
        refusal: { error: 'component_capture_refused', reason: 'no_mounted_elements' },
        message:
          'Element plot-cc is a geometry element (a 3D entity drawn in a canvas): it has no DOM node of its own to read, so there is no subtree to root a capture on',
      });
    });

    it('roots no component capture on a geometry element', () => {
      registry.registerElement('plot-cc', host, { geometry: () => reading() });
      registry.registerComponent('scene-comp', { name: 'Scene', elementIds: ['plot-cc'] });
      expect(captureComponent(registry, { kind: 'component', id: 'scene-comp' })).toEqual({
        ok: false,
        refusal: { error: 'component_capture_refused', reason: 'no_mounted_elements' },
        message: 'Component scene-comp has no mounted elementIds to root a capture on',
      });
    });

    it("names the canvas node by its own registration and no entity's component", () => {
      const wrap = wrapHost();
      registry.registerElement('wrap-row', wrap, {});
      registry.registerElement('scene-canvas', host, {});
      registry.registerElement('plot-cc', host, { geometry: () => reading() });
      registry.registerComponent('scene-comp', { name: 'Scene', elementIds: ['plot-cc'] });

      const res = captureComponent(registry, { kind: 'element', id: 'wrap-row' });
      if (!res.ok) throw new Error(res.message);
      const canvasNode = res.capture.nodes.find((n) => n.path === '0');
      expect([canvasNode?.tag, canvasNode?.registeredId, canvasNode?.componentName]).toEqual([
        'canvas',
        'scene-canvas',
        null,
      ]);
    });
  });

  describe('media registration', () => {
    it("never takes an entity's id: the canvas it is drawn in numbers its own media row", () => {
      registry.registerElement('canvas-scene', host, { geometry: () => reading() });

      expect(registerMediaInRegistry(registry, host)).toBe('canvas-scene-2');
      expect(isGeometryRow(registry.getElement('canvas-scene'))).toBe(true);
      expect(registry.getElement('canvas-scene-2')?.element).toBe(host);
    });
  });

  describe('content registration', () => {
    it("never takes an entity's id: the canvas it is drawn in numbers its own content row", () => {
      const id = generateContentId(host);
      registry.registerElement(id, host, { geometry: () => reading() });

      expect(registerContentInRegistry(registry, host)).toBe(`${id}-2`);
      expect(isGeometryRow(registry.getElement(id))).toBe(true);
      expect(registry.getElement(`${id}-2`)?.element).toBe(host);
    });
  });

  describe('the bbox tracker', () => {
    it("never writes the canvas's rect onto a geometry row", () => {
      const rows: Record<string, RegisteredElement> = {
        'plot-bb': makeRegisteredElement('plot-bb', host, { geometry: () => reading() }),
        'scene-canvas': makeRegisteredElement('scene-canvas', host),
      };
      // A registry with no geometry guard of its own: the tracker must skip the row itself.
      const bare = new UIBridgeRegistry();
      vi.spyOn(bare, 'getElement').mockImplementation((id) => rows[id]);
      const updateElementBbox = vi.spyOn(bare, 'updateElementBbox').mockReturnValue(true);

      trackElementBbox(bare, 'plot-bb', host)();
      expect(updateElementBbox.mock.calls).toEqual([]);
      trackElementBbox(bare, 'scene-canvas', host)();
      expect(updateElementBbox.mock.calls).toEqual([
        ['scene-canvas', { x: 0, y: 0, width: 800, height: 600 }, true],
      ]);
    });
  });

  describe('form discovery', () => {
    it("lists a form's own DOM field and submit button, never a geometry row drawn inside it", () => {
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

      registry.registerElement('order-form', form, { type: 'form', label: 'Order' });
      registry.registerElement('email-field', email, { type: 'input', label: 'Email' });
      registry.registerElement('plot-field', host, { type: 'input', geometry: () => reading() });
      // Registered before the DOM button, so a host read would pick it first.
      registry.registerElement('plot-submit', host, { type: 'button', geometry: () => reading() });
      registry.registerElement('send-button', send, { type: 'button', label: 'Send' });

      const { forms } = discoverForms(registry.getAllElements());
      expect(forms.map((f) => f.id)).toEqual(['order-form']);
      const [order] = forms;
      expect(order?.fields.map((f) => f.id)).toEqual(['email-field']);
      expect(order?.fields.filter((f) => f.label === 'Scene')).toEqual([]);
      expect(order?.submitButton).toBe('send-button');
    });

    it('makes no implicit form out of a geometry input drawn in a canvas outside any form', () => {
      registry.registerElement('plot-orphan', host, { type: 'input', geometry: () => reading() });

      expect(discoverForms(registry.getAllElements()).forms).toEqual([]);
    });
  });
});
