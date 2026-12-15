/**
 * Every ui-bridge `/ai/diff` door computes a real diff through one module and
 * reads `since` (plan `2026-12-13-game-bridge-followups-residue`, Phase 1).
 *
 * The doors are reached the way a caller reaches them: the in-process
 * `createHandlers` (and, for `since`, `createAIHandlers`) over the global
 * registry, the relay's `executeCommand` (the command a relay client runs in
 * the page), and `createRelayHandlers` (the server half that forwards
 * `GET /ai/diff` to that command). Every door diffs the same global registry's
 * own snapshot (`createSnapshot()`, content metadata and all), so the same page
 * and the same two reads give the same diff on each.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import { createActionExecutor } from '../control/action-executor';
import { createAIHandlers, createHandlers } from '../server/handlers';
import { createRelayHandlers } from '../server/relay-handlers';
import { CommandRelay } from '../server/command-relay';
import type { APIResponse } from '../server/types';
import { executeCommand, __resetRelayForTest, type BridgeAccess } from '../react/commandHandlers';
import { overTheWire } from '../react/__tests__/relay-into-listener';
import { codeOfThrown } from '../diagnostics';
import { startRelayClient } from '../relay/relay-client';
import { TabReportedFailure } from '../server/live-answer';
import type { SemanticContribution, SemanticDiff, SemanticSnapshot } from './types';

const bridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

/** A fixed instant in December 2026, in milliseconds. */
const T0 = 1_797_000_000_000;

type DoorName = 'in-process' | 'in-process createAIHandlers' | 'relay';
const DOOR_NAMES: DoorName[] = ['in-process', 'in-process createAIHandlers', 'relay'];

/** One `/ai/diff` door and the `/ai/snapshot` read beside it. */
interface Door {
  diff(since?: string | number): Promise<SemanticDiff | null>;
  snapshot(): Promise<SemanticSnapshot>;
}

/** The answer of a successful in-process read. */
function okData<T>(response: APIResponse<T>): T {
  expect(response.success, response.error).toBe(true);
  return response.data as T;
}

function inProcessHandlers() {
  const registry = getGlobalRegistry();
  return createHandlers(registry, createActionExecutor(registry));
}

/** The two routes of a handler set this file reads: both in-process sets serve them. */
interface AIRoutes {
  getSemanticDiff(query?: { since?: string | number }): Promise<APIResponse<SemanticDiff | null>>;
  getSemanticSnapshot(): Promise<APIResponse<SemanticSnapshot>>;
}

/** The in-process `GET /ai/diff` and `GET /ai/snapshot` of one handler set. */
function inProcessDoor(handlers: AIRoutes = inProcessHandlers()): Door {
  return {
    diff: async (since) =>
      okData(await handlers.getSemanticDiff(since === undefined ? undefined : { since })),
    snapshot: async () => okData(await handlers.getSemanticSnapshot()),
  };
}

/**
 * The relay command a relay client runs for `GET /ai/diff`. `since` is
 * `unknown` because the relay payload is not typed: the page reads whatever
 * value the request carried. The payload crosses the relay's JSON hop first,
 * so the command reads `since` as the page would, not as the caller wrote it.
 */
async function relayDiff(since?: unknown): Promise<SemanticDiff | null> {
  const result = await executeCommand(
    'getSemanticDiff',
    overTheWire(since === undefined ? {} : { since }),
    bridge
  );
  return result as SemanticDiff | null;
}

const DOORS: Record<DoorName, () => Door> = {
  'in-process': () => inProcessDoor(),
  'in-process createAIHandlers': () => {
    const registry = getGlobalRegistry();
    return inProcessDoor(createAIHandlers(registry, createActionExecutor(registry)));
  },
  relay: () => ({
    diff: relayDiff,
    snapshot: async () => {
      const result = await executeCommand('getSemanticSnapshot', {}, bridge);
      return result as SemanticSnapshot;
    },
  }),
};

function contribution(digest: string): SemanticContribution {
  return { summary: `scene at ${digest}`, digest, facts: { digest } };
}

/** A `<button>` in the page, registered on the global registry as `id`. */
function button(id: string, text = id): HTMLButtonElement {
  const el = document.createElement('button');
  el.textContent = text;
  document.body.appendChild(el);
  getGlobalRegistry().registerElement(id, el, { type: 'button' });
  return el;
}

/**
 * A paragraph in the page, registered as the content scanner registers one
 * (`registerContentElement`: category `content`, with `contentMetadata`), so a
 * change to its text is a `contentChanges` entry.
 */
function paragraph(id: string, text: string): HTMLParagraphElement {
  const el = document.createElement('p');
  el.textContent = text;
  document.body.appendChild(el);
  getGlobalRegistry().registerContentElement(id, el, {
    contentType: 'paragraph',
    contentMetadata: { contentRole: 'body-text' },
    label: text,
  });
  return el;
}

