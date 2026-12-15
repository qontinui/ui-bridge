/**
 * The `/ai/diff` door bounds what it keeps and what it answers, and an
 * `/ai/snapshot` records once (plan `2026-12-14-game-bridge-residue-followups`,
 * Phase 5, D4).
 *
 * - Retention: the door evicts its oldest snapshots while their elements total
 *   more than `maxRetainedElements` OR there are more than
 *   `maxRetainedSnapshots`, and always keeps the newest.
 * - Answers: `changes.appeared` / `changes.disappeared` are capped at
 *   `maxModifications` like `modified`, with their totals beside them, and the
 *   summary names at most that many; the change tracker still matches against
 *   every element.
 * - Record once: one `/ai/snapshot` converts each element once on each door,
 *   reads each contributor once, and answers a view sharing no object with
 *   the record.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ControlSnapshot } from '../control/types';
import { makeControlSnapshot } from '../control/__fixtures__/control-snapshot';
import { createActionExecutor } from '../control/action-executor';
import { getGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import { scrubContentRequired, verdictOf } from '../core/redaction';
import { executeCommand, __resetRelayForTest, type BridgeAccess } from '../react/commandHandlers';
import { createAIHandlers, createHandlers } from '../server/handlers';
import type { APIResponse } from '../server/types';
import { ChangeTracker } from './change-tracker';
import { __resetGlobalBookmarkStoreForTest } from './bookmarks';
import { categorizeLastDiffRead, summarizeDiffRead } from './diff-reads';
import { computeDiff, describeDiff } from './semantic-diff';
import {
  createSemanticDiffDoor,
  DEFAULT_MAX_RETAINED_ELEMENTS,
  DEFAULT_MAX_RETAINED_SNAPSHOTS,
} from './semantic-diff-door';
import { SemanticSnapshotManager } from './semantic-snapshot';
import type { SemanticContribution, SemanticSnapshot } from './types';

const NOT_REDACTED = verdictOf(document.createElement('div'));

/** A control snapshot of `count` buttons `prefix-1`…`prefix-<count>`. */
function page(count: number, prefix = 'el', text = 'Item'): ControlSnapshot {
  return makeControlSnapshot({
    timestamp: Date.now(),
    elements: Array.from({ length: count }, (_, i) => {
      const label = scrubContentRequired(`${text} ${i + 1}`, NOT_REDACTED);
      return {
        id: `${prefix}-${i + 1}`,
        type: 'button',
        label,
        actions: ['click'],
        state: {
          visible: true,
          enabled: true,
          disabled: false,
          ariaDisabled: false,
          ariaBusy: false,
          focused: false,
          textContent: label,
          rect: {
            x: 0,
            y: i * 20,
            width: 100,
            height: 16,
            top: i * 20,
            right: 100,
            bottom: i * 20 + 16,
            left: 0,
          },
        },
        registeredAt: 0,
        mounted: true,
      };
    }),
  });
}

