---
'@qontinui/ui-bridge': minor
---

`GET /control/changes/since` answers what each action changed, from the change buffer, over the relay and in process: the entries recorded after `since`, at most `limit` (default 100) of the newest, left in the buffer. `events` holds the entries that `POST /ai/change-buffer/drain` answers under `changes`. While the buffer is not enabled the read is refused `UB-OBS-PRODUCER-NOT-RUN` instead of answering an empty list. Over the relay it reads the caller's own tab, so a caller scoped by `X-Caller-User-Id` is served. The relay handlers no longer attach `__pushChangeEvent` and `__subscribeChanges`.

The page's own change buffer keeps the newest 1,000 entries, where it grew until it was drained.

`GET /capabilities` lists every route the SDK serves, with the same categories over either transport.
