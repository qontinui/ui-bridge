"""The pointer params each Python verb puts on the wire.

Every case enters through a public verb method and asserts the literal
``params`` object the action request carries, for the sync and the async
client alike (``test_client.py`` covers the sync client only), including
zero values and the merge with ``holdMs`` / ``settleTimeoutMs``.
The server reads ``position`` on every pointer verb, ``clickCount`` on
``click`` and ``hoverClick``, and ``holdDuration`` on ``click``,
``doubleClick`` and ``hoverClick`` (``control/types.ts`` ``MouseAction``);
``modifiers`` on every pointer verb; a verb offers exactly the arguments
the server reads.
"""

from __future__ import annotations

import inspect
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest

from ui_bridge.async_client import AsyncUIBridgeClient
from ui_bridge.client import UIBridgeClient

_OK = {"success": True, "durationMs": 1.0, "timestamp": 1}

# (verb, kwargs, the action on the wire, the literal params expected)
CASES: list[tuple[str, dict[str, Any], str, dict[str, Any]]] = [
    ("click", {"position": (12.5, 4)}, "click", {"position": {"x": 12.5, "y": 4}}),
    ("click", {"click_count": 3}, "click", {"clickCount": 3}),
    ("click", {"hold_duration": 250}, "click", {"holdDuration": 250}),
    (
        "click",
        {"position": (0, 0), "click_count": 2, "hold_duration": 0},
        "click",
        {"position": {"x": 0, "y": 0}, "clickCount": 2, "holdDuration": 0},
    ),
    ("double_click", {"position": (5, 6)}, "doubleClick", {"position": {"x": 5, "y": 6}}),
    ("double_click", {"hold_duration": 40}, "doubleClick", {"holdDuration": 40}),
    ("right_click", {"position": (7, 8)}, "rightClick", {"position": {"x": 7, "y": 8}}),
    ("middle_click", {"position": (9, 1)}, "middleClick", {"position": {"x": 9, "y": 1}}),
    (
        "hover_click",
        {"position": (3, 4), "click_count": 2, "hold_duration": 10, "settle_timeout_ms": 500},
        "hoverClick",
        {
            "position": {"x": 3, "y": 4},
            "clickCount": 2,
            "holdDuration": 10,
            "settleTimeoutMs": 500,
        },
    ),
    ("hover", {"position": (1, 2)}, "hover", {"position": {"x": 1, "y": 2}}),
    (
        "hover",
        {"position": (1, 2), "settle_timeout_ms": 300},
        "hover",
        {"position": {"x": 1, "y": 2}, "settleTimeoutMs": 300},
    ),
    ("hover_click", {"settle_timeout_ms": 200}, "hoverClick", {"settleTimeoutMs": 200}),
    (
        "hover",
        {"position": (1, 2), "hold_ms": 1000},
        "hover",
        {"position": {"x": 1, "y": 2}, "holdMs": 1000},
    ),
]

VERBS = {
    "click": "click",
    "double_click": "doubleClick",
    "right_click": "rightClick",
    "middle_click": "middleClick",
    "hover_click": "hoverClick",
    "hover": "hover",
}

# The pointer arguments each verb must offer -- and no others.
OFFERED = {
    "click": {"position", "click_count", "hold_duration", "modifiers"},
    "double_click": {"position", "hold_duration", "modifiers"},
    "right_click": {"position", "modifiers"},
    "middle_click": {"position", "modifiers"},
    "hover_click": {"position", "click_count", "hold_duration", "modifiers"},
    "hover": {"position", "modifiers"},
}
POINTER_ARGS = {"position", "click_count", "hold_duration", "modifiers"}


def _sync_body(verb: str, kwargs: dict[str, Any]) -> dict[str, Any]:
    client = UIBridgeClient(base_url="http://localhost:9876")
    response = MagicMock(spec=httpx.Response)
    response.status_code = 200
    response.raise_for_status = MagicMock()
    response.json.return_value = {"success": True, "data": _OK}
    with patch.object(client._client, "request", return_value=response) as request:
        getattr(client, verb)("el-1", **kwargs)
    assert request.call_count == 1
    body: dict[str, Any] = request.call_args.kwargs["json"]
    return body


async def _async_body(verb: str, kwargs: dict[str, Any]) -> dict[str, Any]:
    client = AsyncUIBridgeClient(base_url="http://localhost:9876")
    client._request = AsyncMock(return_value=dict(_OK))  # type: ignore[method-assign]
    await getattr(client, verb)("el-1", **kwargs)
    assert client._request.call_count == 1
    body: dict[str, Any] = client._request.call_args.kwargs["json"]
    return body


@pytest.mark.parametrize(("verb", "kwargs", "action", "params"), CASES)
def test_sync_verb_sends_literal_params(verb, kwargs, action, params):
    body = _sync_body(verb, kwargs)
    assert body["action"] == action
    assert body["params"] == params


@pytest.mark.asyncio
@pytest.mark.parametrize(("verb", "kwargs", "action", "params"), CASES)
async def test_async_verb_sends_literal_params(verb, kwargs, action, params):
    body = await _async_body(verb, kwargs)
    assert body["action"] == action
    assert body["params"] == params


@pytest.mark.parametrize("verb", sorted(VERBS))
def test_sync_verb_without_pointer_args_sends_no_params(verb):
    body = _sync_body(verb, {})
    assert body["action"] == VERBS[verb]
    assert "params" not in body


@pytest.mark.asyncio
@pytest.mark.parametrize("verb", sorted(VERBS))
async def test_async_verb_without_pointer_args_sends_no_params(verb):
    body = await _async_body(verb, {})
    assert body["action"] == VERBS[verb]
    assert "params" not in body


@pytest.mark.parametrize("cls", [UIBridgeClient, AsyncUIBridgeClient])
@pytest.mark.parametrize("verb", sorted(OFFERED))
def test_verb_offers_exactly_the_pointer_args_the_server_reads(cls, verb):
    params = inspect.signature(getattr(cls, verb)).parameters
    offered = POINTER_ARGS & set(params)
    assert offered == OFFERED[verb]
    for name in offered:
        assert params[name].kind is inspect.Parameter.KEYWORD_ONLY
        assert params[name].default is None