describe('the door owns its retention', () => {
  it('a 3,000-element page taken 20 times keeps the retained element total under the budget, and still diffs from the newest', () => {
    const current = page(3000);
    const door = createSemanticDiffDoor({
      takeControlSnapshot: () => current,
      maxRetainedElements: 10_000,
    });

    let last: string | undefined;
    for (let i = 0; i < 20; i++) {
      const diff = door.diff();
      if (last !== undefined) expect(diff?.fromSnapshotId).toBe(last);
      last = diff?.toSnapshotId ?? door.latest()?.snapshotId;
    }

    // The element budget binds before the count bound: 3 × 3,000 ≤ 10,000.
    expect(door.retention()).toEqual({ snapshots: 3, elements: 9000 });
    const newest = door.latest()!;
    const diff = door.diff();
    expect(diff?.fromSnapshotId).toBe(newest.snapshotId);
    expect(diff?.appearedTotal).toBe(0);
    expect(diff?.modifiedTotal).toBe(0);
  });

  it('with the defaults, a 3,000-element page taken 20 times stays within both bounds', () => {
    const current = page(3000);
    const door = createSemanticDiffDoor({ takeControlSnapshot: () => current });
    for (let i = 0; i < 20; i++) door.diff();
    const { snapshots, elements } = door.retention();
    expect(snapshots).toBeLessThanOrEqual(DEFAULT_MAX_RETAINED_SNAPSHOTS);
    expect(elements).toBeLessThanOrEqual(DEFAULT_MAX_RETAINED_ELEMENTS);
    expect(elements).toBe(snapshots * 3000);
  });

  it('a 1-element page taken 50 times retains at most 10 snapshots', () => {
    const current = page(1);
    const door = createSemanticDiffDoor({ takeControlSnapshot: () => current });
    for (let i = 0; i < 50; i++) door.diff();
    expect(door.retention()).toEqual({ snapshots: 10, elements: 10 });
  });

  it('the newest snapshot is kept even when it alone exceeds the element budget', () => {
    const current = page(300);
    const door = createSemanticDiffDoor({
      takeControlSnapshot: () => current,
      maxRetainedElements: 100,
    });
    door.diff();
    door.diff();
    expect(door.retention()).toEqual({ snapshots: 1, elements: 300 });
    const newest = door.latest()!.snapshotId;
    expect(door.diff()?.fromSnapshotId).toBe(newest);
  });

  it('a retention bound that is not a finite number of at least its minimum reads as the default', () => {
    const current = page(1);
    for (const bad of [NaN, -1, Infinity]) {
      const door = createSemanticDiffDoor({
        takeControlSnapshot: () => current,
        maxRetainedElements: bad,
        maxRetainedSnapshots: bad,
      });
      for (let i = 0; i < 15; i++) door.diff();
      expect(door.retention(), String(bad)).toEqual({ snapshots: 10, elements: 10 });
    }
    // 0 snapshots is below the minimum of 1, so the default holds too.
    const zero = createSemanticDiffDoor({
      takeControlSnapshot: () => current,
      maxRetainedSnapshots: 0,
    });
    for (let i = 0; i < 15; i++) zero.diff();
    expect(zero.retention().snapshots).toBe(10);
    // An element budget of 0 is valid: only the newest is kept.
    const tight = createSemanticDiffDoor({
      takeControlSnapshot: () => current,
      maxRetainedElements: 0,
    });
    for (let i = 0; i < 3; i++) tight.diff();
    expect(tight.retention()).toEqual({ snapshots: 1, elements: 1 });
  });

  it('an evicted snapshot is refused as a since; a retained one is diffed from', () => {
    const current = page(1);
    const door = createSemanticDiffDoor({
      takeControlSnapshot: () => current,
      maxRetainedSnapshots: 2,
    });
    door.diff();
    const first = door.latest()!.snapshotId;
    door.diff();
    const second = door.latest()!.snapshotId;
    door.diff();

    expect(() => door.diff(first)).toThrow(/No retained snapshot/);
    expect(door.diff(second)?.fromSnapshotId).toBe(second);
  });
});

describe('a door answers capped appeared and disappeared lists with their totals', () => {
  it('a first diff on 3,000 elements answers maxModifications appeared, appearedTotal 3000, appearedTruncated, and a bounded summary', () => {
    let current = page(0);
    const door = createSemanticDiffDoor({ takeControlSnapshot: () => current });
    expect(door.diff()).toBeNull();

    current = page(3000);
    const diff = door.diff()!;

    expect(diff.changes.appeared).toHaveLength(20);
    expect(diff.appearedTotal).toBe(3000);
    expect(diff.appearedTruncated).toBe(true);
    expect(diff.disappearedTotal).toBe(0);
    expect(diff.disappearedTruncated).toBe(false);
    // The summary names the first 20 and counts the rest.
    const named = diff.summary.match(/Item \d+/g) ?? [];
    expect(named.length).toBeLessThanOrEqual(20);
    expect(diff.summary).toContain('... and 2980 more');
    expect(diff.summary.length).toBeLessThan(2000);

    // And the other way: everything disappears.
    current = page(0);
    const gone = door.diff()!;
    expect(gone.changes.disappeared).toHaveLength(20);
    expect(gone.disappearedTotal).toBe(3000);
    expect(gone.disappearedTruncated).toBe(true);
    expect((gone.summary.match(/Item \d+/g) ?? []).length).toBeLessThanOrEqual(20);
  });

  it('a diff under the cap is not truncated', () => {
    let current = page(0);
    const door = createSemanticDiffDoor({ takeControlSnapshot: () => current });
    door.diff();
    current = page(3);
    const diff = door.diff()!;
    expect(diff.changes.appeared).toHaveLength(3);
    expect(diff.appearedTotal).toBe(3);
    expect(diff.appearedTruncated).toBe(false);
    expect(diff.summary).not.toContain('more');
  });

  it('describeDiff counts every appeared element, not the 20 a capped diff lists', () => {
    const manager = new SemanticSnapshotManager();
    const capped = computeDiff(manager.createSnapshot(page(0)), manager.createSnapshot(page(25)));
    expect(capped.changes.appeared).toHaveLength(20);
    expect(describeDiff(capped)).toContain('25 elements appeared');
  });
});