/**
 * `count` registered rows `row-0001`…, one under the other (distinct `y`, one
 * column), each with its own text: a page past the 500-element snapshot cap
 * that the structured-change analysis reads as one list.
 */
function rows(count: number): HTMLButtonElement[] {
  return Array.from({ length: count }, (_, i) => {
    const n = String(i + 1).padStart(4, '0');
    const el = button(`row-${n}`, `Row ${n}`);
    el.getBoundingClientRect = () => new DOMRect(0, i * 20, 200, 16);
    return el;
  });
}

function appearedIds(diff: SemanticDiff | null): string[] | undefined {
  return diff?.changes.appeared.map((e) => e.elementId);
}

/** What a diff says changed, without the ids and timings that name each read. */
function essence(diff: SemanticDiff | null) {
  return (
    diff && {
      appeared: diff.changes.appeared,
      disappeared: diff.changes.disappeared,
      modified: diff.changes.modified,
      modifiedTotal: diff.modifiedTotal,
      contentChanges: diff.contentChanges,
      contributionChanges: diff.contributionChanges,
    }
  );
}

/**
 * Every `Date.now()` read one millisecond after the one before, on top of the
 * fake clock, so two snapshots one request takes never share an instant: they
 * differ in id and in timestamp, as under real time once a millisecond passes
 * between them.
 */
function tickOnEveryRead(): void {
  const now = Date.now.bind(Date);
  let reads = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => now() + ++reads);
}

/** Every relay `freshRelay()` built, destroyed after each test. */
const relays: CommandRelay[] = [];

function freshRelay(): CommandRelay {
  const prefix = `__uiBridgeTest_${Math.random().toString(36).slice(2, 10)}`;
  const relay = new CommandRelay({ globalPrefix: prefix, proactiveSnapshot: false });
  relays.push(relay);
  return relay;
}

beforeEach(() => {
  __resetRelayForTest();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
});

afterEach(() => {
  for (const relay of relays.splice(0)) relay.destroy();
  vi.useRealTimers();
  vi.restoreAllMocks();
  __resetRelayForTest();
  resetGlobalRegistry();
  document.body.innerHTML = '';
});

