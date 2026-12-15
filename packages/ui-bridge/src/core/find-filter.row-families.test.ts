/**
 * One find-row rule for both doors — plan
 * `2026-12-14-game-bridge-residue-followups`, Phase 6.
 *
 * `rowFamiliesFor` names the row families the canonical filter can keep, and
 * both doors' pruning reads it: the executor's `find` (which families it
 * BUILDS) and the direct server's `find` (whether it runs its DOM fallback
 * scan). Three answers are pinned here:
 *
 * - the server builds no DOM-fallback row for a find scoped to media or
 *   content, as it already builds none for a find by `entityKind`;
 * - `srcPattern: ''` is read alike by the pruning and the filter (as absent),
 *   so it answers on each door exactly what the request without it answers;
 * - an action on an id a scanning `find()` dropped answers `UB-STALE-ELEMENT`
 *   `staleReason: 'detached'`, not "never registered".
 *
 * Building a row costs a full element-state read, so builds are counted as
 * `window.getComputedStyle` calls on the DOM nodes, as the entity-kind pruning
 * test does (`find-filter.entity-kind-pruning.test.ts`).
 */

import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { getGlobalRegistry, resetGlobalRegistry } from './registry';
import { isFindRefusalError, rowFamiliesFor } from './find-filter';
import { makeSceneHost, reading } from './__fixtures__/geometry-scene';
import { createHandlers } from '../server/handlers';
import { createActionExecutor, DefaultActionExecutor } from '../control/action-executor';
import type { FindRequest } from '../control/types';

const BUTTONS = 40;

type Row = { id: string; label?: string; registered?: boolean; registeredAt?: number };

type Outcome =
  | { refused: false; elements: Row[]; total: number }
  | { refused: true; code: string | undefined };

type Door = (request?: FindRequest) => Promise<Outcome>;

let buttons: HTMLButtonElement[] = [];

/** A find body as an untyped caller sends it, with a field of the wrong type. */
function wire(body: Record<string, unknown>): FindRequest {
  // type-boundary: the subject is a find body whose field has a type `FindRequest` forbids
  return body as never;
}
let styleReads: MockInstance<Window['getComputedStyle']>;

/** 40 unregistered buttons with distinct text. */
function addButtons(): void {
  document.body.innerHTML = '';
  buttons = [];
  for (let i = 0; i < BUTTONS; i++) {
    const button = document.createElement('button');
    button.textContent = `Item ${i}`;
    document.body.appendChild(button);
    buttons.push(button);
  }
}

/**
 * The buttons, plus a registered content row, a registered media row and
 * geometry rows of kinds `a` and `b` (all interactive) in one scene host.
 */
function populate(): void {
  addButtons();
  const content = document.createElement('p');
  content.textContent = 'Scrollback';
  document.body.appendChild(content);
  const media = document.createElement('img');
  media.alt = 'Preview';
  document.body.appendChild(media);
  const reg = getGlobalRegistry();
  reg.registerElement('pane-content', content, { type: 'generic', category: 'content' });
  reg.registerElement('pane-media', media, { type: 'image', category: 'media' });
  registerGeometry();
}

function registerGeometry(): void {
  const reg = getGlobalRegistry();
  const host = makeSceneHost();
  reg.registerElement('scene:city:a-1', host, {
    geometry: () => reading(),
    label: 'A 1',
    entityKind: 'a',
  });
  reg.registerElement('scene:city:b-1', host, {
    geometry: () => reading(),
    label: 'B 1',
    entityKind: 'b',
  });
}

/** Element-state reads on the buttons, summed. */
async function counting<T>(run: () => Promise<T>): Promise<{ result: T; built: number }> {
  styleReads.mockClear();
  const result = await run();
  const tracked = new Set<Element>(buttons);
  const built = styleReads.mock.calls.filter(([node]) => tracked.has(node)).length;
  return { result, built };
}

