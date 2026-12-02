/**
 * `redactSecrets` — the one rule every forwarded browser line and every URL
 * the CLIs log or print passes through. Every expectation is a LITERAL, never
 * the module's own pattern constants, so a regex that stops matching fails
 * here instead of agreeing with itself.
 */

import { describe, it, expect } from 'vitest';
import { redactSecrets, redactStrings } from '../src/console-redaction.js';

// A literal, test-only JWT-shaped string (not a real credential).
const JWT =
  'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.' +
  'eyJzdWIiOiJ1c2VyLTEyMyIsImV4cCI6MTk5OTk5OTk5OX0.' +
  'c2lnbmF0dXJlLXNpZ25hdHVyZQ';
const LEAK = /eyJ[A-Za-z0-9_-]{20,}/;

describe('redactSecrets', () => {
  it('redacts a JWT in a WebSocket URL and keeps the other parameters', () => {
    const line = `[browser.error] WebSocket connection to 'wss://api.example/ws?token=${JWT}&active_tenant=t1' failed`;
    const out = redactSecrets(line);
    expect(out).not.toMatch(LEAK);
    expect(out).toBe(
      "[browser.error] WebSocket connection to 'wss://api.example/ws?token=<redacted>&active_tenant=t1' failed"
    );
  });

  it('redacts a JWT wherever it sits, including a path segment and free text', () => {
    expect(redactSecrets(`GET https://x.example/session/${JWT}/refresh`)).toBe(
      'GET https://x.example/session/<redacted>/refresh'
    );
    expect(redactSecrets(`jwt is ${JWT}.`)).not.toMatch(LEAK);
  });

  it('redacts all five segments of a JWE', () => {
    const jwe = `${JWT}.YWJjZGVmZ2hpamtsbW5vcA.cXJzdHV2d3h5eg`;
    expect(redactSecrets(`x ${jwe} y`)).toBe('x <redacted> y');
  });

  it('redacts an OAuth authorization code', () => {
    expect(redactSecrets('https://app.example/callback?code=abc123&state=s')).toBe(
      'https://app.example/callback?code=<redacted>&state=s'
    );
  });

  it('redacts credential parameters in a fragment and after ;', () => {
    expect(redactSecrets('https://a.example/#access_token=xyz&id_token=q&expires_in=3600')).toBe(
      'https://a.example/#access_token=<redacted>&id_token=<redacted>&expires_in=3600'
    );
    expect(redactSecrets('https://a.example/p;refresh_token=r1')).toBe(
      'https://a.example/p;refresh_token=<redacted>'
    );
  });

  it('redacts an Authorization Bearer value', () => {
    expect(redactSecrets('Authorization: Bearer abc.def')).toBe('Authorization: Bearer <redacted>');
  });

  it('keeps cookie names and redacts every value', () => {
    expect(redactSecrets('Cookie: a=1; b=2')).toBe('Cookie: a=<redacted>; b=<redacted>');
    expect(redactSecrets('Set-Cookie: sid=s3cr3t; Path=/')).toBe(
      'Set-Cookie: sid=<redacted>; Path=<redacted>'
    );
  });

  it('redacts URL userinfo', () => {
    expect(redactSecrets('wss://user:pass@relay.example/ws')).toBe(
      'wss://<redacted>@relay.example/ws'
    );
  });

  it('leaves a line with no secret byte-identical', () => {
    const line = '[browser.log] loaded /admin/coord/ci in 120ms @ http://localhost:3001/app.js';
    expect(redactSecrets(line)).toBe(line);
  });

  it('redacts an opaque (non-JWT) token under a quoted JSON key', () => {
    expect(redactSecrets('{"access_token":"opaqueABC","expires_in":3600}')).toBe(
      '{"access_token":"<redacted>","expires_in":3600}'
    );
  });

  it('redacts a credential parameter percent-encoded inside a redirect URL', () => {
    expect(
      redactSecrets('https://a.example/login?next=https%3A%2F%2Fb%2Fcb%3Fcode%3Dabc%26state%3Ds')
    ).toBe('https://a.example/login?next=https%3A%2F%2Fb%2Fcb%3Fcode%3D<redacted>%26state%3Ds');
  });

  it('redacts an AWS presigned session token', () => {
    expect(redactSecrets('https://s3.example/o?X-Amz-Security-Token=FQoGZXIv&X-Amz-Date=1')).toBe(
      'https://s3.example/o?X-Amz-Security-Token=<redacted>&X-Amz-Date=1'
    );
  });

  it('redacts any Authorization header scheme, and a bare document.cookie string', () => {
    expect(redactSecrets('Authorization: Token opaque123')).toBe('Authorization: Token <redacted>');
    expect(redactSecrets('Authorization: Basic dXNlcjpwYXNz')).toBe(
      'Authorization: Basic <redacted>'
    );
    expect(redactSecrets('cookies: sid=abc123; csrftoken=xyz')).toBe(
      'cookies: sid=<redacted>; csrftoken=<redacted>'
    );
  });

  it('leaves prose that only mentions an auth scheme byte-identical', () => {
    expect(redactSecrets('Basic usage of the API')).toBe('Basic usage of the API');
  });

  it('does not redact a parameter-like word that does not follow ? & # ;', () => {
    expect(redactSecrets('HTTP status code=500')).toBe('HTTP status code=500');
    expect(redactSecrets('errorcode=x')).toBe('errorcode=x');
  });
});

describe('redactStrings', () => {
  it('redacts every string in an envelope and keeps it JSON-serialisable', () => {
    const envelope = {
      ok: false,
      finalUrl: 'https://auth.example/callback?code=c0de&state=s',
      error: `ws failed ?token=${JWT}`,
      registered: 3,
      nested: [{ url: `https://x.example/?id_token=${JWT}` }],
    };
    const out = redactStrings(envelope);
    const line = JSON.stringify(out);
    expect(line).not.toMatch(LEAK);
    expect(JSON.parse(line)).toEqual({
      ok: false,
      finalUrl: 'https://auth.example/callback?code=<redacted>&state=s',
      error: 'ws failed ?token=<redacted>',
      registered: 3,
      nested: [{ url: 'https://x.example/?id_token=<redacted>' }],
    });
  });
});
