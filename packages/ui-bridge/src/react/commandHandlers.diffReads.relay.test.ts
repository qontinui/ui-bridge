/**
 * The four diff reads beside `/ai/diff` — `categorizeLastDiff`,
 * `getScopedDiff`, `summarizeDiff`, `analyzeStructuredChanges` — answer over
 * the relay what the in-process `createHandlers` answers (plan
 * `2026-12-14-game-bridge-residue-followups`, Phase 1). Both doors compute
 * them through `../ai/diff-reads.ts`; until then the relay answered each with a
 * canned "no change" whatever the page did.
 *
 * Each door is reached the way a caller reaches it: the in-process handler
 * set over the global registry, and the relay command a relay client runs in
 * the page (`executeCommand`), its payload and answer carried over the
 * relay's JSON hop. One case also enters through `createRelayHandlers`, the
 * server half that forwards `/ai/scoped-diff` and the rest to that command.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import { createActionExecutor } from '../control/action-executor';
import { createHandlers } from '../server/handlers';
import { createRelayHandlers } from '../server/relay-handlers';
import { CommandRelay } from '../server/command-relay';
import type { APIResponse } from '../server/types';
import { getGlobalBookmarkStore } from '../ai/bookmarks';
import { executeCommand, __resetRelayForTest, type BridgeAccess } from './commandHandlers';
import { overTheWire } from './__tests__/relay-into-listener';
import type { CategorizedDiff, SemanticDiff, StructuredChangeAnalysis } from '../ai/types';

const bridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

/** A fixed instant in December 2026, in milliseconds. */
const T0 = 1_797_000_000_000;

/** One read's answer: its data, or the code it was refused with. */
type Answer<T> = { ok: true; data: T } | { ok: false; code: string | undefined; error: string };

/** The diff routes this file reads, on either door. */
interface DiffDoor {
  name: 'in-process' | 'relay';
  diff(): Promise<Answer<SemanticDiff | null>>;
  saveBookmark(name: string): Promise<Answer<unknown>>;
  categorize(): Promise<Answer<CategorizedDiff | null>>;
  scoped(request: { scope: string; fromBookmark?: string }): Promise<Answer<SemanticDiff | null>>;
  summarize(request: {
    budget: number;
    fromBookmark?: string;
  }): Promise<Answer<{ summary: string }>>;
  structured(request: { fromBookmark?: string }): Promise<Answer<StructuredChangeAnalysis>>;
}

function fromResponse<T>(response: APIResponse<T>): Answer<T> {
  return response.success
    ? { ok: true, data: response.data as T }
    : { ok: false, code: response.code, error: response.error ?? '' };
}

function inProcessDoor(): DiffDoor {
  const registry = getGlobalRegistry();
  const handlers = createHandlers(registry, createActionExecutor(registry));
  return {
    name: 'in-process',
    diff: async () => fromResponse(await handlers.getSemanticDiff()),
    saveBookmark: async (name) => fromResponse(await handlers.saveBookmark({ name })),
    categorize: async () => fromResponse(await handlers.categorizeLastDiff()),
    scoped: async (request) => fromResponse(await handlers.getScopedDiff(request)),
    summarize: async (request) => fromResponse(await handlers.summarizeDiff(request)),
    structured: async (request) => fromResponse(await handlers.analyzeStructuredChanges(request)),
  };
}

/**
 * The relay command for `action`, payload and answer over the JSON hop. A
 * `success: false` answer is a failed command (what `relayCommand` lifts into
 * a failed envelope); anything else is the command's data.
 */
async function relay<T>(action: string, payload: Record<string, unknown> = {}): Promise<Answer<T>> {
  const answer = JSON.parse(
    JSON.stringify(await executeCommand(action, overTheWire(payload), bridge)) ?? 'null'
  ) as unknown;
  if (
    answer !== null &&
    typeof answer === 'object' &&
    (answer as { success?: unknown }).success === false
  ) {
    const failed = answer as { code?: string; error?: string };
    return { ok: false, code: failed.code, error: failed.error ?? '' };
  }
  return { ok: true, data: answer as T };
}

function relayDoor(): DiffDoor {
  return {
    name: 'relay',
    diff: () => relay('getSemanticDiff'),
    saveBookmark: (name) => relay('saveBookmark', { name }),
    categorize: () => relay('categorizeLastDiff'),
    scoped: (request) => relay('getScopedDiff', request),
    summarize: (request) => relay('summarizeDiff', request),
    structured: (request) => relay('analyzeStructuredChanges', request),
  };
}

