/**
 * The comparator: runs a case's steps against a bridge and judges each check
 * against the contract replica. An expectation the contract leaves open is
 * `UNKNOWN(reason)`, never PASS or FAIL.
 */
import type { CheckName, OracleCase, Step, Vec3 } from '../case/schema';
import families from '../families.json';
import { bodies } from '../truth/geometry';
import { entityTruth, known, pickTruth, placement, type Expect } from '../truth/replica';
import { forwardOf, Model, REGISTER } from './model';
import type {
  ActionReport,
  Bridge,
  BridgeSession,
  Observation,
  ObservedCamera,
  ObservedEntity,
  ObservedRect,
} from './observation';
import { CrossCheck, DISPUTED, sameRect, type Dispute, type Twin } from './twin';

export type Outcome = 'PASS' | 'FAIL' | 'UNKNOWN';

export interface Verdict {
  step: number;
  check: CheckName;
  criterion: string;
  entity?: string;
  outcome: Outcome;
  /** The kind of failure. */
  class?: string;
  reason?: string;
  /** A tie in the contract's argmax set: the other checks still judge the case. */
  tieUnjudged?: boolean;
  /** Set on an `occludedBy` verdict whose truth names a blocker. */
  blocked?: boolean;
  expected?: unknown;
  actual?: unknown;
}

export interface CaseResult {
  family: string;
  id: string;
  seed?: string;
  hazards: string[];
  outcome: Outcome;
  verdicts: Verdict[];
  /** Set on a failure that a second run of the same case did not show again. */
  unreproduced?: true;
  /** Set when the twin checked this case: outputs compared, and each dispute. */
  cross?: { compared: number; ties: number; disputes: (Dispute & { step: number })[] };
}

/** A bridge may answer NaN or Infinity; a report holds no non-finite number. */
function finite(v: unknown): unknown {
  if (typeof v === 'number') return Number.isFinite(v) ? v : String(v);
  if (Array.isArray(v)) return v.map(finite);
  if (v === null || typeof v !== 'object') return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, finite(x)]));
}

const criterionOf = (check: CheckName): string => families.checks[check].criterion;

class Judge {
  readonly verdicts: Verdict[] = [];
  step = 0;

  constructor(private readonly c: OracleCase) {}

  wants(check: CheckName, entity?: string): boolean {
    return (
      this.c.checks.includes(check) &&
      (entity === undefined || !this.c.focus || this.c.focus.includes(entity))
    );
  }

  add(
    check: CheckName,
    entity: string | undefined,
    v: Omit<Verdict, 'step' | 'check' | 'criterion'>
  ) {
    const clean = 'actual' in v ? { ...v, actual: finite(v.actual) } : v;
    this.verdicts.push({
      step: this.step,
      check,
      criterion: criterionOf(check),
      entity,
      ...clean,
    });
  }

  judge(check: CheckName, entity: string | undefined, ok: boolean, detail: Partial<Verdict> = {}) {
    if (!this.wants(check, entity)) return;
    this.add(check, entity, ok ? { outcome: 'PASS' } : { outcome: 'FAIL', ...detail });
  }

  expect<T>(
    check: CheckName,
    entity: string | undefined,
    expected: Expect<T>,
    actual: unknown,
    matches: (want: T) => boolean,
    failClass: string
  ) {
    if (!this.wants(check, entity)) return;
    const hasBlocker =
      check === 'occludedBy' &&
      (expected.known ? expected.value !== null : expected.among !== undefined);
    const mark = hasBlocker ? { blocked: true } : {};
    if (!expected.known) {
      const set = expected.among;
      if (set === undefined) {
        return this.add(check, entity, { outcome: 'UNKNOWN', reason: expected.reason });
      }
      // An answer outside the set is wrong; one inside it is never a PASS.
      return this.add(
        check,
        entity,
        set.includes(actual as T)
          ? { outcome: 'UNKNOWN', reason: expected.reason, tieUnjudged: true, ...mark }
          : { outcome: 'FAIL', class: failClass, expected: set, actual: actual ?? null, ...mark }
      );
    }
    this.add(
      check,
      entity,
      matches(expected.value)
        ? { outcome: 'PASS', ...mark }
        : {
            outcome: 'FAIL',
            class: failClass,
            expected: expected.value,
            actual: actual ?? null,
            ...mark,
          }
    );
  }
}

