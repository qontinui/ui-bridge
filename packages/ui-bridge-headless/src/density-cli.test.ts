import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  linkSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { missingOutputMessage } from '../../../test-support/build-if-stale.mjs';
import {
  DENSITY_CLI_VERBS,
  measureDensityCell,
  runDensityCli,
  runDensityCliProcess,
  sameFileOnDisk,
  type DensityCliHost,
  type DensityCliIo,
  type DensityCliStream,
} from './density-cli';
import { DENSITY_CLI_VERBS as CORE_DENSITY_CLI_VERBS, parseDensityTargets } from './density/index';

/**
 * `ui-bridge-density measure`, run as the built bin (dist/density-cli.js) over
 * a synthetic control snapshot — from a file and from standard input, in the
 * relay's `{ success, data, _meta }` envelope and in the bare form the
 * wrapper's `--capture-matrix` writes — plus the usage errors.
 *
 * Every id and text here is synthetic (plan D5). Every expected value is a
 * literal spelled in this file.
 *
 * Plan: 2026-11-23-ui-bridge-measures-information-density-as-reach-per-role-and-plans-the-change, Phases 2 to 6.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG_DIR = resolve(HERE, '..');
const BIN = join(PKG_DIR, 'dist', 'density-cli.js');
const VERSION = (
  JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8')) as { version: string }
).version;

/** A bare snapshot: one registered value row, unscrolled, at 360x740. */
const BARE = {
  timestamp: 1763900000000,
  snapshotId: 'snap-synthetic-1',
  viewport: {
    viewportWidth: 360,
    viewportHeight: 740,
    scrollX: 0,
    scrollY: 0,
    documentWidth: 360,
    documentHeight: 1200,
    container: 'viewport',
  },
  elements: [
    {
      id: 'app.orders.open-1',
      type: 'generic',
      label: 'open order',
      tagName: 'div',
      category: 'content',
      identifier: { xpath: '/html/body/div[1]' },
      // The row's visible text, which a serializer since 2026-05 writes.
      text: 'Order 4711',
      state: {
        visible: true,
        rect: { x: 0, y: 100, width: 360, height: 40, top: 100, left: 0, right: 360, bottom: 140 },
        textContent: 'Order 4711',
        scrollWidth: 360,
        clientWidth: 360,
        computedStyles: {
          fontSize: '14px',
          lineHeight: '20px',
          position: 'static',
          overflow: 'visible',
        },
      },
    },
  ],
  components: [],
};

const ENVELOPE = { success: true, data: BARE, _meta: { stale: false, cacheAgeMs: 12 } };

const EXPECTED_VALUE = {
  scope: 'registered',
  cell: { role: 'buyer', viewport: { width: 360, height: 740 }, fixture: null },
  viewport: {
    width: 360,
    height: 740,
    scrollX: 0,
    scrollY: 0,
    documentWidth: 360,
    documentHeight: 1200,
    container: 'viewport',
  },
  bases: {
    foldBasis: 'measured',
    pinBasis: 'registered-only',
    scrollBasis: 'page',
    scroller: null,
    contentCap: { status: 'unreported', contentRows: 1 },
    interactionsBasis: 'static',
    structureBy: { xpath: 1, geometry: 0 },
    kindBy: { declared: 0, landmark: 0, role: 0, 'author-id': 0, shape: 0, other: 1 },
  },
  coverage: { considered: 1, measured: 1, unmeasured: [] },
  probe: null,
  items: 1,
  // 360 x 740 is 45 x 92 cells of 8 px; the row covers 45 x 5 of them.
  ledger: {
    gridPx: 8,
    uncoveredMeans: 'unregistered-or-empty',
    firstScreen: {
      widthPx: 360,
      heightPx: 740,
      cells: 4140,
      byKind: {
        chrome: { cells: 0, share: 0 },
        answer: { cells: 0, share: 0 },
        value: { cells: 0, share: 0 },
        control: { cells: 0, share: 0 },
        label: { cells: 0, share: 0 },
        heading: { cells: 0, share: 0 },
        prose: { cells: 0, share: 0 },
        media: { cells: 0, share: 0 },
        other: { cells: 225, share: 225 / 4140 },
        uncovered: { cells: 3915, share: 3915 / 4140 },
      },
    },
    page: {
      widthPx: 360,
      heightPx: 1200,
      cells: 6750,
      byKind: {
        chrome: { cells: 0, share: 0 },
        answer: { cells: 0, share: 0 },
        value: { cells: 0, share: 0 },
        control: { cells: 0, share: 0 },
        label: { cells: 0, share: 0 },
        heading: { cells: 0, share: 0 },
        prose: { cells: 0, share: 0 },
        media: { cells: 0, share: 0 },
        other: { cells: 225, share: 225 / 6750 },
        uncovered: { cells: 6525, share: 6525 / 6750 },
      },
    },
    contentTopPx: 100,
    unpainted: { noRect: 0, hidden: 0, visibilityUnknown: 0, leafUnknown: 0 },
  },
  blocks: { shown: 0, total: 0, truncated: false, list: [] },
  bounds: {
    textLeaves: {
      considered: 0,
      undrawn: 0,
      drawnUnknown: 0,
      fontUnknown: 0,
      lineHeightUnknown: 0,
      visibilityUnknown: 0,
      leafUnknown: 0,
    },
    fontPx: {
      unknown: 'input_missing',
      reason: 'no drawn answer or value leaf carries a font size',
    },
    lineHeightRatio: {
      unknown: 'input_missing',
      reason: 'no drawn answer or value leaf carries both a font size and a line height',
    },
    gapEm: {
      unknown: 'input_missing',
      reason:
        'no drawn answer or value leaf with a font size has a painted leaf below it in its column',
    },
    controls: {
      count: 0,
      minSidePx: { unknown: 'input_missing', reason: 'no painted control leaf' },
      minGapPx: {
        unknown: 'input_missing',
        reason: 'fewer than two painted control leaves that do not overlap',
      },
    },
    truncated: { shown: 0, total: 0, truncated: false, ids: [], list: [] },
    occluded: { shown: 0, total: 0, truncated: false, ids: [] },
  },
  next: ['write-targets'],
  captureTargetsHash: null,
  structure: {
    structureResolved: true,
    structureBy: { xpath: 1, geometry: 0 },
    leaves: { count: 1, unknown: 0, geometryOwnChars: 0 },
    unattributedChars: 0,
    pins: { pinTopPx: 0, pinBottomPx: 0, usableHeightPx: 740, items: 0, unknown: 0 },
    kinds: {
      byBasis: {
        declared: {},
        landmark: {},
        role: {},
        'author-id': {},
        shape: {},
        other: { other: 1 },
      },
      unresolvedRules: [],
    },
    blocks: {
      byBasis: { declared: 0, path: 0, heading: 0 },
      headingLevelUnknown: 0,
      shown: 0,
      total: 0,
      truncated: false,
      list: [],
      unresolved: [],
      unblockedLeaves: 1,
    },
  },
  repeats: {
    structureResolved: true,
    repeatKeysResolved: true,
    byBasis: { path: 0, geometry: 0 },
    shown: 0,
    total: 0,
    truncated: false,
    list: [],
  },
  affordances: {
    structureResolved: true,
    repeatKeysResolved: true,
    interactionsBasis: 'static',
    byKind: {
      disclosure: 0,
      tab: 0,
      menu: 0,
      search: 0,
      filter: 0,
      pager: 0,
      truncation: 0,
      abbreviation: 0,
    },
    byRule: {},
    abbreviationsUndetermined: 0,
    shown: 0,
    total: 0,
    truncated: false,
    list: [],
  },
  snapshotId: 'snap-synthetic-1',
  observedAt: '2025-11-23T12:13:20.000Z',
  targetsHash: null,
};

