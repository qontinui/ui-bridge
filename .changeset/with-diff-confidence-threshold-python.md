---
'ui-bridge-python': patch
---

The docstrings of the AI clients' instruction methods now say what the server does with two arguments: `context` is accepted but not yet used by element matching, and a `confidence_threshold` below the server's search threshold (0.7 by default) has no effect. Behavior is unchanged.