const DOORS = { 'in-process': inProcessDoor, relay: relayDoor };
const DOOR_NAMES = Object.keys(DOORS) as Array<keyof typeof DOORS>;

function data<T>(answer: Answer<T>): T {
  expect(answer.ok, answer.ok ? '' : `${answer.code}: ${answer.error}`).toBe(true);
  return (answer as { data: T }).data;
}

/** A `<button>` inside `<section id="cart">`, registered on the global registry. */
function button(id: string, text = id): HTMLButtonElement {
  const el = document.createElement('button');
  el.textContent = text;
  cart().appendChild(el);
  getGlobalRegistry().registerElement(id, el, { type: 'button' });
  return el;
}

function cart(): HTMLElement {
  let section = document.getElementById('cart');
  if (!section) {
    section = document.createElement('section');
    section.id = 'cart';
    document.body.appendChild(section);
  }
  return section;
}

/**
 * Three rows one under the other (distinct `y`, one column): a list the
 * structured-change analysis reads.
 */
function rows(): HTMLButtonElement[] {
  return ['Apples', 'Pears', 'Plums'].map((fruit, i) => {
    const el = button(`row-${i + 1}`, fruit);
    el.getBoundingClientRect = () => new DOMRect(0, i * 20, 200, 16);
    return el;
  });
}

function appearedIds(diff: SemanticDiff | null | undefined): string[] | undefined {
  return diff?.changes.appeared.map((e) => e.elementId);
}

function modifiedOf(diff: SemanticDiff | null | undefined) {
  return diff?.changes.modified.map((m) => [m.elementId, m.property, m.to]);
}

function listEdits(analysis: StructuredChangeAnalysis) {
  return analysis.listChanges.map((l) => [l.removedItems, l.addedItems]);
}

/** Every `Date.now()` read one millisecond after the one before (distinct snapshot ids). */
function tickOnEveryRead(): void {
  const now = Date.now.bind(Date);
  let reads = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => now() + ++reads);
}

const relays: CommandRelay[] = [];

beforeEach(() => {
  __resetRelayForTest();
  getGlobalBookmarkStore().clear();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  tickOnEveryRead();
});

afterEach(() => {
  for (const r of relays.splice(0)) r.destroy();
  vi.useRealTimers();
  vi.restoreAllMocks();
  __resetRelayForTest();
  getGlobalBookmarkStore().clear();
  resetGlobalRegistry();
  document.body.innerHTML = '';
});

