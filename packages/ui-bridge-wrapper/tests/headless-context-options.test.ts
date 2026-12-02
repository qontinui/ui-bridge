/**
 * `recordHar`, `recordVideo`, `serviceWorkers` and `initRouter` reach the launcher, and a
 * launcher that ignores them is refused.
 *
 * `@qontinui/ui-bridge-headless` is an optional peer resolved at run time. One
 * that predates the context passthrough (ui-bridge#381) accepts the four keys and
 * drops them: the caller would wait for a HAR that is never written and its
 * routes would never be installed. The transport always hands the launcher an
 * `initRouter` when any of the four is requested, and refuses with
 * CONTEXT_OPTIONS_NOT_APPLIED when the launch returns without calling it.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const fake = vi.hoisted(() => ({
  /** When false, the fake behaves like a launcher that predates the passthrough. */
  callsInitRouter: true,
  closed: 0,
  launchArgs: [] as Record<string, unknown>[],
  /** Events the wrapper's console forwarder subscribed to on the context. */
  subscribed: [] as string[],
  context: {
    marker: 'context',
    on: (event: string) => {
      fake.subscribed.push(event);
    },
  } as Record<string, unknown>,
}));

vi.mock('@qontinui/ui-bridge-headless', () => ({
  launchHeadlessTab: vi.fn(async (args: Record<string, unknown>) => {
    fake.launchArgs.push(args);
    const initRouter = args['initRouter'] as ((c: unknown) => Promise<void>) | undefined;
    if (fake.callsInitRouter && initRouter) await initRouter(fake.context);
    return {
      browser: {},
      context: fake.context,
      page: { evaluate: async () => ({ dpr: 1, dark: false }) },
      uiBridgeRegistered: false,
      tabId: null,
      close: async () => {
        fake.closed += 1;
      },
    };
  }),
}));

import { HeadlessTransport } from '../src/transports/headless.js';
import { WrapperTransportError } from '../src/types.js';

beforeEach(() => {
  fake.callsInitRouter = true;
  fake.closed = 0;
  fake.launchArgs.length = 0;
  fake.subscribed.length = 0;
});

const transport = (options: Record<string, unknown>) =>
  new HeadlessTransport({
    kind: 'headless',
    options: { targetUrl: 'http://app.local/', ...options },
  });

const rejection = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e
  );

describe('HeadlessTransport context options passthrough', () => {
  it('passes recordHar and serviceWorkers unchanged and calls the caller router with the context', async () => {
    const recordHar = { path: '/tmp/x.zip', content: 'attach' as const, mode: 'minimal' as const };
    const seen: unknown[] = [];
    const t = transport({
      recordHar,
      serviceWorkers: 'block',
      initRouter: async (context: unknown) => {
        seen.push(context);
      },
    });
    await t.ready();
    expect(fake.launchArgs[0]).toMatchObject({ recordHar, serviceWorkers: 'block' });
    expect(typeof fake.launchArgs[0]!['initRouter']).toBe('function');
    expect(seen).toEqual([fake.context]);
    await t.close();
    expect(fake.closed).toBe(1);
  });

  it('passes a proof-of-application router even when only recordHar is requested', async () => {
    const t = transport({ recordHar: { path: '/tmp/x.har' } });
    await t.ready();
    expect(typeof fake.launchArgs[0]!['initRouter']).toBe('function');
    expect('serviceWorkers' in fake.launchArgs[0]!).toBe(false);
    await t.close();
  });

  it('passes recordVideo unchanged and demands the proof-of-application router for it', async () => {
    const recordVideo = { dir: '/tmp/videos', size: { width: 640, height: 360 } };
    const t = transport({ recordVideo });
    await t.ready();
    expect(fake.launchArgs[0]!['recordVideo']).toBe(recordVideo);
    expect(typeof fake.launchArgs[0]!['initRouter']).toBe('function');
    await t.close();

    fake.callsInitRouter = false;
    const err = await rejection(transport({ recordVideo: { dir: '/tmp/videos' } }).ready());
    expect((err as WrapperTransportError).code).toBe('CONTEXT_OPTIONS_NOT_APPLIED');
    expect((err as WrapperTransportError).details).toEqual({
      requested: { recordHar: false, recordVideo: true, serviceWorkers: null, initRouter: false },
    });
  });

  it('refuses a launcher that never called initRouter, and closes the browser it opened', async () => {
    fake.callsInitRouter = false;
    const err = await rejection(transport({ recordHar: { path: '/tmp/x.zip' } }).ready());
    expect(err).toBeInstanceOf(WrapperTransportError);
    expect((err as WrapperTransportError).code).toBe('CONTEXT_OPTIONS_NOT_APPLIED');
    expect((err as WrapperTransportError).details).toEqual({
      requested: { recordHar: true, recordVideo: false, serviceWorkers: null, initRouter: false },
    });
    expect(fake.closed).toBe(1);
  });

  it('reports the dropped context options, not the emulation, when an old peer drops both', async () => {
    fake.callsInitRouter = false; // the fake page also reports DPR 1, so emulation would fail too
    const err = await rejection(
      transport({ deviceScaleFactor: 2, recordHar: { path: '/tmp/x.zip' } }).ready()
    );
    expect((err as WrapperTransportError).code).toBe('CONTEXT_OPTIONS_NOT_APPLIED');
    expect(fake.closed).toBe(1);
  });

  it("does not refuse an old peer when only serviceWorkers: 'allow' (Playwright's default) is set", async () => {
    fake.callsInitRouter = false;
    const t = transport({ serviceWorkers: 'allow' });
    await t.ready();
    expect(fake.launchArgs[0]).toMatchObject({ serviceWorkers: 'allow' });
    await t.close();
  });

  it('propagates a throwing caller router as a failed ready()', async () => {
    const err = await rejection(
      transport({
        initRouter: () => {
          throw new Error('route install failed');
        },
      }).ready()
    );
    expect((err as Error).message).toBe('route install failed');
  });

  it('sends none of the four keys when none was requested and forwarding is off', async () => {
    const t = transport({ forwardConsole: false });
    await t.ready();
    for (const key of ['recordHar', 'recordVideo', 'serviceWorkers', 'initRouter']) {
      expect(key in fake.launchArgs[0]!).toBe(false);
    }
    expect(fake.subscribed).toEqual([]);
    await t.close();
  });
});

