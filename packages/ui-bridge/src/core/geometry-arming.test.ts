/**
 * Arming tests for plan `2026-12-05-ui-bridge-scene-adapter-for-webgl-worlds`
 * Phase 1: each test registers geometry-backed entities through the helpers in
 * `./__tests__/geometry-arming-fixture.ts` and then reads them ONLY through
 * the entry point a consumer of the SDK calls — a registry snapshot, the
 * server's `createHandlers`, a public registry method, the exported
 * fingerprint functions, or `trackElementBbox`. Every assertion is a literal
 * that differs when the geometry option is ignored and each entity reads as
 * the shared canvas it is drawn in.
 */

import { afterEach, beforeEach, expect, it } from 'vitest';
import { UIBridgeRegistry, resetGlobalRegistry } from './registry';
import { computeAllFingerprints } from './element-fingerprint';
import { createHandlers } from '../server/handlers';
import type { AssertionRequest } from '../ai/types';
import { createActionExecutor } from '../control/action-executor';
import { trackElementBbox } from '../react/bbox-tracker';
import { RecordingSessionManager } from '../recording/session-manager';
import {
  addDomRow,
  addEntity,
  armingHost,
  clearDom,
  handlerArgs,
} from './__tests__/geometry-arming-fixture';

beforeEach(() => resetGlobalRegistry());
afterEach(() => {
  resetGlobalRegistry();
  clearDom();
});

it('snapshot serves a geometry entity a stable ref built from its id, not the canvas', () => {
  const registry = new UIBridgeRegistry();
  addEntity(registry, 'plot-1', armingHost());

  const snap = registry.createSnapshot();

  expect(snap.elements.map((e) => e.id)).toEqual(['plot-1']);
  expect(snap.elements[0].stableRef).toEqual({
    id: 'plot-1',
    fingerprint: 'geometry:plot-1',
    semanticPath: '[data-ui-bridge-geometry="plot-1"]',
    stableId: undefined,
  });
});

it('computeAllFingerprints takes no fingerprint off a geometry entity host canvas', () => {
  const registry = new UIBridgeRegistry();
  addEntity(registry, 'plot-1', armingHost());

  expect(computeAllFingerprints(registry).size).toBe(0);
});

it('a recording session exports no fingerprint taken off a geometry entity host canvas', () => {
  const registry = new UIBridgeRegistry();
  addEntity(registry, 'plot-1', armingHost());
  const recorder = new RecordingSessionManager(registry);

  recorder.start();
  const result = recorder.stop();

  expect(result.exportData.allFingerprints).toEqual([]);
  expect(result.captureCount).toBe(2);
});

it('registry searchElements does not match a geometry entity by its host canvas aria-label', () => {
  const registry = new UIBridgeRegistry();
  addEntity(registry, 'plot-1', armingHost());

  const hits = registry.searchElements({ accessibleName: 'Scene', fuzzy: false });

  expect(hits.length).toBe(0);
});

it('snapshot counts a refused canvas as dropped when only geometry entities are drawn in it', () => {
  const registry = new UIBridgeRegistry();
  const host = armingHost();
  addEntity(registry, 'plot-1', host);
  registry.reportContentDropped('arming', [host]);

  const snap = registry.createSnapshot();

  expect(snap.registration.contentDropped).toBe(1);
});

it('server aiSearch gives a geometry entity no icon alias from its host canvas classes', async () => {
  const registry = new UIBridgeRegistry();
  addEntity(registry, 'plot-1', armingHost());
  const handlers = createHandlers(...handlerArgs(registry, createActionExecutor(registry)));

  const res = (await handlers.aiSearch({ text: 'delete' })) as {
    data: { results: unknown[]; scannedCount: number };
  };

  expect(res.data.scannedCount).toBe(1);
  expect(res.data.results).toEqual([]);
});

it('server aiAssert reads no class off a geometry entity host canvas', async () => {
  const registry = new UIBridgeRegistry();
  addEntity(registry, 'plot-1', armingHost());
  const handlers = createHandlers(...handlerArgs(registry, createActionExecutor(registry)));

  // `skipSettle` is read by the handler but not declared on `AssertionRequest`.
  const request: AssertionRequest & { skipSettle: boolean } = {
    target: 'plot-1',
    type: 'hasClass',
    expected: 'play-area',
    skipSettle: true,
  };
  const res = (await handlers.aiAssert(request)) as { data: { outcome: string; code?: string } };

  expect(res.data.outcome).toBe('unknown');
  expect(res.data).not.toHaveProperty('passed');
});

it('unregistering a geometry entity leaves no remount id for its host canvas', () => {
  const registry = new UIBridgeRegistry({ preserveIdAcrossRemount: true });
  const host = armingHost();
  addEntity(registry, 'plot-9', host);

  registry.unregisterElement('plot-9');

  expect(addDomRow(registry, 'host-row', host).id).toBe('host-row');
});

it('trackElementBbox writes no host canvas rect onto a geometry entity', () => {
  const registry = new UIBridgeRegistry();
  const host = armingHost();
  addEntity(registry, 'plot-2', host);

  trackElementBbox(registry, 'plot-2', host);

  expect(registry.getElement('plot-2')?.bbox).toBeUndefined();
  expect(registry.getElement('plot-2')?.visible).toBeUndefined();
});