let dir: string;

function run(
  args: string[],
  input?: string
): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [BIN, ...args], {
    encoding: 'utf8',
    input,
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 60_000,
  });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

interface Report {
  command: string;
  producer: { id: string; version: string; package: string };
  cells: Array<{
    cell: unknown;
    observation: {
      status: string;
      value?: unknown;
      unknown?: { code: string };
      provenance: { producer: unknown; source: Record<string, unknown> };
    };
  }>;
  next: string[];
  captureOut?: { path: string; written: boolean; reason: string | null };
}

function measured(stdout: string): Report {
  const report = JSON.parse(stdout) as Report;
  expect(report.command).toBe('measure');
  expect(report.producer).toEqual({
    id: 'sdk/density',
    version: VERSION,
    package: '@qontinui/ui-bridge-headless',
  });
  expect(report.cells).toHaveLength(1);
  const obs = report.cells[0]!.observation;
  expect(obs.status).toBe('measured');
  expect(obs.value).toEqual(EXPECTED_VALUE);
  expect(obs.provenance.producer).toEqual({ id: 'sdk/density', version: VERSION });
  expect(obs.provenance.source).toEqual({
    package: '@qontinui/ui-bridge-headless',
    schema: 'ui-bridge/density-capture@1',
    snapshotId: 'snap-synthetic-1',
    targetsHash: null,
  });
  expect(report.cells[0]!.cell).toEqual(EXPECTED_VALUE.cell);
  expect(report.next).toEqual(['write-targets']);
  return report;
}

beforeAll(() => {
  // Built once by vitest.global-setup.ts before any worker starts.
  expect(existsSync(BIN), missingOutputMessage(BIN)).toBe(true);
  dir = mkdtempSync(join(tmpdir(), 'ui-bridge-density-cli-'));
  writeFileSync(join(dir, 'bare.json'), JSON.stringify(BARE));
  writeFileSync(join(dir, 'envelope.json'), JSON.stringify(ENVELOPE));
});

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('ui-bridge-density measure', () => {
  it('reads the bare snapshot from a file', () => {
    const r = run(['measure', '--snapshot', join(dir, 'bare.json'), '--role', 'buyer']);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    measured(r.stdout);
  }, 60_000);

  it('reads the relay envelope from a file', () => {
    const r = run(['measure', '--snapshot', join(dir, 'envelope.json'), '--role', 'buyer']);
    expect(r.status).toBe(0);
    measured(r.stdout);
  }, 60_000);

  it('reads the bare snapshot from standard input', () => {
    const r = run(['measure', '--snapshot', '-', '--role', 'buyer'], JSON.stringify(BARE));
    expect(r.status).toBe(0);
    measured(r.stdout);
  }, 60_000);

  it('reads the relay envelope from standard input', () => {
    const r = run(['measure', '--snapshot', '-', '--role', 'buyer'], JSON.stringify(ENVELOPE));
    expect(r.status).toBe(0);
    measured(r.stdout);
  }, 60_000);

  it('--fixture names the cell', () => {
    const r = run([
      'measure',
      '--snapshot',
      join(dir, 'bare.json'),
      '--role',
      'buyer',
      '--fixture',
      'empty-cart',
    ]);
    expect(r.status).toBe(0);
    const report = JSON.parse(r.stdout) as Report;
    expect(report.cells[0]!.cell).toEqual({
      role: 'buyer',
      viewport: { width: 360, height: 740 },
      fixture: 'empty-cart',
    });
  }, 60_000);

  it('--capture-out writes the text-free capture', () => {
    const out = join(dir, 'capture.json');
    const r = run([
      'measure',
      '--snapshot',
      join(dir, 'bare.json'),
      '--role',
      'buyer',
      '--capture-out',
      out,
    ]);
    expect(r.status).toBe(0);
    const report = JSON.parse(r.stdout) as Report;
    expect(report.captureOut).toEqual({ path: out, written: true, reason: null });
    const written = readFileSync(out, 'utf8');
    const capture = JSON.parse(written) as {
      schema: string;
      items: Array<{ id: string; chars: number }>;
    };
    expect(capture.schema).toBe('ui-bridge/density-capture@1');
    expect(capture.items.map((i) => [i.id, i.chars])).toEqual([['app.orders.open-1', 10]]);
    // The snapshot's text is not in the capture.
    expect(written).not.toContain('Order 4711');
  }, 60_000);

  it('a stale relay answer is unknown{stale_input}, still exit 0, and asks for a capture', () => {
    const stale = { ...ENVELOPE, _meta: { stale: true, cacheAgeMs: 90_000 } };
    const out = join(dir, 'stale-capture.json');
    const r = run(
      ['measure', '--snapshot', '-', '--role', 'buyer', '--capture-out', out],
      JSON.stringify(stale)
    );
    expect(r.status).toBe(0);
    const report = JSON.parse(r.stdout) as Report;
    expect(report.cells[0]!.observation.status).toBe('unknown');
    expect(report.cells[0]!.observation.unknown?.code).toBe('stale_input');
    expect(report.cells[0]!.cell).toEqual({ role: 'buyer', viewport: null, fixture: null });
    expect(report.next).toEqual(['write-targets', 'capture']);
    expect(report.captureOut).toEqual({
      path: out,
      written: false,
      reason: 'the cell answered unknown, so there is no capture to write',
    });
    expect(existsSync(out)).toBe(false);
  }, 60_000);
});

