/**
 * Real Chromium: `pageHealth` calls a page broken only when the page itself says
 * so, read end to end through the functions `ui-bridge-inject --exec` runs.
 *
 * Words of failure stand in the content of healthy pages, and a failure stands
 * beside sidebars, forms and lines of help. Only a browser lays these out.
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

const many = (one: (index: number) => string, n = 14) =>
  Array.from({ length: n }, (_, i) => one(i)).join('');
const rows = (text: string) => many((i) => `<div class="row">Request ${i}: ${text}</div>`);
const main = (html: string) => `<main><h1>Requests</h1>${html}</main>`;
const again = '<button>Try again</button>';
const failed = `<p>We couldn't load the requests.</p>${again}`;
const table = (body: string) =>
  `<table><thead><tr><th>Name</th><th>State</th></tr></thead><tbody>${body}</tbody></table>`;
const sidebar = (html: string) =>
  `<div style="display: flex; height: 100vh"><div style="width: 240px"><div>Acme</div><ul>${many(
    (i) => `<li><a href="#${i}">A section with a long name ${i}</a></li>`
  )}</ul></div><div style="flex: 1">${html}</div></div>`;

interface Case {
  html: string;
  severity: 'OK' | 'WARNING' | 'CRITICAL';
  errors?: string[];
  loading?: string[];
}

const CASES: Record<string, Case> = {
  // The content speaks.
  'calm rows': { html: main(rows('a new date is agreed')), severity: 'OK' },
  'rows that mention a failure': {
    html: main(rows('the supplier could not deliver')),
    severity: 'OK',
  },
  'rows that read like an error message': {
    html: main(many(() => '<div class="row">We couldn\'t reach the supplier</div>')),
    severity: 'OK',
  },
  'such rows in a live region': {
    html: main(`<div aria-live="polite">${many((i) => `<div>Failed to send ${i}</div>`)}</div>`),
    severity: 'OK',
  },
  'rows built as buttons': {
    html: main(
      many((i) => `<button class="row"><i>Order ${i}</i><i>Failed to arrive</i></button>`, 4)
    ),
    severity: 'OK',
  },
  'a heading over a list': {
    html: main(`<h2>Failed to arrive</h2>${rows('a new date')}`),
    severity: 'OK',
  },
  'a table with a status in each row': {
    html: main(
      table(many((i) => `<tr><td>${i}</td><td><b role="status">Failed to arrive</b></td></tr>`))
    ),
    severity: 'OK',
  },
  'an article': {
    html: main(
      many(
        (i) => `<p>Rule ${i}: the supplier makes an exception when the truck could not come.</p>`,
        6
      )
    ),
    severity: 'OK',
  },
  'a log': {
    html: main(many((i) => `<pre>09:0${i} exception in step ${i}, step skipped</pre>`, 4)),
    severity: 'OK',
  },
  'words for loading and empty': {
    html: main(rows('starting price 12, the box is empty')),
    severity: 'OK',
  },
  'spans that are boxes of their own': {
    html: `<div style="display: flex; flex-direction: column"><span>Parcel 1 is here</span>
      <span>The supplier could not deliver</span><span>Parcel 3 is here</span></div>${again}`,
    severity: 'OK',
  },
  'an alert that is not shown': {
    html: main(
      `${rows('a new date')}<div role="alert" style="display: none">An error occurred</div>`
    ),
    severity: 'OK',
  },
  'a calm status': {
    html: main(`<div role="status">3 requests loaded.</div>${rows('a new date')}`),
    severity: 'OK',
  },
  // The page speaks.
  'an alert alone': {
    html: main(`<div role="alert">${failed}</div>`),
    severity: 'CRITICAL',
    errors: ["We couldn't load the requests."],
  },
  'a sentence alone, in inline tags': {
    html: main(`<p>We <b>couldn’t</b> load <a href="#">the requests</a>.</p>`),
    severity: 'CRITICAL',
    errors: ['We couldn’t load the requests.'],
  },
  'a sentence beside a sidebar without a landmark': {
    html: sidebar(`<h1>Requests</h1>${failed}`),
    severity: 'CRITICAL',
    errors: ["We couldn't load the requests."],
  },
  'a sentence in <main> beside a sidebar': {
    html: sidebar(main(failed)),
    severity: 'CRITICAL',
    errors: ["We couldn't load the requests."],
  },
  'an error page with lines of help': {
    html: `<h1>Something went wrong</h1><p>Our team has been notified.</p>
      <p>Reload the page or contact support.</p><button>Reload</button>`,
    severity: 'CRITICAL',
    errors: ['Something went wrong'],
  },
  'a table whose only row speaks': {
    html: main(`${table('<tr><td colspan="2">Couldn\'t load the requests</td></tr>')}${again}`),
    severity: 'CRITICAL',
    errors: ["Couldn't load the requests"],
  },
  'an alert over a list': {
    html: main(`<div role="alert">An error occurred.</div>${rows('a new date')}`),
    severity: 'WARNING',
    errors: ['An error occurred.'],
  },
  'an alert over a form': {
    html: main(
      `<div role="alert">We couldn't sign you in.</div><input aria-label="Name"><button>Go</button>`
    ),
    severity: 'WARNING',
    errors: ["We couldn't sign you in."],
  },
  'a sentence beside an empty router outlet': {
    html: main(`<router-outlet></router-outlet><p>Failed to load the orders</p>${again}`),
    severity: 'CRITICAL',
    errors: ['Failed to load the orders'],
  },
  'an alert over a narrow list at the left edge': {
    html: `<h1>Orders</h1><div role="alert">An error occurred.</div>
      <div style="width: 400px">${rows('a new date')}</div>`,
    severity: 'WARNING',
    errors: ['An error occurred.'],
  },
  'a toast made of list items': {
    html: `${main(rows('a new date'))}<section aria-live="polite"><ol><li>Couldn't save it</li></ol></section>`,
    severity: 'WARNING',
    errors: ["Couldn't save it"],
  },
  'nothing but "Loading…"': {
    html: main(`<p>Loading…</p>${again}`),
    severity: 'WARNING',
    loading: ['Loading…'],
  },
};

const NAMES = Object.keys(CASES);

let server: Server;

beforeAll(async () => {
  server = createServer((req, res) => {
    const found = CASES[NAMES[Number((req.url ?? '').slice(1))] ?? ''];
    res.writeHead(found ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Requests</title><style>
        body { margin: 0; font: 14px/20px sans-serif } main { padding: 24px }
        .row { display: flex; gap: 8px; height: 40px } i { display: block }
      </style></head><body><nav><button>Home</button></nav>${found?.html ?? ''}</body></html>`
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
});

interface Finding {
  check: string;
  severity: string;
  data: Record<string, unknown>;
}

async function textSignals(name: string): Promise<Finding | undefined> {
  const { port } = server.address() as AddressInfo;
  const args = parseArgs([
    ...['--url', `http://127.0.0.1:${port}/${NAMES.indexOf(name)}`, '--viewport', '1280x800'],
    ...['--exec', 'pageHealth {}', '--quiet'],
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
  const { value } = results[0] as { value: { findings: Finding[] } };
  return value.findings.find((f) => f.check === 'text_signals');
}

describe.skipIf(!PLAYWRIGHT_AVAILABLE)('pageHealth in Chromium', { timeout: 120_000 }, () => {
  it.concurrent.each(NAMES)('%s', async (name) => {
    const { severity, errors = [], loading = [] } = CASES[name];
    expect(await textSignals(name), name).toMatchObject({
      severity,
      data: { errors, loading, not_told: null },
    });
  });
});