describe('the relay computes a real diff', () => {
  it('two relay reads report a changed contributor digest and an appeared element', async () => {
    let digest = 'd1';
    getGlobalRegistry().registerSemanticContributor('scene:city', () => contribution(digest));
    button('first');

    expect(await relayDiff()).toBeNull();
    digest = 'd2';
    button('second');
    const diff = await relayDiff();

    expect(diff?.contributionChanges).toEqual([
      {
        name: 'scene:city',
        before: contribution('d1'),
        after: contribution('d2'),
        changedFacts: ['digest'],
      },
    ]);
    expect(appearedIds(diff)).toEqual(['second']);
  });

  it('GET /ai/diff through the server relay reports them too, and its since reaches the door', async () => {
    let digest = 'd1';
    getGlobalRegistry().registerSemanticContributor('scene:city', () => contribution(digest));
    button('first');
    const relay = freshRelay();
    vi.spyOn(relay, 'queueCommand').mockImplementation(async (action, payload) =>
      executeCommand(action, payload as Record<string, unknown>, bridge)
    );
    const server = createRelayHandlers(relay);

    const first = await server.getSemanticDiff();
    digest = 'd2';
    button('second');
    vi.setSystemTime(T0 + 1000);
    const second = await server.getSemanticDiff();
    button('third');
    vi.setSystemTime(T0 + 2000);
    const sinceFirst = await server.getSemanticDiff({ since: second.data?.fromSnapshotId });

    expect(first).toMatchObject({ success: true, data: null });
    expect(second.success).toBe(true);
    expect(second.data?.contributionChanges?.map((c) => c.name)).toEqual(['scene:city']);
    expect(appearedIds(second.data ?? null)).toEqual(['second']);
    expect(sinceFirst.data?.fromSnapshotId).toBe(second.data?.fromSnapshotId);
    expect(appearedIds(sinceFirst.data ?? null)).toEqual(['second', 'third']);
  });

  it('the same two reads give the same diff on the in-process door and on the relay', async () => {
    let digest = 'd1';
    getGlobalRegistry().registerSemanticContributor('scene:city', () => contribution(digest));
    const save = button('save', 'Save');
    const count = paragraph('cart-count', '3 items in your cart');
    const inProcess = DOORS['in-process']();
    const relay = DOORS.relay();

    await relay.diff();
    await inProcess.diff();
    digest = 'd2';
    button('next', 'Next');
    save.disabled = true;
    count.textContent = '4 items in your cart';
    const onRelay = await relay.diff();
    const onInProcess = await inProcess.diff();

    expect(essence(onRelay)).toEqual(essence(onInProcess));
    expect(appearedIds(onInProcess)).toEqual(['next']);
    expect(onInProcess?.changes.modified.map((m) => [m.elementId, m.property])).toEqual([
      ['save', 'enabled'],
      ['cart-count', 'textContent'],
    ]);
    expect(onInProcess?.contributionChanges?.map((c) => c.name)).toEqual(['scene:city']);
    expect(onInProcess?.contentChanges?.textChanges).toEqual([
      {
        elementId: 'cart-count',
        contentType: 'body-text',
        oldText: '3 items in your cart',
        newText: '4 items in your cart',
        changeType: 'modified',
      },
    ]);
  });

  it('a scraped label that changes between two reads gives the same modified entry on both doors', async () => {
    const save = document.createElement('button');
    save.setAttribute('aria-label', 'Save');
    save.textContent = 'Save';
    document.body.appendChild(save);
    getGlobalRegistry().registerElement('save', save, {
      type: 'button',
      label: 'Save',
      labelSource: () => save.getAttribute('aria-label') ?? undefined,
    });
    const inProcess = DOORS['in-process']();
    const relay = DOORS.relay();

    await relay.diff();
    await inProcess.diff();
    save.setAttribute('aria-label', 'Saved');
    save.textContent = 'Saved';
    // The relay reads first: the in-process snapshot refreshes the registry's
    // scraped labels itself, which would hide a relay that did not.
    const onRelay = await relay.diff();
    const onInProcess = await inProcess.diff();

    expect(onInProcess?.changes.modified).toEqual([
      expect.objectContaining({
        elementId: 'save',
        property: 'textContent',
        description: expect.stringContaining('Saved'),
      }),
    ]);
    expect(onRelay?.changes.modified).toEqual(onInProcess?.changes.modified);
  });

  it('a label scraped from DOM text that changes between two relay snapshots is read fresh, and the relay diff reports it', async () => {
    const save = document.createElement('button');
    save.textContent = 'Save';
    document.body.appendChild(save);
    // As an auto-registered element's label is scraped: from its text, read
    // again whenever the registry refreshes its scraped labels.
    getGlobalRegistry().registerElement('save', save, {
      type: 'button',
      label: 'Save',
      labelSource: () => save.textContent ?? undefined,
    });
    const relay = DOORS.relay();
    const labelOf = (snapshot: SemanticSnapshot) =>
      snapshot.elements.find((element) => element.id === 'save')?.label;

    // Only the relay reads, so nothing else refreshes the registry's labels.
    const before = await relay.snapshot();
    save.textContent = 'Saved';
    const after = await relay.snapshot();
    const diff = await relay.diff(before.snapshotId);

    expect(labelOf(before)).toBe('Save');
    expect(labelOf(after)).toBe('Saved');
    // The description names the element by its label first.
    expect(diff?.changes.modified).toEqual([
      expect.objectContaining({
        elementId: 'save',
        property: 'textContent',
        description: expect.stringContaining('"Saved"'),
      }),
    ]);
  });
});

