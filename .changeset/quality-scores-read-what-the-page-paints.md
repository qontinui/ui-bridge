---
'@qontinui/ui-bridge': minor
---

`evaluateQuality` evaluates an element with two entries once; `mergedEntries` in the report names them. The area metrics read what the page paints, with or without an entry. `spacingConsistency` does so between elements with an entry, and needs two of them side by side; `containerEfficiency` judges containers with an entry. The other metrics read elements with an entry only, and so does every metric in a request that names elements (`elementIds`). `spacingConsistency` leaves free space out and counts distances it cannot judge in `notMeasured`; without page data (native, or data built by hand) that is every distance. `spacingScaleAdherence` leaves automatic margins out. The area metrics count a text or a control whole, with what stands in its lines, and content in a scroller as far as it shows. What is as large as the main pane of a page (a log, a button, an empty box) counts only by what it holds, and `panes` says how many such things there are. `colorHarmony` and `saturationConsistency` share one test for a neutral colour.

The structure `/design/compare` records changes with it. What a closed `<details>` holds is hidden. The parent of an element in an open shadow root, or in a slot, is the nearest registered element around it on the page. An element is covered (`occludedPct`) only where something painted lies over it, not where a transparent link does. So `touchTargetCompliance`, `buttonConsistency` and `inputConsistency`, which leave covered controls out, now judge a control under such a link, which shows although a click does not reach it.

Breaking in the exports: `isGrayscale` is gone; use `isNeutral`. Scores of these metrics move, so compare them only with scores from the same version.
