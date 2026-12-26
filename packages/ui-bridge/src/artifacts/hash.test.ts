/**
 * Artifact Hash & MemoryArtifactStore & Factory Tests
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { computeHash } from './hash';
import { MemoryArtifactStore } from './memory-store';
import { IpcArtifactStore } from './ipc-store';
import { createArtifact, captureEnvironment } from './factory';
import type { ResultArtifact, ArtifactSource } from './types';
import type { SpecExecutionResult } from '../specs/types';
import type { AssertionOutcome } from '../observation/outcome';

// =============================================================================
// computeHash
// =============================================================================

describe('computeHash', () => {
  it('should produce consistent output for the same input (determinism)', async () => {
    const data = { foo: 'bar', num: 42 };
    const hash1 = await computeHash(data);
    const hash2 = await computeHash(data);
    expect(hash1).toBe(hash2);
  });

  it('should produce different output for different input', async () => {
    const hash1 = await computeHash({ a: 1 });
    const hash2 = await computeHash({ a: 2 });
    expect(hash1).not.toBe(hash2);
  });

  it('should produce the same hash regardless of key order (canonical JSON)', async () => {
    const hash1 = await computeHash({ b: 2, a: 1 });
    const hash2 = await computeHash({ a: 1, b: 2 });
    expect(hash1).toBe(hash2);
  });

  it('should sort keys in nested objects', async () => {
    const hash1 = await computeHash({ outer: { z: 1, a: 2 } });
    const hash2 = await computeHash({ outer: { a: 2, z: 1 } });
    expect(hash1).toBe(hash2);
  });

  it('should return a hex string', async () => {
    const hash = await computeHash('hello');
    expect(hash).toMatch(/^[0-9a-f]+$/);
  });
});

// =============================================================================
// MemoryArtifactStore
// =============================================================================

describe('MemoryArtifactStore', () => {
  let store: MemoryArtifactStore;

  /** A one-assertion spec run whose folded outcome is `outcome`. */
  const runResult = (outcome: AssertionOutcome): SpecExecutionResult => ({
    specVersion: '1.0.0',
    groupResults: [],
    ungroupedResults: [],
    totalAssertions: 1,
    outcome,
    outcomeCounts: {
      passed: outcome === 'passed' ? 1 : 0,
      failed: outcome === 'failed' ? 1 : 0,
      unknown: outcome === 'unknown' ? 1 : 0,
    },
    unknownCodes: outcome === 'unknown' ? ['producer_not_run'] : [],
    skippedCount: 0,
    durationMs: 100,
    timestamp: Date.now(),
  });

  const makeArtifact = (overrides: Partial<ResultArtifact> = {}): ResultArtifact => ({
    artifactId: `art-${Math.random().toString(36).slice(2, 8)}`,
    source: { triggeredBy: 'manual' as const, specId: 'spec-1' },
    result: runResult('passed'),
    environment: { timestamp: Date.now(), sdkVersion: '1.0.0' },
    createdAt: new Date().toISOString(),
    immutable: true as const,
    ...overrides,
  });

  beforeEach(() => {
    store = new MemoryArtifactStore();
  });

  describe('save / get', () => {
    it('should save and retrieve an artifact', async () => {
      const artifact = makeArtifact({ artifactId: 'a1' });
      await store.save(artifact);
      const retrieved = await store.get('a1');
      expect(retrieved).toBe(artifact);
    });

    it('should return null for missing artifact', async () => {
      expect(await store.get('nonexistent')).toBeNull();
    });

    it('should throw on duplicate artifactId (immutability)', async () => {
      const artifact = makeArtifact({ artifactId: 'dup' });
      await store.save(artifact);
      await expect(store.save(artifact)).rejects.toThrow('already exists');
    });
  });

  describe('query', () => {
    it('should filter by specId', async () => {
      await store.save(
        makeArtifact({ artifactId: 'a1', source: { triggeredBy: 'manual', specId: 'spec-1' } })
      );
      await store.save(
        makeArtifact({ artifactId: 'a2', source: { triggeredBy: 'manual', specId: 'spec-2' } })
      );
      const results = await store.query({ specId: 'spec-1' });
      expect(results).toHaveLength(1);
      expect(results[0].artifactId).toBe('a1');
    });

    it('outcome: passed returns the passed artifact and never an unknown one', async () => {
      await store.save(makeArtifact({ artifactId: 'pass', result: runResult('passed') }));
      await store.save(makeArtifact({ artifactId: 'unknown', result: runResult('unknown') }));
      const results = await store.query({ outcome: 'passed' });
      expect(results.map((a) => a.artifactId)).toEqual(['pass']);
    });

    it('outcome: failed and outcome: unknown each return only their own', async () => {
      await store.save(makeArtifact({ artifactId: 'pass', result: runResult('passed') }));
      await store.save(makeArtifact({ artifactId: 'fail', result: runResult('failed') }));
      await store.save(makeArtifact({ artifactId: 'unknown', result: runResult('unknown') }));
      expect((await store.query({ outcome: 'failed' })).map((a) => a.artifactId)).toEqual(['fail']);
      expect((await store.query({ outcome: 'unknown' })).map((a) => a.artifactId)).toEqual([
        'unknown',
      ]);
    });

    describe('IpcArtifactStore against a runner-shaped backend', () => {
      // Behaves like the runner's ui-bridge plugin: rows in its own shape
      // (payloads as JSON strings), query_artifacts filtering only spec/date,
      // newest first, and LIMIT 100 when no limit is sent.
      type Row = Record<string, unknown>;
      const runner = () => {
        const rows: Row[] = [];
        const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
          if (cmd === 'plugin:ui-bridge|save_artifact') {
            const a = args?.artifact as Row;
            for (const k of ['sourceJson', 'resultJson', 'environmentJson', 'createdAt']) {
              if (typeof a[k] !== 'string') throw new Error(`missing field \`${k}\``);
            }
            rows.push(a);
            return null;
          }
          if (cmd === 'plugin:ui-bridge|get_artifact') {
            const found = rows.find((r) => r.artifactId === args?.artifactId);
            // Tauri rejects a Result<_, String> command with the bare string.
            if (!found) return Promise.reject(`Artifact '${String(args?.artifactId)}' not found`);
            return found;
          }
          if (cmd === 'plugin:ui-bridge|verify_artifact') {
            const found = rows.some((r) => r.artifactId === args?.artifactId);
            if (!found) return Promise.reject(`Artifact '${String(args?.artifactId)}' not found`);
            return {
              valid: args?.artifactId !== 'tampered',
              computedHash: 'x',
              artifactId: args?.artifactId,
            };
          }
          if (cmd === 'plugin:ui-bridge|count_artifacts') {
            return { count: rows.length };
          }
          if (cmd === 'plugin:ui-bridge|query_artifacts') {
            const q = (args?.query ?? {}) as { specId?: string; limit?: number; offset?: number };
            const off = q.offset ?? 0;
            return rows
              .filter((r) => !q.specId || JSON.parse(r.sourceJson as string).specId === q.specId)
              .slice()
              .reverse()
              .slice(off, off + (q.limit ?? 100));
          }
          throw new Error(`unexpected ${cmd}`);
        });
        vi.stubGlobal('__TAURI__', { core: { invoke } });
        return { rows, invoke };
      };

      it('saves in the runner row shape and reads it back as a ResultArtifact', async () => {
        try {
          const { rows } = runner();
          const ipc = new IpcArtifactStore();
          const a = makeArtifact({ artifactId: 'u', result: runResult('unknown') });
          await ipc.save(a);
          expect(rows[0]).toMatchObject({ artifactId: 'u', passed: null });
          expect(await ipc.get('u')).toEqual(a);
          expect(await ipc.get('missing')).toBeNull();
          expect(await ipc.verify('missing')).toBe(false);
          expect(await ipc.verify('u')).toBe(true);
          await ipc.save(makeArtifact({ artifactId: 'tampered' }));
          expect(await ipc.verify('tampered')).toBe(false);
          expect(await ipc.count()).toBe(2);
        } finally {
          vi.unstubAllGlobals();
        }
      });

      it('a Tauri rejection that is not the runner not-found answer propagates', async () => {
        const invoke = vi.fn(async () => Promise.reject('plugin ui-bridge not found'));
        vi.stubGlobal('__TAURI__', { core: { invoke } });
        try {
          const ipc = new IpcArtifactStore();
          await expect(ipc.get('x')).rejects.toBe('plugin ui-bridge not found');
          await expect(ipc.verify('x')).rejects.toBe('plugin ui-bridge not found');
        } finally {
          vi.unstubAllGlobals();
        }
      });

      it('verify and count refuse an answer of the wrong shape; not-found matches only this id', async () => {
        const answers: Record<string, unknown> = {
          'plugin:ui-bridge|verify_artifact': { valid: 'yes' },
          'plugin:ui-bridge|count_artifacts': { count: '3' },
        };
        const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
          if (cmd === 'plugin:ui-bridge|get_artifact') {
            // An Error-shaped rejection for this id, a bare string for another.
            if (args?.artifactId === 'a') throw new Error("Artifact 'a' not found");
            return Promise.reject("Artifact 'other' not found");
          }
          return answers[cmd];
        });
        vi.stubGlobal('__TAURI__', { core: { invoke } });
        try {
          const ipc = new IpcArtifactStore();
          await expect(ipc.verify('a')).rejects.toThrow('without a boolean valid');
          await expect(ipc.count()).rejects.toThrow('without a numeric count');
          expect(await ipc.get('a')).toBeNull();
          await expect(ipc.get('b')).rejects.toBe("Artifact 'other' not found");
        } finally {
          vi.unstubAllGlobals();
        }
      });

      describe('a stored row that cannot be read', () => {
        const readable = {
          artifactId: 'x',
          sourceJson: JSON.stringify({ triggeredBy: 'manual' }),
          resultJson: JSON.stringify(runResult('passed')),
          environmentJson: JSON.stringify({ timestamp: 0, sdkVersion: '1' }),
          createdAt: new Date(0).toISOString(),
          passed: true,
        };

        it('get throws for a result with no outcome, and no query lists it', async () => {
          try {
            const { rows } = runner();
            rows.push({ ...readable, resultJson: '{"passed":true}' });
            const ipc = new IpcArtifactStore();
            await expect(ipc.get('x')).rejects.toThrow(
              "Artifact 'x' is stored but its row cannot be read"
            );
            expect(await ipc.query({})).toEqual([]);
          } finally {
            vi.unstubAllGlobals();
          }
        });

        it.each([
          ['a result whose outcome is not a verdict', { resultJson: '{"outcome":"skipped"}' }],
          ['a result whose outcome is not a string', { resultJson: '{"outcome":["passed"]}' }],
          ['an array result', { resultJson: '[]' }],
          ['an array source', { sourceJson: '[]' }],
          ['an array environment', { environmentJson: '[]' }],
          ['a null result', { resultJson: 'null' }],
          ['a result that is not JSON', { resultJson: '{' }],
          ['a source that is not JSON', { sourceJson: '{' }],
          ['an environment that is not JSON', { environmentJson: '{' }],
          ['a payload that is not a string', { resultJson: runResult('passed') }],
          ['a missing createdAt', { createdAt: undefined }],
        ])('%s: get throws, and no query lists it', async (_name, broken) => {
          try {
            const { rows } = runner();
            rows.push({ ...readable, ...broken });
            const ipc = new IpcArtifactStore();
            await expect(ipc.get('x')).rejects.toThrow(
              "Artifact 'x' is stored but its row cannot be read"
            );
            expect(await ipc.query({})).toEqual([]);
          } finally {
            vi.unstubAllGlobals();
          }
        });

        it.each(['passed', 'failed', 'unknown'] as const)(
          'control: the same row stating %s is read by get and by query',
          async (outcome) => {
            try {
              const { rows } = runner();
              rows.push({ ...readable, resultJson: JSON.stringify(runResult(outcome)) });
              const ipc = new IpcArtifactStore();
              expect((await ipc.get('x'))?.result.outcome).toBe(outcome);
              expect(await ipc.query({ outcome })).toHaveLength(1);
            } finally {
              vi.unstubAllGlobals();
            }
          }
        );

        it('a null row is no such artifact, not an unreadable one', async () => {
          vi.stubGlobal('__TAURI__', { core: { invoke: vi.fn(async () => null) } });
          try {
            expect(await new IpcArtifactStore().get('x')).toBeNull();
          } finally {
            vi.unstubAllGlobals();
          }
        });
      });

      it('a row handed back again on the next page (a save landed mid-loop) is counted once', async () => {
        const toRow = (id: string) => ({
          artifactId: id,
          sourceJson: JSON.stringify({ triggeredBy: 'manual' }),
          resultJson: JSON.stringify(runResult('failed')),
          environmentJson: JSON.stringify({ timestamp: 0, sdkVersion: '1' }),
          createdAt: new Date().toISOString(),
          passed: false,
        });
        const page1 = Array.from({ length: 500 }, (_, i) => toRow(`r${i}`));
        const page2 = [toRow('r499'), toRow('r500')];
        const invoke = vi.fn(async (_cmd: string, args?: Record<string, unknown>) =>
          (args?.query as { offset?: number }).offset ? page2 : page1
        );
        vi.stubGlobal('__TAURI__', { core: { invoke } });
        try {
          const found = await new IpcArtifactStore().query({ outcome: 'failed' });
          expect(found).toHaveLength(501);
          expect(new Set(found.map((a) => a.artifactId)).size).toBe(501);
        } finally {
          vi.unstubAllGlobals();
        }
      });

      it('an outcome query finds a match older than the runner default page, and pages the matches', async () => {
        try {
          runner();
          const ipc = new IpcArtifactStore();
          // Oldest first: two failed, then 600 passed — more than one runner page.
          await ipc.save(makeArtifact({ artifactId: 'f-old', result: runResult('failed') }));
          await ipc.save(makeArtifact({ artifactId: 'f-older', result: runResult('failed') }));
          for (let i = 0; i < 600; i++) {
            await ipc.save(makeArtifact({ artifactId: `p${i}`, result: runResult('passed') }));
          }
          const ids = async (q: Parameters<IpcArtifactStore['query']>[0]) =>
            (await ipc.query(q)).map((x) => x.artifactId);
          expect(await ids({ outcome: 'failed' })).toEqual(['f-older', 'f-old']);
          expect(await ids({ outcome: 'failed', limit: 1, offset: 1 })).toEqual(['f-old']);
          expect(await ids({ outcome: 'unknown' })).toEqual([]);
          expect(await ids({ outcome: 'passed', limit: 2 })).toEqual(['p599', 'p598']);
        } finally {
          vi.unstubAllGlobals();
        }
      });
    });

    it('should filter by dateRange', async () => {
      const now = new Date();
      const past = new Date(now.getTime() - 100000);
      const future = new Date(now.getTime() + 100000);

      await store.save(makeArtifact({ artifactId: 'a1', createdAt: now.toISOString() }));
      await store.save(makeArtifact({ artifactId: 'a2', createdAt: past.toISOString() }));

      const results = await store.query({
        dateRange: {
          from: new Date(now.getTime() - 1000).toISOString(),
          to: future.toISOString(),
        },
      });
      expect(results).toHaveLength(1);
      expect(results[0].artifactId).toBe('a1');
    });

    it('should support limit and offset', async () => {
      for (let i = 0; i < 5; i++) {
        await store.save(
          makeArtifact({
            artifactId: `a${i}`,
            createdAt: new Date(Date.now() + i * 1000).toISOString(),
          })
        );
      }
      const results = await store.query({ limit: 2, offset: 1 });
      expect(results).toHaveLength(2);
    });
  });

  describe('verify', () => {
    it('should return true for a properly hashed artifact', async () => {
      const source: ArtifactSource = { triggeredBy: 'manual', specId: 's1' };
      const result = {
        specVersion: '1.0.0' as const,
        groupResults: [],
        ungroupedResults: [],
        totalAssertions: 0,
        // A run that decided nothing is unknown(no_results), never passed.
        outcome: 'unknown' as const,
        outcomeCounts: { passed: 0, failed: 0, unknown: 0 },
        unknownCodes: ['no_results' as const],
        skippedCount: 0,
        durationMs: 0,
        timestamp: Date.now(),
      };
      // Create artifact via factory so the hash is correct
      const artifact = await createArtifact(result, source);
      await store.save(artifact);
      expect(await store.verify(artifact.artifactId)).toBe(true);
    });

    it('should return false for a tampered artifact', async () => {
      const artifact = makeArtifact({ artifactId: 'tampered-id' });
      await store.save(artifact);
      expect(await store.verify('tampered-id')).toBe(false);
    });

    it('should return false for a nonexistent artifact', async () => {
      expect(await store.verify('nonexistent')).toBe(false);
    });
  });

  describe('count', () => {
    it('should return the number of stored artifacts', async () => {
      expect(await store.count()).toBe(0);
      await store.save(makeArtifact({ artifactId: 'a1' }));
      await store.save(makeArtifact({ artifactId: 'a2' }));
      expect(await store.count()).toBe(2);
    });
  });

  describe('clear', () => {
    it('should remove all artifacts', async () => {
      await store.save(makeArtifact({ artifactId: 'a1' }));
      store.clear();
      expect(await store.count()).toBe(0);
      expect(await store.get('a1')).toBeNull();
    });
  });

  describe('events', () => {
    it('should emit artifact:saved on save', async () => {
      const listener = vi.fn();
      store.on(listener);
      await store.save(makeArtifact({ artifactId: 'a1' }));
      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'artifact:saved', artifactId: 'a1' })
      );
    });

    it('should remove listener via returned unsubscribe', async () => {
      const listener = vi.fn();
      const unsub = store.on(listener);
      unsub();
      await store.save(makeArtifact({ artifactId: 'a1' }));
      expect(listener).not.toHaveBeenCalled();
    });

    it('should remove listener via off()', async () => {
      const listener = vi.fn();
      store.on(listener);
      store.off(listener);
      await store.save(makeArtifact({ artifactId: 'a1' }));
      expect(listener).not.toHaveBeenCalled();
    });
  });
});