describe.each(DOOR_NAMES)('%s: each diff read reports a change to the page', (doorName) => {
  it('a scoped diff after GET /ai/diff reports the edited row', async () => {
    const door = DOORS[doorName]();
    const page = rows();

    await door.diff();
    page[1].textContent = 'Pears, ripe';
    const scoped = data(await door.scoped({ scope: '#cart' }));

    expect(modifiedOf(scoped)).toEqual([['row-2', 'textContent', 'Pears, ripe']]);
  });

  it('structured changes after GET /ai/diff report the edited list item', async () => {
    const door = DOORS[doorName]();
    const page = rows();

    await door.diff();
    page[1].textContent = 'Pears, ripe';
    const structured = data(await door.structured({}));

    expect(listEdits(structured)).toEqual([[[{ field_0: 'Pears' }], [{ field_0: 'Pears, ripe' }]]]);
  });

  it('a summary from a bookmark names the appeared element, and categorize then reads that diff', async () => {
    const door = DOORS[doorName]();
    button('save', 'Save');

    data(await door.saveBookmark('before'));
    button('checkout', 'Checkout');
    const summary = data(await door.summarize({ budget: 2000, fromBookmark: 'before' }));
    const categorized = data(await door.categorize());

    expect(summary.summary).toContain('"Checkout" button');
    expect(appearedIds(categorized?.diff)).toEqual(['checkout']);
    expect(categorized?.category).not.toBe('unknown');
  });

  it('with no bookmark, a summary reads the last diff categorize reads', async () => {
    const door = DOORS[doorName]();
    button('save', 'Save');

    data(await door.saveBookmark('before'));
    button('checkout', 'Checkout');
    data(await door.summarize({ budget: 2000, fromBookmark: 'before' }));
    const summary = data(await door.summarize({ budget: 2000 }));

    expect(summary.summary).toContain('"Checkout" button');
  });

  it('a bookmark, a change, then scoped and structured from the bookmark report the change', async () => {
    const door = DOORS[doorName]();
    const page = rows();

    data(await door.saveBookmark('before'));
    page[2].textContent = 'Plums, sold out';
    const scoped = data(await door.scoped({ scope: '#cart', fromBookmark: 'before' }));
    const structured = data(await door.structured({ fromBookmark: 'before' }));

    expect(modifiedOf(scoped)).toEqual([['row-3', 'textContent', 'Plums, sold out']]);
    expect(listEdits(structured)).toEqual([
      [[{ field_0: 'Plums' }], [{ field_0: 'Plums, sold out' }]],
    ]);
  });

  it('a scope that does not hold the changed element reports nothing (DOM containment)', async () => {
    const door = DOORS[doorName]();
    const page = rows();
    const aside = document.createElement('aside');
    aside.id = 'promo';
    document.body.appendChild(aside);

    await door.diff();
    page[0].textContent = 'Apples, on sale';
    const scoped = data(await door.scoped({ scope: '#promo' }));

    expect(modifiedOf(scoped)).toEqual([]);
  });

  it('a scope only DOM containment can match (no id, label or context names it) reports the row inside it', async () => {
    const door = DOORS[doorName]();
    const page = rows();

    await door.diff();
    page[0].textContent = 'Apples, on sale';
    // `section` is the tag of `#cart`; no row's id, description or context
    // contains it, so string matching alone would scope out every row.
    const scoped = data(await door.scoped({ scope: 'section' }));

    expect(modifiedOf(scoped)).toEqual([['row-1', 'textContent', 'Apples, on sale']]);
  });

  it('control: an unchanged page reports no change on every read', async () => {
    const door = DOORS[doorName]();
    rows();

    await door.diff();
    data(await door.saveBookmark('before'));
    const scoped = data(await door.scoped({ scope: '#cart' }));
    const structured = data(await door.structured({}));
    const fromBookmark = data(await door.scoped({ scope: '#cart', fromBookmark: 'before' }));
    data(await door.summarize({ budget: 2000, fromBookmark: 'before' }));
    const categorized = data(await door.categorize());

    for (const diff of [scoped, fromBookmark, categorized?.diff]) {
      expect(diff?.changes.appeared).toEqual([]);
      expect(diff?.changes.disappeared).toEqual([]);
      expect(diff?.changes.modified).toEqual([]);
    }
    expect(structured.listChanges).toEqual([]);
    expect(structured.tableChanges).toEqual([]);
  });
});

describe('with nothing to compare, the relay answers what the in-process door answers', () => {
  /** Every read with no baseline, on a fresh door. */
  async function noBaseline(door: DiffDoor) {
    return {
      categorize: await door.categorize(),
      scoped: await door.scoped({ scope: '#cart' }),
      summarize: await door.summarize({ budget: 2000 }),
      structured: await door.structured({}),
      scopedUnknownBookmark: await door.scoped({ scope: '#cart', fromBookmark: 'nope' }),
      summarizeUnknownBookmark: await door.summarize({ budget: 2000, fromBookmark: 'nope' }),
      structuredUnknownBookmark: await door.structured({ fromBookmark: 'nope' }),
      badBudget: await door.summarize({ budget: 0 }),
    };
  }

  /** An answer without its message, which names nothing request-specific to compare. */
  function shape(answer: Answer<unknown>) {
    return answer.ok ? { ok: true, data: answer.data } : { ok: false, code: answer.code };
  }

  it('side by side, every read answers alike', async () => {
    rows();
    const inProcess = await noBaseline(inProcessDoor());
    __resetRelayForTest();
    const onRelay = await noBaseline(relayDoor());

    for (const key of Object.keys(inProcess) as Array<keyof typeof inProcess>) {
      expect(shape(onRelay[key]), key).toEqual(shape(inProcess[key]));
    }
    expect(shape(inProcess.categorize)).toEqual({ ok: true, data: null });
    expect(shape(inProcess.scoped)).toEqual({ ok: true, data: null });
    expect(shape(inProcess.scopedUnknownBookmark)).toEqual({ ok: true, data: null });
    // Neither internal code has a canonical mapping, so both doors put
    // UB-UNKNOWN-ERROR on the wire and name the cause in the message.
    expect(inProcess.summarize).toMatchObject({
      ok: false,
      code: 'UB-UNKNOWN-ERROR',
      error: expect.stringContaining('No diff available'),
    });
    expect(inProcess.structured).toMatchObject({
      ok: false,
      code: 'UB-UNKNOWN-ERROR',
      error: expect.stringContaining('No previous snapshot'),
    });
  });

  it('an unknown bookmark is NOT_FOUND for a summary and for structured changes, on both doors', async () => {
    rows();
    for (const door of [inProcessDoor(), relayDoor()]) {
      const summary = await door.summarize({ budget: 2000, fromBookmark: 'nope' });
      const structured = await door.structured({ fromBookmark: 'nope' });

      for (const answer of [summary, structured]) {
        expect(answer, door.name).toMatchObject({
          ok: false,
          code: 'UB-ELEM-NOT-FOUND',
          error: 'Bookmark not found: nope',
        });
      }
    }
  });

  it('the relay builds no ChangeTracker to answer categorize or a no-bookmark summary', async () => {
    const { __peekRelayChangeTrackerForTest } = await import('./commandHandlers');
    rows();

    await relay('categorizeLastDiff');
    await relay('summarizeDiff', { budget: 2000 });

    expect(__peekRelayChangeTrackerForTest()).toBeNull();
  });
});

