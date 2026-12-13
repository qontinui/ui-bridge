/**
 * A find by `entityKind` builds no DOM row — plan
 * `2026-12-13-game-bridge-followups-residue`, Phase 7.
 *
 * Only a geometry registration carries an `entityKind` (`core/registry.ts`),
 * so a find that names one can keep geometry rows and nothing else. Before
 * this, the executor scanned and built every DOM row, and every registered
 * content and media row, for the canonical filter to discard. The direct
 * server, whenever no geometry row carried the kind, built every DOM row in
 * its fallback scan and discarded those too.
 *
 * Building a row costs a full element-state read, so this counts builds as
 * `window.getComputedStyle` calls on the nodes that are not geometry hosts
 * (`getElementState` → `readLayout`, the read every row builder makes). Every
 * test enters through a door — the direct server's `find` (`createHandlers`,
 * once over the `POST /control/find` route an app mounts it on) and the
 * executor's `find`, built by `createActionExecutor` as `UIBridgeProvider`
 * builds it — and every answer is checked against the one a find without the
 * kind gives, filtered here by hand. Two more answers are pinned: the refusal a
 * media fact gives for a media row it cannot evaluate, which the pruning must
 * not change, and what `executeAction` answers for an id an earlier find handed
 * out (resolved while its node is in the DOM, stale on every action once it is
 * not, until a find that scans clears the cache).
 */

import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { getGlobalRegistry, resetGlobalRegistry } from './registry';
import { isFindRefusalError } from './find-filter';
import { makeSceneHost, reading } from './__fixtures__/geometry-scene';
import { createHandlers } from '../server/handlers';
import { createNextRouteHandlers } from '../server/nextjs';
import { createActionExecutor } from '../control/action-executor';
import type { FindRequest } from '../control/types';

const BUTTONS = 40;

type Row = {
  id: string;
  label?: string;
  entityKind?: string;
  registered?: boolean;
  registeredAt?: number;
};

/** What a door answered: its rows, or the typed refusal it gave instead. */
type Outcome =
  | { refused: false; elements: Row[]; total: number }
  | { refused: true; code: string | undefined; transport?: string };

type Door = (request?: FindRequest) => Promise<Outcome>;

let buttons: HTMLButtonElement[] = [];
/** The nodes no geometry row is drawn in: every one of them is a DOM row. */
let tracked: Element[] = [];
let styleReads: MockInstance<Window['getComputedStyle']>;

/**
 * A find body as an untyped caller sends it, whose `entityKind` is `null` or a
 * number.
 */
function wire(body: { entityKind: unknown }): FindRequest {
  // type-boundary: the subject is a find body whose `entityKind` is null or a number, which `FindRequest` forbids
  return body as never;
}

/**
 * 40 unregistered buttons with distinct text, a content row and a media row
 * (registered, neither of them geometry), and geometry rows of kinds `a` and
 * `b` drawn in one scene host. With `register: false`, the buttons alone.
 */
function populate({ register }: { register: boolean } = { register: true }): void {
  document.body.innerHTML = '';
  buttons = [];
  for (let i = 0; i < BUTTONS; i++) {
    const button = document.createElement('button');
    button.textContent = `Item ${i}`;
    document.body.appendChild(button);
    buttons.push(button);
  }
  const content = document.createElement('p');
  content.textContent = 'Scrollback';
  document.body.appendChild(content);
  const media = document.createElement('img');
  media.alt = 'Preview';
  document.body.appendChild(media);
  tracked = [...buttons, content, media];
  if (!register) return;

  const reg = getGlobalRegistry();
  reg.registerElement('pane-content', content, { type: 'generic', category: 'content' });
  reg.registerElement('pane-media', media, { type: 'image', category: 'media' });
  const host = makeSceneHost();
  reg.registerElement('scene:city:a-1', host, {
    geometry: () => reading(),
    label: 'A 1',
    entityKind: 'a',
  });
  reg.registerElement('scene:city:a-2', host, {
    geometry: () => reading(),
    label: 'A 2',
    entityKind: 'a',
  });
  reg.registerElement('scene:city:b-1', host, {
    geometry: () => reading(),
    label: 'B 1',
    entityKind: 'b',
  });
}

