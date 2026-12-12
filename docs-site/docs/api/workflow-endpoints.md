---
sidebar_position: 4
---

# Workflow Endpoints

Endpoints for managing and executing workflows.

## List Workflows

```http
GET /control/workflows
```

**Response:**

```json
{
  "success": true,
  "data": [
    {
      "id": "login-flow",
      "name": "Login Flow",
      "description": "User authentication workflow",
      "stepCount": 4
    },
    {
      "id": "checkout-flow",
      "name": "Checkout Flow",
      "stepCount": 6
    }
  ]
}
```

## Get Workflow

```http
GET /control/workflow/:id
```

**Response:**

```json
{
  "success": true,
  "data": {
    "id": "login-flow",
    "name": "Login Flow",
    "description": "User authentication workflow",
    "steps": [
      {
        "id": "enter-email",
        "type": "action",
        "target": "login-email",
        "action": "type",
        "params": { "text": "{{email}}" }
      },
      {
        "id": "enter-password",
        "type": "action",
        "target": "login-password",
        "action": "type",
        "params": { "text": "{{password}}" }
      },
      {
        "id": "submit",
        "type": "action",
        "target": "login-submit",
        "action": "click"
      },
      {
        "id": "wait-dashboard",
        "type": "wait",
        "target": "dashboard-header",
        "waitFor": "visible",
        "timeout": 5000
      }
    ],
    "variables": {
      "email": "",
      "password": ""
    }
  }
}
```

## Run Workflow

```http
POST /control/workflow/:id/run
```

**Request Body:**

```json
{
  "params": {
    "email": "user@example.com",
    "password": "secret123"
  },
  "startStep": null,
  "stopStep": null,
  "stepTimeout": 5000,
  "workflowTimeout": 30000
}
```

| Field             | Type   | Description           |
| ----------------- | ------ | --------------------- |
| `params`          | object | Variable values       |
| `startStep`       | string | Step ID to start from |
| `stopStep`        | string | Step ID to stop at    |
| `stepTimeout`     | number | Per-step timeout (ms) |
| `workflowTimeout` | number | Total timeout (ms)    |

**Response:**

