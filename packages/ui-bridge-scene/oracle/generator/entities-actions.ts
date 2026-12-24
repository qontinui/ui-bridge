/**
 * `entities-actions`: entities with state and declared actions, among them the
 * six names core would predict a DOM effect for, sent with `verifyEffect` and
 * the params that make each resolve.
 */
import type { ActionSpec, EffectRule, OracleCase, Vec3 } from '../case/schema';
import { baseCase, entity, orbit, pickStep } from './common';
import type { Rng } from './prng';

/** Core's inferred signatures resolve these names; `params` is what each reads. */
export const COLLIDING = ['fill', 'navigate', 'wait', 'type', 'select', 'focus'] as const;
const NEUTRAL = ['inspect', 'upgrade', 'paint'];

function params(r: Rng, name: string, id: string): Record<string, unknown> {
  if (name === 'fill') return { fields: { [id]: r.hex() } };
  if (name === 'navigate') return { [r.pick(['url', 'route', 'to'])]: `/${r.hex()}` };
  if (name === 'wait') return { state: `s-${r.hex()}` };
  return {};
}

export function entitiesActions(r: Rng, seed: string): OracleCase {
  const target: Vec3 = [0, 0, 0];
  const c = baseCase(
    'entities-actions',
    seed,
    { width: 1280, height: 800, dpr: 1, left: 0, top: 0 },
    {
      type: 'perspective',
      position: orbit(target, r.grid(9, 14), r.int(-30, 30), r.int(15, 45)),
      target,
      fov: r.int(40, 60),
      near: 0.1,
      far: 100,
    }
  );
  const n = r.int(2, 6);
  for (let i = 0; i < n; i++) {
    const e = entity(r, [(i - (n - 1) / 2) * 2, 0, 0], [1, 1, 1]);
    if (r.chance(3, 4)) {
      e.state = { values: { level: r.int(0, 9), owner: r.pick(['a', 'b', null]) } };
      if (r.chance(1, 6)) e.state.enabled = false;
    }
    const names = [r.pick(COLLIDING), r.pick([...COLLIDING, ...NEUTRAL])];
    e.actions = [...new Set(names)].map((name): ActionSpec => {
      const rule: EffectRule = r.pick<EffectRule>([
        { type: 'none' },
        { type: 'setValue', key: 'level', value: r.int(10, 99) },
        { type: 'setValue', key: `k${r.hex()}`, value: true },
        { type: 'setEnabled', value: false },
        { type: 'move', by: [0, r.grid(0.25, 1), 0] },
      ]);
      return { id: name, effect: rule.type === 'none' ? 'read' : 'write', rule };
    });
    c.entities.push(e);
  }
  const usable = c.entities.filter((e) => e.state?.enabled !== false);
  if (usable.length === 0) {
    c.entities[0].state = undefined;
    usable.push(c.entities[0]);
  }
  // Now and then an entity the camera cannot show, so visibility is not constant here.
  if (r.chance(1, 4)) {
    c.entities.push(entity(r, [0, 2, 0], [0.5, 0.5, 0.5], { visible: false }));
  }
  const spent = new Set<string>();
  for (let i = r.int(1, 3); i > 0; i--) {
    const free = usable.filter((e) => !spent.has(e.id));
    if (!free.length) break;
    const e = r.pick(free);
    const action = r.pick(e.actions!);
    // A disabling action leaves nothing further to call on that entity.
    if (action.rule.type === 'setEnabled') spent.add(e.id);
    c.steps.push({
      op: 'entityAction',
      entity: e.id,
      action: action.id,
      params: params(r, action.id, e.id),
    });
    c.steps.push({ op: 'snapshot' });
  }
  if (r.chance(1, 2)) {
    const pick = pickStep(r, c);
    if (pick) c.steps.push(pick);
  }
  c.hazards.push('actions');
  return c;
}
