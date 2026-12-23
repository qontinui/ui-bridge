/**
 * Geometry-backed elements in the registry — plan
 * `2026-12-05-ui-bridge-scene-adapter-for-webgl-worlds`, Phase 1 (D1).
 *
 * A 3D entity drawn in a WebGL canvas registers as
 * `registerElement(id, canvas, { geometry })`. Every entity of a scene shares
 * the one canvas, so nothing about an entity may be read off it. Each test
 * below builds a canvas whose own reads are DISTINCTIVE
 * (`__fixtures__/geometry-scene.ts`), so a read that wrongly falls through to
 * the host shows up as one of those values in a literal assertion.
 *
 * The numbered tests are the plan's core tests 1-12 (test 7 is the existing
 * suite, run untouched; test 12 is in `control/action-executor.geometry.test.ts`).
 * The rest cover one geometry branch each.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  UIBridgeRegistry,
  getGlobalRegistry,
  resetGlobalRegistry,
  setGlobalRegistry,
} from './registry';
import { createStableRef, resolveStableRef } from './stable-ref';
import { computeAllFingerprints, computeFingerprintsWithMapping } from './element-fingerprint';
import { describeOccluder, describeOccluderAt } from './element-state';
import {
  GEOMETRY_TAG_NAME,
  geometryBbox,
  geometryElementState,
  isGeometryElement,
  isGeometryRow,
  readGeometry,
} from './geometry-element';
import { scrubValueRequired, verdictOf } from './redaction';
import type { GeometryReading, RegisteredElement } from './types';
import { hashPixelRegion, PixelRegionHashError } from '../ai/media-snapshot';
import { HOST_RECT, makeSceneHost as makeHost, reading } from './__fixtures__/geometry-scene';
import { makeRegisteredElement } from './__fixtures__/element-builders';
import * as root from '../index';

function rowOf(registry: UIBridgeRegistry, id: string) {
  const row = registry.createSnapshot().elements.find((e) => e.id === id);
  if (!row) throw new Error(`no row ${id}`);
  return row;
}

describe('geometry-backed elements — registry', () => {
  let registry: UIBridgeRegistry;
  let host: HTMLCanvasElement;

  beforeEach(() => {
    registry = new UIBridgeRegistry();
    setGlobalRegistry(registry);
    host = makeHost();
  });

  afterEach(() => {
    document.body.innerHTML = '';
    resetGlobalRegistry();
  });

  it('1: the serialized row takes bbox and visible from the reading, not from the host rect', () => {
    registry.registerElement('plot-1', host, { geometry: () => reading() });
    registry.registerElement('plot-off', host, {
      geometry: () =>
        reading({ rect: null, visible: false, inViewport: false, visibilityReason: 'off-screen' }),
    });

    const row = rowOf(registry, 'plot-1');
    expect(row.bbox).toEqual({ x: 100, y: 50, width: 40, height: 30 });
    expect(row.visible).toBe(true);

    const off = rowOf(registry, 'plot-off');
    expect(off.bbox).toBeUndefined();
    expect(off.visible).toBe(false);
  });

  it('2: the reading state fields reach both getState() and the row', () => {
    registry.registerElement('plot-2', host, {
      geometry: () =>
        reading({
          visible: false,
          inViewport: true,
          visibilityReason: 'occluded',
          occludedBy: 'div.hud',
          occludedPct: 0.4,
        }),
    });
    const expected = {
      visible: false,
      enabled: true,
      disabled: false,
      ariaDisabled: false,
      focused: false,
      ariaBusy: false,
      rect: { x: 100, y: 50, width: 40, height: 30, top: 50, right: 140, bottom: 80, left: 100 },
      inViewport: true,
      visibilityReason: 'occluded',
      occludedBy: 'div.hud',
      occludedPct: 0.4,
    };
    expect(registry.getElement('plot-2')!.getState()).toEqual(expected);
    expect(rowOf(registry, 'plot-2').state).toEqual(expected);
  });

  it('serializes state, bbox and visible from ONE reading, and never measures the host', () => {
    let reads = 0;
    registry.registerElement('plot-once', host, {
      // Each read answers a different rect, so a second read shows as a second box.
      geometry: () => {
        reads += 1;
        return reading({ rect: { x: 100 + reads, y: 50, width: 40, height: 30 } });
      },
    });
    const hostLayoutReads = vi.spyOn(host, 'getBoundingClientRect');
    reads = 0;

    const row = rowOf(registry, 'plot-once');

    expect([reads, row.bbox?.x, row.state.rect.x, row.visible]).toEqual([1, 101, 101, true]);
    expect(hostLayoutReads).toHaveBeenCalledTimes(0);
  });

  it("3: with ten geometry entries on one host, findByDOMElement(host) returns the host's own registration", () => {
    for (let i = 0; i < 10; i++) {
      registry.registerElement(`plot-${i}`, host, { geometry: () => reading() });
    }
    // No registration of its own yet: no entity answers for the canvas.
    expect(registry.findByDOMElement(host)).toBeUndefined();

    registry.registerElement('scene-canvas', host, {});
    expect(registry.findByDOMElement(host)?.id).toBe('scene-canvas');
  });

  it('4: with preserveIdAcrossRemount, an entity registered right after another was removed keeps its id', () => {
    const remount = new UIBridgeRegistry({ preserveIdAcrossRemount: true });
    remount.registerElement('plot-a', host, { geometry: () => reading() });
    remount.unregisterElement('plot-a');
    const b = remount.registerElement('plot-b', host, { geometry: () => reading() });
    expect(b.id).toBe('plot-b');
  });

  it("4b: an entity registered on a host whose own row was just removed does not take the host's id", () => {
    const remount = new UIBridgeRegistry({ preserveIdAcrossRemount: true });
    remount.registerElement('scene-canvas', host, {});
    remount.unregisterElement('scene-canvas');
    const entity = remount.registerElement('plot-1', host, { geometry: () => reading() });
    expect(entity.id).toBe('plot-1');
  });

  it('5: a geometry element state carries no computedStyles and no text', () => {
    host.textContent = 'fallback text';
    registry.registerElement('plot-5', host, { geometry: () => reading() });
    // The canvas's fallback text is the canvas's, not the entity's.
    expect(rowOf(registry, 'plot-5').text).toBeUndefined();
    const state = registry.getElement('plot-5')!.getState();
    expect(Object.keys(state).sort()).toEqual([
      'ariaBusy',
      'ariaDisabled',
      'disabled',
      'enabled',
      'focused',
      'inViewport',
      'rect',
      'visible',
    ]);
  });

  it('6: the row names the ownedByComponent it was registered with', () => {
    registry.registerElement('plot-6', host, {
      geometry: () => reading(),
      ownedByComponent: 'scene-world',
    });
    const row = rowOf(registry, 'plot-6');
    expect(row.ownedByComponent).toBe('scene-world');
    expect(row.componentActionBasePath).toBe('/control/component/scene-world');
  });

  it('8: ten entries on one host give ten distinct identifiers and stable refs, none tagged canvas', () => {
    host.setAttribute('data-ui-bridge-id', 'scene-canvas');
    for (let i = 0; i < 10; i++) {
      registry.registerElement(`plot-${i}`, host, {
        geometry: () => reading(),
        label: `Red cube ${i}`,
        role: 'button',
      });
    }
    const rows = registry.createSnapshot().elements.filter((e) => e.id.startsWith('plot-'));
    expect(rows).toHaveLength(10);
    expect(new Set(rows.map((r) => JSON.stringify(r.identifier))).size).toBe(10);
    expect(new Set(rows.map((r) => JSON.stringify(r.stableRef))).size).toBe(10);
    expect(rows.filter((r) => r.tagName === 'canvas')).toEqual([]);

    const row3 = rows.find((r) => r.id === 'plot-3')!;
    expect(row3.tagName).toBe('geometry');
    expect(row3.uiBridgeId).toBe('plot-3');
    expect(row3.identifier).toEqual({
      xpath: '//*[@data-ui-bridge-geometry="plot-3"]',
      selector: '[data-ui-bridge-geometry="plot-3"]',
    });
    expect(row3.stableRef).toEqual({
      id: 'plot-3',
      fingerprint: 'geometry:plot-3',
      semanticPath: '[data-ui-bridge-geometry="plot-3"]',
      stableId: undefined,
    });
    expect(row3.role).toBe('button');
    expect(row3.accessibleName).toBe('Red cube 3');
    expect(row3.nameSource).toBe('derived');
    expect(row3.ariaLabel).toBeUndefined();
    expect(row3.text).toBeUndefined();
  });

  it("9: after entities are removed, the host's own re-registered row takes no entity's id", () => {
    const remount = new UIBridgeRegistry({ preserveIdAcrossRemount: true });
    remount.registerElement('scene-canvas', host, {});
    for (let i = 0; i < 3; i++) {
      remount.registerElement(`plot-${i}`, host, { geometry: () => reading() });
    }
    remount.unregisterElement('scene-canvas');
    for (let i = 0; i < 3; i++) remount.unregisterElement(`plot-${i}`);
    const again = remount.registerElement('scene-canvas-remounted', host, {});
    expect(again.id).toBe('scene-canvas');
  });

  it('10: the full state — eight-field rect, all-zero rect for a null reading, fixed interaction fields', () => {
    host.tabIndex = 0;
    host.focus();
    registry.registerElement('plot-10', host, { geometry: () => reading() });
    registry.registerElement('plot-null', host, {
      geometry: () => reading({ rect: null, visible: false, inViewport: false }),
    });

    expect(registry.getElement('plot-10')!.getState()).toEqual({
      visible: true,
      enabled: true,
      disabled: false,
      ariaDisabled: false,
      focused: false,
      ariaBusy: false,
      rect: { x: 100, y: 50, width: 40, height: 30, top: 50, right: 140, bottom: 80, left: 100 },
      inViewport: true,
    });
    expect(registry.getElement('plot-null')!.getState()).toEqual({
      visible: false,
      enabled: true,
      disabled: false,
      ariaDisabled: false,
      focused: false,
      ariaBusy: false,
      rect: { x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0 },
      inViewport: false,
    });
  });

  it("11: a reading with visibilityReason 'unmeasured' serializes as visible: false with that reason", () => {
    registry.registerElement('plot-11', host, {
      // `visible: true` with a reason: any reason forces `visible: false`.
      geometry: () => reading({ visibilityReason: 'unmeasured' }),
    });
    const row = rowOf(registry, 'plot-11');
    // The top-level field is the bounding-box hint, as on a DOM row.
    expect(row.visible).toBe(true);
    expect(row.state.visible).toBe(false);
    expect(row.state.visibilityReason).toBe('unmeasured');
  });

  it('a reader that throws, or answers no reading, is unmeasured — never a default', () => {
    registry.registerElement('plot-throws', host, {
      geometry: () => {
        throw new Error('scene torn down');
      },
    });
    registry.registerElement('plot-garbage', host, {
      geometry: () => ({
        rect: { x: Number.NaN, y: 0, width: 1, height: 1 },
        visible: true,
        inViewport: true,
      }),
    });
    const unmeasured = {
      visible: false,
      enabled: true,
      disabled: false,
      ariaDisabled: false,
      focused: false,
      ariaBusy: false,
      rect: { x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0 },
      visibilityReason: 'unmeasured',
    };
    expect(registry.getElement('plot-throws')!.getState()).toEqual(unmeasured);
    expect(registry.getElement('plot-garbage')!.getState()).toEqual(unmeasured);
    expect(rowOf(registry, 'plot-throws').visible).toBe(false);
  });

  it("registers as type 'custom' with no verbs, not as the host canvas's kind", () => {
    const entry = registry.registerElement('plot-kind', host, { geometry: () => reading() });
    expect(entry.type).toBe('custom');
    expect(entry.actions).toEqual([]);
    expect(isGeometryElement(entry)).toBe(true);
    expect(isGeometryElement(registry.registerElement('scene-canvas', host, {}))).toBe(false);
  });

  it('stamps the host redaction boundary on the state (§4.6) and scrubs the row label', () => {
    const vault = document.createElement('div');
    vault.setAttribute('data-bridge-redact', 'true');
    document.body.appendChild(vault);
    const secretHost = makeHost(vault);
    registry.registerElement('plot-secret', secretHost, {
      geometry: () => reading(),
      label: 'Account 4417',
    });
    // A `data-bridge-redact` boundary redacts both axes (value and content).
    expect(registry.getElement('plot-secret')!.getState().redaction).toEqual({
      content: true,
      value: true,
    });
    // Outside the boundary the state carries no redaction stamp at all.
    registry.registerElement('plot-open', host, { geometry: () => reading() });
    expect(registry.getElement('plot-open')!.getState().redaction).toBeUndefined();
    expect(rowOf(registry, 'plot-secret').label).toBe('[REDACTED]');
  });

  it("the action overlay applies over the reading, as on a DOM row's state", () => {
    registry.registerElement('plot-overlay', host, { geometry: () => reading() });
    // The overlay is post-action DOM state: minted through the value scrubber
    // against the host's own verdict (outside any redaction boundary).
    registry.refreshElement('plot-overlay', {
      value: scrubValueRequired('chosen', verdictOf(host)),
    });
    expect(registry.getElement('plot-overlay')!.getState().value).toBe('chosen');
  });

  it('never takes a tracker bbox write: its box is its reader’s', () => {
    registry.registerElement('plot-bbox', host, { geometry: () => reading() });
    expect(registry.updateElementBbox('plot-bbox', { ...HOST_RECT }, true)).toBe(false);
    expect(registry.getElement('plot-bbox')!.bbox).toBeUndefined();
    expect(rowOf(registry, 'plot-bbox').bbox).toEqual({ x: 100, y: 50, width: 40, height: 30 });
  });

  it('counts a refused host as dropped when only entities, not its own row, hold it', () => {
    registry.registerElement('plot-held', host, { geometry: () => reading() });
    registry.reportContentDropped('content-scanner', [host]);
    expect(registry.getContentDropped()).toBe(1);
    registry.registerElement('scene-canvas', host, {});
    expect(registry.getContentDropped()).toBe(0);
  });

  it('hands the relationship and drag-drop enrichers DOM pairs only', () => {
    registry.registerElement('scene-canvas', host, {});
    registry.registerElement('plot-pair', host, { geometry: () => reading() });
    let relationshipPairs: Array<{ id: string }> = [];
    let dragDropPairs: Array<{ id: string }> = [];
    registry.setEnrichers({
      relationshipTracker: {
        getSnapshotRelationshipContext: (pairs = []) => {
          relationshipPairs = pairs;
          return { relationships: [], count: 0, byOrigin: { declared: 0, aria: 0, html: 0 } };
        },
      },
      dragDropDetector: {
        getSnapshotDragDropContext: (pairs = []) => {
          dragDropPairs = pairs;
          return {
            dragSources: [],
            dropZones: [],
            count: { dragSources: 0, dropZones: 0 },
            byOrigin: { declared: 0, aria: 0, dom: 0 },
          };
        },
      },
    });
    registry.createSnapshot();
    expect(relationshipPairs.map((p) => p.id)).toEqual(['scene-canvas']);
    expect(dragDropPairs.map((p) => p.id)).toEqual(['scene-canvas']);
  });

  it("searchElements matches an entity by its own role and name, never the host's", () => {
    registry.registerElement('plot-search', host, {
      geometry: () => reading(),
      label: 'Red cube',
      role: 'button',
    });
    const ids = (r: Array<{ element: { id: string } }>) => r.map((x) => x.element.id);
    expect(ids(registry.searchElements({ role: 'button' }))).toEqual(['plot-search']);
    expect(ids(registry.searchElements({ role: 'img' }))).toEqual([]);
    expect(ids(registry.searchElements({ accessibleName: 'Scene', fuzzy: false }))).toEqual([]);
    expect(ids(registry.searchElements({ accessibleName: 'Red cube', fuzzy: false }))).toEqual([
      'plot-search',
    ]);
    // `scene` is the host's aria-label: an alias generated off the host would match it.
    expect(ids(registry.searchElements({ text: 'Scene', fuzzy: false }))).toEqual([]);

    // The emitted row echoes the entity's registration, never the host's tag,
    // role attribute or aria-label.
    const [hit] = registry.searchElements({ role: 'button' });
    expect(hit?.element.tagName).toBe('geometry');
    expect(hit?.element.role).toBe('button');
    expect(hit?.element.accessibleName).toBe('Red cube');
  });

  it('a geometry stable ref is built from its id; a host ref never resolves to an entity', () => {
    const own = registry.registerElement('scene-canvas', host, {});
    const hostRef = createStableRef(own);
    const entity = registry.registerElement('plot-ref', host, { geometry: () => reading() });
    const ref = createStableRef(entity);
    expect(ref.idStrategy).toBe('geometry');
    expect(ref.primaryId).toBe('plot-ref');
    expect(ref.fingerprint).toBe('geometry:plot-ref');
    expect(ref.semanticPath).toBe('[data-ui-bridge-geometry="plot-ref"]');

    registry.unregisterElement('scene-canvas');
    expect(resolveStableRef(hostRef)).toBeNull();
  });

  it('fingerprint censuses skip geometry rows', () => {
    registry.registerElement('plot-fp', host, { geometry: () => reading() });
    expect(computeAllFingerprints(registry).size).toBe(0);
    const mapping = computeFingerprintsWithMapping(registry);
    expect(mapping.fingerprints.size).toBe(0);
    expect([...mapping.elementIdToHash.keys()]).toEqual([]);
  });

  it("the host's guarded unregister never removes an entity that took the host's id", () => {
    // The host's own registrar (a useUIElement on the canvas) holds the id
    // first; an entity registered later with the same id takes it.
    registry.registerElement('viewport', host, {});
    const entityReader = () => reading();
    registry.registerElement('viewport', host, { geometry: entityReader });

    expect(registry.unregisterElement('viewport', undefined, host)).toBe(false);
    expect(isGeometryElement(registry.getElement('viewport'))).toBe(true);
    // The entity's own registrar removes it with the reader it registered, as
    // scene-runtime does.
    expect(
      registry.unregisterElement('viewport', undefined, undefined, {
        skipRemountCache: true,
        expectedGeometry: entityReader,
      })
    ).toBe(true);
    expect(registry.getElement('viewport')).toBeUndefined();
  });

  it("an entity's reader-guarded unregister removes only a row that still carries its reader", () => {
    const ownReader = () => reading();
    const removeOwn = (expectedGeometry: () => GeometryReading) =>
      registry.unregisterElement('viewport', undefined, undefined, {
        skipRemountCache: true,
        expectedGeometry,
      });
    registry.registerElement('viewport', host, { geometry: ownReader });

    // A DOM row takes the id: no DOM row carries a reader.
    const domRow = registry.registerElement('viewport', host, {});
    expect(removeOwn(ownReader)).toBe(false);
    expect(registry.getElement('viewport')).toBe(domRow);

    // Another entity takes the id: its row carries another reader.
    const otherReader = () => reading();
    const otherRow = registry.registerElement('viewport', host, { geometry: otherReader });
    expect(removeOwn(ownReader)).toBe(false);
    expect(registry.getElement('viewport')).toBe(otherRow);

    // That entity's own reader removes it.
    expect(removeOwn(otherReader)).toBe(true);
    expect(registry.getElement('viewport')).toBeUndefined();
  });

  it("the host's route re-tag never re-tags an entity that took the host's id", () => {
    try {
      window.history.replaceState(null, '', '/products');
      registry.registerElement('viewport', host, { origin: 'auto' });
      registry.registerElement('viewport', host, { geometry: () => reading() });

      window.history.replaceState(null, '', '/orders');
      expect(registry.retagElementRoute('viewport', host)).toBe(false);
      expect(registry.getElement('viewport')?.route).toBe('/products');
      expect(registry.getCountsByRoute()).toEqual({
        '/products': { count: 1, ids: ['viewport'] },
      });
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it("the host's custom-action sync never overwrites an entity that took the host's id", () => {
    registry.registerElement('viewport', host, {});
    registry.registerElement('viewport', host, {
      geometry: () => reading(),
      customActions: { inspect: { id: 'inspect', handler: () => 'entity' } },
    });

    const zoom = { zoom: { id: 'zoom', handler: () => 'host' } };
    expect(registry.setElementCustomActions('viewport', host, zoom)).toBe(false);
    expect(Object.keys(registry.getElement('viewport')?.customActions ?? {})).toEqual(['inspect']);
  });

  it("refuses a geometry-backed element with origin 'auto', registering nothing", () => {
    const hostRow = registry.registerElement('viewport', host, { origin: 'auto' });
    const registered: unknown[] = [];
    registry.on('element:registered', (event) => registered.push(event));
    // The route tally: an overwrite reverses the earlier holder's count before
    // it stores, so a refusal made after that would leave the host row uncounted.
    const tally = registry.createSnapshot().registration;
    expect(tally.byRoute).toEqual({ '/': { count: 1, ids: ['viewport'] } });

    // Under the id the host's scanner row holds, and under a free id.
    for (const id of ['viewport', 'entity']) {
      const register = () =>
        registry.registerElement(id, host, { geometry: () => reading(), origin: 'auto' });
      expect(register).toThrow(TypeError);
      expect(register).toThrow(`registerElement(${id}): a geometry-backed element`);
    }
    expect(registry.getElement('viewport')).toBe(hostRow);
    expect(registry.getElement('entity')).toBeUndefined();
    expect(registry.createSnapshot().registration).toEqual(tally);
    expect(registered).toEqual([]);

    // A geometry row with the default origin, `'hook'`, registers.
    const entity = registry.registerElement('entity', host, { geometry: () => reading() });
    expect(entity.origin).toBe('hook');
    expect(isGeometryElement(registry.getElement('entity'))).toBe(true);
  });
});

describe('geometry-element helpers', () => {
  it('readGeometry answers null for a reading that is not one', () => {
    const host = makeHost();
    const notAReading = makeRegisteredElement('not-a-reading', host, {
      // type-boundary: the subject is a host reader answering a non-reading (a string rect), which `GeometryReading` forbids
      geometry: () => ({ rect: 'nope', visible: true, inViewport: true }) as never,
    });
    const nullRect = makeRegisteredElement('null-rect', host, {
      geometry: () => reading({ rect: null }),
    });
    if (!isGeometryElement(notAReading) || !isGeometryElement(nullRect)) {
      throw new Error('both rows carry a geometry reader');
    }
    expect(readGeometry(notAReading)).toBeNull();
    expect(readGeometry(nullRect)).toEqual(reading({ rect: null }));
  });

  it('geometryElementState maps a null reading to unmeasured', () => {
    expect(geometryElementState(null).visibilityReason).toBe('unmeasured');
    expect(geometryElementState(null).visible).toBe(false);
  });

  it('geometryBbox gives no bbox for a rect without area', () => {
    expect(geometryBbox(geometryElementState(reading({ rect: null })))).toBeUndefined();
    expect(
      geometryBbox(geometryElementState(reading({ rect: { x: 5, y: 6, width: 0, height: 3 } })))
    ).toBeUndefined();
    expect(geometryBbox(geometryElementState(reading()))).toEqual({
      x: 100,
      y: 50,
      width: 40,
      height: 30,
    });
  });

  it('isGeometryRow reads the reader structurally', () => {
    expect(isGeometryRow({ geometry: () => reading() })).toBe(true);
    expect(isGeometryRow({ geometry: 'not a reader' })).toBe(false);
    expect(isGeometryRow(null)).toBe(false);
    expect(GEOMETRY_TAG_NAME).toBe('geometry');
  });

  it('identifiers escape quotes so each entity keeps its own selector', () => {
    const registry = new UIBridgeRegistry();
    const host = makeHost();
    const entry = registry.registerElement('plot "7"', host, { geometry: () => reading() });
    expect(entry.getIdentifier()).toEqual({
      xpath: `//*[@data-ui-bridge-geometry='plot "7"']`,
      selector: '[data-ui-bridge-geometry="plot \\"7\\""]',
    });
    document.body.innerHTML = '';
  });
});

describe('the Phase 1 helpers are exported (describeOccluder / describeOccluderAt / hashPixelRegion)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    delete (document as { elementFromPoint?: unknown }).elementFromPoint;
  });

  it('is reachable from the package root', () => {
    expect(root.describeOccluder).toBe(describeOccluder);
    expect(root.describeOccluderAt).toBe(describeOccluderAt);
    expect((root as Record<string, unknown>).isGeometryElement).toBe(isGeometryElement);
    expect((root as Record<string, unknown>).hashPixelRegion).toBe(hashPixelRegion);
    expect((root as Record<string, unknown>).PixelRegionHashError).toBe(PixelRegionHashError);
  });

  it('names whatever the DOM paints at a point the way describeOccluder does', () => {
    const hud = document.createElement('div');
    hud.id = 'hud';
    document.body.appendChild(hud);
    (document as { elementFromPoint?: unknown }).elementFromPoint = (x: number, y: number) =>
      x === 120 && y === 80 ? hud : null;
    expect(describeOccluderAt(120, 80)).toBe('div#hud');
    expect(describeOccluder(hud)).toBe('div#hud');
    expect(describeOccluderAt(5, 5)).toBeNull();
  });

  it('is null — unmeasured — where the DOM has no hit-test', () => {
    expect(describeOccluderAt(10, 10)).toBeNull();
  });
});

describe('the global registry serves geometry rows the same way', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    resetGlobalRegistry();
  });

  it('a row read through getGlobalRegistry carries its reading', () => {
    const host = makeHost();
    const entry: RegisteredElement = getGlobalRegistry().registerElement('plot-global', host, {
      geometry: () => reading(),
    });
    expect(entry.getState().rect.width).toBe(40);
  });
});
