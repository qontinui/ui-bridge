/**
 * `redactSecrets` — literal expectations with opaque (non-JWT) values, so the
 * parameter, header and cookie rules are each pinned on their own and not
 * masked by the JWT-shape backstop.
 */

import { describe, it, expect } from 'vitest';
import { redactSecrets } from './redact-secrets.js';

describe('redactSecrets', () => {
  it.each([
    [
      'wss://api.example/ws?token=opaque1&active_tenant=t1',
      'wss://api.example/ws?token=<redacted>&active_tenant=t1',
    ],
    ['https://a.example/cb?code=abc123&state=s', 'https://a.example/cb?code=<redacted>&state=s'],
    [
      'https://a.example/#access_token=x&id_token=y&expires_in=1',
      'https://a.example/#access_token=<redacted>&id_token=<redacted>&expires_in=1',
    ],
    ['https://a.example/?ACCESS_TOKEN=x', 'https://a.example/?ACCESS_TOKEN=<redacted>'],
    ['{"access_token":"opaqueABC"}', '{"access_token":"<redacted>"}'],
    [
      'https://a.example/?next=https%3A%2F%2Fb%2Fcb%3Fcode%3Dabc%26s%3D1',
      'https://a.example/?next=https%3A%2F%2Fb%2Fcb%3Fcode%3D<redacted>%26s%3D1',
    ],
    ['Authorization: Bearer opaque123', 'Authorization: Bearer <redacted>'],
    ['Authorization: Basic dXNlcjpwYXNz', 'Authorization: Basic <redacted>'],
    ['Cookie: a=1; b=2', 'Cookie: a=<redacted>; b=<redacted>'],
    ['cookies: sid=abc; csrftoken=xyz', 'cookies: sid=<redacted>; csrftoken=<redacted>'],
    ['wss://user:pass@relay.example/ws', 'wss://<redacted>@relay.example/ws'],
  ])('redacts %s', (input, expected) => {
    expect(redactSecrets(input)).toBe(expected);
  });

  it.each([
    '[browser.log] loaded /admin/coord/ci in 120ms @ http://localhost:3001/app.js',
    'HTTP status code=500',
    'errorcode=x',
    'Basic usage of the API',
  ])('leaves %s byte-identical', (input) => {
    expect(redactSecrets(input)).toBe(input);
  });
});
