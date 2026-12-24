/**
 * `createRenderLogHandlers`, the helper an app mounts at `/render-log` itself,
 * reads its query as the catch-all route does — plan
 * 2026-12-24-ui-bridge-docs-use-members-that-do-not-exist-and-no-check-sees-it,
 * Phase 3. It used to `parseInt`, so `limit=abc` answered an empty list.
 */

import { expect, it, vi } from 'vitest';
import { createRenderLogHandlers } from './nextjs';
import { makeServerHandlers } from './__fixtures__/server-handlers';
import { makeNextRequest } from './__fixtures__/next-request';

function helper() {
  const getRenderLog = vi.fn(async () => ({ success: true, data: [], timestamp: 0 }));
  const routes = createRenderLogHandlers(makeServerHandlers({ getRenderLog }));
  const get = (search: string) =>
    routes.GET(makeNextRequest(`http://app.test/render-log${search}`));
  return { getRenderLog, get };
}

it.each([
  ['limit', '0'],
  ['limit', '-1'],
  ['limit', '1.5'],
  ['limit', '12abc'],
  ['since', 'abc'],
  ['until', 'abc'],
])('refuses %s=%s with 400, naming the key', async (key, value) => {
  const { getRenderLog, get } = helper();
  const response = await get(`?${key}=${value}`);
  expect(response.status).toBe(400);
  expect(((await response.json()) as { error: string }).error).toContain(`"${key}"`);
  expect(getRenderLog).not.toHaveBeenCalled();
});

it('hands the handler its numbers typed', async () => {
  const { getRenderLog, get } = helper();
  expect((await get('?type=error&since=1&until=9&limit=2')).status).toBe(200);
  const [query] = getRenderLog.mock.calls[0] as unknown[];
  expect(query).toEqual({ type: 'error', since: 1, until: 9, limit: 2 });
});
