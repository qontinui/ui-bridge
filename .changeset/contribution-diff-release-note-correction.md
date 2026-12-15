---
'@qontinui/ui-bridge': patch
---

A correction to the 0.89.0 note on `GET /ai/diff` and contributors named like `Object.prototype` members. The failure it described was not limited to `constructor` and `toString`: before 0.89.0, a contributor named like any `Object.prototype` member (`constructor`, `toString`, `valueOf`, `hasOwnProperty`, `__proto__` and the rest) that appeared or disappeared while the snapshot on its absent side held any contributor was read as the inherited member there, so `GET /ai/diff` failed when the contributor carried any fact, and otherwise reported the inherited member as its absent side. One that appeared out of, or disappeared into, a snapshot with no contributor diffed against `null`. The 0.89.0 behaviour is unchanged: each snapshot's contributions are read by their own names, and such a contributor is `null` on the side where it was absent.

The same note's doc comments and `docs-site/docs/ai/visual-context.md` now say "a revoked Proxy of anything but a function": a revoked Proxy of a function is a function to `typeof`, so it is reported as a malformed answer rather than thrown out of the read.
