/** `explain`: expected against observed, with the derivation, and an SVG of the canvas. */
import type { OracleCase } from '../case/schema';
import { runCase } from '../compare/compare';
import { MARGINS } from '../compare/model';
import type { Bridge, Observation } from '../compare/observation';
import { ray } from '../truth/camera';
import { gridPoints } from '../truth/contract-grid';
import { exactOccludedPct } from '../truth/exact';
import { hit } from '../truth/geometry';
import { entityTruth, placement, world, type World } from '../truth/replica';

interface Sample {
  x: number;
  y: number;
  own: number | null;
  blocker: { name: string; depth: number } | null;
}

function samples(w: World, id: string): Sample[] {
  const self = w.bodies.find((b) => b.entity === id)!;
  const where = placement(w, self);
  if (where.kind !== 'in' || !where.clipped) return [];
  return gridPoints(where.clipped).map(([x, y]) => {
    const r = ray(w.cam, x, y);
    const own = hit(self, r.origin, r.dir);
    let blocker: Sample['blocker'] = null;
    for (const b of w.bodies) {
      if (own === null || b === self || !b.visible || b.gpuDriven || !b.occludes) continue;
      const t = hit(b, r.origin, r.dir);
      if (t !== null && t < (blocker?.depth ?? own)) blocker = { name: b.name, depth: t };
    }
    return { x, y, own, blocker };
  });
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

function svg(w: World, observed: Observation, ids: string[]): string {
  const { left, top, width, height } = w.c.canvas;
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${left} ${top} ${width} ${height}" width="${width}" height="${height}">`,
    `<rect x="${left}" y="${top}" width="${width}" height="${height}" fill="#fff" stroke="#000"/>`,
  ];
  for (const id of ids) {
    const t = entityTruth(w, w.bodies.find((b) => b.entity === id)!);
    const bridge = observed.entities.find((e) => e.id === id)?.bounds;
    if (t.bounds.known && t.bounds.value) {
      const r = t.bounds.value;
      parts.push(
        `<rect x="${r.x}" y="${r.y}" width="${r.width}" height="${r.height}" fill="none" stroke="#080"><title>truth ${esc(id)}</title></rect>`
      );
    }
    if (bridge) {
      parts.push(
        `<rect x="${bridge.x}" y="${bridge.y}" width="${bridge.width}" height="${bridge.height}" fill="none" stroke="#c00" stroke-dasharray="4"><title>bridge ${esc(id)}</title></rect>`
      );
    }
    for (const s of samples(w, id)) {
      const fill = s.own === null ? '#bbb' : s.blocker ? '#c00' : '#080';
      parts.push(`<circle cx="${s.x}" cy="${s.y}" r="2" fill="${fill}"/>`);
    }
  }
  parts.push('</svg>');
  return parts.join('\n');
}

export async function explain(
  c: OracleCase,
  bridge: Bridge,
  entity?: string
): Promise<{ text: string; svg: string }> {
  const result = await runCase(c, bridge);
  const session = await bridge.open(c);
  const observed = await session.snapshot();
  await session.close();
  // The derivation is of the world as the case declares it: its first state.
  const w = world(c, MARGINS);
  const ids = entity ? [entity] : c.entities.map((e) => e.id);
  const lines = [`${c.family}/${c.id}: ${result.outcome}`];
  for (const v of result.verdicts) {
    if (v.outcome === 'PASS' && (entity === undefined || v.entity !== entity)) continue;
    lines.push(
      `step ${v.step} ${v.check} (${v.criterion}) ${v.entity ?? ''} ${v.outcome} ${v.reason ?? v.class ?? ''} expected=${JSON.stringify(v.expected)} actual=${JSON.stringify(v.actual)}`
    );
  }
  for (const id of ids) {
    const body = w.bodies.find((b) => b.entity === id);
    if (!body) throw new Error(`no entity ${id} in the case`);
    const where = placement(w, body);
    const t = entityTruth(w, body);
    const got = observed.entities.find((e) => e.id === id);
    lines.push(`\nentity ${id}: placement ${where.kind}`);
    if (where.kind === 'in') {
      lines.push(
        `  projected ${JSON.stringify(where.rect)}`,
        `  clipped to canvas ${JSON.stringify(where.clipped)}`,
        `  missed the view volume ${where.missed}`
      );
    }
    lines.push(`  truth ${JSON.stringify(t)}`, `  bridge ${JSON.stringify(got ?? null)}`);
    lines.push(`  exact occluded pct ${JSON.stringify(exactOccludedPct(w, body))}`);
    for (const s of samples(w, id)) {
      lines.push(
        `  sample (${s.x.toFixed(3)}, ${s.y.toFixed(3)}) ` +
          (s.own === null
            ? 'misses the entity'
            : s.blocker
              ? `blocked by ${s.blocker.name} at depth ${s.blocker.depth.toFixed(6)} (entity at ${s.own.toFixed(6)})`
              : `clear, entity at depth ${s.own.toFixed(6)}`)
      );
    }
  }
  return { text: lines.join('\n'), svg: svg(w, observed, ids) };
}