/** Element-state reads per tracked node, in `tracked` order. */
async function counting<T>(run: () => Promise<T>): Promise<{ result: T; built: number[] }> {
  styleReads.mockClear();
  const result = await run();
  const reads = new Map<Element, number>();
  for (const [node] of styleReads.mock.calls) reads.set(node, (reads.get(node) ?? 0) + 1);
  return { result, built: tracked.map((node) => reads.get(node) ?? 0) };
}

const sum = (counts: number[]) => counts.reduce((a, b) => a + b, 0);
const ids = (rows: Row[]) => rows.map((r) => r.id);

/**
 * `outcome` without the one field two equal answers may differ in: the
 * server stamps a row it synthesizes with the time it materialized it
 * (`server/materialize-elements.ts`).
 */
function stable(outcome: Outcome): Outcome {
  if (outcome.refused) return outcome;
  return {
    ...outcome,
    elements: outcome.elements.map((row) => {
      const { registeredAt: _registeredAt, ...rest } = row;
      return rest;
    }),
  };
}

/** The executor's find, on an executor built as `UIBridgeProvider` builds it. */
const viaExecutor: Door = async (request) => {
  try {
    const res = await createActionExecutor(getGlobalRegistry()).find(request);
    return { refused: false, elements: res.elements, total: res.total };
  } catch (err) {
    if (!isFindRefusalError(err)) throw err;
    return { refused: true, code: err.code, transport: err.refusal.transport };
  }
};

/** The direct server's find. A request object skips the settle wait; no request is sent as none. */
const viaServer: Door = async (request) => {
  const registry = getGlobalRegistry();
  const handlers = createHandlers(registry, createActionExecutor(registry));
  const res = await handlers.find(
    request === undefined ? undefined : { skipSettle: true, ...request }
  );
  if (!res.success) return { refused: true, code: res.code };
  if (!res.data) throw new Error('a successful find answered no data');
  return { refused: false, elements: res.data.elements, total: res.data.total };
};

/**
 * The direct server's find over the route an app mounts it on, `POST
 * /control/find` through `createNextRouteHandlers`. Answers the response body.
 */
async function viaRoute(request: FindRequest): Promise<unknown> {
  const registry = getGlobalRegistry();
  const routes = createNextRouteHandlers(createHandlers(registry, createActionExecutor(registry)));
  const url = 'http://app.test/api/ui-bridge/control/find';
  const response = await routes.POST(
    Object.assign(
      new Request(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skipSettle: true, ...request }),
      }),
      { nextUrl: new URL(url) }
    ),
    { params: { path: ['control', 'find'] } }
  );
  return response.json();
}

const DOORS: Array<[string, Door]> = [
  ['executor', viaExecutor],
  ['server', viaServer],
];

/** The answer an un-refused outcome carries; fails the test on a refusal. */
function answered(outcome: Outcome): { elements: Row[]; total: number } {
  if (outcome.refused) throw new Error(`refused: ${outcome.code}`);
  return { elements: outcome.elements, total: outcome.total };
}

/** `outcome`'s rows kept to the ones whose served kind is `kind`. */
function ofKind(outcome: Outcome, kind: string): { elements: Row[]; total: number } {
  const elements = answered(outcome).elements.filter((r) => r.entityKind === kind);
  return { elements, total: elements.length };
}

beforeEach(() => {
  resetGlobalRegistry();
  styleReads = vi.spyOn(window, 'getComputedStyle');
});

afterEach(() => {
  styleReads.mockRestore();
  resetGlobalRegistry();
  document.body.innerHTML = '';
});