/** The category header `summarizeDiff` prints for `cat`. */
function header(cat: { category: string; confidence: number }): string {
  return `[${cat.category}] (${Math.round(cat.confidence * 100)}% confidence)`;
}

/** {@link page} whose elements past the 20th are success toasts. */
function pageWithToasts(count: number): ControlSnapshot {
  const snapshot = page(count);
  snapshot.elements.forEach((el, i) => {
    if (i < 20) return;
    const text = scrubContentRequired(`Success toast ${i + 1}`, NOT_REDACTED);
    el.label = text;
    el.state = { ...el.state, textContent: text };
  });
  return snapshot;
}

describe('the change tracker matches against every element', () => {
  it('an in-process waitForChange({ elementAppeared }) whose target is the 25th of 25 appeared elements matches', async () => {
    let calls = 0;
    const tracker = new ChangeTracker({
      snapshotManager: new SemanticSnapshotManager(),
      idleDetector: null,
      // The baseline is an empty page; every later read shows 25 elements.
      createControlSnapshot: () => (calls++ === 0 ? page(0) : page(25)),
    });

    const diff = await tracker.waitForChange(
      { elementAppeared: 'el-25' },
      { timeout: 2000, interval: 5 }
    );

    // It matched, so the predicate read the 25th element; the diff it answers
    // is capped at the default 20 like every tracker answer.
    expect(diff.changes.appeared).toHaveLength(20);
    expect(diff.appearedTotal).toBe(25);
    expect(diff.appearedTruncated).toBe(true);
  });

  it('executeWithDiff over 30 modifications answers 20 of them, the totals, and a bounded summary, and categorizes from all 30', async () => {
    let calls = 0;
    const tracker = new ChangeTracker({
      snapshotManager: new SemanticSnapshotManager(),
      idleDetector: null,
      // Before the action every row reads "Item n"; after it, "Done n".
      createControlSnapshot: () => (calls++ === 0 ? page(30) : page(30, 'el', 'Done')),
      executeElementAction: async () => ({ success: true }),
    });

    const result = await tracker.executeWithDiff({
      elementAction: { elementId: 'el-1', action: 'click' },
      settleMinStable: 10,
    });

    expect(result.diff.modifiedTotal).toBeGreaterThan(20);
    expect(result.diff.changes.modified).toHaveLength(20);
    expect(result.diff.modifiedTruncated).toBe(true);
    expect(result.diff.summary).toContain(`... and ${result.diff.modifiedTotal - 5} more changes`);
    expect(result.diff.summary.split('\n').length).toBeLessThanOrEqual(8);
    expect(result.categorized?.diff).toBe(result.diff);
  });

  it('summarize reads the uncapped diff: toasts past the 20th appeared element give summarize the category categorize answers', async () => {
    let calls = 0;
    const tracker = new ChangeTracker({
      snapshotManager: new SemanticSnapshotManager(),
      idleDetector: null,
      createControlSnapshot: () => (calls++ === 0 ? page(0) : pageWithToasts(25)),
    });
    const deps = {
      door: createSemanticDiffDoor({ takeControlSnapshot: () => page(0) }),
      tracker: () => tracker,
      builtTracker: () => tracker,
      refresh: () => {},
    };

    await tracker.waitForChange({ elementAppeared: 'el-25' }, { timeout: 2000, interval: 5 });
    const categorized = categorizeLastDiffRead(deps);
    const summarized = await summarizeDiffRead(deps, { budget: 2000 });

    if (!categorized.ok || !categorized.data || !summarized.ok) throw new Error('no diff');
    const cat = categorized.data;
    // The toasts score as feedback, read from the uncapped diff.
    expect(cat.category).toBe('feedback');
    // The answered diff is capped, and the toast is past the cap.
    expect(
      categorized.ok && categorized.data?.diff.changes.appeared.map((e) => e.elementId)
    ).not.toContain('el-25');
    expect(summarized.ok && summarized.data.summary.split('\n')[0]).toBe(header(cat));
    // Categorized from the capped answer instead, the header would differ.
    expect(header(tracker.categorizeChanges(cat.diff))).not.toBe(header(cat));
  });

  it('summarize from a bookmark reads the uncapped diff too', async () => {
    __resetGlobalBookmarkStoreForTest();
    let calls = 0;
    const tracker = new ChangeTracker({
      snapshotManager: new SemanticSnapshotManager(),
      idleDetector: null,
      createControlSnapshot: () => (calls++ === 0 ? page(0) : pageWithToasts(25)),
    });
    tracker.saveBookmark('before');
    const deps = {
      door: createSemanticDiffDoor({ takeControlSnapshot: () => page(0) }),
      tracker: () => tracker,
      builtTracker: () => tracker,
      refresh: () => {},
    };

    const summarized = await summarizeDiffRead(deps, { budget: 2000, fromBookmark: 'before' });
    const categorized = categorizeLastDiffRead(deps);

    if (!categorized.ok || !categorized.data || !summarized.ok) throw new Error('no diff');
    expect(summarized.data.summary.split('\n')[0]).toBe(header(categorized.data));
    expect(header(tracker.categorizeChanges(categorized.data.diff))).not.toBe(
      header(categorized.data)
    );
    __resetGlobalBookmarkStoreForTest();
  });

  it('the change buffer keeps uncapped diffs: peekBuffer sees every element, drainBuffer answers them capped', async () => {
    let calls = 0;
    const tracker = new ChangeTracker({
      snapshotManager: new SemanticSnapshotManager(),
      idleDetector: null,
      createControlSnapshot: () => (calls++ === 0 ? page(0) : page(25)),
    });
    await tracker.enableBuffer();
    try {
      await tracker.waitForChange({ elementAppeared: 'el-25' }, { timeout: 2000, interval: 5 });

      const peeked = tracker.peekBuffer().filter((e) => 'diff' in e);
      expect(peeked).toHaveLength(1);
      expect('diff' in peeked[0] && peeked[0].diff.changes.appeared).toHaveLength(25);

      const drained = tracker.drainBuffer().changes.filter((e) => 'diff' in e);
      expect('diff' in drained[0] && drained[0].diff.changes.appeared).toHaveLength(20);
      expect('diff' in drained[0] && drained[0].diff.appearedTotal).toBe(25);
    } finally {
      tracker.disableBuffer();
    }
  });

  it("a configured diffConfig.maxModifications caps the tracker's answers", async () => {
    let calls = 0;
    const tracker = new ChangeTracker(
      {
        snapshotManager: new SemanticSnapshotManager(),
        idleDetector: null,
        createControlSnapshot: () => (calls++ === 0 ? page(0) : page(12)),
      },
      { diffConfig: { maxModifications: 5 } }
    );

    const diff = await tracker.waitForChange(
      { elementAppeared: 'el-12' },
      { timeout: 2000, interval: 5 }
    );

    expect(diff.changes.appeared).toHaveLength(5);
    expect(diff.appearedTotal).toBe(12);
  });
});

