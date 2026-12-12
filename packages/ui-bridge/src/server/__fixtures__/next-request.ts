/**
 * Test-only typed Next.js request (plan
 * `2026-12-07-ui-bridge-test-escape-census-to-zero`, D2).
 *
 * The Next.js adapter reads a `Request` plus Next's `nextUrl`. A real
 * `Request` with `nextUrl` assigned onto it is exactly that, so it needs no
 * cast — unlike `new Request(...) as unknown as Request & { nextUrl: URL }`.
 */

/** A real `Request` for `url`, carrying `nextUrl` as Next.js supplies it. */
export function makeNextRequest(url: string | URL, init?: RequestInit): Request & { nextUrl: URL } {
  const nextUrl = new URL(url);
  return Object.assign(new Request(nextUrl.toString(), init), { nextUrl });
}