describe('executor find by entityKind', () => {
  beforeEach(() => populate());

  it("{ entityKind: 'a' } builds no non-geometry row", async () => {
    const { result, built } = await counting(() => viaExecutor({ entityKind: 'a' }));
    expect(ids(answered(result).elements)).toEqual(['scene:city:a-1', 'scene:city:a-2']);
    expect(sum(built)).toBe(0);
  });

  it("{ entityKind: 'a' } answers what {} answers, kept to kind a", async () => {
    const expected = ofKind(await viaExecutor({}), 'a');
    expect(ids(expected.elements)).toEqual(['scene:city:a-1', 'scene:city:a-2']);
    expect(answered(await viaExecutor({ entityKind: 'a' }))).toEqual(expected);
  });

  it('{} still builds every row', async () => {
    const { result, built } = await counting(() => viaExecutor({}));
    expect(built.every((reads) => reads > 0)).toBe(true);
    const labels = answered(result).elements.map((r) => r.label);
    expect(labels).toEqual(expect.arrayContaining(buttons.map((b) => b.textContent)));
    expect(ids(answered(result).elements)).toEqual(
      expect.arrayContaining(['pane-content', 'pane-media'])
    );
  });

  it('a button id an earlier find handed out still resolves after a find by kind', async () => {
    const executor = createActionExecutor(getGlobalRegistry());
    const row = (await executor.find({})).elements.find((r) => r.label === 'Item 7');
    // A synthesized id: only this executor's discovery cache can resolve it.
    expect(row?.registered).toBe(false);
    let clicks = 0;
    buttons[7]!.addEventListener('click', () => clicks++);

    await executor.find({ entityKind: 'a' });
    const result = await executor.executeAction(row!.id, { action: 'click' });

    expect(result.success, result.error).toBe(true);
    expect(clicks).toBe(1);
  });

  it('a button id an earlier find handed out still resolves after a find by media and one by content', async () => {
    const executor = createActionExecutor(getGlobalRegistry());
    const row = (await executor.find({})).elements.find((r) => r.label === 'Item 7');
    expect(row?.registered).toBe(false);
    let clicks = 0;
    buttons[7]!.addEventListener('click', () => clicks++);

    await executor.find({ mediaOnly: true });
    const afterMedia = await executor.executeAction(row!.id, { action: 'click' });
    expect(afterMedia.success, afterMedia.error).toBe(true);
    await executor.find({ contentOnly: true });
    const afterContent = await executor.executeAction(row!.id, { action: 'click' });
    expect(afterContent.success, afterContent.error).toBe(true);
    expect(clicks).toBe(2);
  });

  it('an id whose node a re-render replaced is reported UB-STALE-ELEMENT detached after a find by kind', async () => {
    const executor = createActionExecutor(getGlobalRegistry());
    const row = (await executor.find({})).elements.find((r) => r.label === 'Item 7');
    expect(row?.registered).toBe(false);
    const fresh = document.createElement('button');
    fresh.textContent = 'Item 7';
    buttons[7]!.replaceWith(fresh);

    await executor.find({ entityKind: 'a' });
    const result = await executor.executeAction(row!.id, { action: 'click' });

    expect(result.success).toBe(false);
    expect(result.failureDetails).toMatchObject({
      errorCode: 'UB-STALE-ELEMENT',
      staleReason: 'detached',
    });
  });

  it('an id discover() handed out is reported UB-STALE-ELEMENT detached on a first action and on a retry once its node leaves the DOM', async () => {
    const executor = createActionExecutor(getGlobalRegistry());
    const [row] = (await executor.discover({})).elements.filter((r) => r.label === 'Item 7');
    expect(row?.registered).toBe(false);
    buttons[7]!.remove();

    const first = await executor.executeAction(row!.id, { action: 'click' });
    const retry = await executor.executeAction(row!.id, { action: 'click' });

    expect(
      [first, retry].map((r) => [
        r.success,
        r.failureDetails?.errorCode,
        r.failureDetails?.staleReason,
      ])
    ).toEqual([
      [false, 'UB-STALE-ELEMENT', 'detached'],
      [false, 'UB-STALE-ELEMENT', 'detached'],
    ]);
  });
});

