---
'@qontinui/ui-bridge-scene': minor
---

The `readback` action no longer names a late WebGPU loss as a render or read failure. After a WebGPU render threw or a read failed, the readback waits for the device's loss report until it comes (`context-lost`), the caller abandons the action (`timeoutMs` or its own signal, now threaded into the readback), or 10 000 ms pass when there is no `timeoutMs` (was: a fixed one second, sized on an idle host; a starved host took 5125 ms to report). A wait that ends with no report is refused with the new `readback_unavailable` reason `loss-unsettled`, carrying `failure` (`'render' | 'read'`), `waitedMs` and `ended` (`'ceiling' | 'aborted'`). Breaking in this version: on WebGPU, `render-failed` and `read-failed` are no longer emitted after a failure; they now name only WebGL failures, where a lost context reads lost at once. `LOSS_SETTLE_MS` is removed (internal; not exported from the package).
