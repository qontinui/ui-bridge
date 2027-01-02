---
'@qontinui/ui-bridge': minor
'@qontinui/ui-bridge-native': minor
---

`pageHealth` calls a page broken only when the page itself says so. Words such as "could not" in a row, a table or an article no longer make the page CRITICAL. A failure the page reports is found with and without `role="alert"`, also as "couldn't" or "can't". The finding `text_signals` names its evidence in `data.evidence`, lists other texts with such words in `data.seen`, and says in `data.not_told` when nobody could tell who speaks.