const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;

export function rectMatches(want: ObservedRect | null, got: ObservedRect | null): boolean {
  if (want === null || got === null) return want === got;
  const tol = REGISTER['bounds.edge'];
  return (
    near(want.x, got.x, tol) &&
    near(want.y, got.y, tol) &&
    near(want.x + want.width, got.x + got.width, tol) &&
    near(want.y + want.height, got.y + got.height, tol)
  );
}

async function compareSnapshot(
  j: Judge,
  model: Model,
  obs: Observation,
  cross: CrossCheck | undefined
): Promise<void> {
  const want = model.c.entities;
  const ids = obs.entities.map((e) => e.id).sort();
  const elementsOk = obs.entities.every((e) => {
    const spec = want.find((x) => x.id === e.id);
    return (
      spec !== undefined &&
      e.elementId === `scene:${model.c.sceneId}:${e.id}` &&
      e.kind === spec.kind &&
      e.label === spec.label
    );
  });
  const census = JSON.stringify(ids) === JSON.stringify(want.map((e) => e.id).sort()) && elementsOk;
  j.judge('census', undefined, census, {
    class: 'census',
    expected: want.map((e) => e.id).sort(),
    actual: ids,
  });

  const w = model.world();
  const second = await cross?.twin.ask(model.c);
  for (const spec of want) {
    const body = w.bodies.find((b) => b.entity === spec.id)!;
    const got: ObservedEntity | undefined = obs.entities.find((e) => e.id === spec.id);
    const replica = entityTruth(w, body);
    const t = second ? cross!.entity(spec.id, replica, second.entities[spec.id]) : replica;
    const absent = got === undefined;
    j.expect(
      'bounds',
      spec.id,
      t.bounds,
      got?.bounds,
      (v) => !absent && rectMatches(v, got.bounds),
      'bounds'
    );
    j.expect(
      'visibility',
      spec.id,
      t.visibility,
      got?.visibility,
      (v) => got?.visibility === v,
      'visibility'
    );
    j.expect(
      'occludedPct',
      spec.id,
      t.occludedPct,
      got?.occludedPct,
      (v) =>
        !absent &&
        (v === null
          ? got.occludedPct === undefined || got.occludedPct === 0
          : got.occludedPct === v),
      'occludedPct'
    );
    j.expect(
      'occludedBy',
      spec.id,
      t.occludedBy,
      got?.occludedBy,
      (v) => !absent && (v === null ? got.occludedBy === undefined : got.occludedBy === v),
      'occludedBy'
    );
    const position = body.world.t;
    const state = spec.state;
    const stateOk =
      got !== undefined &&
      position.every((p, i) => near(p, got.position[i], 1e-5)) &&
      (state === undefined
        ? got.values === undefined && got.enabled !== false
        : (got.enabled ?? true) === (state.enabled ?? true) &&
          sameValues(got.values ?? {}, state.values ?? {}));
    j.judge('state', spec.id, stateOk, {
      class: 'state',
      expected: { position, state: state ?? null },
      actual: got ? { position: got.position, enabled: got.enabled, values: got.values } : null,
    });
  }
}

function sameValues(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keys = Object.keys(b);
  return keys.length === Object.keys(a).length && keys.every((k) => a[k] === b[k]);
}

/** The observable declared state, flattened to `entity.field` → value. */
function stateFields(obs: Observation): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const e of obs.entities) {
    out.set(`${e.id}.enabled`, e.enabled ?? true);
    out.set(`${e.id}.position`, e.position.map((n) => Math.round(n * 1e5)).join(','));
    for (const [k, v] of Object.entries(e.values ?? {})) out.set(`${e.id}.values.${k}`, v);
  }
  return out;
}

function modelFields(model: Model): Map<string, unknown> {
  const out = new Map<string, unknown>();
  const bs = bodies(model.c);
  for (const e of model.c.entities) {
    const position = bs.find((b) => b.entity === e.id)!.world.t;
    out.set(`${e.id}.enabled`, e.state?.enabled ?? true);
    out.set(`${e.id}.position`, position.map((n) => Math.round(n * 1e5)).join(','));
    for (const [k, v] of Object.entries(e.state?.values ?? {})) out.set(`${e.id}.values.${k}`, v);
  }
  return out;
}

