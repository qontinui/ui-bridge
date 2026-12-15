/**
 * A malformed semantic contribution is left out whole (plan
 * 2026-12-13-game-bridge-followups-residue Phase 8, D4). A contributor answers
 * a value the type forbids: `facts` that is not a plain object, a fact that is
 * not a scalar, or a fact JSON cannot carry (a bigint, which makes the
 * serialization throw, or a non-finite number, which comes back as `null`).
 * `GET /ai/snapshot` leaves that contributor out, keeps its well-formed
 * sibling, and answers what survives the JSON round trip a wire door makes.
 *
 * What a snapshot carries is the copy the check read: an answer whose getters
 * answer differently on a later read, or a facts object its contributor edits
 * after the snapshot was taken, changes neither that snapshot nor the
 * `GET /ai/diff` that compares it, and a `-0` fact is carried as `0`. The
 * verbose warning names the defect that same read found; an answer that
 * throws while it is read (a revoked Proxy of anything but a function as the
 * answer or as `facts`, a getter that throws) is left out and warned about as
 * a throw. A contributor registered as `__proto__` is served under that name.
 * `GET /ai/diff` reads each snapshot by its own keys, so a contributor named
 * like an `Object.prototype` member that appears or disappears is `null` on
 * the side where it was absent, and `computeDiff` reads a snapshot whose
 * `contributions` is `null`, as JSON another serializer wrote may carry, as
 * holding none. With nothing to serve, the registry answers `undefined`, not
 * an empty record.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UIBridgeRegistry } from '../core/registry';
import { createActionExecutor } from '../control/action-executor';
import { createHandlers } from '../server/handlers';
import { computeDiff } from './semantic-diff';
import type { SemanticContribution, SemanticSnapshot } from './types';

/** The well-formed sibling registered beside every malformed contributor. */
const SIBLING: SemanticContribution = {
  summary: 'The city scene: 3 plots visible.',
  digest: 'city-d1',
  facts: { visible: 3, frozen: false, camera: 'top', zoom: 1.5, depth: -2, selected: null },
};

/** A contribution whose `facts` the type forbids, built in one place. */
function malformed(facts: unknown): SemanticContribution {
  // type-boundary: a contribution the type forbids is this test's subject
  return { summary: 'A malformed scene.', digest: 'bad-d1', facts } as SemanticContribution;
}

const MALFORMED: ReadonlyArray<{ shape: string; facts: unknown }> = [
  { shape: 'facts that are an array', facts: [] },
  { shape: 'a fact that is an array', facts: { a: [1] } },
  { shape: 'a fact that is an object', facts: { a: { b: 1 } } },
  { shape: 'a fact that is NaN', facts: { a: NaN } },
  { shape: 'a fact that is undefined', facts: { a: undefined } },
  { shape: 'a fact that is a bigint', facts: { a: 1n } },
];