describe('HeadlessTransport browser console forwarding', () => {
  it("always switches the launcher's own (unredacted) forwarder off", async () => {
    for (const options of [{}, { forwardConsole: true }, { forwardConsole: false }]) {
      fake.launchArgs.length = 0;
      const t = transport(options);
      await t.ready();
      expect(fake.launchArgs[0]!['forwardConsole']).toBe(false);
      await t.close();
    }
  });

  it('installs the redacting forwarder on the context by default, through initRouter', async () => {
    const t = transport({});
    await t.ready();
    expect(typeof fake.launchArgs[0]!['initRouter']).toBe('function');
    expect(fake.subscribed).toEqual(['console', 'weberror']);
    await t.close();
  });

  it('installs no forwarder when forwardConsole is false', async () => {
    const t = transport({ forwardConsole: false, recordHar: { path: '/tmp/x.zip' } });
    await t.ready();
    expect(fake.subscribed).toEqual([]);
    await t.close();
  });

  it('says once that forwarding is unavailable when an old peer never calls initRouter', async () => {
    fake.callsInitRouter = false;
    const err: string[] = [];
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
      err.push(String(chunk));
      return true;
    });
    try {
      const t = transport({});
      await t.ready();
      await t.close();
    } finally {
      spy.mockRestore();
    }
    expect(err).toEqual([
      '[ui-bridge-wrapper] browser console forwarding unavailable: headless peer did not call initRouter\n',
    ]);
  });

  it.each([
    [{ recordHar: 'x.zip' }, /recordHar must be an object/],
    [{ recordHar: { path: '' } }, /recordHar must be an object/],
    [{ recordVideo: { size: { width: 1, height: 1 } } }, /recordVideo must be an object/],
    [{ recordVideo: { dir: '' } }, /recordVideo must be an object/],
    [{ recordVideo: { dir: '/v', size: { width: 0, height: 1 } } }, /recordVideo\.size/],
    [{ recordVideo: { dir: '/v', size: 'big' } }, /recordVideo\.size/],
    [{ serviceWorkers: 'deny' }, /serviceWorkers must be 'allow' or 'block'/],
    [{ initRouter: 'not a function' }, /initRouter must be a function/],
  ])('refuses a malformed %j at construction', (options, message) => {
    let err: unknown = null;
    try {
      transport(options);
    } catch (e) {
      err = e;
    }
    expect((err as WrapperTransportError).code).toBe('INVALID_CONFIG');
    expect((err as Error).message).toMatch(message);
  });
});