This route STARTS the run and answers at once: on the SDK servers
(`@qontinui/ui-bridge`'s server handlers and `@qontinui/ui-bridge-server`),
which proxy to the runner's unified workflow engine, the answer is the run as
it started — `status: "running"`, no steps yet, and the verdict
`unknown(not_reported)` (or `failed`, with `status: "failed"`, if the start
already failed). It is never `passed`: poll
[Get Workflow Status](#get-workflow-status) for the run's verdict, or use the
WebSocket `executeWorkflow` command, which waits for it.

The runner's own UI Bridge routes (`http://localhost:9876/ui-bridge/...`, as in
the [examples](#examples) below) answer in the runner's shape — a boolean
`success` and no `outcome` — not the SDK servers' run shape shown here.

```json
{
  "success": true,
  "data": {
    "workflowId": "login-flow",
    "runId": "tr-abc123",
    "status": "running",
    "outcome": "unknown",
    "outcomeCounts": { "passed": 0, "failed": 0, "unknown": 1 },
    "unknownCodes": ["not_reported"],
    "steps": [],
    "totalSteps": 0,
    "startedAt": 1234567890
  }
}
```

The envelope's `success` says the route answered; the run's verdict is
`outcome`. A run is three-state: `passed`, `failed` or `unknown`, and only
`passed` is a pass. `status` is the run's lifecycle; `outcome` is whether it
showed anything held.

### In-page run shape (SDK engine)

A workflow run by the SDK's own engine in the page — for example
`useUIBridge().runWorkflow(id)` — answers the finished run with one result per
step. Its `outcome` is the fold of its steps' outcomes: any `failed` step makes
it `failed`; else any `unknown` step makes it `unknown`; else it is `passed`. A
run with no steps is `unknown` with `unknownCodes: ["no_results"]` — never a
pass. An `assert` step with an empty `expectedState` (`{}`) is `unknown`
(`no_expectation`), one run while nothing is registered is `unknown`
(`producer_not_run`), and one with no `expectedState` at all is a malformed
step and fails.

```json
{
  "workflowId": "login-flow",
  "runId": "run-abc123",
  "status": "completed",
  "outcome": "passed",
  "outcomeCounts": { "passed": 4, "failed": 0, "unknown": 0 },
  "unknownCodes": [],
  "steps": [
    {
      "stepId": "enter-email",
      "stepType": "element-action",
      "outcome": "passed",
      "durationMs": 150,
      "timestamp": 1234567890
    },
    {
      "stepId": "enter-password",
      "stepType": "element-action",
      "outcome": "passed",
      "durationMs": 120,
      "timestamp": 1234567891
    },
    {
      "stepId": "submit",
      "stepType": "element-action",
      "outcome": "passed",
      "durationMs": 50,
      "timestamp": 1234567892
    },
    {
      "stepId": "wait-dashboard",
      "stepType": "wait",
      "outcome": "passed",
      "durationMs": 800,
      "timestamp": 1234567893
    }
  ],
  "totalSteps": 4,
  "startedAt": 1234567890,
  "completedAt": 1234567894,
  "durationMs": 1120
}
```

### Failed in-page run

A failed step stops the run. Every step it left unrun is still recorded, as
`unknown` with `code: "not_attempted_by_policy"`, so the run answers one result
per step.

```json
{
  "workflowId": "login-flow",
  "runId": "run-abc124",
  "status": "failed",
  "outcome": "failed",
  "outcomeCounts": { "passed": 1, "failed": 1, "unknown": 2 },
  "unknownCodes": ["not_attempted_by_policy"],
  "steps": [
    {
      "stepId": "enter-email",
      "stepType": "element-action",
      "outcome": "passed",
      "durationMs": 150,
      "timestamp": 1234567890
    },
    {
      "stepId": "enter-password",
      "stepType": "element-action",
      "outcome": "failed",
      "error": "Element not found",
      "durationMs": 50,
      "timestamp": 1234567891
    },
    {
      "stepId": "submit",
      "stepType": "element-action",
      "outcome": "unknown",
      "code": "not_attempted_by_policy",
      "unknownDetail": "Step submit was not attempted: step enter-password failed",
      "durationMs": 0,
      "timestamp": 1234567891
    },
    {
      "stepId": "wait-dashboard",
      "stepType": "wait",
      "outcome": "unknown",
      "code": "not_attempted_by_policy",
      "unknownDetail": "Step wait-dashboard was not attempted: step enter-password failed",
      "durationMs": 0,
      "timestamp": 1234567891
    }
  ],
  "totalSteps": 4,
  "error": "Element not found",
  "startedAt": 1234567890,
  "completedAt": 1234567891,
  "durationMs": 200
}
```

## Get Workflow Status

```http
GET /control/workflow/:runId/status
```

Get status of a running or finished workflow run. On the SDK servers the
answer carries the run's verdict beside its lifecycle `status`. The runner
reports no per-step verdicts here, so `outcomeCounts` counts the run's one
run-level verdict.

**Response:**

```json
{
  "success": true,
  "data": {
    "workflowId": "checkout-flow",
    "runId": "run-xyz789",
    "status": "running",
    "outcome": "unknown",
    "outcomeCounts": { "passed": 0, "failed": 0, "unknown": 1 },
    "unknownCodes": ["not_reported"],
    "steps": [...],
    "currentStep": 3,
    "totalSteps": 6,
    "startedAt": 1234567890,
    "durationMs": 2500
  }
}
```

A run reads `passed` only once it has finished (`completed`) and reported
`outcome: "passed"`. A still-running, queued or cancelled run is `unknown`, and
a failed one `failed`.

:::note Runner-proxied runs read unknown for now

The runner's run status carries no `outcome` today, so every run proxied to it
— this route, and the WebSocket `executeWorkflow` that waits on it — reads
`unknown(not_reported)` even when the run passed. That is deliberate: a run
that reports no verdict is not a pass. It changes when the runner reports
`outcome`.

:::

### Status Values

`status` is the run's lifecycle, not its verdict — read `outcome` for that.

| Status      | Description                              |
| ----------- | ---------------------------------------- |
| `pending`   | Not yet started                          |
| `running`   | Currently executing                      |
| `completed` | Finished (see `outcome` for the verdict) |
| `failed`    | Failed with error                        |
| `cancelled` | Manually cancelled                       |

## Examples

### Run Login Workflow

```bash
curl -X POST http://localhost:9876/ui-bridge/control/workflow/login-flow/run \
  -H "Content-Type: application/json" \
  -d '{
    "params": {
      "email": "user@example.com",
      "password": "secret123"
    }
  }'
```

### Run Partial Workflow

```bash
curl -X POST http://localhost:9876/ui-bridge/control/workflow/checkout-flow/run \
  -H "Content-Type: application/json" \
  -d '{
    "params": { "productId": "123" },
    "startStep": "add-to-cart",
    "stopStep": "review-order"
  }'
```

### Check Run Status

```bash
curl http://localhost:9876/ui-bridge/control/workflow/run-abc123/status
```