/** `GET /ai/snapshot` over a registry holding `contributors`, in order. */
async function snapshotOf(
  contributors: Record<string, () => SemanticContribution>,
  verbose = false
) {
  const registry = new UIBridgeRegistry({ verbose });
  const handlers = createHandlers(registry, createActionExecutor(registry));
  for (const [name, fn] of Object.entries(contributors)) {
    registry.registerSemanticContributor(name, fn);
  }
  return handlers.getSemanticSnapshot();
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /ai/snapshot leaves out a contribution the type forbids, whole', () => {
  for (const { shape, facts } of MALFORMED) {
    it(`leaves out a contributor answering ${shape}, keeps the well-formed sibling, and survives a JSON round trip`, async () => {
      const response = await snapshotOf({
        'scene:bad': () => malformed(facts),
        'scene:city': () => SIBLING,
      });

      expect(response.success).toBe(true);
      expect(response.data?.contributions).toEqual({ 'scene:city': SIBLING });
      expect(JSON.parse(JSON.stringify(response))).toEqual(response);
    });
  }

  it('leaves out all six malformed contributors registered together and still answers the sibling', async () => {
    const contributors: Record<string, () => SemanticContribution> = {};
    MALFORMED.forEach(({ facts }, i) => {
      contributors[`scene:bad-${i}`] = () => malformed(facts);
    });
    contributors['scene:city'] = () => SIBLING;

    const response = await snapshotOf(contributors);

    expect(response.success).toBe(true);
    expect(Object.keys(response.data?.contributions ?? {})).toEqual(['scene:city']);
    expect(JSON.parse(JSON.stringify(response))).toEqual(response);
  });

  it('control: a contributor answering only scalar facts is served as it answered, through a JSON round trip', async () => {
    const response = await snapshotOf({ 'scene:city': () => SIBLING });

    expect(response.success).toBe(true);
    expect(response.data?.contributions).toEqual({ 'scene:city': SIBLING });
    expect(JSON.parse(JSON.stringify(response))).toEqual(response);
  });

  it('serves only the fields a contribution declares: a key the type does not declare (a bigint) is not served, and the snapshot survives a JSON round trip', async () => {
    const answer = { ...SIBLING, extra: 1n };

    const response = await snapshotOf({ 'scene:city': () => answer });

    expect(response.success).toBe(true);
    expect(response.data?.contributions).toEqual({ 'scene:city': SIBLING });
    expect(JSON.parse(JSON.stringify(response))).toEqual(response);
  });

  it('with verbose on, the warning names the contributor left out and what is wrong with its answer', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const response = await snapshotOf(
      { 'scene:bad': () => malformed({ ok: 1, nested: { b: 1 } }), 'scene:city': () => SIBLING },
      true
    );

    expect(Object.keys(response.data?.contributions ?? {})).toEqual(['scene:city']);
    const lines = warn.mock.calls.map((args) => args.map(String).join(' '));
    expect(lines.filter((line) => line.includes('"scene:bad"'))).toEqual([
      expect.stringContaining('fact "nested"'),
    ]);
    expect(lines.some((line) => line.includes('"scene:city"'))).toBe(false);
  });

  it('answers undefined, not an empty record, when no contributor is registered, none answers, or every answer is malformed', () => {
    const registry = new UIBridgeRegistry();
    expect(registry.getSemanticContributions()).toBeUndefined();

    registry.registerSemanticContributor('scene:quiet', () => null);
    expect(registry.getSemanticContributions()).toBeUndefined();

    registry.registerSemanticContributor('scene:bad', () => malformed({ a: 1n }));
    expect(registry.getSemanticContributions()).toBeUndefined();
  });

  it('with verbose on, the warning names the defect the one read found, though the answer reads otherwise on a later read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let reads = 0;
    const answer: SemanticContribution = {
      summary: 'A flaky scene.',
      digest: 'flaky-d1',
      get facts() {
        reads += 1;
        if (reads > 1) throw new Error('read again');
        return { visible: NaN };
      },
    };

    const response = await snapshotOf(
      { 'scene:flaky': () => answer, 'scene:city': () => SIBLING },
      true
    );

    expect(Object.keys(response.data?.contributions ?? {})).toEqual(['scene:city']);
    const lines = warn.mock.calls.map((args) => args.map(String).join(' '));
    expect(lines.filter((line) => line.includes('"scene:flaky"'))).toEqual([
      expect.stringContaining('fact "visible" is NaN'),
    ]);
    expect(reads).toBe(1);
  });

  it('with verbose on, an answer that throws while it is read is left out and warned about as a throw, and the sibling is still served', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { proxy: revoked, revoke } = Proxy.revocable({ ...SIBLING }, {});
    revoke();
    const { proxy: revokedFacts, revoke: revokeFacts } = Proxy.revocable({}, {});
    revokeFacts();
    const withRevokedFacts: SemanticContribution = {
      summary: 'A scene whose facts are revoked.',
      digest: 'revoked-d1',
      facts: revokedFacts,
    };
    const unreadable: SemanticContribution = {
      summary: 'An unreadable scene.',
      digest: 'unreadable-d1',
      get facts(): SemanticContribution['facts'] {
        throw new Error('facts unreadable');
      },
    };

    const response = await snapshotOf(
      {
        'scene:revoked': () => revoked,
        'scene:revoked-facts': () => withRevokedFacts,
        'scene:unreadable': () => unreadable,
        'scene:city': () => SIBLING,
      },
      true
    );

    expect(response.success).toBe(true);
    expect(response.data?.contributions).toEqual({ 'scene:city': SIBLING });
    const lines = warn.mock.calls.map((args) => args.map(String).join(' '));
    for (const name of ['scene:revoked', 'scene:revoked-facts', 'scene:unreadable']) {
      expect(
        lines.filter((line) => line.includes(`"${name}"`)),
        name
      ).toEqual([expect.stringContaining('threw:')]);
    }
    expect(lines.some((line) => line.includes('facts unreadable'))).toBe(true);
  });
});