describe('the relay command alone', () => {
  it('executeCommand getScopedDiff after getSemanticDiff reports the edited row', async () => {
    const page = rows();

    await relay('getSemanticDiff');
    page[1].textContent = 'Pears, ripe';
    const scoped = data(await relay<SemanticDiff | null>('getScopedDiff', { scope: '#cart' }));

    expect(modifiedOf(scoped)).toEqual([['row-2', 'textContent', 'Pears, ripe']]);
  });
});

describe('the relay saves a real SemanticSnapshot as a bookmark', () => {
  it('the bookmark it stores is the tracker snapshot the in-process route stores', async () => {
    rows();

    data(await relayDoor().saveBookmark('relayed'));
    data(await inProcessDoor().saveBookmark('direct'));
    const relayed = getGlobalBookmarkStore().get('relayed')?.snapshot;
    const direct = getGlobalBookmarkStore().get('direct')?.snapshot;

    expect(relayed?.snapshotId).toMatch(/^snapshot-/);
    expect(relayed?.elements.map((e) => [e.id, e.label])).toEqual(
      direct?.elements.map((e) => [e.id, e.label])
    );
    expect(relayed?.elementCounts).toEqual(direct?.elementCounts);
  });
});

describe('the relay diffFromBookmark counts both ends the same way', () => {
  it('an unchanged page counts as many elements now as the bookmark holds', async () => {
    rows();

    data(await relayDoor().saveBookmark('before'));
    const counted = data(
      await relay<{ beforeCount: number; afterCount: number }>('diffFromBookmark', {
        name: 'before',
      })
    );

    expect(counted.beforeCount).toBeGreaterThan(0);
    expect(counted.afterCount).toBe(counted.beforeCount);
  });
});

describe('through createRelayHandlers', () => {
  it('POST /ai/scoped-diff, /ai/summarize-diff, /ai/structured-changes and GET /ai/categorize-last-diff report the change', async () => {
    const page = rows();
    const commandRelay = new CommandRelay({
      globalPrefix: `__uiBridgeTest_${Math.random().toString(36).slice(2, 10)}`,
      proactiveSnapshot: false,
    });
    relays.push(commandRelay);
    vi.spyOn(commandRelay, 'queueCommand').mockImplementation(async (action, payload) =>
      JSON.parse(
        JSON.stringify(
          await executeCommand(action, overTheWire(payload as Record<string, unknown>), bridge)
        ) ?? 'null'
      )
    );
    const server = createRelayHandlers(commandRelay);

    await server.saveBookmark({ name: 'before' });
    await server.getSemanticDiff();
    page[0].textContent = 'Apples, on sale';
    const scoped = await server.getScopedDiff({ scope: '#cart' });
    const structured = await server.analyzeStructuredChanges({});
    const summary = await server.summarizeDiff({ budget: 2000, fromBookmark: 'before' });
    const categorized = await server.categorizeLastDiff();
    const refused = await server.summarizeDiff({ budget: 2000, fromBookmark: 'nope' });

    expect(modifiedOf(scoped.data)).toEqual([['row-1', 'textContent', 'Apples, on sale']]);
    expect(listEdits(structured.data as StructuredChangeAnalysis)).toEqual([
      [[{ field_0: 'Apples' }], [{ field_0: 'Apples, on sale' }]],
    ]);
    expect((summary.data as { summary: string }).summary).toContain(
      'textContent "Apples" -> "Apples, on sale"'
    );
    expect(modifiedOf((categorized.data as CategorizedDiff | null)?.diff)).toEqual([
      ['row-1', 'textContent', 'Apples, on sale'],
    ]);
    expect(refused).toMatchObject({ success: false, code: 'UB-ELEM-NOT-FOUND' });
  });
});
