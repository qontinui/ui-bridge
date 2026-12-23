/**
 * `ui-bridge-end-session` — end a captured sign-in session at its issuer, and
 * read back that it ended.
 *
 * `ui-bridge-login-web --storage-state-out auth.json` writes a refresh token
 * into the artifact. Deleting the file does not end the session: the token
 * stays usable until it expires (30 days for qontinui.io). This bin revokes it
 * at the hosted UI (RFC 7009), sends the hosted UI's logout, and then proves
 * the result with a refresh grant.
 *
 *   ui-bridge-end-session --storage-state auth.json
 *
 * It needs no browser and no peer package, only Node's `fetch`.
 *
 * `revoked` is an OBSERVED TRANSITION, never a single answer. A revoke endpoint
 * answers 200 for a token it does not know, and `invalid_grant` also covers a
 * mis-read, expired or other-client token. So the token is read before the
 * revoke as well as after it: `valid` then `refused` is `revoked`, and
 * `refused` alone stays `refused`.
 *
 * Secrets: tokens and cookie values are sent only to the hosted UI origin,
 * redirects are never followed (a followed 307 would re-send the form body,
 * token included, to another host), and nothing printed carries a value or a
 * caught error's message (`JSON.parse` quotes the text it could not parse).
 */

import { readFileSync } from 'node:fs';
import {
  ArgReader,
  COMMON_FLAGS,
  parsePositiveInt,
  rejectEmptyValue,
} from '@qontinui/ui-bridge-cli-args';
import { redactSecrets, redactStrings } from './console-redaction.js';
import { SESSION_STORAGE_KEY, type StorageStateArtifact } from './session-storage-capture.js';

const DEFAULT_HOSTED_UI = 'https://auth.qontinui.io';
const DEFAULT_REFRESH_KEY = 'auth_bearer_refresh_token';
/** Where the app keeps its bearer. qontinui-web stores the ID token here, so it carries `aud`. */
const BEARER_KEY = 'auth_bearer_access_token';
const DEFAULT_TIMEOUT_MS = 15_000;
/** Node turns a longer timer into a 1 ms one. */
const MAX_TIMEOUT_MS = 2_147_483_647;
const LOGOUT_PATH = '/logout';

export const USAGE = `ui-bridge-end-session — revoke a captured session's refresh token and read it back

Required:
  --storage-state <path>   Artifact written by ui-bridge-login-web --storage-state-out.

Options:
  --check                  Only read whether the refresh token still works. If the issuer
                           rotates refresh tokens, even a read uses the stored one up
                           and ends the session; "rotation_detected" says so.
  --origin <origin>        App origin whose sessionStorage holds the token (default: the
                           only origin in the artifact that holds it).
  --refresh-key <key>      sessionStorage key of the refresh token
                           (default ${DEFAULT_REFRESH_KEY}).
  --hosted-ui <origin>     Origin of the hosted UI that issued the token. Defaults to
                           ${DEFAULT_HOSTED_UI} only when the artifact holds a cookie for
                           that host. https is required except on a loopback host.
  --client-id <id>         OAuth client id (default: the stored bearer's audience).
  --logout-uri <url>       Registered sign-out URL (default <origin>/login).
  --timeout <ms>           Budget per request (default ${DEFAULT_TIMEOUT_MS}).
  --quiet                  Accepted for parity with the other bins; nothing is logged.
  --help, -h               Print this help and exit.

Prints ONE JSON line. "refresh_token" and the exit code say how it ended:
  0  revoked   it worked before the revoke and is refused after it
  3  valid     it still works
  4  unknown   no answer that settles it, or no token in the artifact ("reason" says)
  5  refused   the issuer refuses it, but it was never seen working in this run
               (what --check answers after a sign-out)
  2  usage error

The exit code is about the refresh token only. The hosted UI accepted the logout if
"hosted_logout.redirects_to_logout_uri" is true and "cookies_sent" is not empty;
whether its server ended that session is not measured. Delete the artifact only
after exit 0 and an accepted logout. If only the logout failed, run this again: it
then exits 5, which is expected once an earlier run said revoked.
Access and ID tokens already issued stay usable until they expire;
"residue.bearer_exp" is when the stored one does.

Examples:
  ui-bridge-end-session --storage-state auth.json
  ui-bridge-end-session --storage-state auth.json --check
`;

