"""The wait after an action, sent from both Python clients.

Plan ``2026-12-14-game-bridge-residue-followups`` Phase 3: the SDK's element
and component actions take ``waitAfter`` / ``waitAfterTimeout`` /
``waitAfterMinStable`` and answer ``idleWaitMs``. These tests record the body
and the per-request HTTP timeout each client hands to ``httpx``.
"""

from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest

from ui_bridge.async_client import AsyncUIBridgeClient
from ui_bridge.client import UIBridgeClient
from ui_bridge.types import (
    WAIT_AFTER_HTTP_TIMEOUT_SLACK_S,
    ActionResponse,
    ComponentActionResponse,
    wait_after_http_timeout,
)

CLIENT_TIMEOUT_S = 30.0


def _answer(**extra: Any) -> MagicMock:
    response = MagicMock(spec=httpx.Response)
    response.json.return_value = {
        "success": True,
        "data": {"success": True, "durationMs": 5.0, "timestamp": 1, **extra},
    }
    response.status_code = 200
    response.raise_for_status = MagicMock()
    return response


@pytest.fixture
def client() -> UIBridgeClient:
    return UIBridgeClient(timeout=CLIENT_TIMEOUT_S)


@pytest.fixture
def async_client() -> AsyncUIBridgeClient:
    return AsyncUIBridgeClient(timeout=CLIENT_TIMEOUT_S)


class TestHttpTimeout:
    def test_no_wait_keeps_the_client_timeout(self) -> None:
        assert wait_after_http_timeout(CLIENT_TIMEOUT_S, 25000, None, 29000) is None

    def test_counts_the_action_bound_and_the_wait(self) -> None:
        assert wait_after_http_timeout(CLIENT_TIMEOUT_S, 25000, "idle", 20000) == pytest.approx(
            45 + WAIT_AFTER_HTTP_TIMEOUT_SLACK_S
        )

    def test_counts_the_server_default_wait_when_none_is_sent(self) -> None:
        assert wait_after_http_timeout(1.0, 0, "idle", None) == pytest.approx(
            10 + WAIT_AFTER_HTTP_TIMEOUT_SLACK_S
        )

    def test_never_under_the_client_timeout(self) -> None:
        assert wait_after_http_timeout(CLIENT_TIMEOUT_S, None, "idle", 100) == CLIENT_TIMEOUT_S


class TestComponentActionSync:
    def test_component_action_sends_the_wait_and_sizes_the_timeout(
        self, client: UIBridgeClient
    ) -> None:
        with patch.object(client._client, "request", return_value=_answer(idleWaitMs=412.5)) as req:
            response = client.execute_component_action(
                "scene",
                "camera.set",
                {"x": 1},
                timeout_ms=25000,
                wait_after="scene:main",
                wait_after_timeout=20000,
                wait_after_min_stable=50,
            )
        body = req.call_args.kwargs["json"]
        assert body["waitAfter"] == "scene:main"
        assert body["waitAfterTimeout"] == 20000
        assert body["waitAfterMinStable"] == 50
        assert req.call_args.kwargs["timeout"] == pytest.approx(
            45 + WAIT_AFTER_HTTP_TIMEOUT_SLACK_S
        )
        assert response.idle_wait_ms == 412.5

    def test_sends_nothing_and_keeps_the_timeout_without_a_wait(
        self, client: UIBridgeClient
    ) -> None:
        with patch.object(client._client, "request", return_value=_answer()) as req:
            response = client.execute_component_action("scene", "camera.set", timeout_ms=25000)
        body = req.call_args.kwargs["json"]
        assert not {"waitAfter", "waitAfterTimeout", "waitAfterMinStable"} & body.keys()
        assert "timeout" not in req.call_args.kwargs
        assert response.idle_wait_ms is None

    def test_counts_the_default_wait(self, client: UIBridgeClient) -> None:
        with patch.object(client._client, "request", return_value=_answer()) as req:
            client.execute_component_action(
                "scene", "time.resume", timeout_ms=25000, wait_after="idle"
            )
        assert req.call_args.kwargs["timeout"] == pytest.approx(
            35 + WAIT_AFTER_HTTP_TIMEOUT_SLACK_S
        )

    def test_component_control_forwards_the_wait(self, client: UIBridgeClient) -> None:
        with patch.object(client._client, "request", return_value=_answer()) as req:
            client.component("scene").action(
                "camera.set", wait_after=["network", "dom"], wait_after_timeout=5000
            )
        body = req.call_args.kwargs["json"]
        assert body["waitAfter"] == ["network", "dom"]
        assert body["waitAfterTimeout"] == 5000


