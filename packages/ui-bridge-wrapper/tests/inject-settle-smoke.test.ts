import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createTransport } from '../src/create-transport.js';
import type { InjectedContext } from '../src/transports/injected.js';
import { chromiumAvailable } from '../../../test-support/chromium-gate.mjs';

/**
 * Settle smoke for the injected transport (real Chromium).
 *
 * Proves the hydration fix: against a client-rendered page that injects its
 * login form only AFTER a delay (no UI Bridge code), `ready()` with the default
 * settle-gating resolves only once the deferred content has painted — so the
 * first snapshot taken immediately after `ready()` already sees the form, with
 * NO caller-side polling. The companion `--no-settle` path is asserted to expose
 * the pre-fix behavior (ready resolves before the form exists).
 */

const PLAYWRIGHT_AVAILABLE = chromiumAvailable();

// The form is appended ~600ms after load — longer than the 500ms default quiet
// window's first arming, so a naive ready-only gate would miss it.
const DEFERRED_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Sign in</title></head>
<body>
  <main><h1>Loading…</h1></main>
  <script>
    setTimeout(function () {
      var main = document.querySelector('main');
      main.innerHTML =
        '<h1>Sign in</h1>' +
        '<form id="login">' +
        '<label for="email">Email</label>' +
        '<input id="email" name="email" type="email" />' +
        '<label for="password">Password</label>' +
        '<input id="password" name="password" type="password" />' +
        '<button type="submit">Sign in</button>' +
        '</form>';
    }, 600);
  </script>
</body>
</html>`;

// The same page with a form that never mounts: what a caller sees before the
// deferred render, for as long as it cares to look.
const FORM_NEVER_MOUNTS_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Sign in</title></head>
<body><main><h1>Loading…</h1></main></body>
</html>`;

// A page with its own UI Bridge provider: the markup is there and quiet from the
// start, and hydration then installs the provider's registry over the injected
// one, 1200 ms in, past the 400 ms quiet window. It fills `registerAfterMs`
// later, or never. The stand-in has the two members settling reads.
const pageRegistryHtml = (registerAfterMs: number | null): string => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Hydrates late</title></head>
<body>
  <main><button type="button" id="go">Go</button></main>
  <script>
    setTimeout(function () {
      var elements = [];
      var listeners = [];
      window[Symbol.for('@qontinui/ui-bridge/globalRegistry')] = {
        getAllElements: function () { return elements; },
        on: function (type, listener) { listeners.push(listener); return function () {}; },
      };
      window.__pageRegistryInstalled = true;
      var after = ${JSON.stringify(registerAfterMs)};
      if (after !== null) setTimeout(function () {
        ['go', 'other', 'third'].forEach(function (id) { elements.push({ id: id, category: 'interactive' }); });
        listeners.forEach(function (listener) { listener({}); });
      }, after);
    }, 1200);
  </script>
