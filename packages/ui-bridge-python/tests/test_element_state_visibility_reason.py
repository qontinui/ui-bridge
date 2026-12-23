"""The Python models carry the server's ``visibilityReason`` and ``unmeasured``.

``visible: False`` with the reason ``unmeasured`` is UNKNOWN, not hidden, so a
client that drops the reason cannot tell the two apart.
"""

from __future__ import annotations

from typing import Any

from ui_bridge.ai_types import ElementModification
from ui_bridge.types import ElementState

PAYLOAD: dict[str, Any] = {
    "visible": False,
    "enabled": True,
    "focused": False,
    "rect": {
        "x": 0,
        "y": 0,
        "width": 100,
        "height": 50,
        "top": 0,
        "right": 100,
        "bottom": 50,
        "left": 0,
    },
}


def test_reason_is_read_from_the_wire() -> None:
    state = ElementState.model_validate({**PAYLOAD, "visibilityReason": "unmeasured"})
    assert state.visibility_reason == "unmeasured"


def test_absent_reason_is_none() -> None:
    assert ElementState.model_validate(PAYLOAD).visibility_reason is None


def test_an_unmeasured_change_keeps_its_marker() -> None:
    change = {
        "elementId": "x",
        "description": "X",
        "property": "visible",
        "from": "true",
        "to": "false",
        "significant": True,
    }
    unmeasured = ElementModification.model_validate({**change, "unmeasured": "post"})
    assert unmeasured.unmeasured == "post"
    assert ElementModification.model_validate(change).unmeasured is None
