// @vitest-environment node
/**
 * Real-Chromium proof of `setFiles` (`./set-files.ts`): the page receives the
 * bytes that were sent, through the browser's own `DataTransfer`, `FileList`
 * and `DragEvent`, which jsdom does not have (`set-files.test.ts` runs there
 * on a fixture).
 *
 * The page holds an `<input type="file">` (`#upload`) and a drop zone
 * (`#zone`) whose `dragover` and `drop` listeners call `preventDefault()`, as
 * a real drop zone does. Each records the events it saw and the SHA-256 of
 * every file it received, read with `file.arrayBuffer()` and
 * `crypto.subtle.digest`, exactly as a page would read an upload.
 *
 * Every case runs through the bridge's two doors,
 * `DefaultActionExecutor.executeAction` and the relay's
 * `executeCommand('executeElementAction')`, and is held to LITERALS computed
 * here in Node from the bytes sent, so an empty page cannot pass by agreeing
 * with an empty oracle [policy: testing/a-test-must-be-able-to-fail]. The
 * input case is also driven by Playwright's own `setInputFiles` (CDP), and the
 * doors must leave what it leaves: the same files and the same events.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright';
import { chromiumAvailable } from '../../../../test-support/chromium-gate.mjs';

const PLAYWRIGHT_AVAILABLE = chromiumAvailable();

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '..');

const CASE_TIMEOUT = 60_000;

type Door = 'executor' | 'relay';
type Target = 'upload' | 'hidden' | 'zone';

interface Received {
  events: string[];
  files: Array<{ name: string; type: string; size: number; sha256: string }>;
}

interface Answer {
  success: boolean;
  error?: string;
  result?: unknown;
}

interface SetFilesPage {
  mount(): void;
  drive(door: Door, id: Target, request: unknown): Promise<Answer>;
  received(id: Target): Promise<Received>;
}

declare global {
  interface Window {
    SF: SetFilesPage;
  }
}

const PAGE_SOURCE = `
  import { getGlobalRegistry } from './core/registry';
  import { DefaultActionExecutor } from './control/action-executor';
  import { executeCommand } from './react/commandHandlers';
  import { bridgeAccessOver } from './injected/bridge-access';

  const seen = {
    upload: { events: [], files: [] },
    hidden: { events: [], files: [] },
    zone: { events: [], files: [] },
  };

  const hex = (buf) => Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
  const digestAll = (files) =>
    Promise.all(
      Array.from(files).map(async (f) => ({
        name: f.name,
        type: f.type,
        size: f.size,
        sha256: hex(await crypto.subtle.digest('SHA-256', await f.arrayBuffer())),
      }))
    );

  export function mount() {
    document.body.innerHTML =
      '<input id="upload" type="file" multiple><input id="hidden" type="file" multiple hidden>' +
      '<div id="zone">drop here</div>';
    const zone = document.getElementById('zone');
    for (const id of ['upload', 'hidden']) {
      const input = document.getElementById(id);
      for (const type of ['input', 'change']) {
        input.addEventListener(type, () => seen[id].events.push(type));
      }
      input.addEventListener('change', () => { seen[id].pending = digestAll(input.files); });
    }
    for (const type of ['dragenter', 'dragover', 'drop']) {
      zone.addEventListener(type, (e) => {
        seen.zone.events.push(type);
        if (type !== 'dragenter') e.preventDefault();
        if (type === 'drop') seen.zone.pending = digestAll(e.dataTransfer.files);
      });
    }
    const registry = getGlobalRegistry();
    registry.registerElement('upload', document.getElementById('upload'), { type: 'input', label: 'upload' });
    registry.registerElement('hidden', document.getElementById('hidden'), { type: 'input', label: 'hidden' });
    registry.registerElement('zone', zone, { type: 'generic', label: 'zone' });
  }

  export async function drive(door, id, request) {
    const registry = getGlobalRegistry();
    const response =
      door === 'executor'
        ? await new DefaultActionExecutor(registry).executeAction(id, request)
        : await executeCommand('executeElementAction', { id, request }, bridgeAccessOver(registry));
    return { success: !!response && response.success === true, error: response && response.error, result: response && response.result };
  }

  export async function received(id) {
    const s = seen[id];
    return { events: s.events.slice(), files: s.pending ? await s.pending : [] };
  }
`;

const PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
  #upload { position: absolute; left: 20px; top: 20px; }
  #zone { position: absolute; left: 20px; top: 80px; width: 300px; height: 150px; background: #ddd; }
</style></head><body><script src="/set-files.js"></script></body></html>`;

/** Two synthetic files: text, and every byte value 0-255 (no UTF-8 round trip can survive it). */
const TEXT = Buffer.from('Muster-Antrag (synthetisch)\n', 'utf8');
const BINARY = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

const FILES = [
  { name: 'muster-antrag.txt', mimeType: 'text/plain', buffer: TEXT },
  { name: 'muster (synthetisch).bin', mimeType: 'application/octet-stream', buffer: BINARY },
];

/** What the page must report having received, computed here from the bytes sent. */
const EXPECTED_FILES = FILES.map((f) => ({
  name: f.name,
  type: f.mimeType,
  size: f.buffer.length,
  sha256: sha256(f.buffer),
}));