</body>
</html>`;

let server: Server;
let baseUrl: string;
let formNeverMountsUrl: string;
let pageRegistryUrl: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    const pages: Record<string, string> = {
      '/form-never-mounts': FORM_NEVER_MOUNTS_HTML,
      '/page-registry': pageRegistryHtml(1_000),
      '/page-registry-empty': pageRegistryHtml(null),
    };
    res.end(pages[req.url ?? ''] ?? DEFERRED_HTML);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}/login`;
  formNeverMountsUrl = `http://127.0.0.1:${addr.port}/form-never-mounts`;
  pageRegistryUrl = `http://127.0.0.1:${addr.port}/page-registry`;
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe.skipIf(!PLAYWRIGHT_AVAILABLE)('inject settle smoke (deferred render)', () => {
  it(
    'ready() waits for deferred content to settle, so the first snapshot sees the form',
    async () => {
      const transport = createTransport({
        kind: 'injected',
        options: {
          targetUrl: baseUrl,
          readyTimeoutMs: 30_000,
          settleQuietMs: 400,
          settleTimeoutMs: 20_000,
        },
      });
      transport.register('getControlSnapshot', (p: unknown, ctx: unknown) =>
        (ctx as InjectedContext).execute('getControlSnapshot', p)
      );

      try {
        await transport.ready(); // gated on settled by default

        const snapshot = (await transport.dispatch('getControlSnapshot', {})) as unknown;
        const snapText = JSON.stringify(snapshot).toLowerCase();
        // The deferred form is present at the FIRST snapshot — no polling.
        expect(snapText).toContain('password');
        expect(snapText).toContain('sign in');
        expect(snapText).not.toContain('loading');
      } finally {
        await transport.close().catch(() => {});
      }
    },
    60_000
  );

  it(
    'exposes settleState()/whenSettled() on the context, reporting elementCount',
    async () => {
      const transport = createTransport({
        kind: 'injected',
        options: { targetUrl: baseUrl, readyTimeoutMs: 30_000, settleQuietMs: 400 },
      });
      let captured: InjectedContext | null = null;
      transport.register('__ctx', (_p: unknown, ctx: unknown) => {
        captured = ctx as InjectedContext;
        return true;
      });

      try {
        await transport.ready();
        await transport.dispatch('__ctx');
        expect(captured).not.toBeNull();
        const state = await captured!.settleState();
        expect(state.settled).toBe(true);
        // The deferred form contributes interactive controls (2 inputs + button).
        expect(state.elementCount).toBeGreaterThanOrEqual(3);
        expect(state.registrySource).toBe('injected');
        // A runtime that predates the field reports none, not a guessed source.
        await captured!.page.evaluate(() => {
          const api = Reflect.get(window, '__uiBridgeInjected') as object;
          Object.defineProperty(api, 'registrySource', { value: undefined });
        });
        expect((await captured!.settleState()).registrySource).toBeUndefined();
        expect((await captured!.whenSettled()).registrySource).toBeUndefined();
      } finally {
        await transport.close().catch(() => {});
      }
    },
    60_000
  );

  it(
    "un-settles when the page's own registry takes over, until that one is filled",
    async () => {
      const transport = createTransport({
        kind: 'injected',
        options: { targetUrl: pageRegistryUrl, readyTimeoutMs: 30_000, settleQuietMs: 400 },
      });
      let captured: InjectedContext | null = null;
      transport.register('__ctx', (_p: unknown, ctx: unknown) => {
        captured = ctx as InjectedContext;
        return true;
      });
      try {
        await transport.ready();
        await transport.dispatch('__ctx');
        await captured!.page.waitForFunction(
          () => Reflect.get(window, '__pageRegistryInstalled') === true
        );
        const state = await captured!.whenSettled(20_000);
        expect(state).toMatchObject({ settled: true, elementCount: 3, registrySource: 'page' });
        expect(state.settledByTimeout).toBe(false);
        expect((await captured!.settleState()).registrySource).toBe('page');
      } finally {
        await transport.close().catch(() => {});
      }
    },
    60_000
  );

  it(
    "with expectPageRegistry, ready() itself waits for the page's late provider",
    async () => {
      const transport = createTransport({
        kind: 'injected',
        options: {
          targetUrl: pageRegistryUrl,
          readyTimeoutMs: 30_000,
          settleQuietMs: 400,
          settleTimeoutMs: 20_000,
          expectPageRegistry: true,
        },
      });
      let captured: InjectedContext | null = null;
      transport.register('__ctx', (_p: unknown, ctx: unknown) => {
        captured = ctx as InjectedContext;
        return true;
      });
      try {
        await transport.ready();
        await transport.dispatch('__ctx');
        expect(await captured!.settleState()).toMatchObject({
          settled: true,
          settledByTimeout: false,
          elementCount: 3,
        });
      } finally {
        await transport.close().catch(() => {});
      }
    },
    60_000
  );

  it(
    'with expectPageRegistry, ready() refuses a page that never installs a registry',
    async () => {
      const transport = createTransport({
        kind: 'injected',
        options: {
          targetUrl: baseUrl,
          readyTimeoutMs: 30_000,
          settleTimeoutMs: 4_000,
          expectPageRegistry: true,
        },
      });
      try {
        await expect(transport.ready()).rejects.toMatchObject({
          code: 'INJECTED_EXPECT_SELECTOR_UNMET',
          message: expect.stringContaining('before the page installed its own') as string,
        });
      } finally {
        await transport.close().catch(() => {});
      }
    },
    60_000
  );

  it(
    "ready() refuses a page whose own registry stays empty, and says that is why",
    async () => {
      const transport = createTransport({
        kind: 'injected',
        options: {
          targetUrl: `${pageRegistryUrl}-empty`,
          readyTimeoutMs: 30_000,
          // Longer than the 1200 ms hydration, so only the cap can settle it.
          settleQuietMs: 2_000,
          settleTimeoutMs: 4_000,
          expectSelector: '#never-mounts',
        },
      });
      try {
        const refusal = await transport.ready().then(
          () => null,
          (error: unknown) => error as { code: string; message: string }
        );
        expect(refusal?.code).toBe('INJECTED_EXPECT_SELECTOR_UNMET');
        expect(refusal?.message).toContain("the page's own UI Bridge registry");
        expect(refusal?.message).toContain("'#never-mounts'");
      } finally {
        await transport.close().catch(() => {});
      }
    },
    60_000
  );

  it(
    'with waitForSettle=false, ready() can resolve before the deferred form paints',
    async () => {
      const transport = createTransport({
        kind: 'injected',
        options: { targetUrl: formNeverMountsUrl, readyTimeoutMs: 30_000, waitForSettle: false },
      });
      transport.register('getControlSnapshot', (p: unknown, ctx: unknown) =>
        (ctx as InjectedContext).execute('getControlSnapshot', p)
      );

      try {
        await transport.ready(); // ready-only: returns at DOM-ready, pre-deferred-render
        const snapshot = (await transport.dispatch('getControlSnapshot', {})) as {
          elements?: Array<{ category?: string }>;
        };
        // Pre-fix behavior: the form isn't there yet at ready-only time. This
        // documents WHY settle-gating is the default. The page never mounts the
        // form, so a slow host cannot see it early; a gated ready() would throw
        // here, as nothing settle counts ever registers. (The skeleton's heading
        // is a content row, which settle does not count.)
        const counted = (snapshot.elements ?? []).filter((e) => e.category !== 'content');
        expect(counted).toEqual([]);
      } finally {
        await transport.close().catch(() => {});
      }
    },
    60_000
  );
});