const changes = (before: Map<string, unknown>, after: Map<string, unknown>): Set<string> =>
  new Set(
    [...new Set([...before.keys(), ...after.keys()])]
      .filter((k) => before.get(k) !== after.get(k))
      .map((k) => `${k}=${String(after.get(k))}`)
  );

export type Effect = 'confirmed' | 'missing_effect' | 'extra_effect' | 'both' | 'blind';

export interface StepEffect {
  /** P: the changes the world's rules predict, fixed before the dispatch. */
  predicted: string[];
  /** O: the changes the bridge was seen to report. */
  observed: string[];
  effect: Effect;
}

/** Containment both ways: P within O and O within P. */
function containment(
  predicted: Set<string>,
  observed: Set<string>,
  after: Observation
): StepEffect {
  const missing = [...predicted].filter((p) => !observed.has(p));
  const extra = [...observed].filter((o) => !predicted.has(o));
  // A value of an entity that exposes no values cannot be observed.
  const unobservable = missing.filter((m) => {
    const key = m.slice(0, m.indexOf('='));
    return (
      key.includes('.values.') &&
      !after.entities.some((e) => e.values && key.startsWith(`${e.id}.`))
    );
  });
  const effect: Effect =
    unobservable.length > 0 && extra.length === 0
      ? 'blind'
      : missing.length
        ? extra.length
          ? 'both'
          : 'missing_effect'
        : extra.length
          ? 'extra_effect'
          : 'confirmed';
  return { predicted: [...predicted].sort(), observed: [...observed].sort(), effect };
}

function judgeAction(
  j: Judge,
  step: Extract<Step, { op: 'entityAction' }>,
  report: ActionReport,
  e: StepEffect
): void {
  if (!j.wants('action', step.entity)) return;
  j.judge('action', step.entity, report.success, {
    class: 'refused',
    expected: { success: true },
    actual: { success: report.success, code: report.refused },
  });
  j.judge('action', step.entity, report.handlerCalls === 1, {
    class: 'handler_calls',
    expected: { handlerCalls: 1 },
    actual: { handlerCalls: report.handlerCalls },
  });
  j.judge('action', step.entity, !report.fabricatedPrediction, {
    class: 'fabricated_prediction',
    expected: { effectVerification: 'absent' },
    actual: { action: step.action, effectVerification: 'present' },
  });
  if (e.effect === 'blind') {
    j.add('action', step.entity, { outcome: 'UNKNOWN', reason: 'blind' });
    return;
  }
  j.judge('action', step.entity, e.effect === 'confirmed', {
    class: e.effect,
    expected: e.predicted,
    actual: e.observed,
  });
}

async function compareCameraSet(
  j: Judge,
  model: Model,
  session: BridgeSession,
  step: Extract<Step, { op: 'camera.set' }>
): Promise<void> {
  const answer = await session.cameraSet(step);
  model.setCamera(step);
  if (!j.wants('camera.set')) return;
  const cam = answer.camera;
  if (!cam) {
    return j.judge('camera.set', undefined, false, { class: 'refused', actual: answer.refused });
  }
  if (!isWhole(cam)) {
    return j.judge('camera.set', undefined, false, { class: 'pose', expected: step, actual: cam });
  }
  const d = step.target.map((t, i) => t - step.position[i]) as Vec3;
  const n = Math.hypot(...d);
  const forward = forwardOf(cam.quaternion);
  const tol = REGISTER['camera.pose_abs'];
  const ok =
    step.position.every((p, i) => near(p, cam.position[i], tol)) &&
    forward.every((f, i) => near(f, d[i] / n, 1e-5)) &&
    (step.fov === undefined || (cam.fov !== undefined && near(cam.fov, step.fov, 1e-6)));
  j.judge('camera.set', undefined, ok, { class: 'pose', expected: step, actual: cam });
}

const numbers = (v: unknown, n: number): boolean =>
  Array.isArray(v) && v.length === n && v.every(Number.isFinite);

/** Whether a served pose has the numbers a pose needs. */
const isWhole = (cam: ObservedCamera): boolean =>
  numbers(cam.position, 3) && numbers(cam.quaternion, 4);

const POSE_SLACK = 1e-3;

