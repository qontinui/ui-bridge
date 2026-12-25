---
'ui-bridge-python': patch
---

The docstrings of `get_action_history` and `get_metrics` say when they raise `UIBridgeError` with code `UB-OBS-PRODUCER-NOT-RUN`: no metrics collector is running. For `get_metrics` that is only a server whose handlers were built with `createHandlers`; against relay handlers it raises `pydantic.ValidationError`, as before.