class TestElementActionSync:
    def test_element_action_sends_the_wait_and_sizes_the_timeout(
        self, client: UIBridgeClient
    ) -> None:
        with patch.object(client._client, "request", return_value=_answer(idleWaitMs=80)) as req:
            response = client.execute_action(
                "save-btn",
                "click",
                timeout=15000,
                wait_after={"indicator": ".spinner"},
                wait_after_timeout=25000,
            )
        body = req.call_args.kwargs["json"]
        assert body["waitAfter"] == {"indicator": ".spinner"}
        assert body["waitAfterTimeout"] == 25000
        assert "waitAfterMinStable" not in body
        assert req.call_args.kwargs["timeout"] == pytest.approx(
            40 + WAIT_AFTER_HTTP_TIMEOUT_SLACK_S
        )
        assert response.idle_wait_ms == 80

    def test_counts_the_default_target_wait_only_when_it_runs(self, client: UIBridgeClient) -> None:
        # The server waits for the target only when ``waitOptions`` is sent.
        with patch.object(client._client, "request", return_value=_answer()) as req:
            client.execute_action("save-btn", "click", wait_after="idle", wait_after_timeout=25000)
        assert req.call_args.kwargs["timeout"] == pytest.approx(
            25 + WAIT_AFTER_HTTP_TIMEOUT_SLACK_S
        )
        with patch.object(client._client, "request", return_value=_answer()) as req:
            client.execute_action(
                "save-btn", "click", wait_visible=True, wait_after="idle", wait_after_timeout=25000
            )
        assert req.call_args.kwargs["timeout"] == pytest.approx(
            35 + WAIT_AFTER_HTTP_TIMEOUT_SLACK_S
        )

    def test_without_a_wait_nothing_changes(self, client: UIBridgeClient) -> None:
        with patch.object(client._client, "request", return_value=_answer()) as req:
            client.execute_action("save-btn", "click")
        assert req.call_args.kwargs["json"] == {"action": "click"}
        assert "timeout" not in req.call_args.kwargs


class TestRequestCallUnchanged:
    def test_no_wait_reaches_request_exactly_as_before(self, client: UIBridgeClient) -> None:
        # Test doubles of ``_request`` assert its exact call; a no-wait action
        # must not add a ``timeout`` keyword to it.
        client._request = MagicMock(  # type: ignore[method-assign]
            return_value={"success": True, "durationMs": 1, "timestamp": 1}
        )
        client.execute_action("save-btn", "click")
        client._request.assert_called_once_with(
            "POST", "/control/element/save-btn/action", json={"action": "click"}
        )
        client._request.reset_mock()
        client.execute_component_action("scene", "camera.set")
        client._request.assert_called_once_with(
            "POST", "/control/component/scene/action/camera.set", json={"action": "camera.set"}
        )


