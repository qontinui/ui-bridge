/**
 * The redaction rule for every browser console line, page error and URL this
 * package writes to a stream. Pages log credentials (a `?token=<jwt>`
 * WebSocket URL, an OAuth `?code=`), and these streams end up in agent
 * transcripts and CI logs.
 *
 * Duplicated, not imported: `@qontinui/ui-bridge-wrapper` carries the same
 * rule in `src/console-redaction.ts` and depends on this package only as an
 * optional peer. Change both together.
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

/** `Bearer <token>` / `Basic <credentials>` as an Authorization header value. */
const AUTH_SCHEME_RE = /\b(Bearer|Basic)(\s+)[A-Za-z0-9._~+/=-]+/gi;

/** `Cookie:` / `Set-Cookie:` headers: every `name=value` pair keeps its name. */
const COOKIE_HEADER_RE = /\b((?:Set-)?Cookie\s*:\s*)([^\r\n]*)/gi;
const COOKIE_PAIR_RE = /([^\s;=]+)=([^;]*)/g;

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
    .replace(AUTH_SCHEME_RE, `$1$2${REDACTED}`)
    .replace(USERINFO_RE, `$1${REDACTED}@`)
    .replace(CREDENTIAL_PARAM_RE, `$1${REDACTED}`)
    .replace(JWT_LIKE_RE, REDACTED);
}
