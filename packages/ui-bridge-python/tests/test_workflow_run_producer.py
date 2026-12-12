"""The Python client's workflow-run models describe the RUNNER's unified engine.

Plan ``2026-11-07-an-sdk-contract-never-counts-a-skipped-check-as-passed``
Phase 2 made the TypeScript SDK's own workflow engine
(``control/workflow-engine.ts``) three-state: its ``WorkflowRunResponse``
carries ``outcome`` / ``outcomeCounts`` / ``unknownCodes`` and no ``success``.
That change deliberately does NOT reach this client's ``WorkflowRunResponse`` /
``WorkflowStepResult``: ``run_workflow`` and ``get_workflow_status`` call
``/ui-bridge/control/workflow/...`` on the runner (default base URL
``http://localhost:9876``), which the runner answers from its unified workflow
engine (``/unified-workflows/{id}/run`` and its task-run ledger) — not from the
SDK engine. The SDK engine is reached at the runner's ``/ui-bridge/sdk/...``
routes, which this client does not call. A model is not changed to describe a
producer that does not feed it; the unified engine's own verdict fold belongs
to plan ``2026-11-07-no-runner-verdict-surface-reads-nothing-as-passed``.

These tests pin what this client controls: the route it calls (the runner's
``/ui-bridge/control/...`` route, not ``/ui-bridge/sdk/...``) and that its
``WorkflowRunResponse`` model parses a runner-shaped status payload and keeps
the boolean ``success`` field. The payload is a HAND-KEPT fixture copied from
the runner's status handler, not read from the runner, so it documents the
runner's shape rather than proving it; if the client is pointed at the SDK
engine, or the model is moved to ``outcome``, these go red and the decision
must be revisited.
"""

from unittest.mock import MagicMock, patch

import httpx
import pytest

from ui_bridge.client import UIBridgeClient
from ui_bridge.types import WorkflowRunResponse, WorkflowRunStatus

# The runner's `ui_bridge_get_workflow_status_handler` body (qontinui-runner
# `src-tauri/src/mcp/ui_bridge/capabilities.rs`), inside its ApiResponse
# envelope: a boolean `success` on a terminal run, no three-state `outcome`.
RUNNER_STATUS_PAYLOAD = {
    "success": True,
    "data": {
        "workflowId": "wf-1",
        "runId": "run-1",
        "status": "completed",
        "steps": [],
        "totalSteps": 0,
        "success": True,
        "taskName": "Login",
        "sessionsCount": 1,
        "startedAt": 1_700_000_000_000,
        "completedAt": 1_700_000_001_000,
        "error": None,
    },
}


@pytest.fixture
def client() -> UIBridgeClient:
    return UIBridgeClient()


def _response(body: dict) -> MagicMock:
    response = MagicMock(spec=httpx.Response)
    response.status_code = 200
    response.raise_for_status = MagicMock()
    response.json.return_value = body
    return response


def test_run_workflow_calls_the_runners_unified_engine_route(client: UIBridgeClient) -> None:
    with patch.object(
        client._client, "request", return_value=_response(RUNNER_STATUS_PAYLOAD)
    ) as request:
        client.run_workflow("wf-1")

    method, url = request.call_args.args
    assert method == "POST"
    # The runner's `/ui-bridge/control/...` route (its unified engine), not the
    # `/ui-bridge/sdk/...` route that dispatches to the SDK engine.
    assert url == "http://localhost:9876/ui-bridge/control/workflow/wf-1/run"
    assert "/sdk/" not in url


def test_status_parses_the_runner_shaped_payload(client: UIBridgeClient) -> None:
    with patch.object(
        client._client, "request", return_value=_response(RUNNER_STATUS_PAYLOAD)
    ) as request:
        run = client.get_workflow_status("run-1")

    assert request.call_args.args == (
        "GET",
        "http://localhost:9876/ui-bridge/control/workflow/run-1/status",
    )
    assert isinstance(run, WorkflowRunResponse)
    assert run.status is WorkflowRunStatus.COMPLETED
    # The runner's boolean, which this model describes; the SDK engine's
    # three-state fields are not part of this producer's answer.
    assert run.success is True
    assert "outcome" not in WorkflowRunResponse.model_fields