/** A usage error: exit 2 with the usage text. */
export class EndSessionCliArgError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EndSessionCliArgError';
  }
}

const argError = (message: string): Error => new EndSessionCliArgError(message);

/** Parsed, validated CLI arguments; `null` means "not given, resolve it from the artifact". */
export interface EndSessionCliArgs {
  help: boolean;
  storageState: string;
  check: boolean;
  origin: string | null;
  refreshKey: string;
  hostedUi: string | null;
  clientId: string | null;
  logoutUri: string | null;
  timeoutMs: number;
}

const VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--storage-state',
  '--origin',
  '--refresh-key',
  '--hosted-ui',
  '--client-id',
  '--logout-uri',
  '--timeout',
]);
const KNOWN_FLAGS: ReadonlySet<string> = new Set([...COMMON_FLAGS, ...VALUE_FLAGS, '--check']);

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Parse a bare `scheme://host[:port]`; userinfo, path, query and fragment are refused. */
function parseBareOrigin(flag: string, raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw argError(`${flag} expects an origin such as ${DEFAULT_HOSTED_UI}`);
  }
  const isHttp = url.protocol === 'https:' || url.protocol === 'http:';
  if (!isHttp || url.href !== `${url.origin}/`) {
    throw argError(
      `${flag} expects a bare http(s) origin, with no credentials, path, query or fragment`
    );
  }
  return url;
}

/**
 * Refuse stray and repeated arguments. ArgReader ignores `check` and `-check`,
 * and ignoring either one would end a session the caller meant only to read.
 */
function rejectStrayArgs(argv: readonly string[]): void {
  const seen = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!KNOWN_FLAGS.has(arg)) throw argError(`Unexpected argument #${i + 1}: not a known flag`);
    if (seen.has(arg)) throw argError(`${arg} was given more than once`);
    seen.add(arg);
    if (VALUE_FLAGS.has(arg)) i++; // the next token is this flag's value
  }
}

export function parseArgs(argv: readonly string[]): EndSessionCliArgs {
  const reader = new ArgReader(argv, KNOWN_FLAGS, argError, VALUE_FLAGS);
  rejectStrayArgs(argv);
  const value = (flag: string): string | null => {
    const v = rejectEmptyValue(flag, reader.value(flag), argError);
    // A trailing `--hosted-ui` must not fall back to the default host in silence.
    if (v === null && argv[argv.length - 1] === flag) throw argError(`${flag} expects a value`);
    return v;
  };

  const help = reader.has('--help') || reader.has('-h');
  const storageState = help ? '' : value('--storage-state');
  if (storageState === null) throw argError('--storage-state <path> is required');

  const origin = value('--origin');
  const hostedUi = value('--hosted-ui');
  let hostedOrigin: string | null = null;
  if (hostedUi !== null) {
    const url = parseBareOrigin('--hosted-ui', hostedUi);
    if (url.protocol !== 'https:' && !LOOPBACK_HOSTS.has(url.hostname)) {
      throw argError('--hosted-ui must be https, except on a loopback host');
    }
    hostedOrigin = url.origin;
  }
  const logoutUri = value('--logout-uri');
  if (logoutUri !== null && !/^https?:\/\//i.test(logoutUri)) {
    throw argError('--logout-uri expects an absolute http(s) URL');
  }
  const timeout = value('--timeout');
  const timeoutMs =
    timeout === null ? DEFAULT_TIMEOUT_MS : parsePositiveInt('--timeout', timeout, argError);
  if (timeoutMs > MAX_TIMEOUT_MS) throw argError(`--timeout must be at most ${MAX_TIMEOUT_MS}`);

  return {
    help,
    storageState,
    check: reader.has('--check'),
    origin: origin === null ? null : parseBareOrigin('--origin', origin).origin,
    refreshKey: value('--refresh-key') ?? DEFAULT_REFRESH_KEY,
    hostedUi: hostedOrigin,
    clientId: value('--client-id'),
    logoutUri,
    timeoutMs,
  };
}