const bridge: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

function okData<T>(response: APIResponse<T>): T {
  expect(response.success, response.error).toBe(true);
  return response.data as T;
}

interface SnapshotDoor {
  snapshot(): Promise<SemanticSnapshot>;
  diff(since?: string): Promise<import('./types').SemanticDiff | null>;
}

const SNAPSHOT_DOORS: Record<string, () => SnapshotDoor> = {
  'in-process createHandlers': () => {
    const registry = getGlobalRegistry();
    const h = createHandlers(registry, createActionExecutor(registry));
    return {
      snapshot: async () => okData(await h.getSemanticSnapshot()),
      diff: async (since) =>
        okData(await h.getSemanticDiff(since === undefined ? undefined : { since })),
    };
  },
  'in-process createAIHandlers': () => {
    const registry = getGlobalRegistry();
    const h = createAIHandlers(registry, createActionExecutor(registry));
    return {
      snapshot: async () => okData(await h.getSemanticSnapshot()),
      diff: async (since) =>
        okData(await h.getSemanticDiff(since === undefined ? undefined : { since })),
    };
  },
  relay: () => ({
    snapshot: async () =>
      (await executeCommand('getSemanticSnapshot', {}, bridge)) as SemanticSnapshot,
    diff: async (since) =>
      (await executeCommand('getSemanticDiff', since === undefined ? {} : { since }, bridge)) as
        | import('./types').SemanticDiff
        | null,
  }),
};