/**
 * Expected-selector gate (Gap 1): chrome paints first and goes quiet, THEN the
 * login form mounts ~1.2s later — past the quiet window. The plain settle gate
 * fires on the chrome (form absent); `expectSelector: '#login'` waits for the
 * form. And when the gated control never appears, `ready()` throws a structured
 * BLOCKED error instead of returning a control-less page.
 */
const CHROME_THEN_FORM_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>App</title></head>
<body>
  <header><nav><button type="button">Menu</button></nav></header>
  <main><p>Welcome</p></main>
  <script>
    // The login form mounts well AFTER the chrome has gone quiet (1200ms >
    // the 400ms settle quiet window), so a plain settle gate settles on the
    // chrome — only an expectSelector gate waits for #login.
    setTimeout(function () {
      var main = document.querySelector('main');
      main.innerHTML =
        '<form id="login">' +
        '<label for="email">Email</label>' +
        '<input id="email" name="email" type="email" />' +
        '<label for="password">Password</label>' +
        '<input id="password" name="password" type="password" />' +
        '<button type="submit">Sign in</button>' +
        '</form>';
    }, 1200);
  </script>
</body>
</html>`;

const CHROME_ONLY_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>App</title></head>
<body>
  <header><nav><button type="button">Menu</button></nav></header>
  <main><p>Welcome</p></main>
</body>
</html>`;