describe.each(DOOR_NAMES)('%s: since names the baseline', (name) => {
  it('since=<toSnapshotId> diffs from that snapshot; since=<ms> from the newest retained at or before it', async () => {
    const door = DOORS[name]();
    button('a');
    expect(await door.diff()).toBeNull();
    vi.setSystemTime(T0 + 1000);
    button('b');
    const first = await door.diff();
    vi.setSystemTime(T0 + 2000);
    button('c');
    const previous = await door.diff();
    vi.setSystemTime(T0 + 3000);
    button('d');
    const byId = await door.diff(first?.toSnapshotId);
    vi.setSystemTime(T0 + 4000);
    const byTime = await door.diff(T0 + 1500);
    // As a query string carries it.
    const byTimeString = await door.diff(String(T0 + 1500));

    expect(appearedIds(first)).toEqual(['b']);
    expect(appearedIds(previous)).toEqual(['c']);
    expect(byId?.fromSnapshotId).toBe(first?.toSnapshotId);
    expect(appearedIds(byId)).toEqual(['c', 'd']);
    expect(byTime?.fromSnapshotId).toBe(first?.toSnapshotId);
    expect(appearedIds(byTime)).toEqual(['c', 'd']);
    expect(byTimeString?.fromSnapshotId).toBe(first?.toSnapshotId);
    expect(appearedIds(byTimeString)).toEqual(['c', 'd']);
  });

  it('GET /ai/snapshot, a change, then since=<its snapshotId> and since=<its timestamp> report exactly that change', async () => {
    // The capped view /ai/snapshot answers is built just before the door's
    // record, so it is answered under the door's id and timestamp. With every
    // clock read a millisecond later, the view's own id and timestamp name no
    // snapshot the door holds, so neither rename can go missing unseen.
    tickOnEveryRead();
    const door = DOORS[name]();
    button('save', 'Save');
    const snap = await door.snapshot();
    vi.setSystemTime(T0 + 1000);
    button('next', 'Next');

    const byId = await door.diff(snap.snapshotId);
    vi.setSystemTime(T0 + 2000);
    const byTime = await door.diff(snap.timestamp);

    for (const diff of [byId, byTime]) {
      expect(diff?.fromSnapshotId).toBe(snap.snapshotId);
      expect(appearedIds(diff)).toEqual(['next']);
      expect(diff?.changes.disappeared).toEqual([]);
      expect(diff?.changes.modified).toEqual([]);
      expect(diff?.contributionChanges).toBeUndefined();
    }
  });

  it('GET /ai/snapshot reads each contributor once, and since=<its snapshotId> diffs from the contributions it answered', async () => {
    // The contributor answers a new digest on every read, so a door that reads
    // it again to record the snapshot (or records none) holds, under the
    // answered id, contributions the caller was never given.
    let reads = 0;
    getGlobalRegistry().registerSemanticContributor('scene:city', () =>
      contribution(`d${++reads}`)
    );
    const door = DOORS[name]();

    const snap = await door.snapshot();
    vi.setSystemTime(T0 + 1000);
    const diff = await door.diff(snap.snapshotId);

    expect(snap.contributions).toEqual({ 'scene:city': contribution('d1') });
    expect(diff?.fromSnapshotId).toBe(snap.snapshotId);
    expect(diff?.contributionChanges).toEqual([
      {
        name: 'scene:city',
        before: contribution('d1'),
        after: contribution('d2'),
        changedFacts: ['digest'],
      },
    ]);
    expect(reads).toBe(2);
  });

  it('editing the contributions GET /ai/snapshot answered does not change the snapshot since=<its snapshotId> names', async () => {
    // A caller in the page's own process holds the very objects its answer
    // carries. The door records its own copy, so an edit to the answer is not
    // a change of the page. The contributor then moves to d2, so the diff
    // compares the recorded contribution and answers it as `before`: an
    // edited fact the door shared would show there (equal digests compare no
    // facts).
    let digest = 'd1';
    getGlobalRegistry().registerSemanticContributor('scene:city', () => contribution(digest));
    const door = DOORS[name]();

    const snap = await door.snapshot();
    const answered = snap.contributions ?? {};
    const city = answered['scene:city'];
    city.digest = 'edited';
    city.facts.digest = 'edited';
    answered['scene:ghost'] = contribution('g1');
    digest = 'd2';
    vi.setSystemTime(T0 + 1000);
    const diff = await door.diff(snap.snapshotId);

    expect(diff?.fromSnapshotId).toBe(snap.snapshotId);
    expect(diff?.contributionChanges).toEqual([
      {
        name: 'scene:city',
        before: contribution('d1'),
        after: contribution('d2'),
        changedFacts: ['digest'],
      },
    ]);
  });

  it('a contributor registered as __proto__ keeps its name in the snapshot GET /ai/snapshot records', async () => {
    // The door's copy defines each name as its own key: an assigned
    // `__proto__` would set the copy's prototype instead, and the unchanged
    // contributor would read as appeared.
    getGlobalRegistry().registerSemanticContributor('__proto__', () => contribution('d1'));
    const door = DOORS[name]();

    const snap = await door.snapshot();
    vi.setSystemTime(T0 + 1000);
    const diff = await door.diff(snap.snapshotId);

    expect(diff?.fromSnapshotId).toBe(snap.snapshotId);
    expect(diff?.contributionChanges).toBeUndefined();
  });

  it('a __proto__ fact stays an own fact of the contributions the door records and a diff answers', async () => {
    // `JSON.parse` defines `__proto__` as an own key, as a contributor that
    // parses its state would answer it. Each copy (the one GET /ai/snapshot
    // records, and the two a change answers) defines it too: a copy that
    // assigned it would set its prototype instead, and lose the fact.
    let version = 1;
    getGlobalRegistry().registerSemanticContributor('scene:city', () => {
      const facts: SemanticContribution['facts'] = JSON.parse(`{"__proto__": ${version}, "k": 0}`);
      return { summary: `scene at d${version}`, digest: `d${version}`, facts };
    });
    const door = DOORS[name]();

    const snap = await door.snapshot();
    version = 2;
    vi.setSystemTime(T0 + 1000);
    const diff = await door.diff(snap.snapshotId);

    const change = diff?.contributionChanges?.[0];
    expect(diff?.fromSnapshotId).toBe(snap.snapshotId);
    expect(diff?.contributionChanges).toHaveLength(1);
    expect(change?.changedFacts).toEqual(['__proto__']);
    expect(Object.keys(change?.before?.facts ?? {})).toEqual(['__proto__', 'k']);
    expect(Object.keys(change?.after?.facts ?? {})).toEqual(['__proto__', 'k']);
    expect(Object.entries(change?.before?.facts ?? {})).toEqual([
      ['__proto__', 1],
      ['k', 0],
    ]);
    expect(Object.entries(change?.after?.facts ?? {})).toEqual([
      ['__proto__', 2],
      ['k', 0],
    ]);
  });

  it('editing the contributions a GET /ai/diff answer compares does not change the snapshots later diffs read', async () => {
    // A change's `after` is the contribution of the snapshot the door just
    // recorded as its newest baseline, and its `before` one the door still
    // holds. A caller in the page's own process holds the answer itself, so
    // the diff answers copies: an edit to them is not a change of the page.
    let digest = 'd1';
    getGlobalRegistry().registerSemanticContributor('scene:city', () => contribution(digest));
    const door = DOORS[name]();

    await door.diff();
    digest = 'd2';
    vi.setSystemTime(T0 + 1000);
    const changed = await door.diff();
    const change = changed?.contributionChanges?.[0];
    expect(change?.name).toBe('scene:city');
    expect(change?.before?.digest).toBe('d1');
    expect(change?.after?.digest).toBe('d2');
    for (const side of [change?.before, change?.after]) {
      if (!side) continue;
      side.summary = 'edited';
      side.digest = 'edited';
      side.facts.digest = 'edited';
      side.facts.extra = 1;
    }

    vi.setSystemTime(T0 + 2000);
    const next = await door.diff();
    vi.setSystemTime(T0 + 3000);
    const named = await door.diff(changed?.toSnapshotId ?? '');
    vi.setSystemTime(T0 + 4000);
    const again = await door.diff(changed?.fromSnapshotId ?? '');

    expect(next?.fromSnapshotId).toBe(changed?.toSnapshotId);
    expect(next?.contributionChanges).toBeUndefined();
    expect(named?.fromSnapshotId).toBe(changed?.toSnapshotId);
    expect(named?.contributionChanges).toBeUndefined();
    // The snapshot the edited `before` came from still reads as it was taken.
    expect(again?.contributionChanges).toEqual([
      {
        name: 'scene:city',
        before: contribution('d1'),
        after: contribution('d2'),
        changedFacts: ['digest'],
      },
    ]);
  });

  it('with no since, a /ai/diff after a /ai/snapshot diffs from that snapshot', async () => {
    const door = DOORS[name]();
    button('save', 'Save');
    await door.diff();
    vi.setSystemTime(T0 + 1000);
    button('next', 'Next');
    const snap = await door.snapshot();
    vi.setSystemTime(T0 + 2000);

    const diff = await door.diff();

    expect(diff?.fromSnapshotId).toBe(snap.snapshotId);
    expect(appearedIds(diff)).toEqual([]);
  });

  it('a change to the 501st element is reported', async () => {
    const page = rows(501);
    const door = DOORS[name]();

    await door.diff();
    page[500].disabled = true;
    const diff = await door.diff();

    expect(diff?.changes.modified.map((m) => [m.elementId, m.property])).toEqual([
      ['row-0501', 'enabled'],
    ]);
  });

  it('control: two reads of an unchanged page report no change', async () => {
    getGlobalRegistry().registerSemanticContributor('scene:city', () => contribution('d1'));
    button('save', 'Save');
    const door = DOORS[name]();

    await door.diff();
    const diff = await door.diff();

    expect(essence(diff)).toEqual({
      appeared: [],
      disappeared: [],
      modified: [],
      modifiedTotal: 0,
      contentChanges: undefined,
      contributionChanges: undefined,
    });
  });
});

