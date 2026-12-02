/**
 * The redaction rule for every browser console line, page error and URL this
 * package writes to a stream. Pages log credentials (a `?token=<jwt>`
 * WebSocket URL, an OAuth `?code=`), and these streams end up in agent
 * transcripts and CI logs.
 *
 * Duplicated, not imported: `packages/ui-bridge-wrapper/src/console-redaction.ts`
 * in this repo carries the same rule (the wrapper takes this package only as an
 * optional peer, so neither can import the other). Change both together.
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
