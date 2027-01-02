---
'@qontinui/ui-bridge': minor
---

`GET /control/changes/since` answers what each action run with a diff changed, over the relay and in process: the entries recorded at or after `since`, at most `limit` (default 100) of the newest, left in the buffer. `omitted` counts the older entries that `limit` left out. Two entries can share a millisecond, so pass the newest `recordedAt` you have as `since` and drop an entry when both its `recordedAt` and its `sequence` match one you have.

Only `POST /ai/execute-with-diff`, an AI action with `withDiff: true` and, in process, `POST /ai/wait-for-change` are recorded. An action run without a diff leaves no entry. While the buffer is not enabled the read is refused `UB-OBS-PRODUCER-NOT-RUN` instead of answering an empty list. Over the relay it reads the caller's own tab, so a caller scoped by `X-Caller-User-Id` is served.

Over the relay the page keeps two buffers, and `POST /ai/change-buffer/enable` starts both. `GET /control/changes/since` reads the changes of the actions. `POST /ai/change-buffer/drain` and `GET /ai/change-buffer/size` read the page's own mutations, as before, and leave the other buffer as it is. In process there is one buffer: a drain takes the entries that `GET /control/changes/since` answers.

The page's own mutation buffer keeps the newest 1,000 entries, where it grew until it was drained.

`GET /capabilities` lists every route in the route table, with the same categories over either transport.

Breaking in this release:

- The `events` of `GET /control/changes/since` are change buffer entries (`diff`, `category`, `recordedAt`, `sequence`), no longer single DOM events.
- The relay handlers no longer attach `__pushChangeEvent` and `__subscribeChanges`, and `CommandRelay` no longer has `pushChangeEvent`, `subscribeChanges` and `getChangeEventsSince`. Nothing in the SDK called them.
