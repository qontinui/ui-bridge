---
'@qontinui/ui-bridge': minor
'@qontinui/ui-bridge-server': minor
---

`@qontinui/ui-bridge-server` is now a re-export of `@qontinui/ui-bridge/server`.
It carried its own copy of the handlers and adapters, which had drifted: its
element-action route forwarded `waitOptions` unread, so a `timeout` past 29000 ms
was not refused. It now answers `UB-VALIDATION-ERROR` like every other door.

New in `@qontinui/ui-bridge/server`, moved from that package: `GET /ai/analyze`
(`getScreenAnalysis`), `GET /diagnostics/catalog`, `GET /diagnostics/:code`, and
`GET /_routes` on all three adapters. The Next.js adapter answers `GET /health`
and `GET /status` without a relay. The workflow handlers call the runner on
`QONTINUI_PORT` when it is set and pass on `overrides` and `arguments`, which
they dropped. A runner they cannot reach answers `UB-OBS-APP-UNREACHABLE`, one
that answers an error `UB-OBS-PRODUCER-FAILED`, and an id it does not hold
`UB-ELEM-NOT-FOUND`.

**Breaking in this release** of `@qontinui/ui-bridge-server`:

- `POST /control/page-health` answers the `@qontinui/ui-bridge` report: `value`
  holds `summary` (`OK` / `WARNING` / `CRITICAL`) and one finding per check. The
  `healthy` / `degraded` / `unhealthy` roll-up and its triggered-only findings
  are gone. `provenance.producer.id` is `sdk/page-health`, and the
  `SERVER_PAGE_HEALTH_PRODUCER_ID` export is removed.
- `GET /control/components` answers `{ components: [...] }` under `data`, not the
  bare array.
- `ActionExecutorLike` has no `find`. A host whose executor resolved elements
  itself must serve them from the registry: `findElements` or `getAllElements`
  for `/control/find` and `/control/discover`, `createSnapshot` for
  `/control/page-health`.
- Without a source to read, `GET /control/browser-events` answers
  `UB-OBS-PRODUCER-NOT-RUN`, and `GET /debug/element-history/:id` and
  `GET /control/page/routes` answer `UB-CAPABILITY-UNAVAILABLE`. All three
  answered an empty success.
- `createAIHandlers` no longer returns `getPerformanceEntries`,
  `clearPerformanceEntries` or `getBrowserEvents`. Take them from
  `createHandlers`.
- `POST /control/query` and `POST /control/waitForElement` are removed. Use
  `POST /control/find` and `POST /ai/wait-for-element-condition`.
- Responses no longer carry an `X-Response-Time` header or a top-level
  `durationMs`.
- `runWorkflow` answers a run as `{ runId, workflowId, status, outcome, ... }`,
  not the runner's own payload with `task_run_id`. A start the runner answers
  with `success: false` is an error, not a run whose `outcome` is `failed`. The
  runner is called at `/unified-workflows/:id/run` and `/task-runs/:id`, without
  the `/api` prefix. `getWorkflowStatus` answers the same fixed fields, not every
  field of the runner's run.
- `getActionHistory` takes `{ limit }`, not a number.
- An adapter passes a handler the body or query only when its route declares
  one, and always passes a `HandlerContext` last. A custom handler that read a
  body or query from an undeclared position must follow the route table in
  `UI_BRIDGE_ROUTES`.
