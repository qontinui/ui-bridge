---
'@qontinui/ui-bridge': minor
'ui-bridge-python': minor
---

Over the relay, `GET /ai/diff` and the other relayed diff reads (`GET /ai/categorize-last-diff`, `POST /ai/scoped-diff`, `POST /ai/summarize-diff`, `POST /ai/structured-changes`) name the tab whose answer they are in `_meta.answeredBy`, the field `GET /control/snapshot` already carries: on a success and on the tab's own refusal (such as a `since` its history no longer holds). Each tab's page keeps its own `/ai/diff` history, so this says whose history a diff is. The relay's `GET /ai/snapshot` names its tab the same way, live or from its cache, so the `GET /ai/diff` that passes its `snapshotId` can be pinned with `?tabId=`. `answeredBy` is absent when the relay cannot name the tab (a broadcast with no primary), which a reader holds as UNKNOWN. The Python clients' `ai.diff()` take `tab_id` and send it as `tabId` (an empty `tab_id` is no pin and is not sent); they return `data` only, so they cannot read `_meta.answeredBy`.
