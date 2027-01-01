import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTransport } from '../src/create-transport.js';
import type { InjectedContext } from '../src/transports/injected.js';
import { chromiumAvailable } from '../../../test-support/chromium-gate.mjs';

/**
 * Real Chromium: an idle wait ends after the answer arrived, not at its headers.
 *
 * The end of a body is the browser's own Resource Timing entry, which no jsdom test
 * has. Each case opens a page that asks for an answer, waits for idle, and compares
 * what the page then shows with what the server had sent.
 */

const PLAYWRIGHT_AVAILABLE = chromiumAvailable();

interface Plan {
  method: 'GET' | 'POST';
  type: string;
  /** What the server sends, and how long it waits before each part. */
  parts: ReadonlyArray<readonly [delayMs: number, text: string]>;
  /** Ask while the page loads, rather than when told to. Answered once the wait runs. */
  onLoad?: boolean;
  /** Mark the output busy until the answer is complete. */
  busy?: boolean;
  /** Ask the same address again while the answer arrives, and abort that. */
  asksAgain?: boolean;
  /** Never read the answer. */
  unread?: boolean;
  /** Written behind the address when it is asked. */
  fragment?: string;
  /** Load the answer with `<link rel="preload">` first. */
  preload?: boolean;
}

/** Later than a wait that does not know of the answer needs to end (two times 500 ms). */
const FIRST_WORD_MS = 2_000;
const words = (n: number, everyMs: number): Array<[number, string]> =>
  Array.from({ length: n }, (_, i) => [i === 0 ? FIRST_WORD_MS : everyMs, `w${i} `]);
const sse = (parts: Plan['parts']): Plan['parts'] =>
  parts.map(([delay, text]) => [delay, `data: ${text}\n\n`]);

const STREAM = { method: 'POST', type: 'application/x-ndjson' } as const;
const PLANS: Record<string, Plan> = {
  words: { ...STREAM, parts: words(12, 200) },
  pause: {
    ...STREAM,
    parts: [
      [100, 'before '],
      [3_000, 'after'],
    ],
  },
  'post-event-stream': { method: 'POST', type: 'text/event-stream', parts: sse(words(8, 200)) },
  'asks-again': { ...STREAM, parts: words(12, 200), asksAgain: true },
  'on-load': { ...STREAM, parts: words(6, 200), onLoad: true },
  json: { method: 'GET', type: 'application/json', parts: [[0, '{"ok":true}']] },
  fragment: { method: 'GET', type: 'application/json', parts: [[0, '{}']], fragment: '#top' },
  preload: { method: 'GET', type: 'application/json', parts: [[0, '{}']], preload: true },
  'preload-slow': { ...STREAM, method: 'GET', parts: words(6, 200), preload: true, onLoad: true },
  // These two last longer than the wait's timeout: waiting for them would reject it.
  unread: { ...STREAM, parts: words(90, 200), unread: true },
  feed: {
    method: 'GET',
    type: 'text/event-stream',
    parts: sse([
      [18_000, 'late '],
      [1_000, 'later'],
    ]),
  },
  'busy-feed': {
    method: 'GET',
    type: 'text/event-stream',
    parts: sse(words(12, 200)),
    busy: true,
  },
};

const pageHtml = (name: string, plan: Plan): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${name}</title>${
  plan.preload ? `<link rel="preload" as="fetch" crossorigin href="/answer/${name}">` : ''
}</head>
<body><main><button type="button" id="ask">Ask</button><p id="out"${
  plan.busy ? ' aria-busy="true"' : ''
}></p></main>
<script>
  window.ask = async function () {
    var out = document.getElementById('out');
    var response = await fetch('/answer/${name}${plan.fragment ?? ''}', { method: '${plan.method}' });
    if (${Boolean(plan.asksAgain)}) {
      var second = new AbortController();
      fetch('/answer/${name}', { method: '${plan.method}', signal: second.signal }).catch(function () {});
      setTimeout(function () { second.abort(); }, 300);
    }
    if (${Boolean(plan.unread)}) return;
    var reader = response.body.getReader(), decoder = new TextDecoder();
    for (;;) {
      var part = await reader.read();
      if (part.done) break;
      out.textContent += decoder.decode(part.value, { stream: true });
    }
    out.removeAttribute('aria-busy');
  };
  if (${Boolean(plan.onLoad)}) window.ask();
