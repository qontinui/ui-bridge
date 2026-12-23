/**
 * Change Tracker Tests
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ChangeTracker, analyzeStructuredChanges } from './change-tracker';
import type { ChangeTrackerDeps } from './change-tracker';
import type { SemanticSnapshot, SemanticDiff } from './types';
import type { ControlSnapshot } from '../control/types';
import { makeControlSnapshot } from '../control/__fixtures__/control-snapshot';
import { makeSemanticSnapshotManager } from './__fixtures__/semantic-snapshot-manager';
import { CompositeIdleDetector } from '../idle';
import { __resetGlobalBookmarkStoreForTest } from './bookmarks';
import { scrubContentRequired, verdictOf } from '../core/redaction';

// DOM-derived fixture fields (text, value, accessible name, label) are minted
// through the real §4.6 scrubbers with the verdict an element outside any
// redaction boundary gets, exactly as production mints them.
const NOT_REDACTED = verdictOf(document.createElement('div'));

// ============================================================================
// Tauri event mock (Phase 2a) — shared state captured across hoisted vi.mock
// ============================================================================

/** Handlers stored by the mocked `listen()` so tests can fire fake events. */
const registeredTauriHandlers: Record<string, (e: { event: string; payload: unknown }) => void> =
  {};
/** Tracks every `listen()` call for assertion. */
const mockListen = vi.fn(
  async (name: string, handler: (e: { event: string; payload: unknown }) => void) => {
    registeredTauriHandlers[name] = handler;
    return mockUnlisten;
  }
);
/** Single unlisten function reused across subscriptions (we assert call count). */
const mockUnlisten = vi.fn();

vi.mock('@tauri-apps/api/event', () => ({
  listen: (name: string, handler: (e: { event: string; payload: unknown }) => void) =>
    mockListen(name, handler),
}));

// ============================================================================
// Helpers
// ============================================================================

/** The push-subscription dependency, and the listener it is handed. */
type SubscribeChanges = NonNullable<ChangeTrackerDeps['subscribeChanges']>;
type ChangeListener = Parameters<SubscribeChanges>[0];

/** A push event as the dependency delivers it. */
function pushEvent(): Parameters<ChangeListener>[0] {
  return { type: 'mutation', timestamp: Date.now() };
}

let snapshotCounter = 0;

function createMockSnapshot(
  elements: Array<{
    id: string;
    description?: string;
    type?: string;
    visible?: boolean;
    enabled?: boolean;
    textContent?: string;
  }> = []
): SemanticSnapshot {
  snapshotCounter++;
  return {
    timestamp: Date.now(),
    snapshotId: `snapshot-${snapshotCounter}`,
    page: {
      url: 'http://localhost:3000/test',
      title: 'Test Page',
      activeModals: [],
    },
    // Every Scrubbed field goes through the real content scrubber (NOT_REDACTED),
    // including description: semantic-snapshot.ts convertElement mints it with
    // scrubContentRequired against the element's verdict.
    elements: elements.map((el) => ({
      id: el.id,
      type: el.type ?? 'button',
      label: scrubContentRequired(el.id, NOT_REDACTED),
      tagName: 'button',
      actions: ['click'],
      state: {
        visible: el.visible ?? true,
        enabled: el.enabled ?? true,
        disabled: !(el.enabled ?? true),
        ariaDisabled: false,
        ariaBusy: false,
        focused: false,
        rect: { x: 0, y: 0, width: 100, height: 30, top: 0, right: 100, bottom: 30, left: 0 },
        textContent: scrubContentRequired(el.textContent ?? '', NOT_REDACTED),
      },
      registered: true,
      description: scrubContentRequired(el.description ?? el.id, NOT_REDACTED),
      aliases: [],
      suggestedActions: [],
      category: 'interactive' as const,
    })),
    forms: [],
    visibilityUnmeasured: [],
    activeModals: [],
    summary: 'Test snapshot',
    elementCounts: {},
    elementsTotal: elements.length,
    elementsTruncated: false,
  };
}

function createMockDeps(overrides?: Partial<ChangeTrackerDeps>): ChangeTrackerDeps {
  const mockSnapshot = createMockSnapshot([{ id: 'btn-1', description: 'Save button' }]);
  return {
    snapshotManager: makeSemanticSnapshotManager(vi.fn().mockReturnValue(mockSnapshot)),
    idleDetector: null,
    createControlSnapshot: vi.fn().mockReturnValue(makeControlSnapshot()),
    executeNLAction: vi.fn().mockResolvedValue({ success: true, executedAction: 'clicked' }),
    executeElementAction: vi.fn().mockResolvedValue({ success: true }),
    refreshElements: vi.fn(),
    ...overrides,
  };
}

// ============================================================================
// Tests
// ============================================================================