// A genuinely empty page: static text only, ZERO interactive elements, so the
// registry stays at 0 and the (no-selector) settle gate is never satisfied.
const EMPTY_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Nothing here</title></head>
<body><main><p>Just some static text. No controls.</p></main></body>
</html>`;

let chromeServer: Server;
let chromeUrl: string;
let chromeOnlyServer: Server;
let chromeOnlyUrl: string;
let emptyServer: Server;
let emptyUrl: string;

beforeAll(async () => {
  chromeServer = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(CHROME_THEN_FORM_HTML);
  });
  await new Promise<void>((resolve) => chromeServer.listen(0, '127.0.0.1', resolve));
  chromeUrl = `http://127.0.0.1:${(chromeServer.address() as AddressInfo).port}/login`;

  chromeOnlyServer = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(CHROME_ONLY_HTML);
  });
  await new Promise<void>((resolve) => chromeOnlyServer.listen(0, '127.0.0.1', resolve));
  chromeOnlyUrl = `http://127.0.0.1:${(chromeOnlyServer.address() as AddressInfo).port}/login`;

  emptyServer = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(EMPTY_HTML);
  });
  await new Promise<void>((resolve) => emptyServer.listen(0, '127.0.0.1', resolve));
  emptyUrl = `http://127.0.0.1:${(emptyServer.address() as AddressInfo).port}/login`;
});

afterAll(async () => {
  if (chromeServer) await new Promise<void>((resolve) => chromeServer.close(() => resolve()));
  if (chromeOnlyServer)
    await new Promise<void>((resolve) => chromeOnlyServer.close(() => resolve()));
  if (emptyServer) await new Promise<void>((resolve) => emptyServer.close(() => resolve()));
});

