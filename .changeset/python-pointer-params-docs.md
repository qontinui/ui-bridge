---
"ui-bridge-python": patch
---

`pointer_params`' docstring now says `position` is neither hit-tested nor clamped to the element's box, names the two click-target exceptions (a `<details>` clicked through its `<summary>`, and a geometry element dispatched on its host at its pointer-target reader's point), and says `hold_duration` is capped at 10 000 ms for the whole action, so each press holds at most `10000 // n`. The README shows `position`, `click_count` and `hold_duration`, and `tests/test_pointer_params.py` pins the wire params of every click-family verb for the sync and async clients.
