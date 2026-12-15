/**
 * `readRouteQuery`, the one reader every HTTP adapter answers a request's
 * query with (`request-query.ts`). The adapters' use of it is pinned over
 * HTTP in `repeated-query-key.transports.test.ts`.
 */

import { describe, expect, it } from 'vitest';
import { readRouteQuery, searchParamsOfTarget } from './request-query';

describe('readRouteQuery', () => {
  it('drops the reserved caller key first, so repeating it is no refusal', () => {
    const read = readRouteQuery(
      new URLSearchParams('keep=1&__callerUserId=a&__callerUserId=b&properties=x&properties=y')
    );
    expect(read).toEqual({ ok: true, query: { keep: '1', properties: ['x', 'y'] } });
  });

  it('keeps a key named __proto__ an own property', () => {
    const read = readRouteQuery(new URLSearchParams('__proto__=x'));
    expect(read.ok && Object.getPrototypeOf(read.query)).toBe(Object.prototype);
    expect(read.ok && Object.prototype.hasOwnProperty.call(read.query, '__proto__')).toBe(true);
  });

  it('refuses a repeated scalar key, naming it', () => {
    expect(readRouteQuery(new URLSearchParams('limit=1&limit=2'))).toMatchObject({
      ok: false,
      key: 'limit',
    });
  });
});

describe('searchParamsOfTarget', () => {
  it('reads the query string of a request target, brackets as literal keys', () => {
    const params = searchParamsOfTarget('/ui-bridge/x?a%5Bb%5D=1&k[]=2&k[]=3');
    expect([...params]).toEqual([
      ['a[b]', '1'],
      ['k[]', '2'],
      ['k[]', '3'],
    ]);
  });

  it('reads no query from a target without one', () => {
    expect([...searchParamsOfTarget('/ui-bridge/x')]).toEqual([]);
  });
});
