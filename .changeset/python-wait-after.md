---
'ui-bridge-python': minor
---

The Python clients send the wait after an action. `execute_action`, `execute_component_action` and `ComponentControl.action`, sync and async, take `wait_after`, `wait_after_timeout` and `wait_after_min_stable` (sent as `waitAfter`, `waitAfterTimeout`, `waitAfterMinStable`, only when given), and `ActionResponse` and `ComponentActionResponse` parse `idle_wait_ms`. With `wait_after`, the request's HTTP timeout is the action's own bound (`timeout_ms`; for an element, its wait for the target, `timeout` or the 10 s server default, counted only when `wait_visible`, `wait_enabled` or `timeout` sends `waitOptions`) plus the wait (`wait_after_timeout`, or its 10 s server default) plus 10 s of slack, never under the client's `timeout`; without it nothing changes. Through the runner, a call to an app still ends after 30 s (the runner's `HTTP_DISPATCH_TIMEOUT` / `DEFAULT_COMMAND_TIMEOUT`).