const viaExecutor: Door = async (request) => {
  try {
    const res = await createActionExecutor(getGlobalRegistry()).find(request);
    return { refused: false, elements: res.elements, total: res.total };
  } catch (err) {
    if (!isFindRefusalError(err)) throw err;
    return { refused: true, code: err.code };
  }
};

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

/** `outcome` without the server's per-materialization timestamp. */
function stable(outcome: Outcome): Outcome {
  if (outcome.refused) return outcome;
  return {
    ...outcome,
    elements: outcome.elements.map(({ registeredAt: _registeredAt, ...rest }) => rest),
  };
}

const DOORS: Array<[string, Door]> = [
  ['executor', viaExecutor],
  ['server', viaServer],
];

beforeEach(() => {
  resetGlobalRegistry();
  styleReads = vi.spyOn(window, 'getComputedStyle');
});

afterEach(() => {
  styleReads.mockRestore();
  resetGlobalRegistry();
  document.body.innerHTML = '';
});

describe('rowFamiliesFor', () => {
  it('keeps every family for no request and {}, and none for a request the filter refuses', () => {
    const every = { dom: true, content: true, media: true };
    for (const request of [undefined, null, {}]) {
      expect(rowFamiliesFor(request)).toEqual({ ...every, geometry: every });
    }
    const none = { dom: false, content: false, media: false };
    for (const request of [wire({ srcPattern: 5 }), wire({ mediaType: 5 }), { limit: -1 }]) {
      expect(rowFamiliesFor(request)).toEqual({ ...none, geometry: none });
    }
  });

  /**
   * The executor's pruning flags as they stood before this rule replaced them
   * (ui-bridge 5f222aeb, `control/action-executor.ts:2572-2588`), the oracle
   * every request but `srcPattern: ''` must still agree with.
   */
  function oldFamilies(criteria: Record<string, unknown>) {
    const mediaFacts =
      criteria.mediaType != null ||
      criteria.brokenOnly === true ||
      criteria.missingAltOnly === true ||
      criteria.srcPattern != null ||
      criteria.oversizeThreshold != null;
    const mediaOnly = criteria.mediaOnly === true || mediaFacts;
    const contentOnly = criteria.contentOnly === true || criteria.contentRole != null;
    const interactiveOnly = (criteria.interactive_only ?? criteria.interactiveOnly) === true;
    const geometryOnly = typeof criteria.entityKind === 'string';
    const keepInteractive = !mediaOnly && !contentOnly;
    const keepContent = !interactiveOnly && !mediaOnly && criteria.includeContent !== false;
    const keepMedia = !interactiveOnly && !contentOnly && criteria.includeMedia !== false;
    return {
      dom: keepInteractive && !geometryOnly,
      content: keepContent && !geometryOnly,
      media: keepMedia && (!geometryOnly || mediaFacts),
      geometry: { dom: keepInteractive, content: keepContent, media: keepMedia },
    };
  }

  it('agrees with the old executor flags on every request it accepts but srcPattern: ""', () => {
    const axes: Array<[string, unknown[]]> = [
      ['interactive_only', [undefined, null, true, false]],
      ['interactiveOnly', [undefined, true]],
      ['includeContent', [undefined, null, false]],
      ['includeMedia', [undefined, null, false]],
      ['mediaOnly', [undefined, true]],
      ['contentOnly', [undefined, true]],
      ['contentRole', [undefined, '', 'x']],
      ['entityKind', [undefined, null, '', 'a']],
      [
        'media fact',
        [
          undefined,
          ['mediaType', 'image'],
          ['srcPattern', 'cdn'],
          ['brokenOnly', true],
          ['missingAltOnly', true],
          ['oversizeThreshold', 100],
          ['mediaType', ''],
        ],
      ],
    ];
    let requests: Array<Record<string, unknown>> = [{}];
    for (const [key, values] of axes) {
      requests = requests.flatMap((request) =>
        values.map((value) => {
          if (value === undefined) return request;
          if (key === 'media fact') {
            const [factKey, factValue] = value as [string, unknown];
            return { ...request, [factKey]: factValue };
          }
          return { ...request, [key]: value };
        })
      );
    }
    expect(requests.length).toBeGreaterThan(1000);
    for (const request of requests) {
      expect([request, rowFamiliesFor(request)]).toEqual([request, oldFamilies(request)]);
    }
  });

  it("reads srcPattern '' as absent, and mediaType / contentRole / entityKind '' as values", () => {
    expect(rowFamiliesFor({ srcPattern: '' })).toEqual(rowFamiliesFor({}));
    expect(rowFamiliesFor({ mediaType: '' })).toMatchObject({ dom: false, media: true });
    expect(rowFamiliesFor({ contentRole: '' })).toMatchObject({ dom: false, content: true });
    expect(rowFamiliesFor({ entityKind: '' })).toMatchObject({
      dom: false,
      content: false,
      media: false,
    });
  });

  it('keeps the non-geometry media rows a find by kind with a media fact must see', () => {
    expect(rowFamiliesFor({ entityKind: 'a', mediaType: 'image' })).toEqual({
      dom: false,
      content: false,
      media: true,
      geometry: { dom: false, content: false, media: true },
    });
  });
});

