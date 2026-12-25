---
'@qontinui/ui-bridge': patch
---

A custom `unhover` handler of a component that has left the page no longer runs. Both doors exempt `unhover` from their stale-element checks so that the built-in can always release a forced hover, and that exemption also covered a registered `unhover` handler. The relay now answers `UB-STALE-ELEMENT` for one whose node is gone, and on both doors one whose node leaves during a wait ends in `UB-ACTION-TIMEOUT`. The built-in `unhover` still releases the hold from any element, and the HTTP executor now releases it for a registered element whose node is gone, as the relay already did; it used to answer `UB-STALE-ELEMENT` and keep the hold.