describe('a snapshot carries the copy the check read', () => {
  it('serves what one read of the answer gave, though its getters answer otherwise on a later read', async () => {
    const reads = { summary: 0, visible: 0 };
    const answer: SemanticContribution = {
      get summary() {
        reads.summary += 1;
        return reads.summary === 1
          ? 'The city scene, as first read.'
          : 'The city scene, read again.';
      },
      digest: 'city-d1',
      facts: {
        get visible() {
          reads.visible += 1;
          return reads.visible === 1 ? 3 : NaN;
        },
      },
    };

    const response = await snapshotOf({ 'scene:city': () => answer });

    expect(response.data?.contributions).toEqual({
      'scene:city': {
        summary: 'The city scene, as first read.',
        digest: 'city-d1',
        facts: { visible: 3 },
      },
    });
    expect(reads).toEqual({ summary: 1, visible: 1 });
    expect(JSON.parse(JSON.stringify(response))).toEqual(response);
  });

  it('GET /ai/diff compares the facts each snapshot was taken with, though the contributor edits the facts object it answered', async () => {
    const registry = new UIBridgeRegistry();
    const handlers = createHandlers(registry, createActionExecutor(registry));
    const facts: SemanticContribution['facts'] = { visible: 3 };
    let digest = 'city-d1';
    registry.registerSemanticContributor('scene:city', () => ({
      summary: 'The city scene.',
      digest,
      facts,
    }));

    await handlers.getSemanticDiff();
    facts.visible = 4;
    digest = 'city-d2';
    const response = await handlers.getSemanticDiff();

    expect(response.data?.contributionChanges).toEqual([
      {
        name: 'scene:city',
        before: { summary: 'The city scene.', digest: 'city-d1', facts: { visible: 3 } },
        after: { summary: 'The city scene.', digest: 'city-d2', facts: { visible: 4 } },
        changedFacts: ['visible'],
      },
    ]);
    expect(JSON.parse(JSON.stringify(response))).toEqual(response);
  });

  it('a bigint the contributor puts into its facts object after a snapshot was taken reaches neither that snapshot nor the GET /ai/diff that compares it', async () => {
    const registry = new UIBridgeRegistry();
    const handlers = createHandlers(registry, createActionExecutor(registry));
    const facts: Record<string, unknown> = { visible: 3 };
    registry.registerSemanticContributor('scene:bad', () => malformed(facts));

    await handlers.getSemanticDiff();
    facts.visible = 4;
    facts.big = 1n;
    const response = await handlers.getSemanticDiff();

    expect(response.success).toBe(true);
    expect(response.data?.contributionChanges).toEqual([
      {
        name: 'scene:bad',
        before: { summary: 'A malformed scene.', digest: 'bad-d1', facts: { visible: 3 } },
        after: null,
        changedFacts: ['visible'],
      },
    ]);
    expect(JSON.parse(JSON.stringify(response))).toEqual(response);
  });

  it('carries a -0 fact as 0, the number JSON carries, so GET /ai/diff does not name a fact that moved between 0 and -0', async () => {
    const registry = new UIBridgeRegistry();
    const handlers = createHandlers(registry, createActionExecutor(registry));
    let yaw = 0;
    let turns = 1;
    let digest = 'city-d1';
    registry.registerSemanticContributor('scene:city', () => ({
      summary: 'The city scene.',
      digest,
      facts: { yaw, turns },
    }));

    await handlers.getSemanticDiff();
    yaw = -0;
    turns = 2;
    digest = 'city-d2';
    const response = await handlers.getSemanticDiff();

    const changes = response.data?.contributionChanges ?? [];
    expect(changes.map((change) => change.changedFacts)).toEqual([['turns']]);
    expect(Object.is(changes[0]?.after?.facts.yaw, 0)).toBe(true);
    expect(JSON.parse(JSON.stringify(response))).toEqual(response);
  });
});

