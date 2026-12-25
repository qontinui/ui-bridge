/**
 * The cross-check (D2): the contract computed a second time by `twin/`, a
 * Python program written by an author who never saw `truth/`. Where the two
 * differ the truth is in dispute, so the check reads `UNKNOWN(truth_disputed)`:
 * an oracle defect to triage, never a bridge FAIL. A run asks it about a sample
 * of its fresh cases and about every one that fails.
 */
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { OracleCase } from '../case/schema';
import type { EntityTruth, Expect } from '../truth/replica';
import { MARGINS, REGISTER } from './model';
import type { ObservedRect } from './observation';

export const DISPUTED = 'truth_disputed';

const TWIN = resolve(dirname(fileURLToPath(import.meta.url)), '../twin/twin.py');

export type TwinAnswer<T = unknown> =
  | { known: true; value: T }
  | { known: false; reason: string; among?: string[] };

export interface TwinEntity {
  bounds: TwinAnswer<ObservedRect | null>;
  visibility: TwinAnswer<string>;
  occludedPct: TwinAnswer<number | null>;
  occludedBy: TwinAnswer<string | null>;
}

export interface TwinReply {
  entities: Record<string, TwinEntity>;
  picks: TwinAnswer<string | null>[];
}

export interface Twin {
  /** The twin's answers for the world as it stands in `c`. */
  ask(c: OracleCase, picks?: [number, number][], only?: string[]): Promise<TwinReply>;
  close(): void;
}

/** The first interpreter that is Python 3.10 or newer. */
export function interpreter(): string {
  const named = process.env.SCENE_ORACLE_PYTHON;
  const candidates = named ? [named] : ['python3', 'python'];
  for (const command of candidates) {
    const probe = spawnSync(
      command,
      ['-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)'],
      { stdio: 'ignore', timeout: 30_000 }
    );
    if (probe.status === 0) return command;
  }
  throw new Error(
    `the twin needs Python 3.10 or newer; none of ${candidates.join(', ')} is (set SCENE_ORACLE_PYTHON)`
  );
}

/** Far above any answer's time, which is milliseconds: past it the twin is stuck. */
const ANSWER_MS = 120_000;
const EXIT_MS = 5_000;

class TwinProcess implements Twin {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly waiting: { resolve(r: TwinReply): void; reject(e: Error): void }[] = [];
  private stderr = '';
  private ended: Error | null = null;

  constructor(
    script: string,
    private readonly answerMs: number
  ) {
    // -B: no bytecode cache beside the sources.
    this.child = spawn(interpreter(), ['-B', script], { stdio: 'pipe' });
    this.child.stderr.on('data', (d: Buffer) => (this.stderr += d.toString()));
    this.child.stdin.on('error', (e) => this.end(e));
    this.child.on('error', (e) => this.end(e));
    this.child.on('close', (code) =>
      this.end(new Error(`the twin exited (${code}): ${this.stderr.trim().slice(-2000)}`))
    );
    createInterface({ input: this.child.stdout }).on('line', (line) => {
      const next = this.waiting.shift();
      if (!next) return this.end(new Error(`the twin answered unasked: ${line.slice(0, 200)}`));
      try {
        const reply = JSON.parse(line) as TwinReply & { error?: string };
        if (reply.error !== undefined) next.reject(new Error(`the twin refused: ${reply.error}`));
        else next.resolve(reply);
      } catch (e) {
        next.reject(new Error('the twin answered with a line that is not JSON', { cause: e }));
      }
    });
  }

  private end(error: Error): void {
    this.ended ??= error;
    for (const w of this.waiting.splice(0)) w.reject(this.ended);
  }