describe('server find by entityKind', () => {
  it("over the /control/find route, { entityKind: 'c' }, a kind no row carries, builds no fallback row and answers nothing", async () => {
    populate();
    const { result, built } = await counting(() => viaRoute({ entityKind: 'c' }));
    expect(result).toMatchObject({ success: true, data: { elements: [], total: 0 } });
    expect(sum(built)).toBe(0);
  });

  it("{ entityKind: 'a' } answers what {} answers, kept to kind a", async () => {
    populate();
    const expected = ofKind(await viaServer({}), 'a');
    expect(ids(expected.elements)).toEqual(['scene:city:a-1', 'scene:city:a-2']);
    expect(answered(await viaServer({ entityKind: 'a' }))).toEqual(expected);
  });

  it('{ exact_text }, which only the fallback can answer, still answers its one row', async () => {
    populate();
    // No registered row carries this text, so the row can only be the fallback's.
    const { elements } = answered(await viaServer({ exact_text: 'Item 7' }));
    expect(elements.map((r) => r.label)).toEqual(['Item 7']);
  });

  it('with nothing registered, { entityKind: null } and no request answer the fallback rows, as {} does', async () => {
    populate({ register: false });
    const plain = await counting(() => viaServer({}));
    expect(answered(plain.result).elements).toHaveLength(BUTTONS);
    for (const request of [wire({ entityKind: null }), undefined]) {
      const other = await counting(() => viaServer(request));
      expect(stable(other.result)).toEqual(stable(plain.result));
      expect(other.built).toEqual(plain.built);
    }
  });
});

describe.each(DOORS)('%s find: the requests that do not prune', (doorName, door) => {
  beforeEach(() => populate());

  it('{ entityKind: null } and no request answer exactly as {}, with the same builds', async () => {
    const plain = await counting(() => door({}));
    expect(sum(plain.built)).toBeGreaterThan(0);
    for (const request of [wire({ entityKind: null }), undefined]) {
      const other = await counting(() => door(request));
      expect(stable(other.result)).toEqual(stable(plain.result));
      expect(other.built).toEqual(plain.built);
    }
  });

  it('{ entityKind: 5 } is refused UB-VALIDATION-ERROR', async () => {
    const outcome = await door(wire({ entityKind: 5 }));
    expect(outcome).toMatchObject({ refused: true, code: 'UB-VALIDATION-ERROR' });
    if (doorName === 'executor') expect(outcome).toMatchObject({ transport: 'executor' });
  });
});

describe.each(DOORS)('%s find: the requests that prune', (_door, door) => {
  beforeEach(() => populate());

  it("{ entityKind: '' } builds no non-geometry row and answers what {} answers, kept to kind ''", async () => {
    const expected = ofKind(await door({}), '');
    const { result, built } = await counting(() => door({ entityKind: '' }));
    expect(answered(result)).toEqual(expected);
    expect(sum(built)).toBe(0);
  });

  it('{ entityKind, mediaOnly, includeMedia: false } is still refused UB-VALIDATION-ERROR', async () => {
    const outcome = await door({ entityKind: 'a', mediaOnly: true, includeMedia: false });
    expect(outcome).toMatchObject({ refused: true, code: 'UB-VALIDATION-ERROR' });
  });

  it('{ entityKind, mediaOnly } builds no non-geometry row and answers what { mediaOnly } answers, kept to its kind', async () => {
    // A geometry entity drawn as media, so the kept set is not empty.
    getGlobalRegistry().registerElement('scene:city:a-media', document.getElementById('scene')!, {
      geometry: () => reading(),
      label: 'A media',
      entityKind: 'a',
      category: 'media',
    });
    const mediaRows = answered(await door({ mediaOnly: true }));
    expect(ids(mediaRows.elements)).toEqual(['pane-media', 'scene:city:a-media']);
    const expected = ofKind(await door({ mediaOnly: true }), 'a');
    expect(ids(expected.elements)).toEqual(['scene:city:a-media']);

    const { result, built } = await counting(() => door({ entityKind: 'a', mediaOnly: true }));
    expect(answered(result)).toEqual(expected);
    expect(sum(built)).toBe(0);
  });

  it("{ entityKind: 'a', mediaType: 'image' } is refused as { mediaType: 'image' } is, over a media row with no observation", async () => {
    const plain = await door({ mediaType: 'image' });
    expect(plain).toMatchObject({
      refused: true,
      code: 'UB-OBS-CAPABILITY-UNAVAILABLE-IN-BUILD',
    });
    expect(await door({ entityKind: 'a', mediaType: 'image' })).toEqual(plain);
  });
});