describe('server find: a find that can keep no DOM row builds no fallback row', () => {
  // Only interactive geometry rows are registered, so a media- or content-
  // scoped find keeps nothing from the registry and reaches the fallback.
  beforeEach(() => {
    addButtons();
    registerGeometry();
  });

  /** The server's find builds no DOM row for `request` and answers nothing. */
  async function expectNoFallbackRow(request: FindRequest): Promise<void> {
    const { result, built } = await counting(() => viaServer(request));
    expect(result).toEqual({ refused: false, elements: [], total: 0 });
    expect(built).toBe(0);
  }

  it('mediaOnly builds no DOM row and answers nothing', () =>
    expectNoFallbackRow({ mediaOnly: true }));

  it('contentOnly builds no DOM row and answers nothing', () =>
    expectNoFallbackRow({ contentOnly: true }));

  it('contentRole builds no DOM row and answers nothing', () =>
    expectNoFallbackRow({ contentRole: 'x' }));

  it('{ exact_text }, which only the fallback can answer, still reaches it', async () => {
    const { result, built } = await counting(() => viaServer({ exact_text: 'Item 7' }));
    expect(result.refused).toBe(false);
    if (!result.refused) expect(result.elements.map((r) => r.label)).toEqual(['Item 7']);
    expect(built).toBeGreaterThan(0);
  });
});

describe.each(DOORS)("%s find: srcPattern '' is read as absent", (_door, door) => {
  beforeEach(() => populate());

  it("{ srcPattern: '' } answers what {} answers, with the same builds", async () => {
    const plain = await counting(() => door({}));
    expect(stable(plain.result)).toMatchObject({ refused: false });
    const empty = await counting(() => door({ srcPattern: '' }));
    expect(stable(empty.result)).toEqual(stable(plain.result));
    expect(empty.built).toBe(plain.built);
  });

  it("{ entityKind: 'a', srcPattern: '' } answers what { entityKind: 'a' } answers", async () => {
    const plain = await door({ entityKind: 'a' });
    if (plain.refused) throw new Error(`refused: ${plain.code}`);
    expect(plain.elements.map((r) => r.id)).toEqual(['scene:city:a-1']);
    expect(stable(await door({ entityKind: 'a', srcPattern: '' }))).toEqual(stable(plain));
  });
});