/** Why something could not be settled. Fixed codes: a caught message can quote a secret. */
export type Reason =
  | 'artifact_unreadable'
  | 'artifact_not_json'
  | 'no_refresh_token_in_artifact'
  | 'refresh_token_unreadable'
  | 'redirected'
  | 'unexpected_status'
  | 'not_a_token_response'
  | 'rotated'
  | 'timeout'
  | 'request_failed';

/** One request's outcome: its status, or why there was none. */
export interface StepResult {
  status: number | null;
  reason?: Reason;
}

/** What one refresh grant said about the token. */
export interface TokenRead extends StepResult {
  refresh_token: 'valid' | 'refused' | 'unknown';
  /** The issuer's error code, when it is one the OAuth token endpoint defines. */
  oauth_error?: string;
  /** Revocation of the replacement token a rotating issuer handed back. */
  successor_revoke?: StepResult;
}

export interface HostedLogoutResult extends StepResult {
  /** Names only. */
  cookies_sent: string[];
  set_cookies: { name: string; expires_now: boolean }[];
  redirects_to_logout_uri: boolean;
}

/** The JSON line. */
export interface EndSessionResult {
  mode: 'end' | 'check';
  refresh_token: 'revoked' | TokenRead['refresh_token'];
  reason?: Reason;
  before: TokenRead | null;
  revoke: StepResult | null;
  hosted_logout: HostedLogoutResult | null;
  after: TokenRead | null;
  rotation_detected: boolean;
  residue: { bearer_exp: string | null };
  hosted_session_server_side: 'not_measured';
}

const EXIT_CODES: Record<EndSessionResult['refresh_token'], number> = {
  revoked: 0,
  valid: 3,
  unknown: 4,
  refused: 5,
};
const EXIT_USAGE = 2;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/** `JSON.parse` that answers `undefined` rather than an error quoting its input. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** A stored string, decoded once if the app stored it as a JSON string. */
function decodeStored(raw: string | null): string | null {
  return raw?.startsWith('"') ? nonEmptyString(parseJson(raw)) : raw;
}

/** A JWT's claims, UNVERIFIED: used only for defaults and for reporting an expiry. */
function unverifiedClaims(jwt: string | null): Record<string, unknown> {
  const payload = jwt?.split('.')[1];
  const claims = payload && parseJson(Buffer.from(payload, 'base64url').toString('utf8'));
  return isRecord(claims) ? claims : {};
}

function clientIdFrom(claims: Record<string, unknown>): string | null {
  const aud = Array.isArray(claims.aud) && claims.aud.length === 1 ? claims.aud[0] : claims.aud;
  return nonEmptyString(aud) ?? nonEmptyString(claims.client_id);
}

function expiryFrom(claims: Record<string, unknown>): string | null {
  const date = new Date(typeof claims.exp === 'number' ? claims.exp * 1000 : NaN);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

interface ArtifactCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  /** Seconds since the epoch; -1 for a session cookie, as Playwright writes it. */
  expires: number;
}

function readCookies(artifact: StorageStateArtifact): ArtifactCookie[] {
  if (!Array.isArray(artifact.cookies)) return [];
  return artifact.cookies.filter(isRecord).flatMap((c) =>
    typeof c.name === 'string' && typeof c.value === 'string' && typeof c.domain === 'string'
      ? [
          {
            name: c.name,
            value: c.value,
            domain: c.domain,
            path: nonEmptyString(c.path) ?? '/',
            secure: c.secure === true,
            expires: typeof c.expires === 'number' ? c.expires : -1,
          },
        ]
      : []
  );
}

/** Exact host only: a parent-domain cookie may belong to other hosts too, so it is not sent. */
function isForHost(cookie: ArtifactCookie, hostname: string): boolean {
  return cookie.domain.replace(/^\./, '').toLowerCase() === hostname;
}

function isForPath(cookie: ArtifactCookie, path: string): boolean {
  const base = cookie.path.replace(/\/$/, '');
  return path === base || path.startsWith(`${base}/`);
}