// =============================================================================
// Factory
// =============================================================================

describe('createArtifact', () => {
  it('should produce a valid artifact with artifactId', async () => {
    const result = {
      specVersion: '1.0.0' as const,
      groupResults: [],
      ungroupedResults: [],
      totalAssertions: 0,
      // A run that decided nothing is unknown(no_results), never passed.
      outcome: 'unknown' as const,
      outcomeCounts: { passed: 0, failed: 0, unknown: 0 },
      unknownCodes: ['no_results' as const],
      skippedCount: 0,
      durationMs: 50,
      timestamp: Date.now(),
    };
    const source: ArtifactSource = { triggeredBy: 'manual' };
    const artifact = await createArtifact(result, source);

    expect(artifact.artifactId).toBeDefined();
    expect(typeof artifact.artifactId).toBe('string');
    expect(artifact.artifactId.length).toBeGreaterThan(0);
    expect(artifact.immutable).toBe(true);
    expect(artifact.createdAt).toBeDefined();
  });

  it('should include source and environment', async () => {
    const source: ArtifactSource = { triggeredBy: 'ci', specId: 'my-spec' };
    const result = {
      specVersion: '1.0.0' as const,
      groupResults: [],
      ungroupedResults: [],
      totalAssertions: 0,
      // A run that decided nothing is unknown(no_results), never passed.
      outcome: 'unknown' as const,
      outcomeCounts: { passed: 0, failed: 0, unknown: 0 },
      unknownCodes: ['no_results' as const],
      skippedCount: 0,
      durationMs: 0,
      timestamp: Date.now(),
    };
    const artifact = await createArtifact(result, source);
    expect(artifact.source.triggeredBy).toBe('ci');
    expect(artifact.source.specId).toBe('my-spec');
    expect(artifact.environment.sdkVersion).toBe('1.0.0');
    expect(artifact.environment.timestamp).toBeDefined();
  });
});

describe('captureEnvironment', () => {
  it('should return timestamp in non-browser context', () => {
    const env = captureEnvironment();
    expect(env.timestamp).toBeDefined();
    expect(typeof env.timestamp).toBe('number');
  });
});