/**
 * What a relay client posts for one command its page runs: the body of its
 * `POST {basePath}/commands`, through `startRelayClient` itself, the page
 * running the command with `executeCommand`.
 */
async function relayClientPost(
  action: string,
  payload: Record<string, unknown>,
  execute: (action: string, payload: unknown) => unknown = (a, p) =>
    executeCommand(a, p as Record<string, unknown>, bridge)
): Promise<{ success?: boolean; error?: string; result?: Record<string, unknown> }> {
  let pushFrame: (frame: string) => void = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      pushFrame = (frame) => controller.enqueue(new TextEncoder().encode(frame));
    },
  });
  let resolvePost: (body: Record<string, unknown>) => void = () => {};
  const post = new Promise<Record<string, unknown>>((resolve) => (resolvePost = resolve));
  vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/commands/stream')) return new Response(stream);
    if (url.endsWith('/commands') && init?.method === 'POST') {
      resolvePost(JSON.parse(String(init.body)) as Record<string, unknown>);
    }
    return new Response('{}', { status: 200 });
  });
  const client = startRelayClient({
    basePath: '/api/ui-bridge',
    execute,
    heartbeatIntervalMs: 60_000,
  });
  try {
    pushFrame(`data: ${JSON.stringify({ type: 'connected', streamId: 's-1' })}\n\n`);
    pushFrame(`data: ${JSON.stringify({ commandId: 'cmd-1', action, payload })}\n\n`);
    return await post;
  } finally {
    client.stop();
    vi.unstubAllGlobals();
  }
}