function cookiesForLogout(cookies: readonly ArtifactCookie[], hosted: URL): ArtifactCookie[] {
  const now = Date.now() / 1000;
  return cookies.filter(
    (c) =>
      isForHost(c, hosted.hostname) &&
      isForPath(c, LOGOUT_PATH) &&
      (!c.secure || hosted.protocol === 'https:') &&
      (c.expires < 0 || c.expires > now)
  );
}

/** Send one request, never following a redirect. Resolves to a reason instead of throwing. */
async function send<T>(
  url: URL,
  init: RequestInit,
  timeoutMs: number,
  read: (res: Response) => Promise<T>
): Promise<T | { status: null; reason: 'timeout' | 'request_failed' }> {
  try {
    const signal = AbortSignal.timeout(timeoutMs);
    return await read(await fetch(url, { ...init, redirect: 'manual', signal }));
  } catch (err) {
    const timedOut = err instanceof Error && err.name === 'TimeoutError';
    return { status: null, reason: timedOut ? 'timeout' : 'request_failed' };
  }
}

const isRedirect = (status: number): boolean => status >= 300 && status < 400;

/** The error codes RFC 6749 §5.2 defines; anything else a server says is not echoed. */
const OAUTH_ERRORS: ReadonlySet<string> = new Set([
  'invalid_request',
  'invalid_client',
  'invalid_grant',
  'unauthorized_client',
  'unsupported_grant_type',
  'invalid_scope',
]);

/** The issuer side of one session. */
class Issuer {
  constructor(
    private readonly hosted: URL,
    private readonly clientId: string,
    private readonly timeoutMs: number
  ) {}

  revoke(token: string): Promise<StepResult> {
    return this.post('/oauth2/revoke', { token }, async (res) => {
      await res.body?.cancel();
      if (res.status === 200) return { status: res.status };
      return { status: res.status, reason: failureReason(res.status) };
    });
  }

  /**
   * Ask for new tokens with `token`. The minted tokens are dropped unread, but
   * a replacement refresh token is a live credential nobody holds, so a
   * rotating issuer's is revoked here.
   */
  async read(token: string): Promise<TokenRead> {
    let successor: string | null = null;
    const form = { grant_type: 'refresh_token', refresh_token: token };
    const answer = await this.post('/oauth2/token', form, async (res): Promise<TokenRead> => {
      const { status } = res;
      const parsed = parseJson(await res.text());
      const body = isRecord(parsed) ? parsed : {};
      if (status === 200) {
        const returned = nonEmptyString(body.refresh_token);
        if (returned !== null && returned !== token) {
          successor = returned;
          return { refresh_token: 'unknown', status, reason: 'rotated' };
        }
        return (nonEmptyString(body.access_token) ?? nonEmptyString(body.id_token))
          ? { refresh_token: 'valid', status }
          : { refresh_token: 'unknown', status, reason: 'not_a_token_response' };
      }
      if (status === 400 && body.error === 'invalid_grant') {
        return { refresh_token: 'refused', status, oauth_error: body.error };
      }
      return {
        refresh_token: 'unknown',
        status,
        reason: failureReason(status),
        ...(typeof body.error === 'string' && OAUTH_ERRORS.has(body.error)
          ? { oauth_error: body.error }
          : {}),
      };
    });
    const read: TokenRead =
      'refresh_token' in answer ? answer : { refresh_token: 'unknown', ...answer };
    return successor === null ? read : { ...read, successor_revoke: await this.revoke(successor) };
  }

  /** End the hosted UI's cookie session, as the app's own Log out navigation does. */
  async logout(cookies: readonly ArtifactCookie[], logoutUri: string): Promise<HostedLogoutResult> {
    const url = new URL(LOGOUT_PATH, this.hosted);
    url.searchParams.set('client_id', this.clientId);
    url.searchParams.set('logout_uri', logoutUri);
    const sent = cookiesForLogout(cookies, this.hosted);
    const result: HostedLogoutResult = {
      status: null,
      cookies_sent: sent.map((c) => c.name),
      set_cookies: [],
      redirects_to_logout_uri: false,
    };
    const headers: Record<string, string> =
      sent.length > 0 ? { cookie: sent.map((c) => `${c.name}=${c.value}`).join('; ') } : {};
    const answer = await send(url, { headers }, this.timeoutMs, async (res) => {
      await res.body?.cancel();
      return {
        status: res.status,
        set_cookies: res.headers.getSetCookie().map(describeSetCookie),
        redirects_to_logout_uri:
          isRedirect(res.status) && sameUrl(res.headers.get('location'), logoutUri, url),
      };
    });
    return { ...result, ...answer };
  }

