---
'@qontinui/ui-bridge': patch
---

A find by `entityKind` no longer builds DOM rows only to discard them. Only a geometry row carries a kind, so the executor's find (`POST /control/find` through `DefaultActionExecutor`, and `useUIBridge().find`) now skips its DOM scan and its registered content, media and other non-geometry rows for such a request, and the direct server's find skips its DOM fallback scan. A request that also asks a media fact (`mediaType`, `brokenOnly`, `missingAltOnly`, `srcPattern`, `oversizeThreshold`) still builds the registered media rows, so a media row whose fact cannot be evaluated is refused on both doors, as before. The answer is unchanged; a scene with many DOM nodes stops paying an element-state read per node for every find by kind.

The executor's discovery cache is now cleared only when its DOM scan runs, which is the only thing that refills it. An unregistered element's id from an earlier `find()` therefore still resolves for `executeAction` after a find by kind, media or content while its node is in the DOM; after a find by media or content it used to fail `UB-ELEM-NOT-FOUND`.

`executeAction` on an id an earlier `find()` discovered, whose node has since left the DOM, now fails `UB-STALE-ELEMENT` with `staleReason: 'detached'` on every action until a find that scans clears the cache, as its hint always described, instead of `UB-ELEM-NOT-FOUND` "was never registered or discovered": an acting resolution used to delete the detached cache entry before the miss was classified, and now leaves it. A find by kind runs no DOM scan, so it no longer refreshes such an id after a re-render; the action reports it stale, and a fresh `find()` hands out the current one.