class TestAsync:
    @pytest.mark.asyncio
    async def test_component_action(self, async_client: AsyncUIBridgeClient) -> None:
        async_client._client.request = AsyncMock(return_value=_answer(idleWaitMs=7))
        response = await async_client.execute_component_action(
            "scene", "camera.set", timeout_ms=25000, wait_after="idle", wait_after_timeout=20000
        )
        call = async_client._client.request.call_args
        assert call.kwargs["json"]["waitAfter"] == "idle"
        assert call.kwargs["json"]["waitAfterTimeout"] == 20000
        assert call.kwargs["timeout"] == pytest.approx(45 + WAIT_AFTER_HTTP_TIMEOUT_SLACK_S)
        assert response.idle_wait_ms == 7

    @pytest.mark.asyncio
    async def test_component_control(self, async_client: AsyncUIBridgeClient) -> None:
        async_client._client.request = AsyncMock(return_value=_answer())
        await async_client.component("scene").action("camera.set", wait_after_min_stable=100)
        call = async_client._client.request.call_args
        assert call.kwargs["json"]["waitAfterMinStable"] == 100
        assert "timeout" not in call.kwargs

    @pytest.mark.asyncio
    async def test_element_action(self, async_client: AsyncUIBridgeClient) -> None:
        async_client._client.request = AsyncMock(return_value=_answer(idleWaitMs=3))
        response = await async_client.execute_action(
            "save-btn", "click", wait_after="network", wait_after_min_stable=200
        )
        call = async_client._client.request.call_args
        assert call.kwargs["json"]["waitAfter"] == "network"
        assert call.kwargs["json"]["waitAfterMinStable"] == 200
        assert call.kwargs["timeout"] == pytest.approx(20 + WAIT_AFTER_HTTP_TIMEOUT_SLACK_S)
        assert response.idle_wait_ms == 3

    @pytest.mark.asyncio
    async def test_element_action_without_a_wait(self, async_client: AsyncUIBridgeClient) -> None:
        async_client._client.request = AsyncMock(return_value=_answer())
        await async_client.execute_action("save-btn", "click")
        call = async_client._client.request.call_args
        assert call.kwargs["json"] == {"action": "click"}
        assert "timeout" not in call.kwargs

    @pytest.mark.asyncio
    async def test_component_action_counts_the_default_wait(
        self, async_client: AsyncUIBridgeClient
    ) -> None:
        async_client._client.request = AsyncMock(return_value=_answer())
        await async_client.execute_component_action(
            "scene", "time.resume", timeout_ms=25000, wait_after="idle"
        )
        call = async_client._client.request.call_args
        assert call.kwargs["timeout"] == pytest.approx(35 + WAIT_AFTER_HTTP_TIMEOUT_SLACK_S)

    @pytest.mark.asyncio
    async def test_modifier_without_a_wait_is_sent_and_sizes_nothing(
        self, async_client: AsyncUIBridgeClient
    ) -> None:
        async_client._client.request = AsyncMock(return_value=_answer())
        await async_client.execute_component_action("scene", "camera.set", wait_after_timeout=5000)
        call = async_client._client.request.call_args
        assert call.kwargs["json"]["waitAfterTimeout"] == 5000
        assert "timeout" not in call.kwargs


class TestModels:
    def test_responses_parse_idle_wait_ms(self) -> None:
        wire = {"success": True, "durationMs": 1, "timestamp": 1, "idleWaitMs": 12.5}
        assert ActionResponse.model_validate(wire).idle_wait_ms == 12.5
        assert ComponentActionResponse.model_validate(wire).idle_wait_ms == 12.5

    @pytest.mark.parametrize(
        "outcome",
        ["settled", "timed_out", "target_gone", "detector_disposed", "budget_exhausted"],
    )
    def test_responses_parse_idle_wait_outcome(self, outcome: str) -> None:
        wire = {
            "success": True,
            "durationMs": 1,
            "timestamp": 1,
            "idleWaitMs": 12.5,
            "idleWaitOutcome": outcome,
        }
        assert ActionResponse.model_validate(wire).idle_wait_outcome == outcome
        assert ComponentActionResponse.model_validate(wire).idle_wait_outcome == outcome

    def test_idle_wait_outcome_is_none_when_absent(self) -> None:
        wire = {"success": True, "durationMs": 1, "timestamp": 1}
        assert ActionResponse.model_validate(wire).idle_wait_outcome is None
        assert ComponentActionResponse.model_validate(wire).idle_wait_outcome is None

    def test_idle_wait_outcome_populates_by_field_name(self) -> None:
        answer = ComponentActionResponse(
            success=True, duration_ms=1, timestamp=1, idle_wait_outcome="timed_out"
        )
        assert answer.idle_wait_outcome == "timed_out"

    @pytest.mark.parametrize("model", [ActionResponse, ComponentActionResponse])
    def test_an_unknown_idle_wait_outcome_still_validates_and_round_trips(
        self, model: type[ActionResponse] | type[ComponentActionResponse]
    ) -> None:
        # A newer server may answer an outcome word this client does not know;
        # the action still succeeded, so the response must not be rejected.
        wire = {
            "success": True,
            "durationMs": 1,
            "timestamp": 1,
            "idleWaitMs": 3.0,
            "idleWaitOutcome": "preempted",
        }
        answer = model.model_validate(wire)
        assert answer.idle_wait_outcome == "preempted"
        dumped = answer.model_dump(by_alias=True)
        assert dumped["idleWaitOutcome"] == "preempted"
        assert model.model_validate(dumped).idle_wait_outcome == "preempted"
