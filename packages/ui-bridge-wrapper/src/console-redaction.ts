/**
 * One redaction rule for everything the wrapper's CLIs write about a page.
 *
 * A page can log anything, and pages log credentials: a WebSocket URL carrying
 * `?token=<jwt>`, an OAuth callback carrying `?code=`, a fetch wrapper printing
 * its `Authorization` header. Every forwarded browser console line, every
 * page error and every URL the CLIs log or put in a JSON envelope passes
 * through {@link redactSecrets} before it reaches a stream, because those
 * streams end up in agent transcripts, CI logs and bug reports.
 *
 * Duplicated, not imported: the same rule shape lives in
 * `ui-bridge-native/src/transport/relay-logging.ts` (`redactRelayUrl`), and
 * the wrapper does not depend on that package — the same boundary
 * `session-storage-capture.ts` documents for its optional peer.
 *
 * Over-redacting a diagnostic costs a value nobody needed; under-redacting one
 * costs a credential. When in doubt, this module redacts.
 */

/** The marker every redacted value is replaced with. */
export const REDACTED = '<redacted>';

/**
 * Parameter names whose value is a credential wherever they appear as
 * `name=value` after `?`, `&`, `#` or `;`. `code` is the OAuth authorization
 * code on a Cognito callback URL; the rest are the spellings tokens, keys and
 * signatures commonly travel under.
 */
const CREDENTIAL_PARAMS = [
  'token',
  'access_token',
  'id_token',
  'refresh_token',
  'code',
  'auth',
  'authorization',
  'key',
  'api_key',
  'apikey',
  'sig',
  'signature',
  'password',
  'client_secret',
  'session_token',
  'x-amz-security-token',
  'x-amz-signature',
];

/** A credential parameter's value runs until a separator, whitespace or a quote/bracket. */
const CREDENTIAL_PARAM_RE = new RegExp(
  `([?&#;](?:${CREDENTIAL_PARAMS.join('|')})=)[^&#;\\s'"()<>]*`,
  'gi'
);

/**
 * A base64url-encoded JSON object (`{"` encodes to `eyJ`) of real length, with
 * up to four further dot-separated segments: a JWT (three segments), a JWE
 * (five), or a bare encoded header/payload. Wherever it sits — a path segment,
 * an unknown parameter name, free text — it is a bearer credential until
 * proven otherwise.
 */
const JWT_LIKE_RE = /eyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*){0,4}/g;

/**
 * A credential under a quoted JSON key — `"access_token":"…"`, as a page
 * logs a token response object. The key is kept, the string value redacted.
 */
const JSON_CREDENTIAL_RE = new RegExp(
  `("(?:${CREDENTIAL_PARAMS.join('|')})"\\s*:\\s*")[^"]*"`,
  'gi'
);

/**
 * The same parameters percent-encoded inside another URL — a redirect target
 * such as `?next=https%3A%2F%2Fapp%2Fcb%3Fcode%3Dabc`. The value stops at the
 * next `%` escape (an encoded `&` is `%26`).
 */
const ENCODED_CREDENTIAL_PARAM_RE = new RegExp(
  `((?:%3F|%26|%23|%3B)(?:${CREDENTIAL_PARAMS.join('|')})%3D)[^&#;%\\s'"()<>]*`,
  'gi'
);

