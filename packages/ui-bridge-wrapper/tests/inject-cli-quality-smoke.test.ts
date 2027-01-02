/**
 * Real Chromium: `evaluateQuality` scores a page by what it paints, not by
 * which elements have an entry, read end to end through the functions
 * `ui-bridge-inject --exec` runs.
 *
 * Pages come in pairs that look the same to a reader and must score alike, and
 * beside each pair stands a page with a real fault that must still be found.
 *
 * The in-page runtime is `@qontinui/ui-bridge`'s built injected bundle, so this
 * reads `packages/ui-bridge/dist` — build first.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createTransport } from '../src/create-transport.js';
import { buildTransportOptions, executeActions, parseArgs } from '../src/inject-cli.js';
import { chromiumAvailable } from '../../../test-support/chromium-gate.mjs';

const PLAYWRIGHT_AVAILABLE = chromiumAvailable();

interface PageOptions {
  /** The name of a row has no `data-testid`, so it gets no entry. */
  nameWithoutEntry?: boolean;
  /** Style of the fourth text of each row. */
  fourth?: string;
  /** Style of a row, by its index. */
  row?: (index: number) => string;
  /** Background, surface, border, text and muted text. */
  greys?: readonly [string, string, string, string, string];
  /** One filled button per colour. */
  accents?: readonly string[];
}

const TRUE_GREYS = ['#0a0a0a', '#171717', '#262626', '#fafafa', '#a3a3a3'] as const;
const SLATE = ['#09090b', '#0f172a', '#1f2937', '#f9fafb', '#9ca3af'] as const;
const NAMES = ['Alpha', 'A considerably longer name', 'Third one', 'A name of medium length'];

/** Four rows of five texts, 8 px apart. */
function listPage(options: PageOptions): string {
  const { nameWithoutEntry, fourth = '', row = () => '', greys = TRUE_GREYS } = options;
  const [background, surface, border, text, muted] = greys;
  const rows = NAMES.map((name, i) => {
    const cell = (what: string, content: string, style = '') =>
      `<span data-testid="${what}-${i}" style="${style}">${content}</span>`;
    return `<div class="row" data-testid="row-${i}" style="${row(i)}">${[
      cell('count', `${i + 1}/4`),
      nameWithoutEntry ? `<span>${name}</span>` : cell('name', name),
      cell('state', 'open'),
      cell('when', `${i + 2}h ago`, fourth),
      cell('end', 'end', `color: ${muted}`),
    ].join('')}</div>`;
  });
  const buttons = (options.accents ?? []).map(
    (accent) => `<button style="background: ${accent}; color: #fff">Go</button>`
  );
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>List</title><style>
    body { margin: 0; font: 14px/20px sans-serif; background: ${background}; color: ${text} }
    .row { display: flex; align-items: center; gap: 8px; height: 80px; padding: 0 12px;
           white-space: nowrap; background: ${surface}; border: 1px solid ${border} }
    button { border: 0; padding: 6px 12px }
  </style></head><body><h1>Entries</h1>
  <section data-testid="list">${rows.join('')}</section>${buttons.join(' ')}</body></html>`;
}

/** Thirty lines in a pane of this height. The button has an entry on each page. */
function linesPage(height: string, line: (index: number) => string): string {
  const lines = Array.from({ length: 30 }, (_, i) => `<div>${line(i)}</div>`);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Log</title><style>
    body { margin: 0; font: 14px/20px sans-serif }
  </style></head><body><h1>Log</h1>
  <div style="height: ${height}; overflow: auto">${lines.join('')}</div>
  <button>Clear</button></body></html>`;
}

const PAGES: Record<string, string> = {
  'name-with-entry': listPage({}),
  'name-without-entry': listPage({ nameWithoutEntry: true }),
  'group-pushed-right': listPage({ fourth: 'margin-left: auto' }),
  'one-gap-of-24': listPage({ fourth: 'margin-left: 16px' }),
  'one-gap-of-24-beside-no-entry': listPage({
    nameWithoutEntry: true,
    fourth: 'margin-left: 16px',
  }),
  'rows-moved': listPage({ row: (i) => `margin-left: ${11 * i}px` }),
  'greys-two-accents': listPage({ accents: ['#f59e0b', '#dc2626'] }),
  'slate-two-accents': listPage({ greys: SLATE, accents: ['#f59e0b', '#dc2626'] }),
  'slate-three-accents': listPage({ greys: SLATE, accents: ['#f59e0b', '#dc2626', '#16a34a'] }),
  'slate-four-accents': listPage({
    greys: SLATE,
    accents: ['#f59e0b', '#dc2626', '#16a34a', '#2563eb'],
  }),
  'pane-with-entries': linesPage('100px', (i) => `<div data-testid="line-${i}">Line ${i}</div>`),
  'pane-without-entries': linesPage('100px', (i) => `<div>Line ${i}</div>`),
  'texts-with-links': linesPage('auto', (i) => `<a href="#${i}">Line ${i}</a> was changed`),
  'texts-without-links': linesPage('auto', (i) => `<u>Line ${i}</u> was changed`),
};

