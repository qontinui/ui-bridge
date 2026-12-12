/**
 * Test-only typed Next.js request (plan
 * `2026-12-07-ui-bridge-test-escape-census-to-zero`, D2).
 *
 * The Next.js adapter reads a `Request` plus Next's `nextUrl` (its local
 * `NextRequest`). A real `Request` with `nextUrl` assigned onto it is exactly
 * that, so it needs no cast — unlike `req as unknown as NextRequest`.
 *
 * Excluded from the declaration build (`tsconfig.build.json`): it ships
 * nowhere.
 */

import type { NextRouteHandler } from '../nextjs';

/** The request type the adapter's route handlers take. */
export type AdapterNextRequest = Parameters<NextRouteHandler>[0];

/** A real `Request` for `url`, carrying `nextUrl` as Next.js supplies it. */
export function makeNextRequest(url: string, init?: RequestInit): AdapterNextRequest {
  return Object.assign(new Request(url, init), { nextUrl: new URL(url) });
}
