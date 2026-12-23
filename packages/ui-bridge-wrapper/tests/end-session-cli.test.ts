/**
 * `ui-bridge-end-session` against a fake issuer on loopback. Every token,
 * cookie and claim here is made up, and no request leaves the machine.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EndSessionCliArgError,
  parseArgs,
  runEndSession,
  type EndSessionResult,
} from '../src/end-session-cli.js';
import { SESSION_STORAGE_KEY } from '../src/session-storage-capture.js';

const BIN = resolve(dirname(fileURLToPath(import.meta.url)), '../dist/end-session-cli.cjs');

const APP = 'https://app.example.test';
const CLIENT = 'client-under-test';
/** Every secret starts with this, so one search finds any leak. */
const MARK = 'SECRETMARK';
const REFRESH = `${MARK}-refresh`;
const BEARER_EXP = 1_900_000_000;

const jwt = (claims: Record<string, unknown>): string =>
  `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${MARK}-signature`;
const BEARER = jwt({ aud: CLIENT, exp: BEARER_EXP });

interface Seen {
  method: string;
  path: string;
  query: URLSearchParams;
  form: URLSearchParams;
  cookie: string | undefined;
}

type Answer = (res: ServerResponse, seen: Seen) => void;

interface FakeServer {
  origin: string;
  seen: Seen[];
  /** Per-path overrides of the issuer's normal behaviour. */
  answers: Record<string, Answer | undefined>;
  /** Refresh tokens that still work. */
  live: Set<string>;
  /** What `/oauth2/revoke` really does, whatever it answers. */
  revokeWorks: boolean;
  close(): Promise<void>;
}

const json =
  (status: number, body: unknown): Answer =>
  (res) =>
    void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));

const paths = (server: FakeServer): string[] => server.seen.map((s) => s.path);

async function body(req: IncomingMessage): Promise<string> {
  let text = '';
  for await (const chunk of req) text += String(chunk);
  return text;
}

async function startIssuer(): Promise<FakeServer> {
  const normal: Record<string, Answer> = {
    '/oauth2/token': (res, { form }) =>
      fake.live.has(form.get('refresh_token') ?? '')
        ? json(200, { access_token: `${MARK}-access`, id_token: `${MARK}-id` })(res, fake.seen[0])
        : json(400, { error: 'invalid_grant' })(res, fake.seen[0]),
    // RFC 7009: 200 whether or not the token was known.
    '/oauth2/revoke': (res, { form }) => {
      if (fake.revokeWorks) fake.live.delete(form.get('token') ?? '');
      res.writeHead(200).end();
    },
    '/logout': (res, { query }) =>
      void res
        .writeHead(302, {
          location: query.get('logout_uri') ?? '',
          'set-cookie': [
            `session=${MARK}-cleared; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT`,
            'gone=; Max-Age=0',
            `csrf=${MARK}-csrf; Path=/`,
            `${MARK}-nameless; Path=/`,
          ],
        })
        .end(),
  };
  const server: Server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://fake');
      const seen: Seen = {
        method: req.method ?? '',
        path: url.pathname,
        query: url.searchParams,
        form: new URLSearchParams(await body(req)),
        cookie: req.headers.cookie,
      };
      fake.seen.push(seen);
      const answer = fake.answers[url.pathname] ?? normal[url.pathname];
      if (answer) answer(res, seen);
      else res.writeHead(404).end();
    })();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const fake: FakeServer = {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    seen: [],
    answers: {},
    live: new Set([REFRESH]),
    revokeWorks: true,
    close: () =>
      new Promise((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
  return fake;
}

let issuer: FakeServer;
let dir: string;
const extraServers: FakeServer[] = [];

beforeEach(async () => {
  issuer = await startIssuer();
  dir = mkdtempSync(join(tmpdir(), 'uib-end-session-'));
});

afterEach(async () => {
  await Promise.all([issuer, ...extraServers.splice(0)].map((s) => s.close()));
  rmSync(dir, { recursive: true, force: true });
});

const cookie = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  name: 'session',
  value: `${MARK}-cookie`,
  domain: '127.0.0.1',
  path: '/',
  expires: -1,
  secure: false,
  ...over,
});

