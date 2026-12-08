/**
 * `/design/compare` and `/design/style-fingerprint` answer with one model over
 * both web transports.
 *
 * The server handlers (`createHandlers`, reading the registry directly) and
 * the relay handlers (`createRelayHandlers`, shipping the command to a tab
 * running `executeCommand`) both call `specs/design-compare-request.ts`. These
 * tests run both over ONE registry and one jsdom page whose elements have
 * stubbed `getBoundingClientRect`s, so a live capture carries real, non-zero
 * geometry, and require the same `data` from each (minus `timestamp` /
 * `durationMs`), failures included.
 *
 * Plan: 2026-11-13-ui-bridge-compares-a-page-to-a-reference-and-fingerprints-its-style
 * (§ Tests: Transport parity, Labels, Structure-only (e), No aggregate).
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { executeCommand, type BridgeAccess } from './commandHandlers';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import { createHandlers, type RegistryLike } from '../server/handlers';
import { createRelayHandlers } from '../server/relay-handlers';
import { CommandRelay } from '../server/command-relay';
import { DefaultActionExecutor } from '../control/action-executor';
import type { APIResponse } from '../server/types';
import type { DesignCompareResponse, StyleFingerprintResponse } from '../specs/design-compare-body';
import { captureCompareSnapshot } from '../specs/design-compare-request';
import { COMPARE_DIMENSIONS } from '../specs/design-compare';
import type { DesignCompareSnapshot } from '../specs/design-snapshot';
import type { QualityElementSource } from '../specs/quality-request';
import {
  layoutOne,
  layoutTwo,
  TOKENS_A,
  TOKENS_B,
} from '../specs/__tests__/design-compare-fixtures';

const emptyBridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

function serverHandlers(): ReturnType<typeof createHandlers> {
  const registry = getGlobalRegistry();
  return createHandlers(
    registry as unknown as RegistryLike,
    new DefaultActionExecutor(registry) as never,
    { idleDetection: false }
  );
}

const openRelays: Array<{ relay: CommandRelay; unsubscribe: () => void }> = [];

function closeRelays(): void {
  for (const { relay, unsubscribe } of openRelays.splice(0)) {
    unsubscribe();
    relay.destroy();
  }
}

function relayHandlers(): ReturnType<typeof createRelayHandlers> {
  const relay = new CommandRelay({
    globalPrefix: `__uiBridgeTest_${Math.random().toString(36).slice(2, 10)}`,
    proactiveSnapshot: false,
  });
  const unsubscribe = relay.subscribeToCommands((command) => {
    void executeCommand(
      command.action,
      command.payload as Record<string, unknown>,
      emptyBridge
    ).then(
      (result) => relay.resolveCommand(command.commandId, result, 'tab-a'),
      (err: unknown) => relay.rejectCommand(command.commandId, String(err))
    );
  }, 'tab-a');
  openRelays.push({ relay, unsubscribe });
  return createRelayHandlers(relay);
}

function stable<T extends { timestamp: number; durationMs: number }>(
  r: T
): Omit<T, 'timestamp' | 'durationMs'> {
  const { timestamp: _t, durationMs: _d, ...rest } = r;
  return rest;
}

function failure(response: APIResponse<unknown>): Record<string, unknown> {
  return { success: response.success, error: response.error, code: response.code };
}

function allKeys(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((v) => allKeys(v, out));
  else if (value && typeof value === 'object')
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      allKeys(v, out);
    }
  return out;
}

function numericLeaves(value: unknown, path = ''): string[] {
  if (typeof value === 'number') return [path];
  if (Array.isArray(value)) return value.flatMap((v) => numericLeaves(v, `${path}[]`));
  if (value && typeof value === 'object')
    return Object.entries(value).flatMap(([k, v]) => numericLeaves(v, path ? `${path}.${k}` : k));
  return [];
}

/** Every element's own `getBoundingClientRect`, in viewport coordinates (scroll 0). */
function place(el: HTMLElement, x: number, y: number, width: number, height: number): void {
  el.getBoundingClientRect = () =>
    ({
      x,
      y,
      width,
      height,
      top: y,
      left: x,
      right: x + width,
      bottom: y + height,
      toJSON: () => ({}),
    }) as DOMRect;
}