describe('executor: an id a scan dropped is stale, not never-registered', () => {
  beforeEach(() => addButtons());

  it('discover a node, remove it, find({}), act on the id → UB-STALE-ELEMENT detached', async () => {
    const executor = createActionExecutor(getGlobalRegistry());
    const row = (await executor.find({})).elements.find((r) => r.label === 'Item 7');
    expect(row?.registered).toBe(false);
    buttons[7]!.remove();
    await executor.find({});

    const result = await executor.executeAction(row!.id, { action: 'click' });

    expect(result.success).toBe(false);
    expect(result.failureDetails).toMatchObject({
      errorCode: 'UB-STALE-ELEMENT',
      staleReason: 'detached',
    });
  });

  it('an id a later scan hands out again to another node acts on that node', async () => {
    const executor = createActionExecutor(getGlobalRegistry());
    const row = (await executor.find({})).elements.find((r) => r.label === 'Item 7');
    buttons[7]!.remove();
    await executor.find({});
    const fresh = document.createElement('button');
    fresh.textContent = 'Item 7';
    document.body.appendChild(fresh);
    let clicks = 0;
    fresh.addEventListener('click', () => clicks++);
    const again = (await executor.find({})).elements.find((r) => r.label === 'Item 7');
    expect(again?.id).toBe(row!.id);

    const result = await executor.executeAction(row!.id, { action: 'click' });

    expect(result.success, result.error).toBe(true);
    expect(clicks).toBe(1);
  });

  it('an id the discovery cache evicted → UB-STALE-ELEMENT detached', async () => {
    const executor = new DefaultActionExecutor(getGlobalRegistry(), undefined, {
      maxDiscoveryCacheSize: 5,
    });
    const row = (await executor.find({})).elements.find((r) => r.label === 'Item 0');
    expect(row?.registered).toBe(false);

    const result = await executor.executeAction(row!.id, { action: 'click' });

    expect(result.failureDetails).toMatchObject({
      errorCode: 'UB-STALE-ELEMENT',
      staleReason: 'detached',
    });
  });

  it('a find the filter refuses leaves an earlier id resolvable', async () => {
    const executor = createActionExecutor(getGlobalRegistry());
    const row = (await executor.find({})).elements.find((r) => r.label === 'Item 7');
    let clicks = 0;
    buttons[7]!.addEventListener('click', () => clicks++);

    const refused = await executor.find(wire({ mediaOnly: true, root: 5 })).then(
      () => undefined,
      (err: unknown) => (isFindRefusalError(err) ? err.code : err)
    );
    expect(refused).toBe('UB-VALIDATION-ERROR');
    const result = await executor.executeAction(row!.id, { action: 'click' });

    expect(result.success, result.error).toBe(true);
    expect(clicks).toBe(1);
  });

  it('remembers the most recent 1,000 dropped ids, forgetting the oldest first', async () => {
    document.body.innerHTML = '';
    buttons = [];
    for (let i = 0; i < 1100; i++) {
      const button = document.createElement('button');
      button.textContent = `Row ${i}`;
      document.body.appendChild(button);
      buttons.push(button);
    }
    // A 5-entry cache evicts 1,095 ids in this one find, oldest first.
    const executor = new DefaultActionExecutor(getGlobalRegistry(), undefined, {
      maxDiscoveryCacheSize: 5,
    });
    const rows = (await executor.find({})).elements;
    const idOf = (label: string) => rows.find((r) => r.label === label)!.id;

    const oldest = await executor.executeAction(idOf('Row 0'), { action: 'click' });
    const newest = await executor.executeAction(idOf('Row 1090'), { action: 'click' });

    expect(oldest.failureDetails).toMatchObject({ errorCode: 'UB-ELEM-NOT-FOUND' });
    expect(newest.failureDetails).toMatchObject({
      errorCode: 'UB-STALE-ELEMENT',
      staleReason: 'detached',
    });
  }, 60_000);

  it('an id no find handed out keeps UB-ELEM-NOT-FOUND, with the hint naming the rescan', async () => {
    const executor = createActionExecutor(getGlobalRegistry());
    await executor.find({});
    const result = await executor.executeAction('dom-button-nothing-like-it', {
      action: 'click',
    });
    expect(result.failureDetails).toMatchObject({ errorCode: 'UB-ELEM-NOT-FOUND' });
    expect(result.error).toContain('drops the ids earlier finds discovered');
  });
});