/** `Authorization: <scheme> <credentials>` — any scheme (Basic, Token, Digest…). */
const AUTHORIZATION_HEADER_RE = /\b(Authorization\s*:\s*[A-Za-z]+\s+)[^\s'"]+/gi;

/** A bare `Bearer <token>` anywhere in text. */
const BEARER_RE = /\b(Bearer)(\s+)[A-Za-z0-9._~+/=-]+/gi;

/** `Cookie:` / `Set-Cookie:` headers: every `name=value` pair keeps its name. */
const COOKIE_HEADER_RE = /\b((?:Set-)?Cookie\s*:\s*)([^\r\n]*)/gi;
const COOKIE_PAIR_RE = /([^\s;=]+)=([^;]*)/g;

/**
 * A bare cookie string — two or more `name=value` pairs joined by `; `, as
 * `console.log(document.cookie)` prints it. Every value is redacted.
 */
const COOKIE_RUN_RE = /(?:[A-Za-z0-9_.-]+=[^;\s]*;\s?)+[A-Za-z0-9_.-]+=[^;\s]*/g;

/** `scheme://user:secret@host` — credentials in a URL's userinfo component. */
const USERINFO_RE = /\b([a-z][a-z0-9+.-]*:\/\/)[^/?#@\s]+@/gi;

/**
 * Replace every credential-shaped value in `text` with {@link REDACTED}.
 * Text with no credential in it is returned byte-identical.
 */
export function redactSecrets(text: string): string {
  return text
    .replace(
      COOKIE_HEADER_RE,
      (_m, header: string, pairs: string) =>
        header + pairs.replace(COOKIE_PAIR_RE, `$1=${REDACTED}`)
    )
    .replace(COOKIE_RUN_RE, (run: string) => run.replace(COOKIE_PAIR_RE, `$1=${REDACTED}`))
    .replace(AUTHORIZATION_HEADER_RE, `$1${REDACTED}`)
    .replace(BEARER_RE, `$1$2${REDACTED}`)
    .replace(USERINFO_RE, `$1${REDACTED}@`)
    .replace(CREDENTIAL_PARAM_RE, `$1${REDACTED}`)
    .replace(ENCODED_CREDENTIAL_PARAM_RE, `$1${REDACTED}`)
    .replace(JSON_CREDENTIAL_RE, `$1${REDACTED}"`)
    .replace(JWT_LIKE_RE, REDACTED);
}

/**
 * Deep-copy a JSON-shaped value with {@link redactSecrets} applied to every
 * string in it. For the CLIs' OWN stdout envelopes (a login result's
 * `finalUrl` and `error`, a capture row's URL), redacted per value rather than
 * over the serialised line so the line stays valid JSON.
 */
export function redactStrings<T>(value: T): T {
  if (typeof value === 'string') return redactSecrets(value) as T;
  if (Array.isArray(value)) return value.map((v) => redactStrings(v)) as T;
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactStrings(v);
    }
    return out as T;
  }
  return value;
}

/** The slice of Playwright's `ConsoleMessage` the forwarder reads. */
export interface ForwardableConsoleMessage {
  type(): string;
  text(): string;
  location?(): { url?: string } | undefined;
}

/** The slice of Playwright's `WebError` the forwarder reads. */
export interface ForwardableWebError {
  error(): { message?: string } | Error;
}

/**
 * Render one console line the way the headless launcher always has —
 * `[browser.<type>] <text>`, plus ` @ <url>` when a source location is
 * reported — and redact it. A location that is absent, empty or throws is
 * omitted, never guessed.
 */
export function formatRedactedConsoleLine(msg: ForwardableConsoleMessage): string {
  let url: string;
  try {
    url = msg.location?.()?.url ?? '';
  } catch {
    url = '';
  }
  const suffix = url ? ` @ ${url}` : '';
  return `${redactSecrets(`[browser.${msg.type()}] ${msg.text()}${suffix}`)}\n`;
}

/** Render one uncaught page error as `[browser.pageerror] <message>`, redacted. */
export function formatRedactedPageError(err: ForwardableWebError): string {
  let message: string;
  try {
    message = err.error()?.message ?? String(err.error());
  } catch {
    message = '<unreadable page error>';
  }
  return `${redactSecrets(`[browser.pageerror] ${message}`)}\n`;
}

/**
 * The slice of a `BrowserContext` the forwarder subscribes to: its `console`
 * and `weberror` events, each listener handed the event's one argument (read
 * structurally as `ForwardableConsoleMessage` / `ForwardableWebError`). A
 * Playwright `BrowserContext` satisfies it.
 */
export interface ForwardingContext {
  on(event: 'console' | 'weberror', listener: (arg: unknown) => void): unknown;
}

/**
 * Forward every page's console messages and uncaught errors in `context` to
 * stderr, redacted. It NEVER writes to stdout: the CLIs reserve stdout for
 * their JSON lines.
 *
 * Subscribes at the CONTEXT level, so it must be installed before the first
 * page exists (the transport does so from the launcher's `initRouter`) to see
 * the first navigation's output.
 */
export function installRedactedConsoleForwarder(context: ForwardingContext): void {
  context.on('console', (msg) => {
    process.stderr.write(formatRedactedConsoleLine(msg as ForwardableConsoleMessage));
  });
  context.on('weberror', (err) => {
    process.stderr.write(formatRedactedPageError(err as ForwardableWebError));
  });
}