  private post<T>(
    path: string,
    form: Record<string, string>,
    read: (res: Response) => Promise<T>
  ): Promise<T | { status: null; reason: 'timeout' | 'request_failed' }> {
    const body = new URLSearchParams({ ...form, client_id: this.clientId });
    return send(new URL(path, this.hosted), { method: 'POST', body }, this.timeoutMs, read);
  }
}

function failureReason(status: number): Reason {
  return isRedirect(status) ? 'redirected' : 'unexpected_status';
}

function sameUrl(location: string | null, expected: string, base: URL): boolean {
  if (location === null) return false;
  try {
    return new URL(location, base).href === new URL(expected).href;
  } catch {
    return false;
  }
}

/** A Set-Cookie header's name, and whether it deletes the cookie. Never its value. */
function describeSetCookie(header: string): { name: string; expires_now: boolean } {
  const [pair, ...attributes] = header.split(';');
  const attribute = (name: string): string | undefined =>
    attributes
      .map((a) => a.trim())
      .find((a) => a.toLowerCase().startsWith(`${name}=`))
      ?.slice(name.length + 1);
  const maxAge = attribute('max-age');
  // Max-Age wins over Expires (RFC 6265 §5.3).
  const expiresNow =
    maxAge !== undefined
      ? Number(maxAge) <= 0
      : Date.parse(attribute('expires') ?? '') <= Date.now();
  // With no `=` the whole text is the VALUE of a nameless cookie.
  const eq = pair.indexOf('=');
  return { name: eq < 0 ? '' : pair.slice(0, eq).trim(), expires_now: expiresNow };
}

/** Everything the run needs that the flags left to the artifact. */
interface Session {
  refreshToken: string | null;
  tokenReason?: Reason;
  hosted: URL | null;
  clientId: string | null;
  logoutUri: string | null;
  cookies: ArtifactCookie[];
  bearerExp: string | null;
}

function resolveSession(args: EndSessionCliArgs, artifact: StorageStateArtifact): Session {
  const stored: unknown = artifact[SESSION_STORAGE_KEY];
  const origins = Object.entries(isRecord(stored) ? stored : {}).flatMap(([origin, kv]) =>
    isRecord(kv) && (args.origin === null || args.origin === origin) ? [{ origin, kv }] : []
  );
  const holding = origins.filter(({ kv }) => nonEmptyString(kv[args.refreshKey]) !== null);
  if (holding.length > 1) {
    throw argError(
      `more than one origin holds ${args.refreshKey} (${holding.map((o) => o.origin).join(', ')}): choose one with --origin`
    );
  }
  // With no token there may still be a hosted session to end, for the only origin there is.
  const app = holding[0] ?? (origins.length === 1 ? origins[0] : undefined);
  const refreshToken = decodeStored(nonEmptyString(holding[0]?.kv[args.refreshKey]));
  const claims = unverifiedClaims(decodeStored(nonEmptyString(app?.kv[BEARER_KEY])));

  const cookies = readCookies(artifact);
  // The default host gets this artifact's token only if the artifact has been there.
  const defaultHost = new URL(DEFAULT_HOSTED_UI);
  const visitedDefault = cookies.some((c) => isForHost(c, defaultHost.hostname));
  const hosted =
    args.hostedUi !== null ? new URL(args.hostedUi) : visitedDefault ? defaultHost : null;
  const clientId = args.clientId ?? clientIdFrom(claims);

  if (refreshToken !== null && hosted === null) {
    throw argError(
      `--hosted-ui is required: the artifact holds no cookie for ${defaultHost.hostname}, so its token may belong to another issuer`
    );
  }
  if (refreshToken !== null && clientId === null) {
    throw argError('--client-id is required: the artifact holds no bearer that names one client');
  }
  return {
    refreshToken,
    ...(refreshToken === null
      ? {
          tokenReason:
            holding.length === 0 ? 'no_refresh_token_in_artifact' : 'refresh_token_unreadable',
        }
      : {}),
    hosted,
    clientId,
    logoutUri: args.logoutUri ?? (app ? `${app.origin}/login` : null),
    cookies,
    bearerExp: expiryFrom(claims),
  };
}

