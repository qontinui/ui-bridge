---
'@qontinui/ui-bridge': minor
---

Export the page's error reads from the debug entry and so the package root (`pageHealthReport`,
`pageErrorSnapshots`, `pageErrorReport`, `pageStartErrorSession`,
`pageEndErrorSession`, `pageErrorSessions`, `pageCaptureBaseline`,
`pageCompareBaseline`), with the `InstrumentUnavailable` type they answer when a
read is UNKNOWN. Their baselines and error session history now live in one
holder on `globalThis`, so two copies of the module (the ESM and CJS builds, or
two entry points bundled separately) share them.
