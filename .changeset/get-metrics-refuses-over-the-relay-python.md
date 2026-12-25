---
'ui-bridge-python': patch
---

The docstring of `get_metrics` says that it raises `UIBridgeError` with code `UB-OBS-PRODUCER-NOT-RUN` when no metrics collector is running, in process and over the relay. Relay handlers used to answer figures that it could not parse.