describe('a since the door does not hold is refused, naming the oldest retained snapshot', () => {
  /**
   * Eleven diffs one second apart: the door keeps the newest ten, so the first
   * snapshot is gone and the second is the oldest retained.
   */
  async function fill(door: Door): Promise<{ evicted: string; oldest: string; newest: string }> {
    let second: SemanticDiff | null = null;
    let last: SemanticDiff | null = null;
    for (let i = 0; i <= 10; i++) {
      vi.setSystemTime(T0 + i * 1000);
      last = await door.diff();
      if (i === 1) second = last;
    }
    return {
      evicted: second?.fromSnapshotId ?? '',
      oldest: second?.toSnapshotId ?? '',
      newest: last?.toSnapshotId ?? '',
    };
  }

  const NON_FINITE_LABEL = 'a non-finite number';

  /**
   * A row's `since` is `unknown` because an HTTP adapter hands the parsed query
   * on: a repeated `?since=` reaches the door as an array on the Express
   * adapters, whatever the handler's declared `string | number`.
   */
  const UNHELD: Array<[string, (ids: { evicted: string }) => unknown]> = [
    ['an instant older than every retained snapshot', () => T0 + 500],
    ['an id the door never issued', () => 'snapshot-999-1'],
    ['an id the door no longer retains', (ids) => ids.evicted],
    ['a seconds-valued timestamp', () => Math.floor((T0 + 10_000) / 1000)],
    ['an empty since', () => ''],
    [NON_FINITE_LABEL, () => Infinity],
    // Read as a number, it would name the newest snapshot (taken at T0 + 10 s).
    ['a one-element array, neither a string nor a number', () => [String(T0 + 10_000)]],
  ];

  it.each(UNHELD)('in-process, %s: UB-VALIDATION-ERROR', async (_label, sinceOf) => {
    button('save', 'Save');
    const handlers = inProcessHandlers();
    const ids = await fill(inProcessDoor(handlers));

    const response = await handlers.getSemanticDiff({ since: sinceOf(ids) as string | number });
    const next = okData(await handlers.getSemanticDiff());

    expect(ids.oldest).toMatch(/^snapshot-/);
    expect(response.success).toBe(false);
    expect(response.code).toBe('UB-VALIDATION-ERROR');
    expect(response.error).toContain(ids.oldest);
    // A refusal takes no snapshot: the next read still diffs from the newest one.
    expect(next?.fromSnapshotId).toBe(ids.newest);
  });

  // The relay's JSON hop carries a non-finite number as `null`, which diffs
  // from the newest snapshot rather than being refused: see the relay case
  // "a non-finite number arrives as null after the JSON hop". `relayDiff` sends
  // its payload over that hop, so every row in the table below is tested on the
  // value the relay receives; a row the hop turns into `null` (NaN, ±Infinity)
  // fails there instead of passing.
  const UNHELD_OVER_JSON = UNHELD.filter(([label]) => label !== NON_FINITE_LABEL);

  it.each(UNHELD_OVER_JSON)(
    'relay, %s: thrown, so the relay client reads UB-VALIDATION-ERROR',
    async (_label, sinceOf) => {
      button('save', 'Save');
      const ids = await fill(DOORS.relay());

      let thrown: unknown;
      try {
        thrown = { returned: await relayDiff(sinceOf(ids)) };
      } catch (e) {
        thrown = e;
      }
      const next = await relayDiff();

      expect(ids.oldest).toMatch(/^snapshot-/);
      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as { code?: unknown }).code).toBe('SEMANTIC_DIFF_BASELINE_UNAVAILABLE');
      expect(codeOfThrown(thrown)).toBe('UB-VALIDATION-ERROR');
      expect((thrown as Error).message).toContain(ids.oldest);
      expect(next?.fromSnapshotId).toBe(ids.newest);
    }
  );

  /**
   * The refusal's structured half on one door: what a caller reads instead of
   * parsing the message (plan `2026-12-14-game-bridge-residue-followups`,
   * Phase 1). In-process doors answer it as the envelope's `data`; the relay
   * throws it on the refusal, the relay client posts it in the failed result,
   * and `createRelayHandlers` answers that result as `data`.
   */
  const REFUSAL_DATA: Record<
    DoorName,
    (since: string) => Promise<{ answered: unknown; oldest: string }>
  > = {
    'in-process': async (since) => {
      const handlers = inProcessHandlers();
      const { oldest } = await fill(inProcessDoor(handlers));
      return { answered: (await handlers.getSemanticDiff({ since })).data, oldest };
    },
    'in-process createAIHandlers': async (since) => {
      const registry = getGlobalRegistry();
      const handlers = createAIHandlers(registry, createActionExecutor(registry));
      const { oldest } = await fill(inProcessDoor(handlers));
      return { answered: (await handlers.getSemanticDiff({ since })).data, oldest };
    },
    relay: async (since) => {
      const { oldest } = await fill(DOORS.relay());
      // The page half: the relay client runs the command and posts its result.
      const posted = await relayClientPost('getSemanticDiff', { since });
      // The server half: the post settles the command as a tab-reported
      // failure, which `createRelayHandlers` answers.
      const relay = freshRelay();
      vi.spyOn(relay, 'queueCommand').mockRejectedValue(
        new TabReportedFailure(posted.error as string, posted.result)
      );
      return {
        answered: (await createRelayHandlers(relay).getSemanticDiff({ since })).data,
        oldest,
      };
    },
  };

  it.each(DOOR_NAMES)(
    '%s: a refused since answers the oldest retained snapshot as data',
    async (doorName) => {
      button('save', 'Save');
      const refusal = await REFUSAL_DATA[doorName]('snapshot-999-1');
      const answered = refusal.answered as {
        oldestRetained?: { snapshotId?: string; timestamp?: number } | null;
        retained?: number;
        since?: string;
      };
      // The oldest the door retains after `fill`: the second of its eleven
      // snapshots, taken at T0 + 1 s.
      expect(refusal.oldest).toMatch(/^snapshot-/);
      expect(answered?.oldestRetained?.snapshotId).toBe(refusal.oldest);
      expect(answered?.oldestRetained?.timestamp).toBe(T0 + 1000);
      expect(answered?.retained).toBe(10);
      expect(answered?.since).toBe('"snapshot-999-1"');
    }
  );

  it.each(DOOR_NAMES)(
    '%s: a refusal before the door holds a snapshot answers oldestRetained null',
    async (doorName) => {
      button('save', 'Save');
      let answered: unknown;
      if (doorName === 'relay') {
        answered = (await relayClientPost('getSemanticDiff', { since: 'snapshot-1-1' })).result;
      } else {
        const registry = getGlobalRegistry();
        const handlers =
          doorName === 'in-process'
            ? inProcessHandlers()
            : createAIHandlers(registry, createActionExecutor(registry));
        answered = (await handlers.getSemanticDiff({ since: 'snapshot-1-1' })).data;
      }
      expect(answered).toMatchObject({ oldestRetained: null, retained: 0 });
    }
  );

  it("the relay client never lets a thrown error's data replace the verdict's code or message", async () => {
    const thrown = Object.assign(new Error('refused'), {
      code: 'SEMANTIC_DIFF_BASELINE_UNAVAILABLE',
      data: { code: 'NOT_A_CODE', errorCode: 'NOT_EITHER', message: 'not this', retained: 3 },
    });

    const posted = await relayClientPost('getSemanticDiff', {}, () => {
      throw thrown;
    });

    expect(posted.result).toMatchObject({ success: false, error: 'refused', retained: 3 });
    expect(posted.result).not.toHaveProperty('code');
    expect(posted.result).not.toHaveProperty('errorCode');
    expect(posted.result).not.toHaveProperty('message');
  });

  it('relay, a non-finite number arrives as null after the JSON hop, and diffs from the newest snapshot', async () => {
    button('save', 'Save');
    const ids = await fill(DOORS.relay());

    const diff = await relayDiff(Infinity);

    expect(diff?.fromSnapshotId).toBe(ids.newest);
  });

  it('in-process, a snapshotId or a timestamp sent before the door holds a snapshot: UB-VALIDATION-ERROR, and no snapshot is taken', async () => {
    button('save', 'Save');
    const handlers = inProcessHandlers();

    const refusals = [
      await handlers.getSemanticDiff({ since: 'snapshot-1-1' }),
      await handlers.getSemanticDiff({ since: T0 }),
    ];
    const first = okData(await handlers.getSemanticDiff());

    for (const response of refusals) {
      expect(response.success).toBe(false);
      expect(response.code).toBe('UB-VALIDATION-ERROR');
      expect(response.error).toContain('this door holds no snapshot yet');
    }
    // Neither refusal took a snapshot, so the first answered read has no baseline.
    expect(first).toBeNull();
  });

  it('relay, a timestamp sent before the door holds a snapshot: thrown as UB-VALIDATION-ERROR, and no snapshot is taken', async () => {
    button('save', 'Save');

    let thrown: unknown;
    try {
      thrown = { returned: await relayDiff(String(T0)) };
    } catch (e) {
      thrown = e;
    }
    const first = await relayDiff();

    expect(thrown).toBeInstanceOf(Error);
    expect(codeOfThrown(thrown)).toBe('UB-VALIDATION-ERROR');
    expect((thrown as Error).message).toContain('this door holds no snapshot yet');
    expect(first).toBeNull();
  });

  it('a very long since is refused with a bounded message, its echo cut at 120 characters', async () => {
    button('save', 'Save');
    const handlers = inProcessHandlers();
    await handlers.getSemanticDiff();
    const since = `snapshot-${'x'.repeat(10_000)}`;

    const response = await handlers.getSemanticDiff({ since });

    expect(response.success).toBe(false);
    expect(response.code).toBe('UB-VALIDATION-ERROR');
    // The quote the echo opens with, then 119 characters of `since`.
    expect(response.error).toContain(`since="${since.slice(0, 119)}... (10009 chars): `);
    expect(response.error).not.toContain(since.slice(0, 120));
    expect(response.error).toContain('snapshot-1-');
    expect(response.error?.length).toBeLessThan(500);
  });
});