const REQUEST = {
  action: 'setFiles',
  params: {
    files: [
      {
        name: FILES[0].name,
        mimeType: FILES[0].mimeType,
        base64: FILES[0].buffer.toString('base64'),
      },
      // The second as `bytes`, the JSON spelling of the other payload.
      { name: FILES[1].name, mimeType: FILES[1].mimeType, bytes: Array.from(FILES[1].buffer) },
    ],
  },
};

let server: Server;
let origin: string;
let browser: Browser;
let bundle: string;

async function onPage<T>(fn: (page: Page) => Promise<T>): Promise<T> {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${origin}/page`);
    await page.evaluate(() => window.SF.mount());
    const out = await fn(page);
    expect(errors).toEqual([]);
    return out;
  } finally {
    await context.close();
  }
}

const drive = (page: Page, door: Door, id: Target, request: unknown): Promise<Answer> =>
  page.evaluate((a) => window.SF.drive(a.door, a.id, a.request), { door, id, request });

const received = (page: Page, id: Target): Promise<Received> =>
  page.evaluate((i) => window.SF.received(i), id);

beforeAll(async () => {
  if (!PLAYWRIGHT_AVAILABLE) return;
  const out = await build({
    stdin: { contents: PAGE_SOURCE, resolveDir: SRC, loader: 'ts' },
    bundle: true,
    format: 'iife',
    globalName: 'SF',
    platform: 'browser',
    target: 'chrome120',
    write: false,
    logLevel: 'silent',
    define: { __SDK_VERSION__: '"smoke"', 'process.env.NODE_ENV': '"test"' },
  });
  bundle = out.outputFiles[0].text;
  server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    const file =
      path === '/page'
        ? { type: 'text/html; charset=utf-8', body: PAGE_HTML }
        : path === '/set-files.js'
          ? { type: 'text/javascript; charset=utf-8', body: bundle }
          : null;
    if (!file) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': file.type, 'cache-control': 'no-store' });
    res.end(file.body);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser?.close();
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
}, 120_000);

describe.skipIf(!PLAYWRIGHT_AVAILABLE)(
  'setFiles hands the page the bytes sent (real Chromium)',
  () => {
    it(
      "trusted reference: Playwright's setInputFiles gives the input these files and fires input, change",
      async () => {
        const got = await onPage(async (page) => {
          await page.setInputFiles(
            '#upload',
            FILES.map((f) => ({ name: f.name, mimeType: f.mimeType, buffer: f.buffer }))
          );
          return received(page, 'upload');
        });
        expect(got).toEqual({ events: ['input', 'change'], files: EXPECTED_FILES });
      },
      CASE_TIMEOUT
    );

    for (const door of ['executor', 'relay'] as Door[]) {
      it(
        `${door}: on an <input type="file"> the page reads the same bytes, with input then change`,
        async () => {
          const { answer, got } = await onPage(async (page) => ({
            answer: await drive(page, door, 'upload', REQUEST),
            got: await received(page, 'upload'),
          }));
          expect(answer.error).toBeUndefined();
          expect(answer.success).toBe(true);
          expect(answer.result).toEqual({
            mode: 'input',
            files: EXPECTED_FILES.map(({ name, type, size }) => ({ name, type, size })),
          });
          expect(got).toEqual({ events: ['input', 'change'], files: EXPECTED_FILES });
        },
        CASE_TIMEOUT
      );

      it(
        `${door}: dropped on a drop zone, the drop handler reads the same bytes`,
        async () => {
          const { answer, got } = await onPage(async (page) => ({
            answer: await drive(page, door, 'zone', REQUEST),
            got: await received(page, 'zone'),
          }));
          expect(answer.error).toBeUndefined();
          expect(answer.success).toBe(true);
          expect(answer.result).toEqual({
            mode: 'drop',
            files: EXPECTED_FILES.map(({ name, type, size }) => ({ name, type, size })),
            dragoverPrevented: true,
            dropPrevented: true,
          });
          expect(got).toEqual({ events: ['dragenter', 'dragover', 'drop'], files: EXPECTED_FILES });
        },
        CASE_TIMEOUT
      );

      it(
        `${door}: a file input hidden by the hidden attribute (behind a styled upload button) still gets the bytes`,
        async () => {
          const { answer, got } = await onPage(async (page) => ({
            answer: await drive(page, door, 'hidden', REQUEST),
            got: await received(page, 'hidden'),
          }));
          expect(answer.error).toBeUndefined();
          expect(answer.success).toBe(true);
          expect(got).toEqual({ events: ['input', 'change'], files: EXPECTED_FILES });
        },
        CASE_TIMEOUT
      );

      it(
        `${door}: a path is refused and the page receives nothing`,
        async () => {
          const { answer, got } = await onPage(async (page) => ({
            answer: await drive(page, door, 'upload', {
              action: 'setFiles',
              params: { files: 'C:/Muster/antrag.pdf' },
            }),
            got: await received(page, 'upload'),
          }));
          expect(answer.success).toBe(false);
          expect(answer.error).toContain('never a path');
          expect(got).toEqual({ events: [], files: [] });
        },
        CASE_TIMEOUT
      );
    }
  }
);
