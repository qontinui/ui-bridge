/**
 * A malformed semantic contribution is left out whole (plan
 * 2026-12-13-game-bridge-followups-residue Phase 8, D4). A contributor answers
 * a value the type forbids: `facts` that is not a plain object, a fact that is
 * not a scalar, or a fact JSON cannot carry (a bigint, which makes the
 * serialization throw, or a non-finite number, which comes back as `null`).
 * `GET /ai/snapshot` leaves that contributor out, keeps its well-formed
 * sibling, and answers what survives the JSON round trip a wire door makes.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UIBridgeRegistry } from '../core/registry';
import { createActionExecutor } from '../control/action-executor';
import { createHandlers } from '../server/handlers';
import type { SemanticContribution } from './types';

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
});