function button(id: string, text = id): HTMLButtonElement {
  const el = document.createElement('button');
  el.textContent = text;
  document.body.appendChild(el);
  getGlobalRegistry().registerElement(id, el, { type: 'button' });
  return el;
}

function contribution(digest: string): SemanticContribution {
  return { summary: `scene at ${digest}`, digest, facts: { digest } };
}

describe('GET /ai/snapshot records once on every door', () => {
  beforeEach(() => {
    __resetRelayForTest();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    __resetRelayForTest();
    resetGlobalRegistry();
    document.body.innerHTML = '';
  });

  for (const [name, make] of Object.entries(SNAPSHOT_DOORS)) {
    it(`${name}: each element is converted once and each contributor read once`, async () => {
      for (let i = 1; i <= 4; i++) button(`b${i}`, `Button ${i}`);
      let reads = 0;
      getGlobalRegistry().registerSemanticContributor('scene:main', () => {
        reads++;
        return contribution('d1');
      });
      const door = make();
      const builds = vi.spyOn(SemanticSnapshotManager.prototype, 'createSnapshot');

      const snap = await door.snapshot();

      const converted = builds.mock.calls.reduce((n, [control]) => n + control.elements.length, 0);
      expect(builds).toHaveBeenCalledTimes(1);
      expect(converted).toBe(4);
      expect(reads).toBe(1);
      expect(snap.elementsTotal).toBe(4);
      expect(snap.contributions).toEqual({ 'scene:main': contribution('d1') });
    });

    it(`${name}: editing a GET /ai/snapshot answer does not change the next since diff`, async () => {
      button('b1', 'Button 1');
      button('b2', 'Button 2');
      getGlobalRegistry().registerSemanticContributor('scene:main', () => contribution('d1'));
      const door = make();

      const snap = await door.snapshot();
      // Edit everything an in-process caller could reach in its answer.
      for (const el of snap.elements) {
        el.description = scrubContentRequired('edited', NOT_REDACTED);
        el.state.textContent = scrubContentRequired('edited', NOT_REDACTED);
        el.state.visible = false;
        el.actions.push('edited');
      }
      snap.elements.splice(0, 1);
      snap.contributions!['scene:main'].digest = 'edited';
      snap.contributions!['scene:main'].facts.digest = 'edited';
      snap.page.title = 'edited';

      const diff = (await door.diff(snap.snapshotId))!;

      expect(diff.fromSnapshotId).toBe(snap.snapshotId);
      expect(diff.appearedTotal).toBe(0);
      expect(diff.disappearedTotal).toBe(0);
      expect(diff.modifiedTotal).toBe(0);
      expect(diff.contributionChanges).toBeUndefined();
    });

    it(`${name}: a first diff past the cap answers capped lists with totals`, async () => {
      const door = make();
      await door.snapshot();
      for (let i = 1; i <= 25; i++) button(`row-${i}`, `Row ${i}`);

      const diff = (await door.diff())!;

      expect(diff.changes.appeared).toHaveLength(20);
      expect(diff.appearedTotal).toBe(25);
      expect(diff.appearedTruncated).toBe(true);
    });
  }
});