/** A targets file whose buyer probe reads the open-order row, with no review block. */
const TARGETS = {
  schema: 'ui-bridge/density-targets@1',
  surface: '/',
  profile: 'audience_profile/synthetic@1',
  roles: [
    {
      role: 'buyer',
      probe: { id: 'app.orders.open-1', includes: 'Order' },
      asks: [
        {
          id: 'B1',
          rank: 1,
          weight: 5,
          kind: 'state',
          question: 'Which of my open orders need action today?',
          source: {
            doc: 'audience_profile/synthetic@1',
            quote: 'Buyers act on open orders daily.',
          },
          answer: { idPrefix: 'app.orders.open-' },
        },
      ],
    },
  ],
};

describe('ui-bridge-density measure --targets', () => {
  it('checks the role probe and, with no review block, asks for a review', () => {
    writeFileSync(join(dir, 'targets.json'), JSON.stringify(TARGETS));
    const r = run([
      'measure',
      '--snapshot',
      join(dir, 'bare.json'),
      '--role',
      'buyer',
      '--targets',
      join(dir, 'targets.json'),
    ]);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    const report = JSON.parse(r.stdout) as Report;
    const value = report.cells[0]!.observation.value as { probe: unknown; targetsHash: string };
    expect(value.probe).toEqual({ role: 'buyer', id: 'app.orders.open-1', matched: true });
    expect(value.targetsHash).toMatch(/^[0-9a-f]{64}$/);
    expect(report.next).toEqual(['review-targets']);
  }, 60_000);

  it('a probe that does not match is unknown{input_missing}', () => {
    const other = {
      ...TARGETS,
      roles: [{ ...TARGETS.roles[0]!, probe: { id: 'app.orders.open-1', includes: 'Supplier' } }],
    };
    writeFileSync(join(dir, 'targets-other.json'), JSON.stringify(other));
    const r = run([
      'measure',
      '--snapshot',
      join(dir, 'bare.json'),
      '--role',
      'buyer',
      '--targets',
      join(dir, 'targets-other.json'),
    ]);
    expect(r.status).toBe(0);
    const report = JSON.parse(r.stdout) as Report;
    expect(report.cells[0]!.observation.unknown?.code).toBe('input_missing');
    expect(report.next).toEqual(['review-targets', 'capture']);
  }, 60_000);

  it('a role the targets do not declare is a usage error', () => {
    writeFileSync(join(dir, 'targets.json'), JSON.stringify(TARGETS));
    const r = run([
      'measure',
      '--snapshot',
      join(dir, 'bare.json'),
      '--role',
      'supplier',
      '--targets',
      join(dir, 'targets.json'),
    ]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('--role supplier is not declared');
  }, 60_000);
});

describe('runDensityCli, in process', () => {
  /** An in-memory I/O: files by path, captured streams, recorded writes. */
  function memoryIo(files: Record<string, string>, stdin = '') {
    const written: Record<string, string> = {};
    const out = { stdout: '', stderr: '', written };
    const io: DensityCliIo = {
      readFile: (p) => {
        const text = files[p];
        if (text === undefined) throw new Error(`ENOENT: ${p}`);
        return text;
      },
      readStdin: async () => stdin,
      writeFile: (p, t) => {
        out.written[p] = t;
      },
      stdout: (t) => {
        out.stdout += t;
      },
      stderr: (t) => {
        out.stderr += t;
      },
    };
    return { io, out };
  }

  it('measure answers the capture summary as one Observation from sdk/density', async () => {
    const { io, out } = memoryIo({ 'snap.json': JSON.stringify(ENVELOPE) });
    const steps: string[] = [];
    const code = await runDensityCli(
      ['measure', '--snapshot', 'snap.json', '--role', 'buyer', '--capture-out', 'cap.json'],
      io,
      (s) => steps.push(s)
    );
    expect(code).toBe(0);
    expect(out.stderr).toBe('');
    const report = measured(out.stdout);
    expect(report.captureOut).toEqual({ path: 'cap.json', written: true, reason: null });
    expect(Object.keys(out.written)).toEqual(['cap.json']);
    expect(steps).toEqual(['parse-args', 'read-snapshot', 'capture', 'write-capture', 'print']);
  });

  it('a snapshot with a UTF-8 byte-order mark is read', async () => {
    const { io, out } = memoryIo({
      'bom.json': String.fromCharCode(0xfeff) + JSON.stringify(BARE),
    });
    const code = await runDensityCli(['measure', '--snapshot', 'bom.json', '--role', 'buyer'], io);
    expect(code).toBe(0);
    measured(out.stdout);
  });

  it('a --capture-out write that fails is a usage error, with nothing on stdout', async () => {
    const { io, out } = memoryIo({ 'snap.json': JSON.stringify(BARE) });
    io.writeFile = () => {
      throw new Error('ENOENT: no such file or directory');
    };
    const code = await runDensityCli(
      ['measure', '--snapshot', 'snap.json', '--role', 'buyer', '--capture-out', 'no/dir/c.json'],
      io
    );
    expect(code).toBe(2);
    expect(out.stdout).toBe('');
    expect(out.stderr).toContain('--capture-out no/dir/c.json: ENOENT');
  });

  it('-h in a value position is the value, not a request for help', async () => {
    const { io, out } = memoryIo({ 'snap.json': JSON.stringify(BARE) });
    const code = await runDensityCli(['measure', '--snapshot', 'snap.json', '--role', '-h'], io);
    expect(code).toBe(0);
    const report = JSON.parse(out.stdout) as Report;
    expect((report.cells[0]!.cell as { role: string }).role).toBe('-h');
  });

  it('--help after a verb prints the usage', async () => {
    const { io, out } = memoryIo({});
    expect(await runDensityCli(['measure', '--help'], io)).toBe(0);
    expect(out.stdout).toContain('ui-bridge-density — reach per role');
  });

  it('a whitespace-only value is a usage error', async () => {
    const { io, out } = memoryIo({ 'snap.json': JSON.stringify(BARE) });
    const code = await runDensityCli(['measure', '--snapshot', 'snap.json', '--role', '  '], io);
    expect(code).toBe(2);
    expect(out.stderr).toContain('--role expects a value');
  });

  it('--capture-out naming the snapshot file is a usage error, and nothing is written', async () => {
    const { io, out } = memoryIo({ 'snap.json': JSON.stringify(BARE) });
    const code = await runDensityCli(
      ['measure', '--snapshot', 'snap.json', '--role', 'buyer', '--capture-out', './snap.json'],
      io
    );
    expect(code).toBe(2);
    expect(out.written).toEqual({});
    expect(out.stderr).toContain('is the --snapshot file; refusing to overwrite an input');
  });

  it('a flag given twice is a usage error', async () => {
    const { io, out } = memoryIo({ 'snap.json': JSON.stringify(BARE) });
    const code = await runDensityCli(
      ['measure', '--snapshot', 'snap.json', '--role', 'buyer', '--role', 'supplier'],
      io
    );
    expect(code).toBe(2);
    expect(out.stderr).toContain('--role is given more than once');
  });

  it('--capture-out - is a usage error (stdout already carries the report)', async () => {
    const { io, out } = memoryIo({ 'snap.json': JSON.stringify(BARE) });
    const code = await runDensityCli(
      ['measure', '--snapshot', 'snap.json', '--role', 'buyer', '--capture-out', '-'],
      io
    );
    expect(code).toBe(2);
    expect(out.stderr).toContain('--capture-out takes a file path, not -');
  });

  it('the bin refuses --capture-out that is a hard link to --snapshot, and the snapshot is untouched', () => {
    const snap = join(dir, 'guarded.json');
    const alias = join(dir, 'guarded-alias.json');
    writeFileSync(snap, JSON.stringify(BARE));
    linkSync(snap, alias);
    const before = readFileSync(snap, 'utf8');
    const r = run(['measure', '--snapshot', snap, '--role', 'buyer', '--capture-out', alias]);
    expect(r.status).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('is the --snapshot file; refusing to overwrite an input');
    expect(readFileSync(snap, 'utf8')).toBe(before);
  }, 60_000);

  it('the bin refuses --capture-out naming the file standard input was redirected from', () => {
    const snap = join(dir, 'redirected.json');
    writeFileSync(snap, JSON.stringify(BARE));
    const before = readFileSync(snap, 'utf8');
    const fd = openSync(snap, 'r');
    try {
      const r = spawnSync(
        process.execPath,
        [BIN, 'measure', '--snapshot', '-', '--role', 'buyer', '--capture-out', snap],
        { encoding: 'utf8', stdio: [fd, 'pipe', 'pipe'], timeout: 60_000 }
      );
      expect(r.status).toBe(2);
      expect(r.stderr).toContain('is the --snapshot file; refusing to overwrite an input');
    } finally {
      closeSync(fd);
    }
    expect(readFileSync(snap, 'utf8')).toBe(before);
  }, 60_000);

  it('sameFileOnDisk sees a hard link to the snapshot as the snapshot', () => {
    const a = join(dir, 'linked-a.json');
    const b = join(dir, 'linked-b.json');
    writeFileSync(a, '{}');
    linkSync(a, b);
    expect(sameFileOnDisk(a, b)).toBe(true);
    expect(sameFileOnDisk(a, join(dir, 'bare.json'))).toBe(false);
    expect(sameFileOnDisk(a, join(dir, 'does-not-exist.json'))).toBe(false);
  });

  it('a missing snapshot file is a usage error naming it', async () => {
    const { io, out } = memoryIo({});
    const code = await runDensityCli(['measure', '--snapshot', 'gone.json', '--role', 'buyer'], io);
    expect(code).toBe(2);
    expect(out.stdout).toBe('');
    expect(out.stderr).toContain('--snapshot gone.json: ENOENT: gone.json');
  });
});

// The interruption of every verb is tested in density-cli.signal.test.ts.

describe('ui-bridge-density usage', () => {
  it('an unknown flag is a usage error: exit 2, named on stderr, nothing on stdout', () => {
    const r = run(['measure', '--snapshot', join(dir, 'bare.json'), '--role', 'buyer', '--colour']);
    expect(r.status).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('Unknown flag: --colour');
  }, 60_000);

  it('no argument is a usage error: exit 2 with the usage text', () => {
    const r = run([]);
    expect(r.status).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('a verb is required');
    expect(r.stderr).toContain('ui-bridge-density measure --snapshot <file|-> --role <role>');
  }, 60_000);

  it('measure without --role is a usage error', () => {
    const r = run(['measure', '--snapshot', join(dir, 'bare.json')]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('measure: --role is required');
  }, 60_000);

  it('a snapshot file that is not JSON is a usage error', () => {
    writeFileSync(join(dir, 'broken.json'), '{ not json');
    const r = run(['measure', '--snapshot', join(dir, 'broken.json'), '--role', 'buyer']);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('is not JSON');
  }, 60_000);

  it('a planning verb without its required flags is a usage error', () => {
    const r = run(['fit']);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('fit: --targets is required');
  }, 60_000);

  it('--version prints the package version', () => {
    const r = run(['--version']);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(`ui-bridge-density ${VERSION}\n`);
  }, 60_000);

  it('--help prints the usage on stdout and exits 0', () => {
    const r = run(['--help']);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('ui-bridge-density — reach per role');
  }, 60_000);
});

/** A page with a pinned header, a section holding a heading and a row, and a note with its own id. */
function structuredElement(
  id: string,
  tagName: string,
  xpath: string,
  rect: [number, number, number, number],
  textContent: string,
  position = 'static'
) {
  const [x, y, width, height] = rect;
  return {
    id,
    type: 'generic',
    tagName,
    category: 'content',
    identifier: { xpath },
    state: {
      visible: true,
      rect: { x, y, width, height, top: y, left: x, right: x + width, bottom: y + height },
      textContent,
      scrollWidth: width,
      clientWidth: width,
      computedStyles: { fontSize: '14px', lineHeight: '20px', position, overflow: 'visible' },
    },
  };
}

const STRUCTURED = {
  ...BARE,
  elements: [
    structuredElement(
      'app.header',
      'header',
      '/html/body/header',
      [0, 0, 360, 48],
      'Shop',
      'fixed'
    ),
    structuredElement(
      'app.orders',
      'section',
      '/html/body/main/section',
      [0, 60, 360, 200],
      'Open orders Order 4711'
    ),
    structuredElement(
      'app.orders.title',
      'h2',
      '/html/body/main/section/h2',
      [0, 60, 360, 28],
      'Open orders'
    ),
    structuredElement(
      'app.orders.open-1',
      'div',
      '/html/body/main/section/div',
      [0, 100, 360, 20],
      'Order 4711'
    ),
    structuredElement('app.note', 'p', '//*[@id="note"]', [0, 300, 360, 20], 'Synthetic note'),
  ],
};

describe('ui-bridge-density measure: the structure summary', () => {
  it('reports leaves, kinds by kindBy, blocks and the structureBy counts', () => {
    writeFileSync(join(dir, 'structured.json'), JSON.stringify(STRUCTURED));
    writeFileSync(
      join(dir, 'targets-classify.json'),
      JSON.stringify({
        schema: 'ui-bridge/density-targets@1',
        surface: '/',
        profile: 'audience_profile/synthetic@1',
        classify: [{ match: { idPrefix: 'app.orders.open-' }, kind: 'value' }],
        roles: [{ role: 'buyer', asks: [] }],
      })
    );
    const r = run([
      'measure',
      '--snapshot',
      join(dir, 'structured.json'),
      '--role',
      'buyer',
      '--targets',
      join(dir, 'targets-classify.json'),
    ]);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    const report = JSON.parse(r.stdout) as Report;
    const value = report.cells[0]!.observation.value as { structure: unknown };
    expect(value.structure).toEqual({
      structureResolved: true,
      // The note's xpath is its own id, which names no ancestor.
      structureBy: { xpath: 4, geometry: 1 },
      leaves: { count: 4, unknown: 0, geometryOwnChars: 0 },
      unattributedChars: 0,
      pins: { pinTopPx: 48, pinBottomPx: 0, usableHeightPx: 692, items: 1, unknown: 0 },
      kinds: {
        byBasis: {
          declared: { value: 1 },
          landmark: { chrome: 1 },
          role: { heading: 1, prose: 1 },
          'author-id': {},
          shape: {},
          other: {},
        },
        unresolvedRules: [],
      },
      blocks: {
        byBasis: { declared: 0, path: 1, heading: 0 },
        headingLevelUnknown: 0,
        shown: 1,
        total: 1,
        truncated: false,
        list: [
          {
            id: 'path:/html/body/main/section',
            by: 'path',
            members: 2,
            topPx: 60,
            heightPx: 48,
            pitchPx: null,
            parent: null,
          },
        ],
        unresolved: [],
        unblockedLeaves: 2,
      },
    });
  }, 60_000);
});

/** A list section: a filter above three rows, a pager below them, and a tab beside them. */
function listElement(
  id: string,
  tagName: string,
  xpath: string,
  rect: [number, number, number, number],
  textContent: string,
  extra: { category?: string; role?: string; ariaSelected?: boolean } = {}
) {
  const base = structuredElement(id, tagName, xpath, rect, textContent);
  return {
    ...base,
    category: extra.category ?? 'content',
    ...(extra.role !== undefined ? { role: extra.role } : {}),
    state: {
      ...base.state,
      ...(extra.ariaSelected !== undefined ? { ariaSelected: extra.ariaSelected } : {}),
    },
  };
}

const LIST = '/html/body/main/section';
const LISTED = {
  ...BARE,
  elements: [
    listElement('app.orders', 'section', LIST, [0, 60, 360, 400], ''),
    listElement('app.orders.state', 'select', `${LIST}/select`, [0, 60, 200, 28], 'All', {
      category: 'interactive',
      role: 'combobox',
    }),
    listElement('app.orders.list', 'ul', `${LIST}/ul`, [0, 100, 360, 120], ''),
    ...[1, 2, 3].map((k) =>
      listElement(
        `app.orders.row-${k}`,
        'li',
        `${LIST}/ul/li[${k}]`,
        [0, 100 + 40 * (k - 1), 360, 36],
        `Order ${k}`
      )
    ),
    listElement('app.orders.next', 'button', `${LIST}/nav/button`, [0, 240, 80, 28], 'Next', {
      category: 'interactive',
    }),
    listElement('app.tabs.closed', 'button', '/html/body/div/button', [0, 300, 90, 28], 'Closed', {
      category: 'interactive',
      role: 'tab',
      ariaSelected: false,
    }),
  ],
};

describe('ui-bridge-density measure: repeats and affordances', () => {
  it('reports repeats with their row quantities and each affordance with the rule that detected it', () => {
    writeFileSync(join(dir, 'listed.json'), JSON.stringify(LISTED));
    const r = run(['measure', '--snapshot', join(dir, 'listed.json'), '--role', 'buyer']);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    const report = JSON.parse(r.stdout) as Report;
    const value = report.cells[0]!.observation.value as { repeats: unknown; affordances: unknown };
    expect(value.repeats).toEqual({
      structureResolved: true,
      repeatKeysResolved: true,
      byBasis: { path: 1, geometry: 0 },
      shown: 1,
      total: 1,
      truncated: false,
      list: [
        {
          id: 'repeat:app.orders.row-1',
          by: 'path',
          parent: 'app.orders.list',
          tag: 'li',
          members: 3,
          rows: 3,
          perRow: 1,
          firstRow: { topPx: 100, bottomPx: 136 },
          lastRow: { topPx: 180, bottomPx: 216 },
          rowPitchPx: 40,
          linesBasis: 'estimated',
          linesPerRow: 1,
          rowTextPx: 20,
          rowFill: 0.5,
          rowsEstimated: 3,
          valuesPerRow: 0,
          widthFill: 1,
          rowsPerScreen: 18.5,
          rowsPerScreenBasis: 'measured',
          extentPx: 116,
          extentAtVolume: {
            unknown: 'no_expectation',
            reason: 'no row volume was declared (the budget names the rows each list is judged at)',
          },
          scope: 'block',
          // The state select is the finder, which also filters the list (reported once).
          finder: { id: 'app.orders.state', by: 'position', alsoFilters: true },
          renderedOf: {
            unknown: 'input_missing',
            reason:
              'a snapshot carries only the rows that are registered; how many exist is measured by the document walk',
          },
        },
      ],
    });
    const hides = {
      unknown: 'input_missing',
      reason:
        'what a control hides is measured by the document walk; a snapshot of registered elements does not carry it',
    };
    expect(value.affordances).toEqual({
      structureResolved: true,
      repeatKeysResolved: true,
      interactionsBasis: 'static',
      byKind: {
        disclosure: 0,
        tab: 1,
        menu: 0,
        search: 0,
        filter: 0,
        pager: 1,
        truncation: 0,
        abbreviation: 0,
      },
      byRule: { 'role-tab': 1, 'nav-after-repeat': 1 },
      abbreviationsUndetermined: 0,
      shown: 2,
      total: 2,
      truncated: false,
      list: [
        {
          kind: 'tab',
          rule: 'role-tab',
          id: 'app.tabs.closed',
          state: 'inactive',
          controls: null,
          repeat: null,
          recoverable: null,
          hides,
        },
        {
          kind: 'pager',
          rule: 'nav-after-repeat',
          id: 'app.orders.next',
          state: null,
          controls: null,
          repeat: 'repeat:app.orders.row-1',
          recoverable: null,
          hides,
          members: ['app.orders.next'],
        },
      ],
    });
  }, 60_000);
});

describe('measureDensityCell: repeats and affordances', () => {
  it('measure reports the repeat and each affordance with its rule, from the source', () => {
    const { report } = measureDensityCell(
      { snapshot: LISTED, role: 'buyer', fixture: null, targets: null },
      { id: 'sdk/density', version: '0.0.0-test', package: '@qontinui/ui-bridge-headless' }
    );
    const value = report.cells[0]!.observation as {
      value?: {
        repeats: { total?: number; list?: Array<{ id: string; rows: number }> };
        affordances: { list?: Array<{ id: string; rule: string }> };
      };
    };
    expect(value.value?.repeats.list?.map((r) => [r.id, r.rows])).toEqual([
      ['repeat:app.orders.row-1', 3],
    ]);
    expect(value.value?.affordances.list?.map((a) => [a.id, a.rule])).toEqual([
      ['app.tabs.closed', 'role-tab'],
      ['app.orders.next', 'nav-after-repeat'],
    ]);
  });
});

describe('measureDensityCell: Phase 4 follow-ups', () => {
  it('measure reads a definition list as one repeat of pairs and reports one pager per nav', () => {
    const DL = '/html/body/main/section';
    const snapshot = {
      ...BARE,
      elements: [
        ...[1, 2, 3].flatMap((k) => [
          listElement(
            `app.facts.term-${k}`,
            'dt',
            `${DL}/dl/dt[${k}]`,
            [0, 60 + 48 * (k - 1), 200, 20],
            `Term ${k}`
          ),
          listElement(
            `app.facts.def-${k}`,
            'dd',
            `${DL}/dl/dd[${k}]`,
            [40, 82 + 48 * (k - 1), 300, 20],
            `Definition ${k}`
          ),
        ]),
        ...[1, 2].map((k) =>
          listElement(
            `app.facts.pg-${k}`,
            'button',
            `${DL}/nav/button[${k}]`,
            [100 * (k - 1), 220, 80, 28],
            k === 1 ? 'Previous' : 'Next',
            {
              category: 'interactive',
            }
          )
        ),
      ],
    };
    const { report } = measureDensityCell(
      { snapshot, role: 'buyer', fixture: null, targets: null },
      { id: 'sdk/density', version: '0.0.0-test', package: '@qontinui/ui-bridge-headless' }
    );
    const value = report.cells[0]!.observation as {
      value?: {
        repeats: { list?: Array<{ id: string; tag: string; rows: number; members: number }> };
        affordances: { list?: Array<{ id: string; rule: string; members?: string[] }> };
      };
    };
    expect(value.value?.repeats.list?.map((r) => [r.id, r.tag, r.rows, r.members])).toEqual([
      ['repeat:app.facts.term-1', 'dt', 3, 6],
    ]);
    expect(
      value.value?.affordances.list
        ?.filter((a) => a.rule === 'nav-after-repeat')
        .map((a) => [a.id, a.members])
    ).toEqual([['app.facts.pg-1', ['app.facts.pg-1', 'app.facts.pg-2']]]);
  });
});

/** A page whose open order sits 40 px past the fold, under a promo article that answers nothing. */
function reachRow(id: string, xpath: string, y: number, h: number, text: string) {
  return {
    id,
    type: 'generic',
    tagName: xpath.endsWith('/p') ? 'p' : 'div',
    category: 'content',
    identifier: { xpath },
    text,
    state: {
      visible: true,
      rect: { x: 0, y, width: 360, height: h, top: y, left: 0, right: 360, bottom: y + h },
      textContent: text,
      scrollWidth: 360,
      clientWidth: 360,
      computedStyles: {
        fontSize: '14px',
        lineHeight: '20px',
        position: 'static',
        overflow: 'visible',
      },
    },
  };
}

const REACH_PAGE = {
  timestamp: 1763900000000,
  snapshotId: 'snap-synthetic-reach',
  viewport: {
    viewportWidth: 360,
    viewportHeight: 740,
    scrollX: 0,
    scrollY: 0,
    documentWidth: 360,
    documentHeight: 2000,
    container: 'viewport',
  },
  elements: [
    reachRow('app.promo.p', '/html/body/main/article/p', 60, 600, 'Synthetic promo'),
    reachRow('app.orders.open-1', '/html/body/main/section[1]/div', 760, 40, 'Order 4711'),
    reachRow('app.help.p', '/html/body/main/section[2]/p', 1500, 40, 'Synthetic help'),
  ],
  components: [],
};

const REACH_TARGETS = {
  schema: 'ui-bridge/density-targets@1',
  surface: '/',
  profile: 'audience_profile/synthetic@1',
  roles: [
    {
      role: 'buyer',
      asks: [
        {
          id: 'B1',
          rank: 1,
          weight: 5,
          kind: 'state',
          question: 'Which of my open orders need action today?',
          source: {
            doc: 'audience_profile/synthetic@1',
            quote: 'Buyers act on open orders daily.',
          },
          answer: { idPrefix: 'app.orders.open-' },
        },
        {
          id: 'B2',
          rank: 2,
          weight: 1,
          kind: 'lookup',
          question: 'What did I order last year?',
          source: { doc: 'audience_profile/synthetic@1', quote: 'Buyers look back now and then.' },
          answer: null,
        },
      ],
    },
  ],
};

interface ReachValue {
  role: {
    asks: Array<{
      id: string;
      state: string;
      first: {
        id: string;
        scrollPx: number;
        gestures: number;
        interactions: number;
        actions: number;
      } | null;
    }>;
    answeredAt: Array<{ k: number; lo: number; hi: number }>;
    unanswered: string[];
  };
  bases: { interactionsBasis: string };
  unclaimed: { list: Array<{ block: string; firstScreenPx: number; displacementPx: number }> };
  blocks: { list: Array<{ id: string; invariance: unknown }> };
}

describe('ui-bridge-density measure: reach per ask (Phase 5)', () => {
  function memoryIo(files: Record<string, string>) {
    const out = { stdout: '', stderr: '' };
    const io: DensityCliIo = {
      readFile: (p) => {
        const text = files[p];
        if (text === undefined) throw new Error(`ENOENT: ${p}`);
        return text;
      },
      readStdin: async () => '',
      writeFile: () => {},
      stdout: (t) => {
        out.stdout += t;
      },
      stderr: (t) => {
        out.stderr += t;
      },
    };
    return { io, out };
  }

  it('--targets reports per-ask reach, answeredAt intervals, the unanswered asks and the unclaimed blocks', () => {
    writeFileSync(join(dir, 'reach.json'), JSON.stringify(REACH_PAGE));
    writeFileSync(join(dir, 'reach-targets.json'), JSON.stringify(REACH_TARGETS));
    const r = run([
      'measure',
      '--snapshot',
      join(dir, 'reach.json'),
      '--role',
      'buyer',
      '--targets',
      join(dir, 'reach-targets.json'),
    ]);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    const report = JSON.parse(r.stdout) as Report;
    const v = report.cells[0]!.observation.value as ReachValue;
    expect(v.bases.interactionsBasis).toBe('static');
    // The order's first line ends at 780, 40 px past the 740 px fold: one gesture.
    expect(v.role.asks.map((a) => [a.id, a.state, a.first])).toEqual([
      [
        'B1',
        'rendered',
        expect.objectContaining({
          id: 'app.orders.open-1',
          scrollPx: 40,
          gestures: 1,
          interactions: 0,
          actions: 1,
        }),
      ],
      ['B2', 'unanswered', null],
    ]);
    expect(v.role.answeredAt).toEqual([
      { k: 0, lo: 0, hi: 0 },
      { k: 1, lo: 5 / 6, hi: 5 / 6 },
      { k: 2, lo: 5 / 6, hi: 5 / 6 },
      { k: 3, lo: 5 / 6, hi: 5 / 6 },
    ]);
    expect(v.role.unanswered).toEqual(['B2']);
    // The promo fills 600 px of the first screen, answers nothing, and costs
    // B1 (weight 5 of 6) its 40 px of scroll.
    expect(v.unclaimed.list).toEqual([
      { block: 'path:/html/body/main/article', firstScreenPx: 600, displacementPx: (5 * 40) / 6 },
    ]);
    expect(report.next).toEqual(['review-targets']);
  }, 60_000);

  it('--capture measures saved captures, one cell each, and reads invariance across them', () => {
    const outs = ['a', 'b'].map((fixture) => {
      const out = join(dir, `reach-capture-${fixture}.json`);
      const w = run([
        'measure',
        '--snapshot',
        join(dir, 'reach.json'),
        '--role',
        'buyer',
        '--fixture',
        fixture,
        '--targets',
        join(dir, 'reach-targets.json'),
        '--capture-out',
        out,
      ]);
      expect(w.status).toBe(0);
      return out;
    });
    const r = run([
      'measure',
      '--capture',
      outs[0]!,
      '--capture',
      outs[1]!,
      '--targets',
      join(dir, 'reach-targets.json'),
    ]);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    const report = JSON.parse(r.stdout) as Report;
    expect(report.cells.map((c) => c.cell)).toEqual([
      { role: 'buyer', viewport: { width: 360, height: 740 }, fixture: 'a' },
      { role: 'buyer', viewport: { width: 360, height: 740 }, fixture: 'b' },
    ]);
    const v = report.cells[0]!.observation.value as ReachValue;
    expect(v.blocks.list.map((b) => [b.id, b.invariance])).toEqual([
      ['path:/html/body/main/article', { identical: 2, of: 2, across: ['fixture'] }],
      ['path:/html/body/main/section[1]', { identical: 2, of: 2, across: ['fixture'] }],
      ['path:/html/body/main/section[2]', { identical: 2, of: 2, across: ['fixture'] }],
    ]);
    expect(v.role.answeredAt[1]).toEqual({ k: 1, lo: 5 / 6, hi: 5 / 6 });
  }, 60_000);

  it('--capture with --snapshot or --role is a usage error', async () => {
    for (const extra of [
      ['--snapshot', 'x.json'],
      ['--role', 'buyer'],
    ]) {
      const { io, out } = memoryIo({});
      const code = await runDensityCli(['measure', '--capture', 'c.json', ...extra], io);
      expect(code).toBe(2);
      expect(out.stdout).toBe('');
      expect(out.stderr).toContain(`${extra[0]} is not taken with --capture`);
    }
  });

  it('the same --capture twice is a usage error', async () => {
    const { io, out } = memoryIo({});
    const code = await runDensityCli(['measure', '--capture', 'c.json', '--capture', 'c.json'], io);
    expect(code).toBe(2);
    expect(out.stderr).toContain('--capture c.json is given more than once');
  });

  it('one capture file named twice by two spellings is a usage error', async () => {
    const { io, out } = memoryIo({});
    const code = await runDensityCli(
      ['measure', '--capture', 'c.json', '--capture', './sub/../c.json'],
      io
    );
    expect(code).toBe(2);
    expect(out.stderr).toContain(
      '--capture ./sub/../c.json names the same file as --capture c.json'
    );
    expect(out.stdout).toBe('');
  });

  it('two captures the host reports as one file (a link) are a usage error', async () => {
    const { io, out } = memoryIo({});
    const linked: DensityCliIo = { ...io, sameFile: (a, b) => a !== b };
    const code = await runDensityCli(
      ['measure', '--capture', 'a.json', '--capture', 'b.json'],
      linked
    );
    expect(code).toBe(2);
    expect(out.stderr).toContain('--capture b.json names the same file as --capture a.json');
  });

  it('a capture file that is not a capture is a usage error naming the problem', async () => {
    const { io, out } = memoryIo({ 'c.json': JSON.stringify({ schema: 'nope' }) });
    const code = await runDensityCli(['measure', '--capture', 'c.json'], io);
    expect(code).toBe(2);
    expect(out.stderr).toContain('--capture c.json is not a valid capture file:');
    expect(out.stderr).toContain('$.schema');
  });
});

describe('measureDensityCell: reach per ask (Phase 5)', () => {
  it('measureDensityCell reports per-ask reach, answeredAt intervals, the unanswered asks and the unclaimed blocks', () => {
    const targets = parseDensityTargets(REACH_TARGETS);
    if (!targets.ok) throw new Error(JSON.stringify(targets.problems));
    const { report } = measureDensityCell(
      { snapshot: REACH_PAGE, role: 'buyer', fixture: null, targets: targets.value },
      { id: 'sdk/density', version: '0.0.0-test', package: '@qontinui/ui-bridge-headless' }
    );
    const obs = report.cells[0]!.observation;
    if (obs.status !== 'measured') throw new Error(`expected measured, got ${obs.status}`);
    const v = obs.value;
    expect(v.bases.interactionsBasis).toBe('static');
    expect(
      v.role!.asks.map((a) => [a.id, a.state, a.first?.scrollPx ?? null, a.first?.actions ?? null])
    ).toEqual([
      ['B1', 'rendered', 40, 1],
      ['B2', 'unanswered', null, null],
    ]);
    expect(v.role!.answeredAt).toEqual([
      { k: 0, lo: 0, hi: 0 },
      { k: 1, lo: 5 / 6, hi: 5 / 6 },
      { k: 2, lo: 5 / 6, hi: 5 / 6 },
      { k: 3, lo: 5 / 6, hi: 5 / 6 },
    ]);
    expect(v.role!.unanswered).toEqual(['B2']);
    expect(v.unclaimed!.list).toEqual([
      { block: 'path:/html/body/main/article', firstScreenPx: 600, displacementPx: (5 * 40) / 6 },
    ]);
    expect(v.possiblyUnclaimed!.list).toEqual([]);
  });
});

/**
 * A stand-in stderr whose reader is gone: every write fails. `mode` says how
 * the failure reaches the run — an EPIPE `error` event that arrives before the
 * write's own callback (which then never comes), or a write that throws.
 */
function closedStderr(mode: 'epipe-event' | 'throws'): DensityCliStream & { lines: string[] } {
  const listeners: Array<(err: NodeJS.ErrnoException) => void> = [];
  const lines: string[] = [];
  return {
    lines,
    write(text: string) {
      lines.push(text);
      if (mode === 'throws') {
        throw Object.assign(new Error('write after end'), { code: 'ERR_STREAM_DESTROYED' });
      }
      queueMicrotask(() => {
        const err = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
        for (const l of listeners) l(err);
      });
      return false;
    },
    on(_event: 'error', listener: (err: NodeJS.ErrnoException) => void) {
      listeners.push(listener);
    },
  };
}

/** A stdout that accepts every write at once. */
function openStdout(): DensityCliStream {
  return {
    write(_text: string, done?: (err?: Error | null) => void) {
      if (done) queueMicrotask(() => done(null));
      return true;
    },
    on() {},
  };
}

/** A host whose run fails with a bug, over `stderr`; `exits` records every exit asked for. */
function failingHost(stderr: DensityCliStream): { host: DensityCliHost; exits: number[] } {
  const exits: number[] = [];
  const host: DensityCliHost = {
    argv: ['measure', '--snapshot', 'x.json', '--role', 'buyer'],
    trace: false,
    stdout: openStdout(),
    stderr,
    onSignal: () => {},
    exit: (code) => {
      exits.push(code);
    },
    setExitCode: () => {},
    io: {
      readFile: () => '',
      readStdin: () => Promise.resolve(''),
      writeFile: () => {},
    },
    run: () => Promise.reject(new Error('synthetic bug in the run')),
  };
  return { host, exits };
}

describe('ui-bridge-density: an internal error with stderr closed', () => {
  it('an internal error exits 1 when stderr reports EPIPE before the write completes', async () => {
    const stderr = closedStderr('epipe-event');
    const { host, exits } = failingHost(stderr);
    await runDensityCliProcess(host);
    await new Promise((r) => setTimeout(r, 0));
    expect(stderr.lines[0]).toContain('ui-bridge-density: internal error: ');
    expect(exits[0]).toBe(1);
  });

  it('an internal error exits 1 when the write to a closed stderr throws', async () => {
    const stderr = closedStderr('throws');
    const { host, exits } = failingHost(stderr);
    await runDensityCliProcess(host);
    await new Promise((r) => setTimeout(r, 0));
    expect(exits).toEqual([1]);
  });
});

describe('ui-bridge-density: the verb list', () => {
  it('the CLI verb list is the density core list, vendored, not a second literal', () => {
    // One list (plan D4): the bin exports the vendored core's own array.
    expect(DENSITY_CLI_VERBS).toBe(CORE_DENSITY_CLI_VERBS);
    expect([...DENSITY_CLI_VERBS]).toEqual([
      'init',
      'lint',
      'measure',
      'assert',
      'plan',
      'fit',
      'diff',
    ]);
  });
});

/** A stderr that accepts and completes every write, keeping what it was given. */
function recordingStderr(): DensityCliStream & { lines: string[] } {
  const lines: string[] = [];
  return {
    lines,
    write(text: string, done?: (err?: Error | null) => void) {
      lines.push(text);
      if (done) queueMicrotask(() => done(null));
      return true;
    },
    on() {},
  };
}

describe('ui-bridge-density: internal-error lines are redacted', () => {
  it('the internal-error stack line redacts a token in the error', async () => {
    const stderr = recordingStderr();
    const { host, exits } = failingHost(stderr);
    host.run = () =>
      Promise.reject(new Error('dial wss://relay.example/ws?token=opaque1&tab=t1 failed'));
    await runDensityCliProcess(host);
    await new Promise((r) => setTimeout(r, 0));
    expect(stderr.lines[0]).toContain('wss://relay.example/ws?token=<redacted>&tab=t1');
    expect(stderr.lines[0]).not.toContain('opaque1');
    expect(exits).toEqual([1]);
  });

  it('the internal-error stdout line redacts a token in the stream error', async () => {
    const stderr = recordingStderr();
    const stdoutListeners: Array<(err: NodeJS.ErrnoException) => void> = [];
    const { host, exits } = failingHost(stderr);
    host.stdout = {
      write: () => true,
      on(_event: 'error', listener: (err: NodeJS.ErrnoException) => void) {
        stdoutListeners.push(listener);
      },
    };
    // The run never settles; the stdout error is what ends it.
    host.run = () => new Promise<number>(() => {});
    void runDensityCliProcess(host);
    const err = Object.assign(new Error('write to Authorization: Bearer opaque123 failed'), {
      code: 'EBADF',
    });
    for (const l of stdoutListeners) l(err);
    await new Promise((r) => setTimeout(r, 0));
    expect(stderr.lines[0]).toBe(
      'ui-bridge-density: internal error: stdout: write to Authorization: Bearer <redacted> failed\n'
    );
    expect(exits).toEqual([1]);
  });

  it('a throw while registering the signal handlers is reported redacted and exits 1', async () => {
    const stderr = recordingStderr();
    const { host, exits } = failingHost(stderr);
    host.onSignal = () => {
      throw new Error('register via wss://relay.example/ws?token=opaque9&tab=t1 failed');
    };
    // Unfixed, the setup throw rejects the bin's void-ed promise and Node
    // prints the raw stack, token included.
    await expect(runDensityCliProcess(host)).resolves.toBeUndefined();
    await new Promise((r) => setTimeout(r, 0));
    expect(stderr.lines[0]).toContain('ui-bridge-density: internal error: ');
    expect(stderr.lines[0]).toContain('wss://relay.example/ws?token=<redacted>&tab=t1');
    expect(stderr.lines[0]).not.toContain('opaque9');
    expect(exits).toEqual([1]);
  });
});
