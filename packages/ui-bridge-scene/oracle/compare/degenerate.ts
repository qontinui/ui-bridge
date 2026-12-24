/**
 * The ten degenerate bridges of D10 and an effect-only eleventh: each breaks one thing on top of an honest
 * bridge. A family whose steps exercise the broken thing must fail it.
 */
import type { OracleCase } from '../case/schema';
import type { Bridge, BridgeSession, Observation, ObservedEntity } from './observation';

export const DEGENERATE_NAMES = [
  'empty',
  'all-visible',
  'all-hidden',
  'full-canvas',
  'at-origin',
  'one-frame-stale',
  'ids-shuffled',
  'bounds-shifted-1px',
  'occludedPct-50',
  'actions-do-nothing',
  'effect-dropped',
] as const;
export type DegenerateName = (typeof DEGENERATE_NAMES)[number];

const rows = (o: Observation, f: (e: ObservedEntity) => ObservedEntity): Observation => ({
  ...o,
  entities: o.entities.map(f),
});

function mapSnapshot(s: BridgeSession, f: (o: Observation) => Observation): BridgeSession {
  return { ...s, snapshot: async () => f(await s.snapshot()) };
}

/** Holds every change back until the next read has been answered: one frame behind. */
function stale(s: BridgeSession): BridgeSession {
  let pending: (() => Promise<unknown>)[] = [];
  let lastCamera: Observation['camera'] | undefined;
  const flush = async () => {
    const run = pending;
    pending = [];
    for (const change of run) await change();
  };
  const read = async <T>(f: () => Promise<T>): Promise<T> => {
    const out = await f();
    await flush();
    return out;
  };
  return {
    snapshot: () =>
      read(async () => {
        const o = await s.snapshot();
        lastCamera = o.camera;
        return o;
      }),
    pick: (x, y) => read(() => s.pick(x, y)),
    async cameraSet(step) {
      lastCamera ??= (await s.snapshot()).camera;
      pending.push(() => s.cameraSet(step));
      return { camera: lastCamera };
    },
    async cameraFrame(entity) {
      lastCamera ??= (await s.snapshot()).camera;
      pending.push(() => s.cameraFrame(entity));
      const now = await s.snapshot();
      const row = now.entities.find((e) => e.id === entity);
      return { camera: lastCamera, bounds: row?.bounds ?? null };
    },
    async entityAction(step) {
      pending.push(() => s.entityAction(step));
      return { success: true, handlerCalls: 1, fabricatedPrediction: false };
    },
    close: () => s.close(),
  };
}

function wrap(name: DegenerateName, s: BridgeSession, c: OracleCase): BridgeSession {
  const { left, top, width, height } = c.canvas;
  switch (name) {
    case 'empty':
      return {
        ...mapSnapshot(s, (o) => ({ ...o, entities: [] })),
        pick: async () => ({ entityId: null }),
        cameraSet: async () => ({ refused: 'empty' }),
        cameraFrame: async () => ({ refused: 'empty' }),
        entityAction: async () => ({
          success: false,
          refused: 'empty',
          handlerCalls: 0,
          fabricatedPrediction: false,
        }),
      };
    case 'all-visible':
      return mapSnapshot(s, (o) =>
        rows(o, (e) => ({
          ...e,
          visibility: 'visible',
          occludedPct: undefined,
          occludedBy: undefined,
        }))
      );
    case 'all-hidden':
      return mapSnapshot(s, (o) =>
        rows(o, (e) => ({
          ...e,
          visibility: 'hidden',
          bounds: null,
          occludedPct: undefined,
          occludedBy: undefined,
        }))
      );
    case 'full-canvas':
      return mapSnapshot(s, (o) =>
        rows(o, (e) => ({ ...e, bounds: { x: left, y: top, width, height } }))
      );
    case 'at-origin':
      return mapSnapshot(s, (o) =>
        rows(o, (e) => ({
          ...e,
          position: [0, 0, 0],
          bounds: { x: left, y: top, width: 0, height: 0 },
        }))
      );
    case 'one-frame-stale':
      return stale(s);
    case 'ids-shuffled': {
      const next = new Map<string, string>(
        c.entities.map((e, i) => [e.id, c.entities[(i + 1) % c.entities.length].id])
      );
      return {
        ...mapSnapshot(s, (o) =>
          rows(o, (e) => ({
            ...e,
            id: next.get(e.id)!,
            elementId: `scene:${c.sceneId}:${next.get(e.id)!}`,
          }))
        ),
        pick: async (x, y) => {
          const a = await s.pick(x, y);
          return 'entityId' in a && typeof a.entityId === 'string'
            ? { entityId: next.get(a.entityId) ?? a.entityId }
            : a;
        },
      };
    }
    case 'bounds-shifted-1px':
      return mapSnapshot(s, (o) =>
        rows(o, (e) => ({ ...e, bounds: e.bounds && { ...e.bounds, x: e.bounds.x + 1 } }))
      );
    case 'occludedPct-50':
      return mapSnapshot(s, (o) => rows(o, (e) => ({ ...e, occludedPct: 50 })));
    case 'actions-do-nothing':
      return {
        ...s,
        entityAction: async () => ({ success: true, handlerCalls: 0, fabricatedPrediction: false }),
      };
    // Reports a clean dispatch; only the declared effect is missing.
    case 'effect-dropped':
      return {
        ...s,
        entityAction: async () => ({ success: true, handlerCalls: 1, fabricatedPrediction: false }),
      };
  }
}

export function degenerate(name: DegenerateName, inner: Bridge): Bridge {
  return { name, open: async (c) => wrap(name, await inner.open(c), c) };
}
