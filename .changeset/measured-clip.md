---
'@qontinui/ui-bridge': minor
---

`no_clipping` reads one measured clip. `evalInputFromVisionCoreSnapshot` reads vision-core's `Element.clip`, so content that scrolling reaches no longer fails in a snapshot that carries it; a snapshot without `clip` keeps its `parent_id` / `clips_children` walk. The new `./vision/clip.global.js` is the tab's own clip measurement as an injectable script: it installs `window.__uiBridgeMeasureClips(idAttribute)`, which returns each element's `clip` keyed by id, ready to put in a snapshot.

`no_clipping` no longer treats `overflow` on a table row or row group as a clip, and now reads the clip `content-visibility: auto` / `hidden` and a contained `<body>` apply.