describe("a contributor's name", () => {
  const GROUND: SemanticContribution = {
    summary: 'The ground.',
    digest: 'ground-d1',
    facts: { tiles: 4 },
  };

  it('serves a contributor registered as __proto__ under that name, beside its sibling, through a JSON round trip', async () => {
    const registry = new UIBridgeRegistry();
    const handlers = createHandlers(registry, createActionExecutor(registry));
    registry.registerSemanticContributor('__proto__', () => GROUND);
    registry.registerSemanticContributor('scene:city', () => SIBLING);

    const response = await handlers.getSemanticSnapshot();

    const contributions = response.data?.contributions ?? {};
    expect(Object.keys(contributions)).toEqual(['__proto__', 'scene:city']);
    expect(Object.getOwnPropertyDescriptor(contributions, '__proto__')?.value).toEqual(GROUND);
    expect(Object.getPrototypeOf(contributions)).toBe(Object.prototype);
    expect(JSON.parse(JSON.stringify(response))).toEqual(response);
  });

  it('GET /ai/diff names a contributor registered as __proto__ when its digest changes', async () => {
    const registry = new UIBridgeRegistry();
    const handlers = createHandlers(registry, createActionExecutor(registry));
    let digest = 'ground-d1';
    registry.registerSemanticContributor('__proto__', () => ({ ...GROUND, digest }));

    await handlers.getSemanticDiff();
    digest = 'ground-d2';
    const response = await handlers.getSemanticDiff();

    expect(response.data?.contributionChanges?.map((change) => change.name)).toEqual(['__proto__']);
  });

  it('GET /ai/diff names a contributor registered as __proto__, constructor or toString when it appears beside a sibling and when it is disposed, null on the side where it was absent', async () => {
    for (const name of ['__proto__', 'constructor', 'toString']) {
      const registry = new UIBridgeRegistry();
      const handlers = createHandlers(registry, createActionExecutor(registry));
      registry.registerSemanticContributor('scene:city', () => SIBLING);

      await handlers.getSemanticDiff();
      const dispose = registry.registerSemanticContributor(name, () => GROUND);
      const appeared = await handlers.getSemanticDiff();
      dispose();
      const disappeared = await handlers.getSemanticDiff();

      expect(appeared.success, name).toBe(true);
      expect(appeared.data?.contributionChanges, name).toEqual([
        { name, before: null, after: GROUND, changedFacts: ['tiles'] },
      ]);
      expect(disappeared.success, name).toBe(true);
      expect(disappeared.data?.contributionChanges, name).toEqual([
        { name, before: GROUND, after: null, changedFacts: ['tiles'] },
      ]);
      expect(JSON.parse(JSON.stringify(disappeared)), name).toEqual(disappeared);
    }
  });
});

describe('computeDiff over snapshots read back from JSON', () => {
  it('reads a snapshot whose contributions is null, as another serializer may write an absent record, as holding none', async () => {
    const registry = new UIBridgeRegistry();
    const handlers = createHandlers(registry, createActionExecutor(registry));
    registry.registerSemanticContributor('scene:city', () => SIBLING);
    const response = await handlers.getSemanticSnapshot();
    const held: SemanticSnapshot = JSON.parse(JSON.stringify(response.data));
    const none: SemanticSnapshot = JSON.parse(
      JSON.stringify({ ...response.data, contributions: null })
    );
    const changedFacts = Object.keys(SIBLING.facts).sort();

    expect(computeDiff(none, held).contributionChanges).toEqual([
      { name: 'scene:city', before: null, after: SIBLING, changedFacts },
    ]);
    expect(computeDiff(held, none).contributionChanges).toEqual([
      { name: 'scene:city', before: SIBLING, after: null, changedFacts },
    ]);
  });
});