</script></body></html>`;

/** Of the page under test: what its answer is held until. */
let waitStarted = (): void => {};
let waitRuns = Promise.resolve();

async function answer(res: ServerResponse, plan: Plan): Promise<void> {
  res.writeHead(200, { 'content-type': plan.type });
  res.flushHeaders();
  if (plan.onLoad) await waitRuns;
  for (const [delay, text] of plan.parts) {
    await new Promise((resolve) => setTimeout(resolve, delay));
    if (res.destroyed) return;
    res.write(text);
  }
  res.end();
}

let server: Server;
let base: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    const [, kind, name = ''] = (req.url ?? '').split('/');
    const plan = PLANS[name];
    if (plan && kind === 'answer') return void answer(res, plan);
    res.writeHead(plan ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(plan ? pageHtml(name, plan) : '');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server?.closeAllConnections();
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** What the page shows when `waitForIdle` answers. */
async function shownAtIdle(
  name: keyof typeof PLANS,
  wait: Record<string, unknown> = { timeout: 15_000 }
): Promise<string> {
  const plan = PLANS[name]!;
  waitRuns = new Promise((resolve) => (waitStarted = resolve));
  const transport = createTransport({
    kind: 'injected',
    options: {
      targetUrl: `${base}/page/${name}`,
      readyTimeoutMs: 30_000,
      // The page that asks while it loads is met before it is quiet.
      ...(plan.onLoad ? { waitForSettle: false } : { settleQuietMs: 300 }),
    },
  });
  transport.register('measure', async (_params: unknown, ctx: unknown) => {
    const { execute, page } = ctx as InjectedContext;
    // Not awaited in the page: the wait starts while the request is on its way.
    if (!plan.onLoad) await page.evaluate('void window.ask()');
    const idle = execute('waitForIdle', wait);
    waitStarted();
    await idle;
    return page.evaluate('document.getElementById("out").textContent');
  });
  try {
    await transport.ready();
    return (await transport.dispatch('measure', {})) as string;
  } finally {
    await transport.close().catch(() => {});
  }
}

const wholeAnswer = (name: keyof typeof PLANS): string =>
  PLANS[name]!.parts.map(([, text]) => text).join('');

describe.skipIf(!PLAYWRIGHT_AVAILABLE)('waitForIdle and an answer still arriving', () => {
  it.each([
    'words',
    'pause',
    'post-event-stream',
    'asks-again',
    'on-load',
    'preload-slow',
    'busy-feed',
  ] as const)(
    'ends after the whole answer: %s',
    async (name) => {
      expect(await shownAtIdle(name)).toBe(wholeAnswer(name));
    },
    60_000
  );

  // Each in less than the 25 s after which a body without an end is given up.
  it.each(['json', 'fragment', 'preload'] as const)(
    'does not hold up an ordinary answer: %s',
    async (name) => {
      expect(await shownAtIdle(name)).toBe(wholeAnswer(name));
    },
    60_000
  );

  it('does not wait for an answer nobody reads', async () => {
    expect(await shownAtIdle('unread')).toBe('');
  }, 60_000);

  // The gap that stays: a GET event stream is usually a feed that never ends. A page
  // whose answer comes over one says so with `aria-busy` (`busy-feed` above).
  it('does not wait for a GET event stream without a busy mark', async () => {
    expect(await shownAtIdle('feed')).toBe('');
  }, 60_000);

  it('a timeout names the request it waited for', async () => {
    await expect(shownAtIdle('words', { timeout: 3_000 })).rejects.toThrow(
      /network: POST \S*\/answer\/words, body still arriving for \d\.\d s/
    );
  }, 60_000);
});