/** The registered elements as the request functions read them. */
function registeredSources(): QualityElementSource[] {
  return getGlobalRegistry()
    .getAllElements()
    .map((e) => ({ id: e.id, label: e.label, type: e.type, element: e.element }));
}

describe('design compare · relay and server answer with one model', () => {
  let page: HTMLDivElement;

  function el(
    tag: string,
    parent: HTMLElement,
    rect: [number, number, number, number],
    style: string,
    text?: string
  ): HTMLElement {
    const node = document.createElement(tag);
    node.setAttribute('style', style);
    if (text !== undefined) node.textContent = text;
    place(node, ...rect);
    parent.appendChild(node);
    return node;
  }

  beforeEach(() => {
    resetGlobalRegistry();
    page = document.createElement('div');
    page.setAttribute('style', 'background-color: rgb(255, 255, 255)');
    place(page, 0, 0, 1024, 600);
    document.body.appendChild(page);
    const reg = getGlobalRegistry();
    const header = el('header', page, [0, 0, 1024, 80], 'background-color: rgb(255, 255, 255)');
    const title = el(
      'h1',
      header,
      [16, 16, 320, 40],
      'color: rgb(17, 17, 17); font-size: 32px; font-weight: 700; line-height: 40px',
      'Pricing'
    );
    // The registry label is not the node's text: a capture that carries it
    // read the registry, not the DOM.
    const signIn = el(
      'button',
      header,
      [900, 20, 100, 32],
      'color: rgb(255, 255, 255); background-color: rgb(74, 144, 217); border-radius: 8px; font-size: 14px'
    );
    const main = el(
      'section',
      page,
      [0, 120, 1024, 400],
      'background-color: rgb(240, 240, 240); padding-top: 24px'
    );
    const lead = el(
      'p',
      main,
      [16, 140, 600, 24],
      'color: rgb(68, 68, 68); font-size: 16px; line-height: 24px',
      'Plans for every team'
    );
    const start = el(
      'button',
      main,
      [16, 200, 160, 40],
      'color: rgb(255, 255, 255); background-color: rgb(74, 144, 217); border-radius: 8px; font-size: 16px',
      'Start'
    );
    const secret = el('label', main, [16, 260, 120, 20], 'font-size: 16px', 'acct 4242');
    secret.setAttribute('data-bridge-redact', 'true');
    reg.registerElement('header', header, { type: 'generic' });
    reg.registerElement('title', title, { type: 'generic', label: 'Pricing' });
    reg.registerElement('sign-in', signIn, { type: 'button', label: 'Sign in' });
    reg.registerElement('main', main, { type: 'generic' });
    reg.registerElement('lead', lead, { type: 'generic', label: 'Plans for every team' });
    reg.registerElement('start', start, { type: 'button', label: 'Start trial' });
  });

  afterEach(() => {
    closeRelays();
    page.remove();
    resetGlobalRegistry();
  });

  // --------------------------------------------------------------------------
  // Transport parity
  // --------------------------------------------------------------------------

  it('stored vs stored: the same per-dimension data from both', async () => {
    const request = {
      reference: { snapshot: layoutOne(TOKENS_A) },
      target: { snapshot: layoutTwo(TOKENS_B) },
      options: { returnSnapshots: true },
    };
    const server = await serverHandlers().compareDesigns(request);
    const relay = await relayHandlers().compareDesigns(request);
    expect(server.success).toBe(true);
    const data = server.data!;
    expect(data.status).toBe('compared');
    for (const d of COMPARE_DIMENSIONS)
      expect(data.pairs[0].dimensions[d].status, d).toBe('measured');
    expect(data.capture).toEqual({
      reference: { source: 'stored', snapshots: 1 },
      target: { source: 'stored', snapshots: 1 },
    });
    expect(typeof data.timestamp).toBe('number');
    expect(stable(relay.data as DesignCompareResponse)).toEqual(stable(data));
  });

  it('live vs stored: the live side is captured with non-zero geometry, identically on both', async () => {
    const stored = captureCompareSnapshot(registeredSources()).snapshot;
    // The stored side differs from the page: the call to action grew.
    const changed = JSON.parse(JSON.stringify(stored)) as DesignCompareSnapshot;
    changed.elements.find((e) => e.elementId === 'start')!.rect.width = 240;
    const request = {
      reference: { live: {} },
      target: { snapshot: changed },
      options: { returnSnapshots: true },
    };
    const server = await serverHandlers().compareDesigns(request);
    const relay = await relayHandlers().compareDesigns(request);
    expect(server.success, server.error).toBe(true);
    const data = server.data!;
    expect(data.status).toBe('compared');
    expect(data.capture.reference).toMatchObject({
      source: 'live',
      scope: 'registered',
      elementsSampled: 6,
    });
    const live = data.snapshots!.reference[0];
    expect(live.coordinateSpace).toBe('document');
    expect(live.elements.find((e) => e.elementId === 'start')!.rect).toEqual({
      x: 16,
      y: 200,
      width: 160,
      height: 40,
    });
    const geometry = data.pairs[0].dimensions.geometry;
    expect(geometry.status).toBe('measured');
    if (geometry.status !== 'measured') throw new Error('geometry');
    const start = geometry.differences.pairs.find((p) => p.reference === 'start');
    expect(start?.widthRatioDelta).toBe(0.5);
    expect(stable(relay.data as DesignCompareResponse)).toEqual(stable(data));
  });

  it('style fingerprint: the same components and distance from both, live and stored', async () => {
    const requests = [
      { side: { snapshot: layoutOne(TOKENS_A) }, against: { snapshot: layoutTwo(TOKENS_B) } },
      { side: { live: {} }, against: { snapshot: layoutOne(TOKENS_A) }, returnSnapshot: true },
    ];
    for (const request of requests) {
      const server = await serverHandlers().styleFingerprint(request);
      const relay = await relayHandlers().styleFingerprint(request);
      expect(server.success, server.error).toBe(true);
      expect(server.data!.distance!.components.length).toBe(
        server.data!.fingerprint.components.length
      );
      expect(stable(relay.data as StyleFingerprintResponse)).toEqual(stable(server.data!));
    }
    // A stored fingerprint is a valid `against`.
    const first = await serverHandlers().styleFingerprint({ side: { live: {} } });
    const again = await relayHandlers().styleFingerprint({
      side: { live: {} },
      against: first.data!.fingerprint,
    });
    expect(again.data!.capture.against).toEqual({ source: 'fingerprint' });
    for (const c of again.data!.distance!.components) {
      if (c.status === 'measured' && c.delta !== null) expect(c.delta, c.id).toBe(0);
    }
  });

  it('malformed bodies fail identically with UB-VALIDATION-ERROR', async () => {
    const one = layoutOne(TOKENS_A);
    const compareBad: unknown[] = [
      'not-an-object',
      {},
      { reference: { snapshot: one } },
      { reference: { snapshot: one, live: {} }, target: { snapshot: one } },
      {
        reference: { snapshot: { ...one, schema: 'ui-bridge/design-snapshot@9' } },
        target: { snapshot: one },
      },
      { reference: { live: { scope: 'page' } }, target: { snapshot: one } },
      { reference: { live: { maxElements: 5000 } }, target: { snapshot: one } },
      { reference: { live: { scope: 'document', elementIds: ['a'] } }, target: { snapshot: one } },
      { reference: { snapshot: one }, target: { snapshot: one }, options: { maxListed: -1 } },
      {
        reference: { snapshot: one },
        target: { snapshot: one },
        options: { returnSnapshots: 'yes' },
      },
      // Structure-only (e): a matching value other than the two modes.
      {
        reference: { snapshot: one },
        target: { snapshot: one },
        options: { matching: 'text-only' },
      },
      { reference: { snapshot: [one, one, one, one, one] }, target: { snapshot: one } },
    ];
    for (const request of compareBad) {
      const server = await serverHandlers().compareDesigns(request);
      const relay = await relayHandlers().compareDesigns(request);
      expect(server.success, JSON.stringify(request).slice(0, 120)).toBe(false);
      expect(server.code).toBe('UB-VALIDATION-ERROR');
      expect(failure(relay)).toEqual(failure(server));
    }
    const fingerprintBad: unknown[] = [
      {},
      { side: { snapshot: [one, one] } },
      {
        side: { snapshot: one },
        against: { version: 'ui-bridge/style-fingerprint@0', components: [] },
      },
      { side: { live: {} }, against: { live: {} } },
      { side: { snapshot: one }, returnSnapshot: 1 },
      // A stored fingerprint is input: every component is validated.
      {
        side: { snapshot: one },
        against: { version: 'ui-bridge/style-fingerprint@1', components: [null] },
      },
      {
        side: { snapshot: one },
        against: {
          version: 'ui-bridge/style-fingerprint@1',
          components: [{ id: 'headingToBody', status: 'measured', value: { score: 99 } }],
        },
      },
    ];
    for (const request of fingerprintBad) {
      const server = await serverHandlers().styleFingerprint(request);
      const relay = await relayHandlers().styleFingerprint(request);
      expect(server.success, JSON.stringify(request).slice(0, 120)).toBe(false);
      expect(server.code).toBe('UB-VALIDATION-ERROR');
      expect(failure(relay)).toEqual(failure(server));
    }
  });

  it('two live sides are refused on both transports', async () => {
    const request = { reference: { live: {} }, target: { live: { scope: 'document' } } };
    const server = await serverHandlers().compareDesigns(request);
    const relay = await relayHandlers().compareDesigns(request);
    expect(server.code).toBe('UB-VALIDATION-ERROR');
    expect(server.error).toMatch(/at most one side may be live/);
    expect(failure(relay)).toEqual(failure(server));
  });

  // --------------------------------------------------------------------------
  // Structure-only (e), on both transports
  // --------------------------------------------------------------------------

  it('structure-only runs on both transports and echoes its mode', async () => {
    const request = {
      reference: { snapshot: layoutOne(TOKENS_A) },
      target: { snapshot: layoutOne(TOKENS_A) },
      options: { matching: 'structure-only' },
    };
    const server = await serverHandlers().compareDesigns(request);
    const relay = await relayHandlers().compareDesigns(request);
    const matching = server.data!.pairs[0].matching!;
    expect(matching.mode).toBe('structure-only');
    expect(Object.keys(matching.matchedBy)).toEqual(['structure']);
    expect(stable(relay.data as DesignCompareResponse)).toEqual(stable(server.data!));
  });

  // --------------------------------------------------------------------------
  // Labels
  // --------------------------------------------------------------------------

  it('a registered live capture carries the registry label, so pass 1 fires', async () => {
    const captured = captureCompareSnapshot(registeredSources()).snapshot;
    const byId = new Map(captured.elements.map((e) => [e.elementId, e]));
    // The sign-in button has no text node: its label can only be the registry's.
    expect(byId.get('sign-in')!.label).toBe('Sign in');
    expect(byId.get('start')!.label).toBe('Start trial');
    for (const handlers of [serverHandlers(), relayHandlers()]) {
      const res = await handlers.compareDesigns({
        reference: { live: {} },
        target: { snapshot: captured },
      });
      const matching = res.data!.pairs[0].matching!;
      const byText = matching.pairs.filter((p) => p.pass === 'text').map((p) => p.reference);
      expect(byText).toEqual(expect.arrayContaining(['title', 'sign-in', 'lead', 'start']));
      expect(matching.matchedBy.text).toBe(4);
    }
  });

  it('document scope labels leaf elements with scrubbed visible text; redacted text never matches', async () => {
    const captured = captureCompareSnapshot([], { scope: 'document' }).snapshot;
    const labels = captured.elements.map((e) => e.label).filter(Boolean);
    expect(labels).toEqual(expect.arrayContaining(['Pricing', 'Plans for every team', 'Start']));
    expect(JSON.stringify(captured)).not.toContain('acct 4242');
    const secret = captured.elements.find((e) => e.type === 'label')!;
    expect(secret).toBeDefined();
    expect('label' in secret).toBe(false);
    for (const handlers of [serverHandlers(), relayHandlers()]) {
      const res = await handlers.compareDesigns({
        reference: { live: { scope: 'document' } },
        target: { snapshot: captured },
      });
      const pairs = res.data!.pairs[0].matching!.pairs;
      const secretPair = pairs.find((p) => p.reference === secret.elementId);
      expect(secretPair?.pass).not.toBe('text');
      expect(pairs.filter((p) => p.pass === 'text').length).toBeGreaterThanOrEqual(3);
    }
  });

  it('echoed snapshots contain no label key, live or stored', async () => {
    const stored = captureCompareSnapshot(registeredSources()).snapshot;
    expect(stored.elements.some((e) => 'label' in e)).toBe(true);
    for (const handlers of [serverHandlers(), relayHandlers()]) {
      const compared = await handlers.compareDesigns({
        reference: { live: {} },
        target: { snapshot: stored },
        options: { returnSnapshots: true },
      });
      const fp = await handlers.styleFingerprint({ side: { live: {} }, returnSnapshot: true });
      const echoed = JSON.stringify([compared.data!.snapshots, fp.data!.snapshot]);
      expect(echoed.length).toBeGreaterThan(1000);
      expect(allKeys(JSON.parse(echoed))).not.toContain('label');
      for (const text of ['Sign in', 'Start trial', 'Pricing', 'Plans for every team'])
        expect(JSON.stringify(compared.data)).not.toContain(text);
    }
  });

  // --------------------------------------------------------------------------
  // No aggregate, over both RESPONSE types
  // --------------------------------------------------------------------------

  it('no key or numeric leaf in either response is an aggregate', async () => {
    const FORBIDDEN = /score|total|overall|grade|similarity|sum|weighted|aggregate/i;
    const compared = await serverHandlers().compareDesigns({
      reference: { live: {} },
      target: { snapshot: layoutOne(TOKENS_A) },
      options: { returnSnapshots: true, viewportWidthTolerancePx: 1000 },
    });
    const fp = await relayHandlers().styleFingerprint({
      side: { live: {} },
      against: { snapshot: layoutTwo(TOKENS_B) },
      returnSnapshot: true,
    });
    for (const data of [compared.data, fp.data]) {
      const keys = allKeys(data);
      expect(keys.length).toBeGreaterThan(50);
      expect(keys.filter((k) => FORBIDDEN.test(k))).toEqual([]);
    }
    const compareAllowed = [
      /^viewport\.(reference|target)\[\]\.(width|height|devicePixelRatio)$/,
      /^pairs\[\]\.width$/,
      /^pairs\[\]\.matching\.(matchedBy|truncation)\./,
      /^pairs\[\]\.matching\.unmatched\.(reference|target)\[\]\.band$/,
      new RegExp(`^pairs\\[\\]\\.dimensions\\.(${COMPARE_DIMENSIONS.join('|')})\\.`),
      /^unpairedViewports\./,
      /^excluded\.(reference|target)\./,
      /^capture\.(reference|target)\.\w+$/,
      /^snapshots\./,
      /^(timestamp|durationMs)$/,
    ];
    const fingerprintAllowed = [
      /^fingerprint\.components\[\]\.value$/,
      /^fingerprint\.capture\./,
      /^distance\.components\[\]\.(a|b|delta)$/,
      /^capture\.(side|against)\.\w+$/,
      /^snapshot\./,
      /^(timestamp|durationMs)$/,
    ];
    const bad = (data: unknown, allowed: RegExp[]): string[] =>
      numericLeaves(data).filter((p) => !allowed.some((re) => re.test(p)));
    expect(numericLeaves(compared.data).length).toBeGreaterThan(50);
    expect(bad(compared.data, compareAllowed)).toEqual([]);
    expect(bad(fp.data, fingerprintAllowed)).toEqual([]);
    // The walk can fail: a planted top-level number is caught by the same allow-list.
    expect(bad({ ...compared.data, overall: 0.8 }, compareAllowed)).toEqual(['overall']);
    expect(bad({ ...fp.data, similarity: 0.8 }, fingerprintAllowed)).toEqual(['similarity']);
    expect(Array.isArray(fp.data!.distance!.components)).toBe(true);
  });
});