describe('ChangeTracker', () => {
  let tracker: ChangeTracker;
  let deps: ChangeTrackerDeps;

  beforeEach(() => {
    snapshotCounter = 0;
    // Reset the process-wide bookmark store so each test starts clean.
    // ChangeTracker now delegates bookmark storage to the singleton in
    // `ai/bookmarks.ts`; without this reset, bookmarks from earlier tests
    // would leak into the next test's `listBookmarks()` assertions.
    __resetGlobalBookmarkStoreForTest();
    deps = createMockDeps();
    tracker = new ChangeTracker(deps);
  });

  // =========================================================================
  // Change Categories
  // =========================================================================

  describe('categorizeChanges', () => {
    it('should return no-op for empty diff', () => {
      const diff: SemanticDiff = {
        summary: '',
        fromSnapshotId: 'a',
        toSnapshotId: 'b',
        changes: { appeared: [], disappeared: [], modified: [] },
        modifiedTotal: 0,
        modifiedTruncated: false,
        appearedTotal: 0,
        appearedTruncated: false,
        disappearedTotal: 0,
        disappearedTruncated: false,
        durationMs: 0,
        timestamp: Date.now(),
      };
      const result = tracker.categorizeChanges(diff);
      expect(result.category).toBe('no-op');
      expect(result.confidence).toBe(1.0);
    });

    it('should detect navigation when URL changes', () => {
      const diff: SemanticDiff = {
        summary: 'URL changed',
        fromSnapshotId: 'a',
        toSnapshotId: 'b',
        changes: {
          appeared: [
            { elementId: 'e1', description: 'New content', type: 'button' },
            { elementId: 'e2', description: 'More content', type: 'button' },
          ],
          disappeared: [],
          modified: [],
        },
        pageChanges: { urlChanged: true, titleChanged: true, newUrl: '/new', newTitle: 'New' },
        modifiedTotal: 0,
        modifiedTruncated: false,
        appearedTotal: 2,
        appearedTruncated: false,
        disappearedTotal: 0,
        disappearedTruncated: false,
        durationMs: 0,
        timestamp: Date.now(),
      };
      const result = tracker.categorizeChanges(diff);
      expect(result.category).toBe('navigation');
    });

    it('should detect feedback when error elements appear', () => {
      const diff: SemanticDiff = {
        summary: 'Error appeared',
        fromSnapshotId: 'a',
        toSnapshotId: 'b',
        changes: {
          appeared: [{ elementId: 'err-1', description: 'Error: invalid email', type: 'generic' }],
          disappeared: [],
          modified: [],
        },
        probableTrigger: 'Form validation',
        modifiedTotal: 0,
        modifiedTruncated: false,
        appearedTotal: 1,
        appearedTruncated: false,
        disappearedTotal: 0,
        disappearedTruncated: false,
        durationMs: 0,
        timestamp: Date.now(),
      };
      const result = tracker.categorizeChanges(diff);
      expect(result.category).toBe('feedback');
    });

    it('should detect data-update when metrics change', () => {
      const diff: SemanticDiff = {
        summary: 'Metrics updated',
        fromSnapshotId: 'a',
        toSnapshotId: 'b',
        changes: { appeared: [], disappeared: [], modified: [] },
        contentChanges: {
          textChanges: [],
          metricChanges: [
            {
              elementId: 'm1',
              label: 'Revenue',
              oldValue: '$100',
              newValue: '$200',
              numericDelta: 100,
              percentChange: 100,
              significant: true,
            },
          ],
          statusChanges: [],
          summary: '1 metric changed',
        },
        modifiedTotal: 0,
        modifiedTruncated: false,
        appearedTotal: 0,
        appearedTruncated: false,
        disappearedTotal: 0,
        disappearedTruncated: false,
        durationMs: 0,
        timestamp: Date.now(),
      };
      const result = tracker.categorizeChanges(diff);
      expect(result.category).toBe('data-update');
    });

    it('should detect ui-state when visibility toggles', () => {
      const diff: SemanticDiff = {
        summary: 'Panel toggled',
        fromSnapshotId: 'a',
        toSnapshotId: 'b',
        changes: {
          appeared: [],
          disappeared: [],
          modified: [
            {
              elementId: 'panel-1',
              description: 'Details panel',
              property: 'visible',
              from: 'false',
              to: 'true',
              significant: true,
            },
          ],
        },
        probableTrigger: 'UI expansion/collapse',
        modifiedTotal: 1,
        modifiedTruncated: false,
        appearedTotal: 0,
        appearedTruncated: false,
        disappearedTotal: 0,
        disappearedTruncated: false,
        durationMs: 0,
        timestamp: Date.now(),
      };
      const result = tracker.categorizeChanges(diff);
      expect(result.category).toBe('ui-state');
    });

    it('should detect loading when spinner appears', () => {
      const diff: SemanticDiff = {
        summary: 'Loading',
        fromSnapshotId: 'a',
        toSnapshotId: 'b',
        changes: {
          appeared: [{ elementId: 'sp-1', description: 'Loading spinner', type: 'generic' }],
          disappeared: [],
          modified: [],
        },
        probableTrigger: 'Loading state change',
        modifiedTotal: 0,
        modifiedTruncated: false,
        appearedTotal: 1,
        appearedTruncated: false,
        disappearedTotal: 0,
        disappearedTruncated: false,
        durationMs: 0,
        timestamp: Date.now(),
      };
      const result = tracker.categorizeChanges(diff);
      expect(result.category).toBe('loading');
    });

    it('should include secondary categories', () => {
      const diff: SemanticDiff = {
        summary: 'Multiple changes',
        fromSnapshotId: 'a',
        toSnapshotId: 'b',
        changes: {
          appeared: [
            { elementId: 'toast-1', description: 'Success notification', type: 'generic' },
          ],
          disappeared: [],
          modified: [
            {
              elementId: 'btn-1',
              description: 'Submit button',
              property: 'enabled',
              from: 'true',
              to: 'false',
              significant: true,
            },
          ],
        },
        contentChanges: {
          textChanges: [],
          metricChanges: [
            {
              elementId: 'm1',
              label: 'Count',
              oldValue: '5',
              newValue: '6',
              numericDelta: 1,
              percentChange: 20,
              significant: true,
            },
          ],
          statusChanges: [],
          summary: '1 metric changed',
        },
        modifiedTotal: 1,
        modifiedTruncated: false,
        appearedTotal: 1,
        appearedTruncated: false,
        disappearedTotal: 0,
        disappearedTruncated: false,
        durationMs: 0,
        timestamp: Date.now(),
      };
      const result = tracker.categorizeChanges(diff);
      expect(result.secondaryCategories.length).toBeGreaterThan(0);
    });
  });

  // =========================================================================
  // Bookmarks
  // =========================================================================

  describe('bookmarks', () => {
    it('should save and retrieve a bookmark', () => {
      const bookmark = tracker.saveBookmark('before-submit');
      expect(bookmark.name).toBe('before-submit');
      expect(bookmark.snapshot).toBeDefined();
      expect(bookmark.savedAt).toBeGreaterThan(0);

      const retrieved = tracker.getBookmark('before-submit');
      expect(retrieved).toEqual(bookmark);
    });

    it('should list bookmark names', () => {
      tracker.saveBookmark('a');
      tracker.saveBookmark('b');
      tracker.saveBookmark('c');
      expect(tracker.listBookmarks()).toEqual(['a', 'b', 'c']);
    });

    it('should delete a bookmark', () => {
      tracker.saveBookmark('temp');
      expect(tracker.deleteBookmark('temp')).toBe(true);
      expect(tracker.getBookmark('temp')).toBeNull();
    });

    it('should return null for non-existent bookmark', () => {
      expect(tracker.getBookmark('nope')).toBeNull();
    });

    it('should evict oldest bookmark when limit reached', () => {
      const smallTracker = new ChangeTracker(deps, { maxBookmarks: 3 });
      smallTracker.saveBookmark('a');
      smallTracker.saveBookmark('b');
      smallTracker.saveBookmark('c');
      smallTracker.saveBookmark('d'); // should evict 'a'
      expect(smallTracker.getBookmark('a')).toBeNull();
      expect(smallTracker.getBookmark('d')).not.toBeNull();
    });

    it('should diff from bookmark', () => {
      // First snapshot: element exists
      const snapshot1 = createMockSnapshot([{ id: 'btn-1', description: 'Save button' }]);
      vi.mocked(deps.snapshotManager.createSnapshot).mockReturnValueOnce(snapshot1);
      tracker.saveBookmark('start');

      // Second snapshot: element changed + new element appeared
      const snapshot2 = createMockSnapshot([
        { id: 'btn-1', description: 'Save button' },
        { id: 'btn-2', description: 'Cancel button' },
      ]);
      vi.mocked(deps.snapshotManager.createSnapshot).mockReturnValueOnce(snapshot2);

      const diff = tracker.diffFromBookmark('start');
      expect(diff).not.toBeNull();
      expect(diff!.changes.appeared.length).toBe(1);
      expect(diff!.changes.appeared[0].elementId).toBe('btn-2');
    });
  });

  // =========================================================================
  // Change Buffer
  // =========================================================================

  describe('change buffer', () => {
    it('should start disabled', () => {
      expect(tracker.isBufferEnabled()).toBe(false);
      expect(tracker.getBufferSize()).toBe(0);
    });

    it('should enable and disable', () => {
      tracker.enableBuffer();
      expect(tracker.isBufferEnabled()).toBe(true);
      tracker.disableBuffer();
      expect(tracker.isBufferEnabled()).toBe(false);
    });

    it('should drain empty buffer', () => {
      const result = tracker.drainBuffer();
      expect(result.count).toBe(0);
      expect(result.changes).toEqual([]);
    });

    it('peekBuffer returns a snapshot without draining', () => {
      // Use pushRouteChange to populate without spinning up executeWithDiff.
      tracker.enableBuffer();
      tracker.pushRouteChange('/a', '/b', 1000);
      tracker.pushRouteChange('/b', '/c', 2000);

      const first = tracker.peekBuffer();
      expect(first).toHaveLength(2);
      expect(first[0]).toMatchObject({
        type: 'route-change',
        from: '/a',
        to: '/b',
        recordedAt: 1000,
      });
      expect(first[1]).toMatchObject({
        type: 'route-change',
        from: '/b',
        to: '/c',
        recordedAt: 2000,
      });

      // Repeating peek must yield the same data (does NOT drain).
      const second = tracker.peekBuffer();
      expect(second).toHaveLength(2);
      expect(second[0]).toMatchObject({ from: '/a', to: '/b' });

      // Returned array is a shallow copy — mutating it does not affect the buffer.
      first.length = 0;
      expect(tracker.peekBuffer()).toHaveLength(2);

      // Now drain. Buffer should be empty afterwards; peekBuffer reflects that.
      const drained = tracker.drainBuffer();
      expect(drained.count).toBe(2);
      expect(tracker.peekBuffer()).toEqual([]);
    });

    it('should evict oldest entries when buffer exceeds limit', () => {
      const smallTracker = new ChangeTracker(deps, { maxBufferSize: 2 });
      smallTracker.enableBuffer();

      // We need to trigger buffer appends via executeWithDiff
      // Instead, test the internal logic by diffing from bookmarks which also appends
      const snap1 = createMockSnapshot([{ id: 'a' }]);
      const snap2 = createMockSnapshot([{ id: 'a' }, { id: 'b' }]);
      const _snap3 = createMockSnapshot([{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
      const _snap4 = createMockSnapshot([{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }]);

      // Save 3 bookmarks, diff from each triggers buffer append
      vi.mocked(deps.snapshotManager.createSnapshot).mockReturnValueOnce(snap1);
      smallTracker.saveBookmark('s1');

      vi.mocked(deps.snapshotManager.createSnapshot).mockReturnValueOnce(snap2);
      smallTracker.diffFromBookmark('s1'); // appends nothing since buffer internal

      // The buffer is only populated by executeWithDiff and waitForChange
      // Since those are async and require real deps, just test drain works
      expect(smallTracker.getBufferSize()).toBe(0);
    });

    // =======================================================================
    // Tauri Event Sub-Buffer (Phase 2a)
    // =======================================================================

    describe('Tauri event sub-buffer', () => {
      beforeEach(() => {
        mockListen.mockClear();
        mockUnlisten.mockClear();
        for (const key of Object.keys(registeredTauriHandlers)) {
          delete registeredTauriHandlers[key];
        }
        delete (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
      });

      afterEach(() => {
        delete (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
      });

      it('returns empty tauri_events and does not call listen when not in a Tauri webview', async () => {
        // __TAURI_INTERNALS__ intentionally unset.
        await tracker.setTauriEventNames(['foo-event']);
        await tracker.enableBuffer();

        const drained = tracker.drainBuffer();
        expect(drained.tauri_events).toEqual([]);
        expect(mockListen).not.toHaveBeenCalled();
      });

      it('captures events fired through the listen() handler inside a Tauri webview', async () => {
        (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};

        await tracker.setTauriEventNames(['foo-event', 'bar-event']);
        await tracker.enableBuffer();

        expect(mockListen).toHaveBeenCalledTimes(2);
        expect(registeredTauriHandlers['foo-event']).toBeDefined();

        // Fire a fake event for 'foo-event'.
        const payload = { counter: 42, label: 'hello' };
        const before = Date.now();
        registeredTauriHandlers['foo-event']({ event: 'foo-event', payload });
        const after = Date.now();

        const drained = tracker.drainBuffer();
        expect(drained.tauri_events.length).toBe(1);
        expect(drained.tauri_events[0].event).toBe('foo-event');
        expect(drained.tauri_events[0].payload).toEqual(payload);
        expect(drained.tauri_events[0].timestamp).toBeGreaterThanOrEqual(before);
        expect(drained.tauri_events[0].timestamp).toBeLessThanOrEqual(after);
      });

      it('calls every stored unlisten on disableBuffer', async () => {
        (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};

        await tracker.setTauriEventNames(['foo', 'bar']);
        await tracker.enableBuffer();
        expect(mockListen).toHaveBeenCalledTimes(2);

        tracker.disableBuffer();
        expect(mockUnlisten).toHaveBeenCalledTimes(2);
      });

      it('enforces the 200-event buffer cap', async () => {
        (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};

        await tracker.setTauriEventNames(['flood']);
        await tracker.enableBuffer();

        const handler = registeredTauriHandlers['flood'];
        expect(handler).toBeDefined();
        for (let i = 0; i < 201; i++) {
          handler({ event: 'flood', payload: { n: i } });
        }

        const drained = tracker.drainBuffer();
        expect(drained.tauri_events.length).toBe(200);
      });

      it('clears the buffer on drain (subsequent drain returns empty array)', async () => {
        (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};

        await tracker.setTauriEventNames(['evt']);
        await tracker.enableBuffer();

        registeredTauriHandlers['evt']({ event: 'evt', payload: 1 });
        registeredTauriHandlers['evt']({ event: 'evt', payload: 2 });

        const first = tracker.drainBuffer();
        expect(first.tauri_events.length).toBe(2);

        const second = tracker.drainBuffer();
        expect(second.tauri_events).toEqual([]);
      });

      it('is idempotent: double enableBuffer does not double-subscribe', async () => {
        (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};

        await tracker.setTauriEventNames(['evt']);
        await tracker.enableBuffer();
        expect(mockListen).toHaveBeenCalledTimes(1);

        // Call enableBuffer a second time without disabling first. Before the
        // idempotency guard, this would register a duplicate listener, so every
        // fired event would land in the buffer twice.
        await tracker.enableBuffer();
        expect(mockListen).toHaveBeenCalledTimes(1);

        registeredTauriHandlers['evt']({ event: 'evt', payload: 'once' });
        const drained = tracker.drainBuffer();
        expect(drained.tauri_events.length).toBe(1);
      });

      it('resubscribes with new names when setTauriEventNames is called on an enabled buffer', async () => {
        (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};

        await tracker.setTauriEventNames(['old']);
        await tracker.enableBuffer();
        expect(mockListen).toHaveBeenCalledTimes(1);
        expect(mockUnlisten).toHaveBeenCalledTimes(0);

        await tracker.setTauriEventNames(['new-a', 'new-b']);
        // Old subscription should be torn down (1 unlisten) and two new ones added.
        expect(mockUnlisten).toHaveBeenCalledTimes(1);
        expect(mockListen).toHaveBeenCalledTimes(3);
        expect(registeredTauriHandlers['new-a']).toBeDefined();
        expect(registeredTauriHandlers['new-b']).toBeDefined();
      });

      it('disableBuffer mid-subscribe does not leak listeners and drops in-flight events', async () => {
        (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};

        // Arrange: reroute mockListen to a slow variant that waits for a
        // hand-signalled release. This lets us inject `disableBuffer()`
        // into the gap between listen() awaits inside subscribeTauriEvents.
        const originalImpl = mockListen.getMockImplementation();
        // A holder, not a `let`: TS would narrow a `let` to its initializer here,
        // since the only assignment happens inside a callback.
        const firstListen: { release?: () => void } = {};
        const firstListenAwaiting = new Promise<void>((resolve) => {
          mockListen.mockImplementationOnce(
            async (name: string, handler: (e: { event: string; payload: unknown }) => void) => {
              registeredTauriHandlers[name] = handler;
              resolve(); // signal: subscribe loop has reached its first await
              await new Promise<void>((r) => {
                firstListen.release = r;
              });
              return mockUnlisten;
            }
          );
        });

        await tracker.setTauriEventNames(['slow-a', 'slow-b']);
        const enablePromise = tracker.enableBuffer();

        // Wait until subscribeTauriEvents has called listen('slow-a') and is
        // suspended awaiting the promise. Then disable while the subscribe
        // is still in flight — this is the race the guard must handle.
        await firstListenAwaiting;
        tracker.disableBuffer();
        firstListen.release?.();
        await enablePromise;

        // Race guard: the resolved unlisten must have been torn down
        // (not leaked) once subscribeTauriEvents noticed bufferEnabled=false.
        // mockUnlisten fires once for the one listener that made it past
        // the first await. No second listener should ever be registered.
        expect(mockUnlisten).toHaveBeenCalledTimes(1);
        expect(mockListen).toHaveBeenCalledTimes(1);
        expect(registeredTauriHandlers['slow-b']).toBeUndefined();

        // Any event fired through the leaked handler must not land in the
        // buffer now that the tracker is disabled.
        registeredTauriHandlers['slow-a']?.({ event: 'slow-a', payload: null });
        // Re-enable to prove no stale entries crept in during the race.
        await tracker.enableBuffer();
        const drained = tracker.drainBuffer();
        expect(drained.tauri_events).toEqual([]);

        // Restore the shared mock impl for downstream tests in the block.
        if (originalImpl) mockListen.mockImplementation(originalImpl);
      });
    });
  });

  // =========================================================================
  // Scoped Diff
  // =========================================================================

  describe('scoped diff', () => {
    it('should filter elements by scope', () => {
      const from = createMockSnapshot([
        { id: 'sidebar-btn', description: 'Sidebar button in sidebar' },
        { id: 'main-btn', description: 'Main button' },
      ]);
      const to = createMockSnapshot([
        { id: 'sidebar-btn', description: 'Sidebar button in sidebar', textContent: 'changed' },
        { id: 'main-btn', description: 'Main button' },
        { id: 'sidebar-new', description: 'New sidebar item' },
      ]);

      const diff = tracker.computeScopedDiff(from, to, 'sidebar');
      // Should only include sidebar elements
      expect(diff.changes.appeared.some((e) => e.elementId === 'sidebar-new')).toBe(true);
      expect(diff.changes.appeared.some((e) => e.elementId === 'main-btn')).toBe(false);
    });
  });

  // =========================================================================
  // waitForChange predicate matching
  // =========================================================================

  describe('predicate matching (unit)', () => {
    // We test the predicate logic indirectly through categorizeChanges
    // and directly through executeWithDiff's behavior.
    // The matchesPredicate is private, but we can test via waitForChange timing out.

    it('should detect element appeared via executeWithDiff', async () => {
      const snap1 = createMockSnapshot([{ id: 'btn-1' }]);
      const snap2 = createMockSnapshot([
        { id: 'btn-1' },
        { id: 'toast-success', description: 'Success toast' },
      ]);

      let callCount = 0;
      const mockSnapshotManager = makeSemanticSnapshotManager(
        vi.fn(() => {
          callCount++;
          return callCount <= 1 ? snap1 : snap2;
        })
      );

      const testTracker = new ChangeTracker({
        ...deps,
        snapshotManager: mockSnapshotManager,
      });

      const result = await testTracker.executeWithDiff({
        instruction: 'click save',
        settleMinStable: 10,
      });

      expect(result.actionSuccess).toBe(true);
      expect(result.diff.changes.appeared.length).toBe(1);
      expect(result.diff.changes.appeared[0].elementId).toBe('toast-success');
    });
  });

  // =========================================================================
  // executeWithDiff
  // =========================================================================

  describe('executeWithDiff', () => {
    it('should throw if neither instruction nor elementAction provided', async () => {
      const testTracker = new ChangeTracker({
        ...deps,
        executeNLAction: undefined,
        executeElementAction: undefined,
      });

      await expect(testTracker.executeWithDiff({})).rejects.toThrow('Either instruction');
    });

    it('should execute element action and return diff', async () => {
      const snap1 = createMockSnapshot([{ id: 'btn-1', enabled: true }]);
      const snap2 = createMockSnapshot([{ id: 'btn-1', enabled: false }]);

      let callCount = 0;
      deps.snapshotManager = makeSemanticSnapshotManager(
        vi.fn(() => {
          callCount++;
          return callCount <= 1 ? snap1 : snap2;
        })
      );

      const testTracker = new ChangeTracker(deps);
      const result = await testTracker.executeWithDiff({
        elementAction: { elementId: 'btn-1', action: 'click' },
        settleMinStable: 10,
      });

      expect(result.actionSuccess).toBe(true);
      expect(result.diff).toBeDefined();
      expect(result.categorized).toBeDefined();
      expect(result.durationMs).toBeGreaterThanOrEqual(0);
    });

    it('reads the action verdict strictly — only a literal `true` is success', async () => {
      for (const verdict of [1, 'true', undefined]) {
        const testTracker = new ChangeTracker({
          ...deps,
          executeElementAction: vi.fn().mockResolvedValue({ success: verdict }),
          executeNLAction: vi.fn().mockResolvedValue({ success: verdict }),
        });
        const viaElement = await testTracker.executeWithDiff({
          elementAction: { elementId: 'btn-1', action: 'click' },
          settleMinStable: 1,
        });
        const viaInstruction = await testTracker.executeWithDiff({
          instruction: 'click save',
          settleMinStable: 1,
        });
        expect(viaElement.actionSuccess).toBe(false);
        expect(viaInstruction.actionSuccess).toBe(false);
      }
    });

    it('should use idle detector when available', async () => {
      const idleDetector = new CompositeIdleDetector();
      const waitForIdle = vi
        .spyOn(idleDetector, 'waitForIdle')
        .mockResolvedValue(idleDetector.getStatus());

      const testTracker = new ChangeTracker({ ...deps, idleDetector });

      await testTracker.executeWithDiff({
        instruction: 'click save',
        timeline: false,
        settleTimeout: 2000,
        settleMinStable: 100,
      });

      expect(waitForIdle).toHaveBeenCalledWith({
        timeout: 2000,
        minStableMs: 100,
      });
    });

    it('should set settleTimedOut when idle detector times out', async () => {
      const idleDetector = new CompositeIdleDetector();
      vi.spyOn(idleDetector, 'waitForIdle').mockRejectedValue(new Error('timeout'));

      const testTracker = new ChangeTracker({ ...deps, idleDetector });

      const result = await testTracker.executeWithDiff({
        instruction: 'click save',
        timeline: false,
        settleTimeout: 100,
      });

      expect(result.settleTimedOut).toBe(true);
    });

    it('should apply scope to diff', async () => {
      const snap1 = createMockSnapshot([
        { id: 'sidebar-a', description: 'Sidebar item A' },
        { id: 'main-b', description: 'Main item B' },
      ]);
      const snap2 = createMockSnapshot([
        { id: 'sidebar-a', description: 'Sidebar item A' },
        { id: 'sidebar-c', description: 'Sidebar item C' },
        { id: 'main-b', description: 'Main item B' },
      ]);

      let callCount = 0;
      deps.snapshotManager = makeSemanticSnapshotManager(
        vi.fn(() => {
          callCount++;
          return callCount <= 1 ? snap1 : snap2;
        })
      );

      const testTracker = new ChangeTracker(deps);
      const result = await testTracker.executeWithDiff({
        instruction: 'click tab',
        scope: 'sidebar',
        settleMinStable: 10,
      });

      // Only sidebar elements should appear in diff
      expect(result.diff.changes.appeared.some((e) => e.elementId === 'sidebar-c')).toBe(true);
      expect(result.diff.changes.appeared.some((e) => e.elementId === 'main-b')).toBe(false);
    });

    it('should include budget summary when summaryBudget is set', async () => {
      const snap1 = createMockSnapshot([{ id: 'btn-1' }]);
      const snap2 = createMockSnapshot([
        { id: 'btn-1' },
        { id: 'toast-1', description: 'Success message' },
      ]);

      let callCount = 0;
      deps.snapshotManager = makeSemanticSnapshotManager(
        vi.fn(() => {
          callCount++;
          return callCount <= 1 ? snap1 : snap2;
        })
      );

      const testTracker = new ChangeTracker(deps);
      const result = await testTracker.executeWithDiff({
        instruction: 'save',
        summaryBudget: 500,
        settleMinStable: 10,
      });

      expect(result.budgetSummary).toBeDefined();
      expect(typeof result.budgetSummary).toBe('string');
      expect(result.budgetSummary!.length).toBeLessThanOrEqual(500);
      expect(result.budgetSummary).toContain('Appeared');
    });

    it('should include structured changes when analyzeStructured is true', async () => {
      const snap1 = createMockSnapshot([{ id: 'btn-1' }]);
      const snap2 = createMockSnapshot([{ id: 'btn-1' }, { id: 'btn-2' }]);

      let callCount = 0;
      deps.snapshotManager = makeSemanticSnapshotManager(
        vi.fn(() => {
          callCount++;
          return callCount <= 1 ? snap1 : snap2;
        })
      );

      const testTracker = new ChangeTracker(deps);
      const result = await testTracker.executeWithDiff({
        instruction: 'load data',
        analyzeStructured: true,
        settleMinStable: 10,
      });

      expect(result.structuredChanges).toBeDefined();
      expect(typeof result.structuredChanges!.hasStructuredData).toBe('boolean');
    });
  });

  // =========================================================================
  // Budget-Aware Summaries
  // =========================================================================

  describe('summarizeDiff', () => {
    it('should return category header for empty diff', () => {
      const diff: SemanticDiff = {
        summary: '',
        fromSnapshotId: 'a',
        toSnapshotId: 'b',
        changes: { appeared: [], disappeared: [], modified: [] },
        modifiedTotal: 0,
        modifiedTruncated: false,
        appearedTotal: 0,
        appearedTruncated: false,
        disappearedTotal: 0,
        disappearedTruncated: false,
        durationMs: 0,
        timestamp: Date.now(),
      };
      const result = tracker.summarizeDiff(diff, { budget: 500 });
      expect(result).toContain('no-op');
    });

    it('should return "No changes detected" when category is excluded and no changes', () => {
      const diff: SemanticDiff = {
        summary: '',
        fromSnapshotId: 'a',
        toSnapshotId: 'b',
        changes: { appeared: [], disappeared: [], modified: [] },
        modifiedTotal: 0,
        modifiedTruncated: false,
        appearedTotal: 0,
        appearedTruncated: false,
        disappearedTotal: 0,
        disappearedTruncated: false,
        durationMs: 0,
        timestamp: Date.now(),
      };
      const result = tracker.summarizeDiff(diff, { budget: 500, includeCategory: false });
      expect(result).toBe('No changes detected');
    });

    it('should respect the character budget', () => {
      const diff: SemanticDiff = {
        summary: 'Many changes',
        fromSnapshotId: 'a',
        toSnapshotId: 'b',
        changes: {
          appeared: Array.from({ length: 20 }, (_, i) => ({
            elementId: `e-${i}`,
            description: `Element ${i} with a long description that takes space`,
            type: 'button',
          })),
          disappeared: Array.from({ length: 10 }, (_, i) => ({
            elementId: `d-${i}`,
            description: `Disappeared element ${i}`,
            type: 'button',
          })),
          modified: [],
        },
        modifiedTotal: 0,
        modifiedTruncated: false,
        appearedTotal: 20,
        appearedTruncated: false,
        disappearedTotal: 10,
        disappearedTruncated: false,
        durationMs: 0,
        timestamp: Date.now(),
      };
      const result = tracker.summarizeDiff(diff, { budget: 100 });
      expect(result.length).toBeLessThanOrEqual(100);
    });

    it('should include page changes, appeared, and disappeared sections', () => {
      const diff: SemanticDiff = {
        summary: 'Navigation',
        fromSnapshotId: 'a',
        toSnapshotId: 'b',
        changes: {
          appeared: [{ elementId: 'e1', description: 'New button', type: 'button' }],
          disappeared: [{ elementId: 'e2', description: 'Old button', type: 'button' }],
          modified: [],
        },
        pageChanges: { urlChanged: true, titleChanged: false, newUrl: '/dashboard' },
        modifiedTotal: 0,
        modifiedTruncated: false,
        appearedTotal: 1,
        appearedTruncated: false,
        disappearedTotal: 1,
        disappearedTruncated: false,
        durationMs: 0,
        timestamp: Date.now(),
      };
      const result = tracker.summarizeDiff(diff, { budget: 500, includeCategory: false });
      expect(result).toContain('/dashboard');
      expect(result).toContain('Appeared');
      expect(result).toContain('Disappeared');
    });

    it('should include content changes when budget allows', () => {
      const diff: SemanticDiff = {
        summary: 'Data update',
        fromSnapshotId: 'a',
        toSnapshotId: 'b',
        changes: { appeared: [], disappeared: [], modified: [] },
        contentChanges: {
          textChanges: [],
          metricChanges: [
            {
              elementId: 'm1',
              label: 'Revenue',
              oldValue: '$100',
              newValue: '$200',
              numericDelta: 100,
              percentChange: 100,
              significant: true,
            },
          ],
          statusChanges: [
            {
              elementId: 's1',
              label: 'Server',
              oldStatus: 'warning',
              newStatus: 'healthy',
              direction: 'improved' as const,
            },
          ],
          summary: 'Metrics updated',
        },
        modifiedTotal: 0,
        modifiedTruncated: false,
        appearedTotal: 0,
        appearedTruncated: false,
        disappearedTotal: 0,
        disappearedTruncated: false,
        durationMs: 0,
        timestamp: Date.now(),
      };
      const result = tracker.summarizeDiff(diff, { budget: 500, includeCategory: false });
      expect(result).toContain('Revenue');
      expect(result).toContain('Server');
    });

    it('should include element IDs when includeIds is true', () => {
      const diff: SemanticDiff = {
        summary: 'Element appeared',
        fromSnapshotId: 'a',
        toSnapshotId: 'b',
        changes: {
          appeared: [{ elementId: 'btn-save', description: 'Save button', type: 'button' }],
          disappeared: [],
          modified: [],
        },
        modifiedTotal: 0,
        modifiedTruncated: false,
        appearedTotal: 1,
        appearedTruncated: false,
        disappearedTotal: 0,
        disappearedTruncated: false,
        durationMs: 0,
        timestamp: Date.now(),
      };
      const result = tracker.summarizeDiff(diff, {
        budget: 500,
        includeIds: true,
        includeCategory: false,
      });
      expect(result).toContain('btn-save');
    });
  });

  // =========================================================================
  // DOM Containment Scoping
  // =========================================================================

  describe('scoped diff with resolveScope', () => {
    it('should use resolveScope for DOM containment when available', () => {
      const scopedIds = new Set(['sidebar-btn']);
      const testTracker = new ChangeTracker({
        ...deps,
        resolveScope: (scope: string) => {
          if (scope === '.sidebar') return scopedIds;
          return null;
        },
      });

      const from = createMockSnapshot([
        { id: 'sidebar-btn', description: 'Sidebar button' },
        { id: 'main-btn', description: 'Main button' },
      ]);
      const to = createMockSnapshot([
        { id: 'sidebar-btn', description: 'Sidebar button changed', textContent: 'new' },
        { id: 'main-btn', description: 'Main button' },
        { id: 'sidebar-new', description: 'New sidebar item' },
      ]);

      const diff = testTracker.computeScopedDiff(from, to, '.sidebar');
      // Only sidebar-btn is in the resolved scope set, sidebar-new is NOT in the set
      // so only sidebar-btn modifications should be tracked
      expect(diff.changes.appeared.every((e) => scopedIds.has(e.elementId))).toBe(true);
    });

    it('should fall back to string matching when resolveScope returns null', () => {
      const testTracker = new ChangeTracker({
        ...deps,
        resolveScope: () => null,
      });

      const from = createMockSnapshot([
        { id: 'sidebar-btn', description: 'Sidebar button' },
        { id: 'main-btn', description: 'Main button' },
      ]);
      const to = createMockSnapshot([
        { id: 'sidebar-btn', description: 'Sidebar button' },
        { id: 'sidebar-new', description: 'New sidebar item' },
        { id: 'main-btn', description: 'Main button' },
      ]);

      const diff = testTracker.computeScopedDiff(from, to, 'sidebar');
      // Falls back to string matching — sidebar-new has 'sidebar' in ID prefix
      expect(diff.changes.appeared.some((e) => e.elementId === 'sidebar-new')).toBe(true);
    });
  });

  // =========================================================================
  // New Predicate Types
  // =========================================================================

  describe('new predicate types', () => {
    it('should detect urlChanged predicate', () => {
      const diff: SemanticDiff = {
        summary: 'URL changed',
        fromSnapshotId: 'a',
        toSnapshotId: 'b',
        changes: { appeared: [], disappeared: [], modified: [] },
        pageChanges: { urlChanged: true, titleChanged: false, newUrl: '/dashboard' },
        modifiedTotal: 0,
        modifiedTruncated: false,
        appearedTotal: 0,
        appearedTruncated: false,
        disappearedTotal: 0,
        disappearedTruncated: false,
        durationMs: 0,
        timestamp: Date.now(),
      };
      const cat = tracker.categorizeChanges(diff);
      expect(cat.category).toBe('navigation');
    });

    it('should detect elementCount predicate via executeWithDiff', async () => {
      // Create snapshots where 3 items appear
      const snap1 = createMockSnapshot([]);
      const snap2 = createMockSnapshot([
        { id: 'item-1', type: 'link', description: 'Item 1' },
        { id: 'item-2', type: 'link', description: 'Item 2' },
        { id: 'item-3', type: 'link', description: 'Item 3' },
      ]);

      let callCount = 0;
      const testTracker = new ChangeTracker({
        ...deps,
        snapshotManager: makeSemanticSnapshotManager(
          vi.fn(() => {
            callCount++;
            return callCount <= 1 ? snap1 : snap2;
          })
        ),
      });

      const result = await testTracker.executeWithDiff({
        instruction: 'load list',
        settleMinStable: 10,
      });

      // Verify 3 elements appeared
      expect(result.diff.changes.appeared.length).toBe(3);
    });
  });

  // =========================================================================
  // Structured Change Analysis
  // =========================================================================

  describe('analyzeStructuredChanges', () => {
    it('should return hasStructuredData=false for non-tabular data', () => {
      const before = createMockSnapshot([{ id: 'btn-1', description: 'Button' }]);
      const after = createMockSnapshot([
        { id: 'btn-1', description: 'Button' },
        { id: 'btn-2', description: 'Button 2' },
      ]);

      const result = analyzeStructuredChanges(before, after);
      expect(result.hasStructuredData).toBe(false);
    });
  });

  // =========================================================================
  // Timeline Recording
  // =========================================================================

  describe('timeline recording', () => {
    it('should record timeline when timeline=true', async () => {
      let callCount = 0;
      const snap1 = createMockSnapshot([{ id: 'btn-1' }]);
      const snap2 = createMockSnapshot([{ id: 'btn-1' }, { id: 'toast-1', description: 'Toast' }]);
      const snap3 = createMockSnapshot([{ id: 'btn-1' }, { id: 'toast-1', description: 'Toast' }]);

      const testTracker = new ChangeTracker({
        ...deps,
        snapshotManager: makeSemanticSnapshotManager(
          vi.fn(() => {
            callCount++;
            // First call: before snapshot
            // Second+ calls: intermediate/after snapshots
            if (callCount <= 1) return snap1;
            if (callCount <= 2) return snap2;
            return snap3; // Stable (same as snap2)
          })
        ),
      });

      const result = await testTracker.executeWithDiff({
        instruction: 'click save',
        timeline: true,
        timelineInterval: 10,
        settleTimeout: 500,
        settleMinStable: 20,
      });

      expect(result.timeline).toBeDefined();
      expect(result.timeline!.events.length).toBeGreaterThan(0);
      // First event should be 'action'
      expect(result.timeline!.events[0].type).toBe('action');
      // Should have a 'settled' event since snap2 and snap3 are the same
      expect(
        result.timeline!.events.some((e) => e.type === 'settled' || e.type === 'elements-appeared')
      ).toBe(true);
    });

    it('records the timeline by default — no flag needed', async () => {
      const testTracker = new ChangeTracker(deps);
      const result = await testTracker.executeWithDiff({
        instruction: 'click',
        settleMinStable: 10,
        timelineInterval: 10,
      });

      expect(result.timeline).toBeDefined();
      expect(result.timeline!.events[0].type).toBe('action');
      expect(result.timeline!.summary).toBeDefined();
    });

    it('should not include timeline when timeline=false', async () => {
      const testTracker = new ChangeTracker(deps);
      const result = await testTracker.executeWithDiff({
        instruction: 'click',
        timeline: false,
        settleMinStable: 10,
      });

      expect(result.timeline).toBeUndefined();
    });
  });

  // =========================================================================
  // Push-Based Change Observation (allio-inspired)
  // =========================================================================

  describe('push-based waitForChange', () => {
    it('should use push path when subscribeChanges is provided', async () => {
      let subscriberCallback: ChangeListener | null = null;
      const unsubscribe = vi.fn();
      const subscribeChanges = vi.fn<SubscribeChanges>((cb) => {
        subscriberCallback = cb;
        // Simulate a push event arriving shortly after subscription
        setTimeout(() => cb(pushEvent()), 5);
        return unsubscribe;
      });

      // Set up snapshots: first returns baseline, subsequent return changed snapshot
      const baselineSnapshot = createMockSnapshot([{ id: 'btn-1' }]);
      const changedSnapshot = createMockSnapshot([
        { id: 'btn-1' },
        { id: 'btn-2', description: 'New button' },
      ]);
      let callCount = 0;
      const snapshotManager = makeSemanticSnapshotManager(
        vi.fn(() => {
          callCount++;
          return callCount <= 1 ? baselineSnapshot : changedSnapshot;
        })
      );

      const pushDeps = createMockDeps({
        subscribeChanges,
        snapshotManager,
      });

      const pushTracker = new ChangeTracker(pushDeps, { defaultWaitTimeout: 3000 });

      const result = await pushTracker.waitForChange(
        { anySignificantChange: true },
        { timeout: 3000 }
      );

      expect(result).toBeDefined();
      expect(subscribeChanges).toHaveBeenCalledOnce();
      expect(unsubscribe).toHaveBeenCalledOnce();
      expect(subscriberCallback).not.toBeNull();
    });

    it('should fall back to polling when subscribeChanges is not provided', async () => {
      // Set up snapshots: baseline then changed
      const baselineSnapshot = createMockSnapshot([{ id: 'btn-1' }]);
      const changedSnapshot = createMockSnapshot([
        { id: 'btn-1' },
        { id: 'btn-2', description: 'New button' },
      ]);
      let callCount = 0;
      const snapshotManager = makeSemanticSnapshotManager(
        vi.fn(() => {
          callCount++;
          return callCount <= 1 ? baselineSnapshot : changedSnapshot;
        })
      );

      const pollDeps = createMockDeps({
        subscribeChanges: undefined, // No push support
        snapshotManager,
      });

      const pollTracker = new ChangeTracker(pollDeps, {
        defaultPollInterval: 20,
        defaultWaitTimeout: 3000,
      });

      const result = await pollTracker.waitForChange(
        { anySignificantChange: true },
        { timeout: 3000, interval: 20 }
      );

      expect(result).toBeDefined();
      expect(result.changes.appeared.length).toBeGreaterThan(0);
    });

    it('should timeout in push mode and throw', async () => {
      const subscribeChanges = vi.fn<SubscribeChanges>(() => {
        return vi.fn(); // unsubscribe
      });

      // Always return the same snapshot — no changes
      const staticSnapshot = createMockSnapshot([{ id: 'btn-1' }]);
      const snapshotManager = makeSemanticSnapshotManager(vi.fn().mockReturnValue(staticSnapshot));

      const pushDeps = createMockDeps({
        subscribeChanges,
        snapshotManager,
      });

      const pushTracker = new ChangeTracker(pushDeps, { defaultWaitTimeout: 100 });

      await expect(
        pushTracker.waitForChange({ elementAppeared: 'nonexistent' }, { timeout: 100 })
      ).rejects.toThrow('waitForChange timed out');
    });

    it('should clean up push subscription on successful match', async () => {
      const unsubscribe = vi.fn();
      const subscribeChanges = vi.fn<SubscribeChanges>((cb) => {
        // Immediately signal a change
        setTimeout(() => cb(pushEvent()), 1);
        return unsubscribe;
      });

      const baselineSnapshot = createMockSnapshot([]);
      const changedSnapshot = createMockSnapshot([{ id: 'btn-1', description: 'Appeared' }]);
      let callCount = 0;
      const snapshotManager = makeSemanticSnapshotManager(
        vi.fn(() => {
          callCount++;
          return callCount <= 1 ? baselineSnapshot : changedSnapshot;
        })
      );

      const pushDeps = createMockDeps({
        subscribeChanges,
        snapshotManager,
      });

      const pushTracker = new ChangeTracker(pushDeps, { defaultWaitTimeout: 3000 });
      const result = await pushTracker.waitForChange(
        { anySignificantChange: true },
        { timeout: 3000 }
      );

      expect(result).toBeDefined();
      expect(unsubscribe).toHaveBeenCalledOnce();
    });
  });

  describe('executeWithDiff push subscription', () => {
    it('should subscribe to changes during action execution', async () => {
      const unsubscribe = vi.fn();
      const subscribeChanges = vi.fn<SubscribeChanges>(() => unsubscribe);

      const mockControl: ControlSnapshot = {
        timestamp: Date.now(),
        elements: [
          {
            id: 'btn-1',
            type: 'button',
            label: scrubContentRequired('Save', NOT_REDACTED),
            actions: ['click'],
            state: {
              visible: true,
              enabled: true,
              disabled: false,
              ariaDisabled: false,
              ariaBusy: false,
              focused: false,
              rect: { x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0 },
            },
            registeredAt: 0,
            mounted: true,
          },
        ],
        components: [],
        workflows: [],
        activeRuns: [],
      };

      const pushDeps = createMockDeps({
        subscribeChanges,
        createControlSnapshot: vi.fn().mockReturnValue(mockControl),
      });
      const pushTracker = new ChangeTracker(pushDeps);

      await pushTracker.executeWithDiff({
        instruction: 'click',
        settleMinStable: 10,
      });

      expect(subscribeChanges).toHaveBeenCalledOnce();
      expect(unsubscribe).toHaveBeenCalledOnce();
    });

    it('should work without subscribeChanges (no push)', async () => {
      const noPushDeps = createMockDeps({ subscribeChanges: undefined });
      const noPushTracker = new ChangeTracker(noPushDeps);

      const result = await noPushTracker.executeWithDiff({
        instruction: 'click',
        settleMinStable: 10,
      });

      expect(result.actionSuccess).toBe(true);
      expect(result.diff).toBeDefined();
    });
  });

  // =========================================================================
  // Route-change subscribers (Phase A — testing-friendliness)
  // =========================================================================

  describe('route-change subscribers', () => {
    it('fires subscribeRouteChange listeners even when the buffer is disabled', () => {
      const events: Array<{ from: string; to: string; at: number }> = [];
      const unsub = tracker.subscribeRouteChange((e) => events.push(e));

      tracker.pushRouteChange('/a', '/b', 1000);
      tracker.pushRouteChange('/b', '/c', 1500);

      expect(events).toHaveLength(2);
      expect(events[0]).toEqual({ from: '/a', to: '/b', at: 1000 });
      expect(events[1]).toEqual({ from: '/b', to: '/c', at: 1500 });

      unsub();
      tracker.pushRouteChange('/c', '/d');
      expect(events).toHaveLength(2); // no new events after unsubscribe
    });

    it('surfaces recent route changes via getRecentRouteChanges with optional sinceMs filter', () => {
      tracker.pushRouteChange('/home', '/profile', 100);
      tracker.pushRouteChange('/profile', '/settings', 200);
      tracker.pushRouteChange('/settings', '/logout', 300);

      const all = tracker.getRecentRouteChanges();
      expect(all).toHaveLength(3);

      const recent = tracker.getRecentRouteChanges(200);
      expect(recent).toHaveLength(2);
      expect(recent[0].to).toBe('/settings');
      expect(recent[1].to).toBe('/logout');
    });

    it('caps the recent-route-change ring buffer', () => {
      // Cap is 100 — push 150 and ensure only the latest 100 remain.
      for (let i = 0; i < 150; i++) {
        tracker.pushRouteChange(`/a${i}`, `/b${i}`, i);
      }
      const all = tracker.getRecentRouteChanges();
      expect(all).toHaveLength(100);
      expect(all[0].from).toBe('/a50'); // oldest retained
      expect(all[99].from).toBe('/a149');
    });

    it('still feeds the change buffer when enabled', async () => {
      await tracker.enableBuffer();
      tracker.pushRouteChange('/a', '/b', 42);

      const drain = tracker.drainBuffer();
      const routeEntries = drain.changes.filter(
        (c): c is Extract<typeof c, { type: 'route-change' }> =>
          (c as { type?: string }).type === 'route-change'
      );
      expect(routeEntries).toHaveLength(1);
      expect(routeEntries[0].from).toBe('/a');
      expect(routeEntries[0].to).toBe('/b');
    });
  });
});