/**
 * Whether a served pose is one a look-at camera with +y up can hold: a unit
 * orientation, level and the right way up, not looking straight up or down, and
 * a field of view where the case's camera has one.
 */
function isPose(cam: ObservedCamera, type: OracleCase['camera']['type']): boolean {
  if (!isWhole(cam)) return false;
  if (type === 'perspective' && !(cam.fov! > 0 && cam.fov! < 180)) return false;
  const [x, y, z, w] = cam.quaternion;
  if (Math.abs(Math.hypot(x, y, z, w) - 1) > POSE_SLACK) return false;
  const rightY = 2 * (x * y + w * z);
  const upY = 1 - 2 * (x * x + z * z);
  if (Math.abs(rightY) > POSE_SLACK || upY <= 0) return false;
  // As the world will hold it: a target one step ahead, rounded to that position.
  const [dx, , dz] = forwardOf(cam.quaternion).map((f, i) => {
    const p = cam.position[i];
    return p + f - p;
  });
  return Math.hypot(dx, dz) > 1e-6;
}

async function compareCameraFrame(
  j: Judge,
  model: Model,
  session: BridgeSession,
  step: Extract<Step, { op: 'camera.frame' }>,
  cross: CrossCheck | undefined
): Promise<void> {
  const answer = await session.cameraFrame(step.entity);
  if (!answer.camera) {
    j.judge('camera.frame', step.entity, false, { class: 'refused', actual: answer.refused });
    return;
  }
  // Judged before the pose is adopted: neither implementation can place a world in it.
  if (!isPose(answer.camera, model.c.camera.type)) {
    j.judge('camera.frame', step.entity, false, { class: 'not_a_pose', actual: answer.camera });
    return;
  }
  model.adoptCamera(answer.camera);
  const w = model.world();
  const body = w.bodies.find((b) => b.entity === step.entity)!;
  const where = placement(w, body);
  if (cross) {
    const reply = await cross.twin.ask(model.c, [], [step.entity]);
    const { bounds } = reply.entities[step.entity];
    // Outside the view volume and straddling the near plane are one answer here: no rect.
    const open = !bounds.known && bounds.reason.startsWith('contract_undefined:');
    const second: typeof bounds = open ? { known: true, value: null } : bounds;
    const first = known(where.kind === 'in' && body.visible ? where.clipped : null);
    const settled = cross.settle('bounds', step.entity, first, second, sameRect);
    if (!settled.known) {
      if (j.wants('camera.frame')) {
        j.add('camera.frame', step.entity, { outcome: 'UNKNOWN', reason: settled.reason });
      }
      return;
    }
  }
  const slack = REGISTER['camera.frame_slack'];
  const { left, top, width, height } = model.c.canvas;
  const inside = (r: ObservedRect) =>
    r.x >= left - slack &&
    r.y >= top - slack &&
    r.x + r.width <= left + width + slack &&
    r.y + r.height <= top + height + slack;
  const ok = where.kind === 'in' && inside(where.rect) && !!answer.bounds && inside(answer.bounds);
  j.judge('camera.frame', step.entity, ok, {
    class: 'not_inside_canvas',
    expected: 'inside the canvas',
    actual: where.kind === 'in' ? where.rect : where.kind,
  });
}

/**
 * One world against one bridge session, a step at a time. `runCase` and the
 * episode API both drive it, so a step is judged the same way in each.
 */
export class Run {
  private readonly j: Judge;
  private readonly model: Model;
  private readonly cross: CrossCheck | undefined;
  private readonly disputes: (Dispute & { step: number })[] = [];
  private count = 0;

  constructor(
    c: OracleCase,
    private readonly session: BridgeSession,
    twin?: Twin
  ) {
    this.j = new Judge(c);
    this.model = new Model(c);
    this.cross = twin && new CrossCheck(twin);
  }

  get crossed(): CaseResult['cross'] {
    const { cross, disputes } = this;
    return cross && { compared: cross.compared, ties: cross.ties, disputes };
  }

  get verdicts(): Verdict[] {
    return this.j.verdicts;
  }

