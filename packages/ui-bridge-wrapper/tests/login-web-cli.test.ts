import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  parseArgs,
  buildLoginTransportOptions,
  validateArgs,
  LoginCliArgError,
  USAGE,
  resolveStdinPassword,
  stripOneTrailingNewline,
} from '../src/login-web-cli.js';

// Importing the module MUST NOT spawn a browser or call main() — the isMain
// guard keys off process.argv[1] === this module's URL, which is false under
// vitest. If this import had side effects, the suite would hang.

const CREDS = ['--email', 'a@b.c', '--password', 'pw'];

afterEach(() => {
  delete process.env.UIB_LOGIN_EMAIL;
  delete process.env.UIB_LOGIN_PASSWORD;
});

describe('parseArgs', () => {
  it('defaults url/success/timeout and parses creds', () => {
    const args = parseArgs([...CREDS]);
    expect(args.url).toBe('https://qontinui.io/login');
    expect(args.success).toBe('/dashboard');
    expect(args.timeoutMs).toBe(60000);
    expect(args.email).toBe('a@b.c');
    expect(args.password).toBe('pw');
    expect(args.headed).toBe(false);
    expect(args.keepOpen).toBe(false);
    expect(args.postClick).toBeNull();
  });

  it('reads creds from env when flags absent', () => {
    process.env.UIB_LOGIN_EMAIL = 'env@b.c';
    process.env.UIB_LOGIN_PASSWORD = 'envpw';
    const args = parseArgs([]);
    expect(args.email).toBe('env@b.c');
    expect(args.password).toBe('envpw');
  });

  it('flag creds override env', () => {
    process.env.UIB_LOGIN_EMAIL = 'env@b.c';
    const args = parseArgs(['--email', 'flag@b.c', '--password', 'pw']);
    expect(args.email).toBe('flag@b.c');
  });

  it('parses --url / --success / --timeout / --headed / --keep-open / --post-login-click', () => {
    const args = parseArgs([
      ...CREDS,
      '--url',
      'https://qontinui.io/login?next=%2Fbuild%2Fworkflows',
      '--success',
      '/build/workflows',
      '--timeout',
      '90000',
      '--headed',
      '--keep-open',
      '--post-login-click',
      "[data-testid='co-pilot-consent-allow']",
    ]);
    expect(args.url).toBe('https://qontinui.io/login?next=%2Fbuild%2Fworkflows');
    expect(args.success).toBe('/build/workflows');
    expect(args.timeoutMs).toBe(90000);
    expect(args.headed).toBe(true);
    expect(args.keepOpen).toBe(true);
    expect(args.postClick).toBe("[data-testid='co-pilot-consent-allow']");
  });

  it('defaults the drive-harness flags (expectText empty, scroll/screenshot null)', () => {
    const args = parseArgs([...CREDS]);
    expect(args.expectText).toEqual([]);
    expect(args.scrollToText).toBeNull();
    expect(args.screenshotPath).toBeNull();
  });

  it('parses --expect-text into trimmed, non-empty tokens', () => {
    const args = parseArgs([
      ...CREDS,
      '--expect-text',
      'option2-actions-outage-drill, metric_threshold ,, ,fleet-gates',
    ]);
    expect(args.expectText).toEqual([
      'option2-actions-outage-drill',
      'metric_threshold',
      'fleet-gates',
    ]);
  });

  it('parses --scroll-to and --screenshot', () => {
    const args = parseArgs([...CREDS, '--scroll-to', 'Gates', '--screenshot', 'out.png']);
    expect(args.scrollToText).toBe('Gates');
    expect(args.screenshotPath).toBe('out.png');
  });

  it('throws on an unknown flag', () => {
    expect(() => parseArgs([...CREDS, '--bogus'])).toThrow(/Unknown flag/);
  });

  // Finding 3.2 — the confirmed value-swallow: `--success --headed` used to set
  // success = "--headed" (an unmatchable target → ok:false on a GOOD login).
  // It must now reject the flag-shaped value rather than swallow it.
  it('does NOT swallow a following flag as --success value (--success --headed)', () => {
    expect(() => parseArgs([...CREDS, '--success', '--headed'])).toThrow(LoginCliArgError);
    expect(() => parseArgs([...CREDS, '--success', '--headed'])).toThrow(
      /--success expects a value but got the flag '--headed'/
    );
  });

  it('still parses --success when its value is a real path followed by --headed', () => {
    const args = parseArgs([...CREDS, '--success', '/build/workflows', '--headed']);
    expect(args.success).toBe('/build/workflows');
    expect(args.headed).toBe(true);
  });

  // An EMPTY --success makes `landingPath.includes('')` true on ANY landing —
  // ok:true while parked on the login page (a false success, e.g. from
  // `--success "$VAR"` with $VAR unset). Present-but-empty must be rejected;
  // an ABSENT --success still gets the /dashboard default.
  it('rejects a present-but-empty --success value', () => {
    expect(() => parseArgs([...CREDS, '--success', ''])).toThrow(LoginCliArgError);
    expect(() => parseArgs([...CREDS, '--success', '  '])).toThrow(
      /--success was given an empty value/
    );
  });

  it('rejects a present-but-empty --url value', () => {
    expect(() => parseArgs([...CREDS, '--url', ''])).toThrow(/--url was given an empty value/);
  });

  it('parses --quiet', () => {
    expect(parseArgs([...CREDS, '--quiet']).quiet).toBe(true);
    expect(parseArgs([...CREDS]).quiet).toBe(false);
  });

  it('throws when creds are missing', () => {
    expect(() => parseArgs([])).toThrow(LoginCliArgError);
    expect(() => parseArgs([])).toThrow(/need --email\/--password/);
  });

  it('throws when --url is not http(s)', () => {
    expect(() => parseArgs([...CREDS, '--url', 'ftp://x'])).toThrow(/http:\/\/ or https:\/\//);
  });

  it('rejects a non-positive --timeout', () => {
    expect(() => parseArgs([...CREDS, '--timeout', '0'])).toThrow(LoginCliArgError);
  });

  it('treats --help as always valid (short-circuits validation)', () => {
    const args = parseArgs(['--help']);
    expect(args.help).toBe(true);
    expect(() => validateArgs(args)).not.toThrow();
  });

  it('exports a non-empty USAGE documenting the flags', () => {
    expect(USAGE).toContain('--url');
    expect(USAGE).toContain('--success');
    expect(USAGE).toContain('--post-login-click');
    expect(USAGE).toContain('--expect-text');
    expect(USAGE).toContain('--scroll-to');
    expect(USAGE).toContain('--screenshot');
  });
});

// URL classifiers (isCognito/pathOf/isSuccessPath/isAppLoginPath) moved to
// tests/login-drive.test.ts — single home for URL classification.

describe('parseArgs — a value that looks like a short flag', () => {
  it('reads --success -h as the --success value, not as a request for help', () => {
    const args = parseArgs([...CREDS, '--success', '-h']);
    expect(args.help).toBe(false);
    expect(args.success).toBe('-h');
  });

  it('reads a password starting with a dash as the password', () => {
    const args = parseArgs(['--email', 'a@b.c', '--password', '-h']);
    expect(args.help).toBe(false);
    expect(args.password).toBe('-h');
  });

  it('rejects --timeout 10abc instead of reading it as 10', () => {
    expect(() => parseArgs([...CREDS, '--timeout', '10abc'])).toThrow(LoginCliArgError);
  });
});

describe('--password-stdin', () => {
  const STDIN_ARGS = ['--email', 'a@b.c', '--password-stdin'];

  it('is parsed as a boolean flag and leaves password empty', () => {
    const args = parseArgs([...STDIN_ARGS]);
    expect(args.passwordStdin).toBe(true);
    expect(args.password).toBe('');
    expect(parseArgs([...CREDS]).passwordStdin).toBe(false);
  });

  it('does not swallow the next token as a value (it is not a value flag)', () => {
    const args = parseArgs([...STDIN_ARGS, '--headed']);
    expect(args.passwordStdin).toBe(true);
    expect(args.headed).toBe(true);
  });

  it('does not throw on the empty password parseArgs leaves for main() to fill', () => {
    expect(() => parseArgs([...STDIN_ARGS])).not.toThrow();
  });

  it('still requires an email', () => {
    expect(() => parseArgs(['--password-stdin'])).toThrow(/need --email/);
  });

  it('refuses --password-stdin together with --password', () => {
    expect(() => parseArgs([...STDIN_ARGS, '--password', 'pw'])).toThrow(LoginCliArgError);
    expect(() => parseArgs([...STDIN_ARGS, '--password', 'pw'])).toThrow(/mutually exclusive/);
    expect(() => parseArgs(['--password', 'pw', ...STDIN_ARGS])).toThrow(/mutually exclusive/);
    // A trailing bare --password (no value) is still a conflict, not ignored.
    expect(() => parseArgs([...STDIN_ARGS, '--password'])).toThrow(/mutually exclusive/);
    // A --password behind a duplicated value flag is still a conflict.
    expect(() => parseArgs([...STDIN_ARGS, '--email', '--password', 'x'])).toThrow(
      /mutually exclusive/
    );
    // Regression guard: the --password=x form stays refused (by the pre-existing
    // unknown-flag rule, not by this change).
    expect(() => parseArgs([...STDIN_ARGS, '--password=x'])).toThrow(LoginCliArgError);
  });

  it('maps a failing stdin read to a usage error, not an uncaught throw', () => {
    const failing = (): string => {
      throw Object.assign(new Error('bad fd'), { code: 'EBADF' });
    };
    expect(() => resolveStdinPassword(parseArgs([...STDIN_ARGS]), failing)).toThrow(
      LoginCliArgError
    );
    expect(() => resolveStdinPassword(parseArgs([...STDIN_ARGS]), failing)).toThrow(/EBADF/);
    const plain = (): string => {
      throw new Error('stdin is a terminal, not a pipe');
    };
    expect(() => resolveStdinPassword(parseArgs([...STDIN_ARGS]), plain)).toThrow(LoginCliArgError);
    expect(() => resolveStdinPassword(parseArgs([...STDIN_ARGS]), plain)).toThrow(/terminal/);
  });

  it('prints usage for --help even beside the --password conflict', () => {
    expect(parseArgs(['--help', ...STDIN_ARGS, '--password', 'x']).help).toBe(true);
  });

  it('does not consult UIB_LOGIN_PASSWORD when the flag is given', () => {
    process.env.UIB_LOGIN_PASSWORD = 'envpw';
    expect(parseArgs([...STDIN_ARGS]).password).toBe('');
    const resolved = resolveStdinPassword(parseArgs([...STDIN_ARGS]), () => 'stdinpw\n');
    expect(resolved.password).toBe('stdinpw');
  });

  it('fills the password from stdin, stripping exactly one trailing newline', () => {
    const resolved = resolveStdinPassword(parseArgs([...STDIN_ARGS]), () => 'pw\n');
    expect(resolved.password).toBe('pw');
  });

  it('refuses an empty stdin with a "need credentials" error naming --password-stdin', () => {
    const args = parseArgs([...STDIN_ARGS]);
    expect(() => resolveStdinPassword(args, () => '')).toThrow(LoginCliArgError);
    expect(() => resolveStdinPassword(args, () => '\n')).toThrow(
      /need credentials: --password-stdin/
    );
  });

  it('does not read stdin for --help --password-stdin', () => {
    const readStdin = vi.fn(() => 'pw\n');
    const args = parseArgs(['--help', '--password-stdin']);
    expect(resolveStdinPassword(args, readStdin)).toBe(args);
    expect(readStdin).not.toHaveBeenCalled();
  });

  it('does not read stdin when the flag is absent', () => {
    const readStdin = vi.fn(() => 'pw\n');
    const args = parseArgs([...CREDS]);
    expect(resolveStdinPassword(args, readStdin).password).toBe('pw');
    expect(readStdin).not.toHaveBeenCalled();
  });

  it('is documented in USAGE', () => {
    expect(USAGE).toContain('--password-stdin');
  });
});

describe('stripOneTrailingNewline', () => {
  it('strips one trailing LF', () => {
    expect(stripOneTrailingNewline('pw\n')).toBe('pw');
  });

  it('strips one trailing CRLF as a unit', () => {
    expect(stripOneTrailingNewline('pw\r\n')).toBe('pw');
  });

  it('strips only ONE trailing newline', () => {
    expect(stripOneTrailingNewline('pw\n\n')).toBe('pw\n');
  });

  it('keeps an interior newline', () => {
    expect(stripOneTrailingNewline('p\nw\n')).toBe('p\nw');
  });

  it('leaves a value with no trailing newline untouched', () => {
    expect(stripOneTrailingNewline('pw')).toBe('pw');
  });
});

describe('buildLoginTransportOptions', () => {
  it('--quiet drops forwarded browser console (forwardConsole: false)', () => {
    expect(buildLoginTransportOptions(parseArgs([...CREDS, '--quiet'])).forwardConsole).toBe(false);
  });

  it('without --quiet, forwards (redacted) browser console', () => {
    expect(buildLoginTransportOptions(parseArgs([...CREDS])).forwardConsole).toBe(true);
  });

  it('keeps the launch options the CLI always used', () => {
    expect(buildLoginTransportOptions(parseArgs([...CREDS, '--headed']))).toEqual({
      targetUrl: 'https://qontinui.io/login',
      waitForSettle: false,
      readyTimeoutMs: 45000,
      headed: true,
      forwardConsole: true,
    });
  });
});