describe('the relay forwarder passes since through unchanged', () => {
  it('the queued payload carries a snapshotId and "0" verbatim', async () => {
    const relay = freshRelay();
    const queued = vi.spyOn(relay, 'queueCommand').mockResolvedValue(null);
    const server = createRelayHandlers(relay);

    await server.getSemanticDiff({ since: 'snapshot-7-1797000000000' });
    await server.getSemanticDiff({ since: '0' });

    expect(queued.mock.calls.map(([action, payload]) => [action, payload])).toEqual([
      ['getSemanticDiff', { since: 'snapshot-7-1797000000000' }],
      ['getSemanticDiff', { since: '0' }],
    ]);
  });
});

describe('in-process scoped and structured diffs read the same uncapped snapshots', () => {
  it('on 501 elements, after GET /ai/diff, a no-bookmark scoped diff and structured changes report nothing disappeared', async () => {
    rows(501);
    const handlers = inProcessHandlers();

    await handlers.getSemanticDiff();
    const scoped = okData(await handlers.getScopedDiff({ scope: 'row' }));
    const structured = okData(await handlers.analyzeStructuredChanges({}));

    expect(scoped?.changes.disappeared).toEqual([]);
    expect(scoped?.changes.appeared).toEqual([]);
    expect(structured.listChanges.flatMap((l) => l.removedItems)).toEqual([]);
    expect(structured.tableChanges.flatMap((t) => t.removedRows)).toEqual([]);
  });

  it('on 501 elements, a no-bookmark scoped diff and structured changes report a change to the 501st', async () => {
    const page = rows(501);
    const handlers = inProcessHandlers();

    await handlers.getSemanticDiff();
    page[500].textContent = 'Row 0501, edited';
    const scoped = okData(await handlers.getScopedDiff({ scope: 'row' }));
    const structured = okData(await handlers.analyzeStructuredChanges({}));

    expect(scoped?.changes.modified.map((m) => [m.elementId, m.property, m.to])).toEqual([
      ['row-0501', 'textContent', 'Row 0501, edited'],
    ]);
    expect(structured.listChanges.map((l) => [l.removedItems, l.addedItems])).toEqual([
      [[{ field_0: 'Row 0501' }], [{ field_0: 'Row 0501, edited' }]],
    ]);
  });

  it('after GET /ai/diff, a no-bookmark scoped diff of an unchanged contributor reports no contribution change', async () => {
    // The capture a scoped diff ends at carries the registry's contributions
    // as the door's history does; one that carried none would report every
    // contributor as removed.
    getGlobalRegistry().registerSemanticContributor('scene:city', () => contribution('d1'));
    rows(3);
    const handlers = inProcessHandlers();

    await handlers.getSemanticDiff();
    const scoped = okData(await handlers.getScopedDiff({ scope: 'row' }));

    expect(scoped).not.toBeNull();
    expect(scoped?.changes.appeared).toEqual([]);
    expect(scoped?.contributionChanges).toBeUndefined();
  });

  it('with no snapshot yet, a no-bookmark scoped diff answers null and takes no capture', async () => {
    rows(3);
    const handlers = inProcessHandlers();
    const captures = vi.spyOn(getGlobalRegistry(), 'createSnapshot');

    expect(okData(await handlers.getScopedDiff({ scope: 'row' }))).toBeNull();
    expect(captures).not.toHaveBeenCalled();
  });
});
