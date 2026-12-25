---
'@qontinui/ui-bridge': minor
'@qontinui/ui-bridge-server': minor
---

The render log routes say when there is no render log. `GET /render-log`, `DELETE /render-log` and `POST /render-log/snapshot` used to answer an empty list or a success when the page runs none (the `renderLog` feature is off, or the registry given to `createHandlers` supplies no render log). They now answer `success: false` with `code: UB-OBS-PRODUCER-NOT-RUN` and `data.failureDetails.errorCode: RENDER_LOG_UNAVAILABLE`, in process and over the relay. A client that read the empty list as "no entries" gets a refusal instead.

A read over the relay now honours `until`, and an in-process read with `limit` keeps the newest entries instead of the oldest. `@qontinui/ui-bridge/render-log` exports the selection both use, `selectRenderLogEntries`.

`GET /render-log` refuses a `limit`, `since` or `until` that is not a number (or a `limit` below 1) with HTTP 400, naming the parameter. It used to ignore the value or answer the wrong entries.

A render log that is switched on but could not start refuses too, instead of answering an empty list. Entries it recorded before it stopped are still answered. `RenderLogManager` has a read-only `isRunning`.