const signedIn = (over: Record<string, string> = {}): Record<string, string> => ({
  auth_bearer_refresh_token: REFRESH,
  auth_bearer_access_token: BEARER,
  ...over,
});

function writeArtifact(content: unknown): string {
  const path = join(dir, 'auth.json');
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
  return path;
}

const artifact = (over: Record<string, unknown> = {}): string =>
  writeArtifact({
    cookies: [cookie()],
    origins: [],
    [SESSION_STORAGE_KEY]: { [APP]: signedIn() },
    ...over,
  });

interface Ran {
  code: number;
  out: string;
  err: string;
  /** The parsed line. Reading it fails the test when the run printed none. */
  readonly line: EndSessionResult;
}

/** Run in-process, and assert on EVERY run that no secret was printed. */
async function run(args: string[]): Promise<Ran> {
  let out = '';
  let err = '';
  const code = await runEndSession(args, {
    stdout: (t) => void (out += t),
    stderr: (t) => void (err += t),
  });
  expect(out + err).not.toContain(MARK);
  return {
    code,
    out,
    err,
    get line(): EndSessionResult {
      expect(out).toMatch(/^[{]/);
      return JSON.parse(out);
    },
  };
}

const end = (path: string, ...rest: string[]): Promise<Ran> =>
  run(['--storage-state', path, '--hosted-ui', issuer.origin, ...rest]);

describe('ending a session', () => {
  it('reads, revokes, logs out and reads again, and only then says revoked', async () => {
    const { code, out, line } = await end(artifact());

    expect(paths(issuer)).toEqual(['/oauth2/token', '/oauth2/revoke', '/logout', '/oauth2/token']);
    expect(line).toEqual({
      mode: 'end',
      refresh_token: 'revoked',
      before: { refresh_token: 'valid', status: 200 },
      revoke: { status: 200 },
      hosted_logout: {
        status: 302,
        cookies_sent: ['session'],
        set_cookies: [
          { name: 'session', expires_now: true },
          { name: 'gone', expires_now: true },
          { name: 'csrf', expires_now: false },
          { name: '', expires_now: false },
        ],
        redirects_to_logout_uri: true,
      },
      after: { refresh_token: 'refused', status: 400, oauth_error: 'invalid_grant' },
      rotation_detected: false,
      residue: { bearer_exp: new Date(BEARER_EXP * 1000).toISOString() },
      hosted_session_server_side: 'not_measured',
    });
    expect(code).toBe(0);
    expect(out.trimEnd()).not.toContain('\n');
  });

  it('sends what each endpoint needs, with the client id read from the stored bearer', async () => {
    await end(artifact());
    const [read, revoke, logout] = issuer.seen;
    expect(read.method).toBe('POST');
    expect(Object.fromEntries(read.form)).toEqual({
      grant_type: 'refresh_token',
      refresh_token: REFRESH,
      client_id: CLIENT,
    });
    expect(revoke.method).toBe('POST');
    expect(Object.fromEntries(revoke.form)).toEqual({ token: REFRESH, client_id: CLIENT });
    expect(logout.method).toBe('GET');
    expect(Object.fromEntries(logout.query)).toEqual({
      client_id: CLIENT,
      logout_uri: `${APP}/login`,
    });
    expect(logout.cookie).toBe(`session=${MARK}-cookie`);
  });

  it('does not call a token the issuer never knew revoked', async () => {
    issuer.live.clear();
    const { code, line } = await end(artifact());
    expect(line.revoke).toEqual({ status: 200 });
    expect(line.refresh_token).toBe('refused');
    expect(code).toBe(5);
  });

  it('reports valid when the revoke answered 200 but the token still works', async () => {
    issuer.revokeWorks = false;
    const { code, line } = await end(artifact());
    expect(line.revoke).toEqual({ status: 200 });
    expect(line.refresh_token).toBe('valid');
    expect(code).toBe(3);
  });

  it('is refused, not revoked, when the token was never seen working', async () => {
    let reads = 0;
    issuer.answers['/oauth2/token'] = (res, seen) =>
      reads++ === 0 ? json(503, {})(res, seen) : json(400, { error: 'invalid_grant' })(res, seen);
    const { code, line } = await end(artifact());
    expect(line.before).toEqual({
      refresh_token: 'unknown',
      status: 503,
      reason: 'unexpected_status',
    });
    expect(line.refresh_token).toBe('refused');
    expect(code).toBe(5);
  });

  it('still logs out and reads back when the revoke fails', async () => {
    issuer.answers['/oauth2/revoke'] = json(400, { error: 'invalid_request' });
    const { code, line } = await end(artifact());
    expect(line.revoke).toEqual({ status: 400, reason: 'unexpected_status' });
    expect(line.hosted_logout?.status).toBe(302);
    expect(line.refresh_token).toBe('valid');
    expect(code).toBe(3);
  });

  it('says when the logout did not redirect to the sign-out URL', async () => {
    issuer.answers['/logout'] = (res) =>
      void res.writeHead(302, { location: '/error?reason=mismatch' }).end();
    const { line } = await end(artifact());
    expect(line.hosted_logout).toMatchObject({ status: 302, redirects_to_logout_uri: false });
  });

  it('keeps the exit code about the token when only the logout fails', async () => {
    issuer.answers['/logout'] = json(500, {});
    const { code, line } = await end(artifact());
    expect(line.hosted_logout).toMatchObject({ status: 500, redirects_to_logout_uri: false });
    expect(line.refresh_token).toBe('revoked');
    expect(code).toBe(0);
  });
});

describe('--check', () => {
  it('only reads', async () => {
    const { code, line } = await end(artifact(), '--check');
    expect(paths(issuer)).toEqual(['/oauth2/token']);
    expect(line).toMatchObject({
      mode: 'check',
      refresh_token: 'valid',
      revoke: null,
      after: null,
    });
    expect(code).toBe(3);
  });

  it('reports refused after a sign-out', async () => {
    issuer.live.clear();
    const { code, line } = await end(artifact(), '--check');
    expect(line.refresh_token).toBe('refused');
    expect(code).toBe(5);
  });

  it.each<[string, Answer, Record<string, unknown>]>([
    ['a 5xx', json(500, {}), { status: 500, reason: 'unexpected_status' }],
    [
      'another OAuth error',
      json(400, { error: 'invalid_client' }),
      { status: 400, reason: 'unexpected_status', oauth_error: 'invalid_client' },
    ],
    [
      'an error code OAuth does not define',
      json(400, { error: `${MARK}-echoed` }),
      { status: 400, reason: 'unexpected_status' },
    ],
    [
      'invalid_grant under another status',
      json(401, { error: 'invalid_grant' }),
      { status: 401, reason: 'unexpected_status', oauth_error: 'invalid_grant' },
    ],
    [
      'a 200 with no token',
      json(200, { ok: true }),
      { status: 200, reason: 'not_a_token_response' },
    ],
    [
      'a 200 that is a web page',
      (res) => void res.writeHead(200).end(`<html>${MARK}</html>`),
      { status: 200, reason: 'not_a_token_response' },
    ],
    [
      'a dropped connection',
      (res) => void res.destroy(),
      { status: null, reason: 'request_failed' },
    ],
  ])('is unknown on %s', async (_name, answer, expected) => {
    issuer.answers['/oauth2/token'] = answer;
    const { code, line } = await end(artifact(), '--check');
    expect(line.before).toEqual({ refresh_token: 'unknown', ...expected });
    expect(line.reason).toBe(expected.reason);
    expect(line.refresh_token).toBe('unknown');
    expect(code).toBe(4);
  });

  it('is unknown when the issuer does not answer in time', async () => {
    issuer.answers['/oauth2/token'] = () => {};
    const { code, line } = await end(artifact(), '--check', '--timeout', '100');
    expect(line.before).toEqual({ refresh_token: 'unknown', status: null, reason: 'timeout' });
    expect(code).toBe(4);
  });
});

describe('a rotating issuer', () => {
  it('revokes the replacement token it was handed and reports unknown', async () => {
    const successor = `${MARK}-successor`;
    issuer.live.add(successor);
    issuer.answers['/oauth2/token'] = json(200, {
      access_token: `${MARK}-access`,
      refresh_token: successor,
    });
    const { code, line } = await end(artifact(), '--check');
    expect(issuer.live.has(successor)).toBe(false);
    expect(line).toMatchObject({
      refresh_token: 'unknown',
      rotation_detected: true,
      before: { reason: 'rotated', successor_revoke: { status: 200 } },
    });
    expect(code).toBe(4);
  });

  it('never reports revoked, even when the second read is refused', async () => {
    let reads = 0;
    issuer.answers['/oauth2/token'] = (res, seen) =>
      reads++ === 0
        ? json(200, { access_token: 'a', refresh_token: `${MARK}-successor` })(res, seen)
        : json(400, { error: 'invalid_grant' })(res, seen);
    const { code, line } = await end(artifact());
    expect(line.after?.refresh_token).toBe('refused');
    expect(line).toMatchObject({ refresh_token: 'unknown', reason: 'rotated' });
    expect(code).toBe(4);
  });

  it('treats an issuer that echoes the same refresh token as not rotating', async () => {
    issuer.answers['/oauth2/token'] = json(200, { access_token: 'a', refresh_token: REFRESH });
    const { line } = await end(artifact(), '--check');
    expect(line).toMatchObject({ refresh_token: 'valid', rotation_detected: false });
    expect(paths(issuer)).toEqual(['/oauth2/token']);
  });
});

describe('where secrets go', () => {
  it.each(['/oauth2/token', '/oauth2/revoke', '/logout'])(
    'does not follow a 307 from %s to another host',
    async (path) => {
      const other = await startIssuer();
      extraServers.push(other);
      issuer.answers[path] = (res) =>
        void res.writeHead(307, { location: `${other.origin}${path}` }).end();
      const { code, line } = await end(artifact());
      expect(other.seen).toEqual([]);
      expect(paths(issuer)).toContain(path);
      if (path === '/oauth2/token') {
        expect(line.before).toEqual({
          refresh_token: 'unknown',
          status: 307,
          reason: 'redirected',
        });
        expect(code).toBe(4);
      }
      if (path === '/oauth2/revoke') {
        expect(line.revoke).toEqual({ status: 307, reason: 'redirected' });
      }
    }
  );

  it('sends the hosted UI only cookies that are its own, in date, for the path and scheme', async () => {
    const cookies = [
      cookie({ name: 'ours' }),
      cookie({ name: 'ours-dotted', domain: '.127.0.0.1' }),
      cookie({ name: 'ours-logout-path', path: '/logout' }),
      cookie({ name: 'ours-in-date', expires: Date.now() / 1000 + 3600 }),
      cookie({ name: 'other-host', domain: 'app.example.test' }),
      cookie({ name: 'suffix-host', domain: 'evil-127.0.0.1' }),
      cookie({ name: 'parent-domain', domain: '.0.0.1' }),
      cookie({ name: 'other-path', path: '/log' }),
      cookie({ name: 'expired', expires: 1 }),
      cookie({ name: 'https-only', secure: true }),
    ];
    const { line } = await end(artifact({ cookies }));
    const ours = ['ours', 'ours-dotted', 'ours-logout-path', 'ours-in-date'];
    expect(line.hosted_logout?.cookies_sent).toEqual(ours);
    const sent = issuer.seen.find((s) => s.path === '/logout')?.cookie;
    expect(sent?.split('; ').map((c) => c.split('=')[0])).toEqual(ours);
    for (const other of issuer.seen.filter((s) => s.path !== '/logout')) {
      expect(other.cookie).toBeUndefined();
    }
  });

  it.each([
    'http://issuer.example.test',
    'http://localhost.example.test',
    'http://127.0.0.1.example.test',
    'http://localhost@issuer.example.test',
    'https://user:pass@issuer.example.test',
    'https://issuer.example.test/path',
    'https://issuer.example.test?q=1',
    'ftp://localhost',
    'issuer.example.test',
  ])('refuses --hosted-ui %s', (value) => {
    expect(() => parseArgs(['--storage-state', 'a', '--hosted-ui', value])).toThrow(
      EndSessionCliArgError
    );
  });

  it.each([
    ['https://issuer.example.test/', 'https://issuer.example.test'],
    ['http://localhost:9', 'http://localhost:9'],
    ['http://127.0.0.1:9', 'http://127.0.0.1:9'],
    ['http://[::1]:9', 'http://[::1]:9'],
  ])('accepts --hosted-ui %s', (value, origin) => {
    expect(parseArgs(['--storage-state', 'a', '--hosted-ui', value]).hostedUi).toBe(origin);
  });

  it('will not send a token to the default issuer unless the artifact holds its cookie', async () => {
    const { code, out, err } = await run(['--storage-state', artifact()]);
    expect(code).toBe(2);
    expect(out).toBe('');
    expect(err).toContain('--hosted-ui is required');
  });

  it('uses the default issuer when the artifact holds its cookie', async () => {
    const fetched: string[] = [];
    vi.stubGlobal('fetch', async (url: URL) => {
      fetched.push(url.href);
      return new Response(null, { status: 503 });
    });
    try {
      const path = artifact({ cookies: [cookie({ domain: 'auth.qontinui.io' })] });
      expect((await run(['--storage-state', path, '--check'])).code).toBe(4);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(fetched).toEqual(['https://auth.qontinui.io/oauth2/token']);
  });
});

describe('reading the artifact', () => {
  it.each<[string, () => string, string]>([
    ['is missing', () => join(dir, 'absent.json'), 'artifact_unreadable'],
    ['is not JSON', () => writeArtifact(`${MARK} not json`), 'artifact_not_json'],
    ['is a JSON array', () => writeArtifact([MARK]), 'artifact_not_json'],
    [
      'has no sessionStorage',
      () => artifact({ [SESSION_STORAGE_KEY]: undefined }),
      'no_refresh_token_in_artifact',
    ],
    [
      'holds a half-written token',
      () =>
        artifact({
          [SESSION_STORAGE_KEY]: { [APP]: signedIn({ auth_bearer_refresh_token: `"${MARK}` }) },
        }),
      'refresh_token_unreadable',
    ],
  ])('is unknown, with a reason, when it %s', async (_name, path, reason) => {
    const { code, line } = await end(path());
    expect(line).toMatchObject({ refresh_token: 'unknown', reason, before: null, after: null });
    expect(code).toBe(4);
    expect(paths(issuer)).not.toContain('/oauth2/token');
  });

  it('still ends the hosted session when there is no refresh token', async () => {
    const path = artifact({
      [SESSION_STORAGE_KEY]: { [APP]: { auth_bearer_access_token: BEARER } },
    });
    const { code, line } = await end(path);
    expect(paths(issuer)).toEqual(['/logout']);
    expect(line.hosted_logout?.status).toBe(302);
    expect(line.reason).toBe('no_refresh_token_in_artifact');
    expect(code).toBe(4);
  });

  it('sends nothing under --check when there is no refresh token', async () => {
    const path = artifact({
      [SESSION_STORAGE_KEY]: { [APP]: { auth_bearer_access_token: BEARER } },
    });
    expect((await end(path, '--check')).code).toBe(4);
    expect(issuer.seen).toEqual([]);
  });

  it('asks which origin when several hold a token, and takes the answer', async () => {
    const second = 'https://second.example.test';
    const path = artifact({ [SESSION_STORAGE_KEY]: { [APP]: signedIn(), [second]: signedIn() } });
    const refused = await end(path);
    expect(refused.code).toBe(2);
    expect(refused.err).toContain(`(${APP}, ${second})`);
    expect(issuer.seen).toEqual([]);

    expect((await end(path, '--origin', second)).code).toBe(0);
    const logout = issuer.seen.find((s) => s.path === '/logout');
    expect(logout?.query.get('logout_uri')).toBe(`${second}/login`);
  });

  it('decodes a token and bearer stored as JSON strings, under a named key', async () => {
    const stored = {
      rt: JSON.stringify(REFRESH),
      auth_bearer_access_token: JSON.stringify(BEARER),
    };
    const path = artifact({ [SESSION_STORAGE_KEY]: { [APP]: stored } });
    expect((await end(path, '--refresh-key', 'rt')).code).toBe(0);
    expect(issuer.seen[0].form.get('refresh_token')).toBe(REFRESH);
    expect(issuer.seen[0].form.get('client_id')).toBe(CLIENT);
  });

  it.each([
    ['a client_id claim', jwt({ client_id: CLIENT })],
    ['a one-entry audience', jwt({ aud: [CLIENT] })],
  ])('takes the client id from %s', async (_name, bearer) => {
    const stored = signedIn({ auth_bearer_access_token: bearer });
    expect((await end(artifact({ [SESSION_STORAGE_KEY]: { [APP]: stored } }))).code).toBe(0);
    expect(issuer.seen[0].form.get('client_id')).toBe(CLIENT);
  });

  it('needs --client-id when the bearer names no client, and prefers the flag', async () => {
    const opaque = signedIn({ auth_bearer_access_token: `${MARK}-opaque` });
    const refused = await end(artifact({ [SESSION_STORAGE_KEY]: { [APP]: opaque } }));
    expect(refused.code).toBe(2);
    expect(refused.err).toContain('--client-id is required');
    expect(issuer.seen).toEqual([]);

    await end(artifact(), '--client-id', 'named', '--logout-uri', 'https://out.example.test/bye');
    expect(issuer.seen[0].form.get('client_id')).toBe('named');
    expect(issuer.seen[2].query.get('logout_uri')).toBe('https://out.example.test/bye');
  });
});

describe('arguments', () => {
  it.each([
    [[]],
    [['--storage-state']],
    [['--storage-state', '']],
    [['--storage-state', 'a', '--hosted-ui']],
    [['--storage-state', 'a', '--hosted-ui', '--check']],
    [['--storage-state', 'a', '--timeout', '0']],
    [['--storage-state', 'a', '--timeout', '3000000000']],
    [['--storage-state', 'a', '-check']],
    [['--storage-state', 'a', 'check']],
    [['--storage-state', 'a', '--storage-state', 'b']],
    [['--storage-state', 'a', '--origin', 'https://app.example.test/login']],
    [['--storage-state', 'a', '--logout-uri', '/login']],
    [['--storage-state', 'a', '--nope']],
  ])('exits 2 on %j', async (args) => {
    const { code, out, err } = await run(args);
    expect(code).toBe(2);
    expect(out).toBe('');
    expect(err).toContain('Required:');
  });

  it('prints help without needing an artifact', async () => {
    const { code, out } = await run(['--help']);
    expect(code).toBe(0);
    expect(out).toContain('--storage-state <path>');
  });
});

describe('the built bin', () => {
  it('runs, prints the line and exits with the code', async () => {
    const args = [BIN, '--storage-state', artifact(), '--hosted-ui', issuer.origin];
    const ran = await new Promise<{ code: unknown; out: string; err: string }>((done) => {
      execFile(process.execPath, args, (error, out, err) =>
        done({ code: error ? error.code : 0, out, err })
      );
    });
    expect(ran.err).toBe('');
    expect(JSON.parse(ran.out)).toMatchObject({ refresh_token: 'revoked' });
    expect(ran.out).not.toContain(MARK);
    expect(ran.code).toBe(0);
  });
});