  ask(c: OracleCase, picks: [number, number][] = [], only?: string[]): Promise<TwinReply> {
    if (this.ended) return Promise.reject(this.ended);
    const { canvas, camera, groups, entities, scenery } = c;
    const request = {
      world: { canvas, camera, groups, entities, scenery },
      margins: { ...MARGINS, subPixel: REGISTER['bounds.rounding_tie_band'] },
      picks,
      ...(only ? { only } : {}),
    };
    return new Promise<TwinReply>((done, reject) => {
      const stuck = setTimeout(() => {
        this.end(new Error(`the twin gave no answer in ${this.answerMs} ms`));
        this.child.kill('SIGKILL');
      }, this.answerMs);
      this.waiting.push({
        resolve: (r) => (clearTimeout(stuck), done(r)),
        reject: (e) => (clearTimeout(stuck), reject(e)),
      });
      this.child.stdin.write(`${JSON.stringify(request)}\n`);
    });
  }

  close(): void {
    this.end(new Error('the twin was closed'));
    // It exits at the end of its input, unless it is stuck.
    this.child.stdin.end();
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    const stuck = setTimeout(() => this.child.kill('SIGKILL'), EXIT_MS);
    this.child.on('close', () => clearTimeout(stuck));
  }
}

export const startTwin = (script = TWIN, answerMs = ANSWER_MS): Twin =>
  new TwinProcess(script, answerMs);

export async function withTwin<T>(work: (twin: Twin) => Promise<T>): Promise<T> {
  const twin = startTwin();
  try {
    return await work(twin);
  } finally {
    twin.close();
  }
}

/** One output on which the replica and the twin differ. */
export interface Dispute {
  entity?: string;
  field: string;
  replica: unknown;
  twin: unknown;
}

/** Both compute the same formula in doubles; this only absorbs its rounding. */
const SAME_PX = 1e-6;

export const sameRect = (a: ObservedRect | null, b: ObservedRect | null): boolean =>
  a === null || b === null
    ? a === b
    : (['x', 'y', 'width', 'height'] as const).every((k) => Math.abs(a[k] - b[k]) <= SAME_PX);

/**
 * Whether the twin stands behind what the replica would have judged. An answer
 * the replica leaves open judges nothing, so nothing is disputed there; an
 * answer it gives is disputed when the twin gives another, or none.
 */
function agrees<T>(e: Expect<T>, t: TwinAnswer<T>, same: (a: T, b: T) => boolean): boolean {
  if (e.known) return t.known && same(e.value, t.value);
  if (e.among === undefined) return true;
  return !t.known && JSON.stringify(t.among) === JSON.stringify(e.among);
}

export class CrossCheck {
  readonly disputes: Dispute[] = [];
  /** Outputs the replica judged, so the twin was held to. */
  compared = 0;
  /** Of those, the ones the twin places inside a registered tie margin. */
  ties = 0;

  constructor(readonly twin: Twin) {}

  /** The replica's answer, or `truth_disputed` where the twin does not share it. */
  settle<T>(
    field: string,
    entity: string | undefined,
    e: Expect<T>,
    t: TwinAnswer<T>,
    same: (a: T, b: T) => boolean = (a, b) => a === b
  ): Expect<T> {
    if (e.known || e.among !== undefined) this.compared++;
    if (agrees(e, t, same)) return e;
    if (!t.known && t.reason.startsWith('tie:')) {
      this.ties++;
      return { known: false, reason: t.reason };
    }
    this.disputes.push({ entity, field, replica: e, twin: t });
    return { known: false, reason: DISPUTED };
  }

  entity(id: string, e: EntityTruth, t: TwinEntity): EntityTruth {
    return {
      bounds: this.settle('bounds', id, e.bounds, t.bounds, sameRect),
      visibility: this.settle<string>(
        'visibility',
        id,
        e.visibility,
        t.visibility
      ) as EntityTruth['visibility'],
      // Absent and 0 are one answer: the contract leaves which is served open.
      occludedPct: this.settle(
        'occludedPct',
        id,
        e.occludedPct,
        t.occludedPct,
        (a, b) => (a ?? 0) === (b ?? 0)
      ),
      occludedBy: this.settle('occludedBy', id, e.occludedBy, t.occludedBy),
    };
  }
}
