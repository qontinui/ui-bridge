---
'@qontinui/ui-bridge-scene': patch
---

An entity whose box does not meet the camera's view volume has `null` `projectedBounds`, as documented. The frustum test checked one plane at a time, so it served a rect, and `unmeasured`, for a box beside a corner of the volume, and for one on the canvas only beyond the far plane. A box that only touches the volume is now outside it as well, and reads `offscreen`. A box seen exactly edge-on no longer gets a rect whose only width is rounding error.