  async step(step: Step): Promise<{ verdicts: Verdict[] } & Partial<StepEffect>> {
    const { j, model, session, cross } = this;
    const disputedBefore = cross?.disputes.length ?? 0;
    j.step = this.count++;
    const from = j.verdicts.length;
    let effect: StepEffect | undefined;
    if (step.op === 'snapshot') {
      await compareSnapshot(j, model, await session.snapshot(), cross);
    } else if (step.op === 'pick') {
      const answer = await session.pick(step.x, step.y);
      const got = 'entityId' in answer ? answer.entityId : undefined;
      let truth = pickTruth(model.world(), step.x, step.y);
      if (cross) {
        const { picks } = await cross.twin.ask(model.c, [[step.x, step.y]], []);
        truth = cross.settle('pick', undefined, truth, picks[0]);
      }
      j.expect(
        'pick',
        undefined,
        truth,
        'refused' in answer ? answer.refused : got,
        (v) => got === v,
        'pick'
      );
    } else if (step.op === 'camera.set') await compareCameraSet(j, model, session, step);
    else if (step.op === 'camera.frame') await compareCameraFrame(j, model, session, step, cross);
    else {
      const before = await session.snapshot();
      // The prediction is registered before the action is dispatched.
      const predictedBefore = modelFields(model);
      model.applyAction(step);
      const predicted = changes(predictedBefore, modelFields(model));
      const report = await session.entityAction(step);
      const after = await session.snapshot();
      effect = containment(predicted, changes(stateFields(before), stateFields(after)), after);
      judgeAction(j, step, report, effect);
    }
    for (const d of cross?.disputes.slice(disputedBefore) ?? []) {
      this.disputes.push({ step: j.step, ...d });
    }
    return { verdicts: j.verdicts.slice(from), ...effect };
  }
}

/** A deliberate tie (the honesty canary) reads UNKNOWN as a case, too. */
export function outcomeOf(c: OracleCase, verdicts: Verdict[]): Outcome {
  if (verdicts.some((v) => v.outcome === 'FAIL')) return 'FAIL';
  const canary = c.hazards.some((h) => h.startsWith('canary:'));
  const open = verdicts.some((v) => v.outcome === 'UNKNOWN' && (canary || !v.tieUnjudged));
  const judged = verdicts.some((v) => v.outcome === 'PASS');
  return open || !judged ? 'UNKNOWN' : 'PASS';
}

/**
 * Runs a case. With a `twin`, every output the replica computes from geometry
 * is cross-checked: bounds, visibility, occlusion, picks and where a framed
 * entity landed. State, actions and `camera.set` are judged from the case alone.
 */
export async function runCase(c: OracleCase, bridge: Bridge, twin?: Twin): Promise<CaseResult> {
  const session = await bridge.open(c);
  const run = new Run(c, session, twin);
  try {
    for (const step of c.steps) await run.step(step);
  } finally {
    await session.close();
  }
  return {
    family: c.family,
    id: c.id,
    seed: c.seed,
    hazards: c.hazards,
    outcome: outcomeOf(c, run.verdicts),
    verdicts: run.verdicts,
    ...(twin ? { cross: run.crossed } : {}),
  };
}

/**
 * Asks the twin about a case that failed without it, by running it again. Only
 * the twin's own doubt, a dispute or a tie, takes a failure back, check by check.
 * One that is merely gone the second time is a bridge that answers differently,
 * and stays.
 */
export async function confirm(
  first: CaseResult,
  c: OracleCase,
  bridge: Bridge,
  twin: Twin
): Promise<CaseResult> {
  const again = await runCase(c, bridge, twin);
  const second = (v: Verdict) =>
    again.verdicts.filter((w) => w.step === v.step && w.check === v.check && w.entity === v.entity);
  // A refused frame, or one that is no pose, is wrong whatever the truth is.
  const geometric = (v: Verdict) => v.check !== 'camera.frame' || v.class === 'not_inside_canvas';
  const doubt = (v: Verdict) =>
    geometric(v) &&
    second(v).find(
      (w) => w.outcome === 'UNKNOWN' && (w.reason === DISPUTED || w.reason!.startsWith('tie:'))
    );
  const failures = first.verdicts.filter((v) => v.outcome === 'FAIL');
  const gone = failures.some((v) => !doubt(v) && !second(v).some((w) => w.outcome === 'FAIL'));
  if (!gone) return again;
  const verdicts = first.verdicts.map((v) => (v.outcome === 'FAIL' && doubt(v)) || v);
  return { ...first, verdicts, cross: again.cross, unreproduced: true };
}