function readArtifact(path: string): StorageStateArtifact | Reason {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return 'artifact_unreadable';
  }
  const parsed = parseJson(text);
  return isRecord(parsed) ? parsed : 'artifact_not_json';
}

/** `revoked` needs both halves of the transition; see the module comment. */
function conclude(
  before: TokenRead,
  after: TokenRead | null,
  rotated: boolean
): EndSessionResult['refresh_token'] {
  if (rotated) return 'unknown';
  if (after === null) return before.refresh_token;
  return before.refresh_token === 'valid' && after.refresh_token === 'refused'
    ? 'revoked'
    : after.refresh_token;
}

async function endSession(args: EndSessionCliArgs): Promise<EndSessionResult> {
  const result: EndSessionResult = {
    mode: args.check ? 'check' : 'end',
    refresh_token: 'unknown',
    before: null,
    revoke: null,
    hosted_logout: null,
    after: null,
    rotation_detected: false,
    residue: { bearer_exp: null },
    hosted_session_server_side: 'not_measured',
  };
  const artifact = readArtifact(args.storageState);
  if (typeof artifact === 'string') return { ...result, reason: artifact };

  const session = resolveSession(args, artifact);
  const { refreshToken, hosted, clientId, logoutUri, cookies } = session;
  result.residue.bearer_exp = session.bearerExp;
  if (session.tokenReason) result.reason = session.tokenReason;
  if (hosted === null || clientId === null) return result;

  const issuer = new Issuer(hosted, clientId, args.timeoutMs);
  if (refreshToken !== null) result.before = await issuer.read(refreshToken);
  if (!args.check) {
    if (refreshToken !== null) result.revoke = await issuer.revoke(refreshToken);
    if (logoutUri !== null) result.hosted_logout = await issuer.logout(cookies, logoutUri);
    if (refreshToken !== null) result.after = await issuer.read(refreshToken);
  }
  if (result.before !== null) {
    result.rotation_detected = [result.before, result.after].some((r) => r?.reason === 'rotated');
    result.refresh_token = conclude(result.before, result.after, result.rotation_detected);
    if (result.refresh_token === 'unknown') {
      result.reason = result.rotation_detected ? 'rotated' : (result.after ?? result.before).reason;
    }
  }
  return result;
}

/** Where the CLI writes; a test passes its own to see every byte. */
export interface EndSessionIo {
  stdout(text: string): void;
  stderr(text: string): void;
}

/** Run the CLI and answer its exit code. */
export async function runEndSession(argv: readonly string[], io: EndSessionIo): Promise<number> {
  try {
    const args = parseArgs(argv);
    if (args.help) {
      io.stdout(USAGE);
      return 0;
    }
    const result = await endSession(args);
    io.stdout(`${JSON.stringify(redactStrings(result))}\n`);
    return EXIT_CODES[result.refresh_token];
  } catch (err) {
    if (!(err instanceof EndSessionCliArgError)) throw err;
    io.stderr(`${redactSecrets(err.message)}\n\n${USAGE}`);
    return EXIT_USAGE;
  }
}

// Execute only when run as the bin; see login-web-cli.ts for why module
// identity, not argv[1], is the check.
declare const require: NodeRequire | undefined;
declare const module: NodeModule | undefined;
const isMain =
  typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module;

if (isMain) {
  // `exitCode`, not `process.exit()`: a piped stdout must drain first.
  runEndSession(process.argv.slice(2), {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
  }).then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      // No message: it could quote a secret.
      process.stderr.write('[end-session] fatal: unexpected internal error\n');
      process.exitCode = 1;
    }
  );
}
