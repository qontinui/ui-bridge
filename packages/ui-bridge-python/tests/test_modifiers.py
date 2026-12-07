"""
``modifiers`` on the pointer verbs: the exact wire ``params`` per verb, sync and
async. The server sets ``ctrlKey`` / ``shiftKey`` / ``altKey`` / ``metaKey`` on
every pointer and mouse event from ``params.modifiers``; omitted modifiers send
nothing, and a name that is not a modifier is refused before anything is sent.

Plan: ``2026-12-07-ui-bridge-positioned-click-follow-ups`` Phase 4.
"""

from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest

from ui_bridge import AsyncUIBridgeClient, UIBridgeClient
from ui_bridge.types import modifier_params

VERBS = [
    ("click", "click"),
    ("double_click", "doubleClick"),
    ("right_click", "rightClick"),
    ("middle_click", "middleClick"),
    ("hover", "hover"),
    ("hover_click", "hoverClick"),
]

ACTION_DATA = {"success": True, "data": {"success": True, "durationMs": 5.0, "timestamp": 1}}


def _sync_body(verb: str, **kwargs: Any) -> dict[str, Any]:
    client = UIBridgeClient(base_url="http://localhost:9876")
    response = MagicMock(spec=httpx.Response)
    response.status_code = 200
    response.raise_for_status = MagicMock()
    response.json.return_value = ACTION_DATA
    with patch.object(client._client, "request", return_value=response) as request:
        getattr(client, verb)("btn-1", **kwargs)
    return request.call_args.kwargs["json"]


async def _async_body(verb: str, **kwargs: Any) -> dict[str, Any]:
    client = AsyncUIBridgeClient(base_url="http://localhost:9876")
    client._request = AsyncMock(return_value=ACTION_DATA["data"])  # type: ignore[method-assign]
    await getattr(client, verb)("btn-1", **kwargs)
    return client._request.call_args.kwargs["json"]


@pytest.mark.parametrize(("verb", "action"), VERBS)
class TestModifiersOnTheWire:
    def test_sync_single_modifier(self, verb: str, action: str) -> None:
        body = _sync_body(verb, modifiers=["ctrl"])
        assert body["action"] == action
        assert body["params"] == {"modifiers": {"ctrl": True}}

    def test_sync_combination(self, verb: str, action: str) -> None:
        body = _sync_body(verb, modifiers=("ctrl", "shift"))
        assert body["params"] == {"modifiers": {"ctrl": True, "shift": True}}

    def test_sync_omitted_sends_nothing(self, verb: str, action: str) -> None:
        assert "params" not in _sync_body(verb)
        assert "params" not in _sync_body(verb, modifiers=[])

    @pytest.mark.asyncio
    async def test_async_single_modifier(self, verb: str, action: str) -> None:
        body = await _async_body(verb, modifiers=["meta"])
        assert body["action"] == action
        assert body["params"] == {"modifiers": {"meta": True}}

    @pytest.mark.asyncio
    async def test_async_omitted_sends_nothing(self, verb: str, action: str) -> None:
        assert "params" not in await _async_body(verb)


def test_drag_sends_modifiers() -> None:
    body = _sync_body("drag", target_position=(1, 2), modifiers=["shift"])
    assert body["params"]["modifiers"] == {"shift": True}


@pytest.mark.asyncio
async def test_async_drag_sends_modifiers() -> None:
    body = await _async_body("drag", target_position=(1, 2), modifiers=["alt"])
    assert body["params"]["modifiers"] == {"alt": True}


def test_hover_click_merges_with_settle_timeout() -> None:
    body = _sync_body("hover_click", settle_timeout_ms=200, modifiers=["alt"])
    assert body["params"] == {"settleTimeoutMs": 200, "modifiers": {"alt": True}}


@pytest.mark.parametrize("name", ["ctrl", "shift", "alt", "meta"])
def test_each_modifier_is_sent(name: str) -> None:
    assert modifier_params([name]) == {name: True}  # type: ignore[list-item]


def test_unknown_modifier_is_refused_not_sent() -> None:
    with pytest.raises(ValueError, match="unknown modifier"):
        modifier_params(["control"])  # type: ignore[list-item]
    with pytest.raises(ValueError, match="not the string"):
        modifier_params("ctrl")  # type: ignore[arg-type]