interface Metric {
  metricId: string;
  score: number | null;
  findings: Array<{ message: string }>;
  rawData?: Record<string, unknown>;
}

let server: Server;

beforeAll(async () => {
  server = createServer((req, res) => {
    const page = PAGES[(req.url ?? '').slice(1)];
    res.writeHead(page ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(page ?? '');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** The report of one page, by metric id. */
async function evaluate(page: keyof typeof PAGES): Promise<Map<string, Metric>> {
  const { port } = server.address() as AddressInfo;
  const args = parseArgs([
    ...['--url', `http://127.0.0.1:${port}/${page}`, '--viewport', '1280x800'],
    ...['--exec', 'evaluateQuality {}', '--quiet'],
  ]);
  const transport = createTransport({ kind: 'injected', options: buildTransportOptions(args) });
  const results: unknown[] = [];
  try {
    await transport.ready();
    await executeActions(
      transport,
      args.execActions,
      () => null,
      (line) => results.push('result' in line ? line.result : line)
    );
  } finally {
    await transport.close().catch(() => {});
  }
  const { metrics } = results[0] as { metrics: Metric[] };
  return new Map(metrics.map((m) => [m.metricId, m]));
}

/** The metrics of how full the window is, and where. */
const WINDOW_METRICS = [
  'elementDensity',
  'whitespaceRatio',
  'viewportUtilization',
  'localDensityBalance',
  'horizontalBalance',
  'verticalBalance',
];

function expectAlike(a: Map<string, Metric>, b: Map<string, Metric>, metrics: string[]): void {
  for (const id of metrics) {
    // No score on both pages would be no proof.
    const [one, other] = [a, b].map((report) => report.get(id)?.score ?? NaN);
    expect(Math.abs(one - other), `${id}: ${one} and ${other}`).toBeLessThan(5);
  }
}

describe.skipIf(!PLAYWRIGHT_AVAILABLE)('evaluateQuality in Chromium', { timeout: 60_000 }, () => {
  it('a name without an entry changes no score', async () => {
    const [known, unknown] = await Promise.all([
      evaluate('name-with-entry'),
      evaluate('name-without-entry'),
    ]);
    expect(unknown.get('spacingConsistency')).toMatchObject({ score: 100, findings: [] });
    expectAlike(known, unknown, ['spacingConsistency', 'containerEfficiency', ...WINDOW_METRICS]);
  });

  it('a pane counts as far as it shows its lines, with or without entries', async () => {
    const [known, unknown] = await Promise.all([
      evaluate('pane-with-entries'),
      evaluate('pane-without-entries'),
    ]);
    expectAlike(known, unknown, WINDOW_METRICS);
    // Five lines of 20 px and the heading, in a window of 800 px.
    expect(known.get('elementDensity')?.rawData?.coverage).toBeLessThan(0.2);
  });

  it('a link in a text, which has an entry, changes no score of the window', async () => {
    const [links, none] = await Promise.all([
      evaluate('texts-with-links'),
      evaluate('texts-without-links'),
    ]);
    expectAlike(links, none, WINDOW_METRICS);
    expect(links.get('elementDensity')?.rawData?.containerCount).toBeGreaterThanOrEqual(30);
  });

  it('free space between two groups is a layout, a wider gap is not', async () => {
    const [free, uneven, besideNoEntry] = await Promise.all([
      evaluate('group-pushed-right'),
      evaluate('one-gap-of-24'),
      evaluate('one-gap-of-24-beside-no-entry'),
    ]);
    expect(free.get('spacingConsistency')).toMatchObject({
      score: 100,
      findings: [],
      rawData: { freeSpaces: 4, notMeasured: {} },
    });
    for (const report of [uneven, besideNoEntry]) {
      expect(report.get('spacingConsistency')).toMatchObject({
        score: 42,
        findings: [{ message: expect.stringContaining('in 4 of 4 row(s)') }],
      });
    }
  });

  it('a list whose columns do not line up is still found', async () => {
    const spacing = (await evaluate('rows-moved')).get('spacingConsistency');
    expect(spacing?.score).toBeLessThan(60);
    expect(spacing?.findings[0].message).toContain('misaligned');
  });

  it('slate is a grey, a third and a fourth accent are not', async () => {
    const [greys, slate, three, four] = await Promise.all([
      evaluate('greys-two-accents'),
      evaluate('slate-two-accents'),
      evaluate('slate-three-accents'),
      evaluate('slate-four-accents'),
    ]);
    const harmony = (report: Map<string, Metric>) => {
      const metric = report.get('colorHarmony');
      return [metric?.score, metric?.rawData?.distinctHues];
    };
    expect(harmony(greys)).toEqual([100, 2]);
    expect(harmony(slate)).toEqual([100, 2]);
    expect(harmony(three)).toEqual([30, 3]);
    expect(harmony(four)).toEqual([70, 4]);
  });
});
