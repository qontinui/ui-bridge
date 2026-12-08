"""
``html5`` on ``drag``: the exact wire body, sync and async. Unset sends no
``html5``, so the executor's own default applies, and the React relay's is on.
``True`` and ``False`` are sent as given, so ``False`` turns the HTML5 drag
events off over the relay too. Each test pins the whole body: its only keys
are ``action``, which is ``drag``, and ``params``, which is compared whole. So
a client that drops or adds a key, in ``params`` or beside it, fails too.
"""

from typing import Any
from unittest.mock import AsyncMock, MagicMock, Mock, patch

import httpx
import pytest

from ui_bridge import AsyncUIBridgeClient, UIBridgeClient

ACTION_DATA = {"success": True, "data": {"success": True, "durationMs": 5.0, "timestamp": 1}}
TARGET = {"targetPosition": {"x": 1, "y": 2}}


def _ok_response() -> MagicMock:
    response = MagicMock(spec=httpx.Response)
    response.status_code = 200
    response.raise_for_status = MagicMock()
    response.json.return_value = ACTION_DATA
    return response


def _drag_params_sent(request: Mock) -> dict[str, Any]:
    """The ``params`` of the body handed to httpx, after checking the rest of it."""
    body = request.call_args.kwargs["json"]
    assert body.keys() == {"action", "params"}
    assert body["action"] == "drag"
    params: dict[str, Any] = body["params"]
    return params


def _sync_params(**kwargs: Any) -> dict[str, Any]:
    client = UIBridgeClient(base_url="http://localhost:9876")
    with patch.object(client._client, "request", return_value=_ok_response()) as request:
        client.drag("src-1", target_position=(1, 2), **kwargs)
    return _drag_params_sent(request)


async def _async_params(**kwargs: Any) -> dict[str, Any]:
    client = AsyncUIBridgeClient(base_url="http://localhost:9876")
    with patch.object(client._client, "request", AsyncMock(return_value=_ok_response())) as request:
        await client.drag("src-1", target_position=(1, 2), **kwargs)
    return _drag_params_sent(request)


def test_sync_unset_sends_no_html5() -> None:
    assert _sync_params() == TARGET


@pytest.mark.parametrize("value", [False, True])
def test_sync_html5_is_sent_as_given(value: bool) -> None:
    params = _sync_params(html5=value)
    assert params == {**TARGET, "html5": value}
    # `==` accepts 1 and 0 for True and False; only the identity check does not.
    assert params["html5"] is value


@pytest.mark.asyncio
async def test_async_unset_sends_no_html5() -> None:
    assert await _async_params() == TARGET


@pytest.mark.asyncio
@pytest.mark.parametrize("value", [False, True])
async def test_async_html5_is_sent_as_given(value: bool) -> None:
    params = await _async_params(html5=value)
    assert params == {**TARGET, "html5": value}
    # `==` accepts 1 and 0 for True and False; only the identity check does not.
    assert params["html5"] is value
