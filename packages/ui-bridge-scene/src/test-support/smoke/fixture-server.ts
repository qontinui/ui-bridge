/**
 * Serves the smoke fixture app: `app.tsx` bundled from source with the
 * repository's esbuild — this package's source and core's (`@qontinui/ui-bridge`
 * aliased onto `packages/ui-bridge/src`), React, React Three Fiber and three —
 * as core's own smokes bundle core (`core/element-projection.smoke.test.ts`).
 *
 * The page is served from `http://127.0.0.1:<port>`: a loopback origin is a
 * potentially trustworthy one, so `crypto.subtle`, which the readback hashes
 * with, is there.
 */
import { build } from 'esbuild';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, 'app.tsx');
const CORE_SRC = resolve(HERE, '../../../../ui-bridge/src');

/** Where the canvas sits in the page, in CSS px (`#stage`). */
export const STAGE = { left: 24, top: 16, width: 640, height: 400 } as const;

/** The browser viewport each page opens with, and its device pixel ratio. */
export const PAGE_VIEWPORT = { width: 800, height: 600 } as const;
export const DEVICE_SCALE_FACTOR = 2;

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>scene smoke</title>
<style>
  html, body { margin: 0; padding: 0; background: #ffffff; }
  #stage { position: absolute; left: ${STAGE.left}px; top: ${STAGE.top}px;
           width: ${STAGE.width}px; height: ${STAGE.height}px; }
</style></head><body><div id="stage"></div><script src="/app.js"></script></body></html>`;

export interface FixtureServer {
  origin: string;
  close(): Promise<void>;
}

/** Bundle the app and serve it with its page on an ephemeral loopback port. */
export async function startFixtureServer(): Promise<FixtureServer> {
  const out = await build({
    entryPoints: [APP],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'chrome120',
    jsx: 'automatic',
    write: false,
    logLevel: 'silent',
    alias: { '@qontinui/ui-bridge': CORE_SRC },
    // Core's server handlers dynamically import the optional headless peer,
    // which drives Playwright; left external, the import stays unresolved and
    // the page never calls it (as in core's smokes).
    external: ['@qontinui/ui-bridge-headless'],
    define: { __SDK_VERSION__: '"smoke"', 'process.env.NODE_ENV': '"test"' },
  });
  const app = out.outputFiles[0].text;
  const files = new Map<string, { type: string; body: string }>([
    ['/', { type: 'text/html; charset=utf-8', body: PAGE }],
    ['/app.js', { type: 'text/javascript; charset=utf-8', body: app }],
  ]);
  const server = createServer((req, res) => {
    const file = files.get((req.url ?? '/').split('?')[0]);
    if (!file) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': file.type, 'cache-control': 'no-store' });
    res.end(file.body);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}