describe('GET /ai/diff through the core handler set', () => {
  afterEach(() => {
    resetGlobalRegistry();
    document.body.innerHTML = '';
  });

  it('the core GET /ai/diff handler answers a first diff past the cap with totals', async () => {
    const registry = getGlobalRegistry();
    const handlers = createHandlers(registry, createActionExecutor(registry));
    // The first call has nothing to compare with: it records the empty page.
    expect(okData(await handlers.getSemanticDiff())).toBeNull();
    for (let i = 1; i <= 25; i++) button(`arm-${i}`, `Arm ${i}`);

    const result = okData(await handlers.getSemanticDiff())!;

    expect(result.changes.appeared).toHaveLength(20);
    expect(result.appearedTotal).toBe(25);
    expect(result.appearedTruncated).toBe(true);
  });

  it('the core GET /ai/diff/scoped handler answers a scoped diff past the cap with totals', async () => {
    const registry = getGlobalRegistry();
    const handlers = createHandlers(registry, createActionExecutor(registry));
    expect(okData(await handlers.getSemanticDiff())).toBeNull();
    const box = document.createElement('div');
    box.id = 'arm-box';
    document.body.appendChild(box);
    for (let i = 1; i <= 25; i++) {
      const el = document.createElement('button');
      el.textContent = `Scoped ${i}`;
      box.appendChild(el);
      registry.registerElement(`scoped-${i}`, el, { type: 'button' });
    }
    button('outside', 'Outside');

    const result = okData(await handlers.getScopedDiff({ scope: '#arm-box' }))!;

    expect(result.changes.appeared).toHaveLength(20);
    expect(result.appearedTotal).toBe(25);
    expect(result.appearedTruncated).toBe(true);
  });

  it('the core change-buffer drain handler answers a buffered diff past the cap with totals', async () => {
    const registry = getGlobalRegistry();
    const handlers = createHandlers(registry, createActionExecutor(registry));
    okData(await handlers.enableChangeBuffer());
    try {
      const waited = handlers.waitForChange({
        predicate: { elementAppeared: 'buffered-25' },
        options: { timeout: 2000, interval: 5 },
      });
      setTimeout(() => {
        for (let i = 1; i <= 25; i++) button(`buffered-${i}`, `Buffered ${i}`);
      }, 20);
      okData(await waited);

      const drained = okData(await handlers.drainChangeBuffer());
      const entries = drained.changes.filter((e) => 'category' in e);

      expect(entries).toHaveLength(1);
      const entry = entries[0];
      if (!('category' in entry)) throw new Error('no buffered change');
      expect(entry.diff.changes.appeared).toHaveLength(20);
      expect(entry.diff.appearedTotal).toBe(25);
      expect(entry.diff.appearedTruncated).toBe(true);
    } finally {
      okData(await handlers.disableChangeBuffer());
    }
  });

  it('the core bookmark diff handler answers a diff past the cap with totals', async () => {
    const registry = getGlobalRegistry();
    const handlers = createHandlers(registry, createActionExecutor(registry));
    try {
      okData(await handlers.saveBookmark({ name: 'arm-before' }));
      for (let i = 1; i <= 25; i++) button(`marked-${i}`, `Marked ${i}`);

      const result = okData(await handlers.diffFromBookmark('arm-before'))!;

      expect(result.changes.appeared).toHaveLength(20);
      expect(result.appearedTotal).toBe(25);
      expect(result.appearedTruncated).toBe(true);
    } finally {
      __resetGlobalBookmarkStoreForTest();
    }
  });
});
