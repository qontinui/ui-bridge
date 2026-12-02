import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, ConsoleMessage } from 'playwright';
import { launchHeadlessTab } from '@qontinui/ui-bridge-headless';
import { createTransport } from '../src/create-transport.js';
import { chromiumAvailable } from '../../../test-support/chromium-gate.mjs';

/**
 * Console forwarding smoke (real Chromium).
 *
 * The wrapper owns browser-console forwarding: it switches the launcher's raw
 * forwarder off and subscribes a redacting one on the BrowserContext from
 * inside `initRouter`. That only works if a context-level `console` listener
 * installed there sees what the page logs DURING ITS FIRST LOAD — the moment a
 * page typically opens its token-bearing WebSocket. The first test proves that
 * premise against the real launcher; the second proves the end-to-end
 * contract: the line reaches stderr redacted, and stdout gets nothing.
 */

const PLAYWRIGHT_AVAILABLE = chromiumAvailable();

// A literal, test-only JWT-shaped string (not a real credential). Its header
// segment is long enough to match the acceptance grep `eyJ[A-Za-z0-9_-]{20,}`.
const JWT =
  'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.' +
  'eyJzdWIiOiJ1c2VyLTEyMyIsImV4cCI6MTk5OTk5OTk5OX0.' +
  'c2lnbmF0dXJlLXNpZ25hdHVyZQ';

const PAGE_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>leak</title></head>
<body>
  <main><h1>first load</h1></main>
  <script>
    console.error("WebSocket connection to 'ws://x.local/ws?token=${JWT}&active_tenant=t1' failed");
  </script>
</body>
</html>`;

const LEAK = /eyJ[A-Za-z0-9_-]{20,}/;

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGE_HTML);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}/`;
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
});

const out: string[] = [];
const err: string[] = [];

/** Capture every write to stdout and stderr (into `out` / `err`) while `fn` runs. */
async function captureStreams(fn: () => Promise<void>): Promise<{ out: string[]; err: string[] }> {
  out.length = 0;
  err.length = 0;
  const outSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    out.push(String(chunk));
    return true;
  });
  const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
    err.push(String(chunk));
    return true;
  });
  try {
    await fn();
  } finally {
    outSpy.mockRestore();
    errSpy.mockRestore();
  }
  return { out, err };
}

async function waitFor(pred: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!pred() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
}

describe.skipIf(!PLAYWRIGHT_AVAILABLE)('console forwarding (real Chromium)', () => {
  it('a context console listener installed in initRouter sees first-load output', async () => {
    const seen: string[] = [];
    const tab = await launchHeadlessTab({
      url: baseUrl,
      headless: true,
      forwardConsole: false,
      initRouter: (context: BrowserContext) => {
        context.on('console', (msg: ConsoleMessage) => seen.push(msg.text()));
      },
    });
    try {
      await waitFor(() => seen.length > 0);
      expect(seen.some((t) => t.includes('ws?token='))).toBe(true);
    } finally {
      await tab.close();
    }
  }, 60_000);

  it('the transport forwards that line to stderr redacted, and writes nothing to stdout', async () => {
    await captureStreams(async () => {
      const transport = createTransport({ kind: 'headless', options: { targetUrl: baseUrl } });
      try {
        await transport.ready();
        await waitFor(() => err.some((l) => l.startsWith('[browser.error]')));
      } finally {
        await transport.close();
      }
    });
    const browserLines = err.filter((l) => l.startsWith('[browser.'));
    expect(browserLines.some((l) => l.startsWith('[browser.error]'))).toBe(true);
    expect(browserLines.some((l) => l.includes('token=<redacted>'))).toBe(true);
    expect(browserLines.some((l) => l.includes('active_tenant=t1'))).toBe(true);
    expect(err.filter((l) => LEAK.test(l))).toEqual([]);
    expect(out.filter((l) => l.includes('[browser.'))).toEqual([]);
  }, 60_000);

  it('forwardConsole: false forwards nothing at all', async () => {
    await captureStreams(async () => {
      const transport = createTransport({
        kind: 'headless',
        options: { targetUrl: baseUrl, forwardConsole: false },
      });
      try {
        await transport.ready();
        // Nothing can arrive; give the page the same window a forwarded line takes.
        await waitFor(() => false, 1000);
      } finally {
        await transport.close();
      }
    });
    expect([...out, ...err].filter((l) => l.includes('[browser.'))).toEqual([]);
  }, 60_000);
});