describe.skipIf(!PLAYWRIGHT_AVAILABLE)('inject settle smoke (expectSelector gate)', () => {
  it(
    'expectSelector waits for the lazily-mounted form past the quiet window',
    async () => {
      const transport = createTransport({
        kind: 'injected',
        options: {
          targetUrl: chromeUrl,
          readyTimeoutMs: 30_000,
          settleQuietMs: 400,
          settleTimeoutMs: 20_000,
          expectSelector: '#login',
        },
      });
      transport.register('getControlSnapshot', (p: unknown, ctx: unknown) =>
        (ctx as InjectedContext).execute('getControlSnapshot', p)
      );

      try {
        await transport.ready(); // gated on #login, not the chrome
        const snapshot = (await transport.dispatch('getControlSnapshot', {})) as unknown;
        const snapText = JSON.stringify(snapshot).toLowerCase();
        // The lazily-mounted form is present at the first snapshot.
        expect(snapText).toContain('password');
        expect(snapText).toContain('sign in');
      } finally {
        await transport.close().catch(() => {});
      }
    },
    60_000
  );

  it(
    'ready() throws INJECTED_EXPECT_SELECTOR_UNMET when the gated control never appears',
    async () => {
      const transport = createTransport({
        kind: 'injected',
        options: {
          targetUrl: chromeOnlyUrl,
          readyTimeoutMs: 30_000,
          settleQuietMs: 300,
          settleTimeoutMs: 1_500, // short cap: #login never mounts here
          expectSelector: '#login',
        },
      });

      try {
        await expect(transport.ready()).rejects.toMatchObject({
          code: 'INJECTED_EXPECT_SELECTOR_UNMET',
        });
      } finally {
        await transport.close().catch(() => {});
      }
    },
    60_000
  );

  it(
    'the UNMET error carries a structured registered-element digest when obtainable',
    async () => {
      // The chrome-only page DOES register interactive elements (the nav
      // button) — it just never mounts #login. The error must let callers see
      // WHAT registered, so "page healthy but shaped differently" is
      // distinguishable from "inject failed / page empty".
      const transport = createTransport({
        kind: 'injected',
        options: {
          targetUrl: chromeOnlyUrl,
          readyTimeoutMs: 30_000,
          settleQuietMs: 300,
          settleTimeoutMs: 1_500,
          expectSelector: '#login',
        },
      });

      try {
        const err = await transport.ready().then(
          () => null,
          (e: unknown) => e
        );
        expect(err).toMatchObject({ code: 'INJECTED_EXPECT_SELECTOR_UNMET' });
        const details = (err as { details?: unknown }).details as {
          registeredElements: Array<{ id: string; role?: string; label?: string }>;
          elementCount: number;
        };
        expect(details).toBeDefined();
        expect(Array.isArray(details.registeredElements)).toBe(true);
        expect(details.registeredElements.length).toBeGreaterThanOrEqual(1);
        expect(details.registeredElements.length).toBeLessThanOrEqual(10);
        for (const el of details.registeredElements) {
          expect(typeof el.id).toBe('string');
        }
        expect(details.elementCount).toBeGreaterThanOrEqual(1);
        // The message gains a one-line human-readable summary.
        expect(String((err as Error).message)).toContain('Registered:');
      } finally {
        await transport.close().catch(() => {});
      }
    },
    60_000
  );

  it(
    'settleState reports settledByTimeout + expectSatisfied=false on the unmet page (no-settle escape)',
    async () => {
      // With waitForSettle=false ready() does not throw, so a driver can still
      // inspect the state machine's verdict directly.
      const transport = createTransport({
        kind: 'injected',
        options: {
          targetUrl: chromeOnlyUrl,
          readyTimeoutMs: 30_000,
          settleQuietMs: 300,
          settleTimeoutMs: 1_500,
          expectSelector: '#login',
          waitForSettle: false,
        },
      });
      let captured: InjectedContext | null = null;
      transport.register('__ctx', (_p: unknown, ctx: unknown) => {
        captured = ctx as InjectedContext;
        return true;
      });

      try {
        await transport.ready();
        await transport.dispatch('__ctx');
        const state = await captured!.whenSettled(5_000);
        expect(state.settled).toBe(true);
        expect(state.settledByTimeout).toBe(true);
        expect(state.expectSatisfied).toBe(false);
      } finally {
        await transport.close().catch(() => {});
      }
    },
    60_000
  );

  it(
    'ready() throws on a genuinely empty page even with NO expectSelector (0-element BLOCKED)',
    async () => {
      // No expectSelector: the default gate is "≥1 element registered". An empty
      // page never satisfies it, so the settle cap fires with expectSatisfied:false
      // and afterLaunch throws rather than handing back a control-less page.
      const transport = createTransport({
        kind: 'injected',
        options: {
          targetUrl: emptyUrl,
          readyTimeoutMs: 30_000,
          settleQuietMs: 300,
          settleTimeoutMs: 1_500, // short cap: nothing interactive ever mounts
        },
      });

      try {
        const err = await transport.ready().then(
          () => null,
          (e: unknown) => e
        );
        expect(err).not.toBeNull();
        expect(err).toMatchObject({ code: 'INJECTED_EXPECT_SELECTOR_UNMET' });
        // The no-selector branch names the empty registry, not a selector.
        expect(String((err as Error).message)).toContain('empty registry');
        // The digest is obtainable (page realm healthy) and confirms the
        // registry is genuinely empty — no misleading 'Registered:' summary.
        const details = (err as { details?: unknown }).details as {
          registeredElements: unknown[];
          elementCount: number;
        };
        expect(details).toBeDefined();
        expect(details.registeredElements).toEqual([]);
        expect(details.elementCount).toBe(0);
        expect(String((err as Error).message)).not.toContain('Registered:');
      } finally {
        await transport.close().catch(() => {});
      }
    },
    60_000
  );
});
