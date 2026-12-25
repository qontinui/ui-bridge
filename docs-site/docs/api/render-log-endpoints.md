---
sidebar_position: 5
---

# Render Log Endpoints

Endpoints that read, clear and add to the page's [render log](../react/render-logging). Paths are relative
to where your app mounts the bridge, for example `/api/ui-bridge` in a Next.js app.

The log lives in the page, so the page has to be open, with the `renderLog` feature on. See
[No render log](#no-render-log) for the answer when it is off.

## Get Render Log

```http
GET /render-log
```

`GET /control/render-log` answers the same.

**Query Parameters:**

| Parameter | Type   | Description                                                                                         |
| --------- | ------ | --------------------------------------------------------------------------------------------------- |
| `type`    | string | Only entries of this type                                                                           |
| `since`   | number | Only entries at or after this time (milliseconds since the epoch)                                   |
| `until`   | number | Only entries at or before this time (milliseconds since the epoch)                                  |
| `limit`   | number | A positive whole number. At most this many entries: the newest ones that match the other parameters |

A `limit` below 1, or a `limit`, `since` or `until` that is not a number, is refused with HTTP 400 and a
message that names the parameter.

`data` is the list of entries, oldest first. `GET /render-log?type=navigation&limit=1`:

```json
{
  "success": true,
  "data": [
    {
      "id": "1798129846100-dwz0b1nnj",
      "type": "navigation",
      "timestamp": 1798129846100,
      "data": {
        "from": "http://localhost:3000/",
        "to": "http://localhost:3000/settings",
        "navigationType": "push"
      }
    }
  ],
  "timestamp": 1798129846163
}
```

`GET /render-log?type=change&limit=1`. One `change` entry holds the changes since the last one was written. On a very busy page
it drops the oldest: past 2000 waiting changes, only the newest 1000 are kept.

```json
{
  "success": true,
  "data": [
    {
      "id": "1798129846100-vmu4faa84",
      "type": "change",
      "timestamp": 1798129846100,
      "data": [
        {
          "timestamp": 1798129846078,
          "type": "attribute",
          "elementId": "menu",
          "tagName": "button",
          "details": {
            "attributeName": "aria-expanded",
            "oldValue": "false",
            "newValue": "true"
          }
        }
      ]
    }
  ],
  "timestamp": 1798129846163
}
```

A `snapshot` entry lists every visible element of the page, so it is large. Ask for one with
`GET /render-log?type=snapshot&limit=1`;
[Render Logging](../react/render-logging#what-a-snapshot-holds) describes what it holds.

An empty `data` means that the log is running and holds no entry that matches.
When no tab answers, the relay refuses with the failure to reach one. A read with no `tabId` and no caller
identity instead answers any matching entries in the relay's own server-side log.

## Entry Types

| Type          | `data`                                                         | Written by                                      |
| ------------- | -------------------------------------------------------------- | ----------------------------------------------- |
| `snapshot`    | The page's address, title, viewport and visible elements       | The log itself, and `POST /render-log/snapshot` |
| `change`      | A list of DOM changes                                          | The log itself                                  |
| `navigation`  | `from`, `to`, and `navigationType`: `push`, `replace` or `pop` | The log itself                                  |
| `interaction` | `eventType` and what your app passes with it                   | Your app, with `logInteraction()`               |
| `error`       | `message` and what your app passes with it                     | Your app, with `logError()`                     |
| `custom`      | Anything                                                       | Your app, with `logCustom()`                    |

## Capture Snapshot

```http
POST /render-log/snapshot
```

Writes a `snapshot` entry now. The request takes no body.

**Response:**

```json
{
  "success": true,
  "data": {
    "captured": true,
    "timestamp": 1798129815018
  },
  "timestamp": 1798129815018
}
```

The answer confirms the capture and does not carry the snapshot. Read it with
`GET /render-log?type=snapshot&limit=1`.

## Clear Render Log

```http
DELETE /render-log
```

Removes every entry. The answer carries no count.

**Response:**

```json
{
  "success": true,
  "timestamp": 1798129815019
}
```

## No Render Log

When no render log is running in the page (the `renderLog` feature is off), all three endpoints refuse. The
entries are then unknown, which is not the same as none:

```json
{
  "success": false,
  "error": "RENDER_LOG_UNAVAILABLE: No render log is running in this page, so its entries are UNKNOWN (not none)",
  "code": "UB-OBS-PRODUCER-NOT-RUN",
  "data": {
    "failureDetails": {
      "errorCode": "RENDER_LOG_UNAVAILABLE",
      "message": "RENDER_LOG_UNAVAILABLE: No render log is running in this page, so its entries are UNKNOWN (not none)"
    }
  },
  "timestamp": 1798129815020
}
```

`GET /render-log` gives the same refusal when the feature is on but the log could not start, unless the log
holds entries that match the query. It then answers those entries.

Handlers that you build with `createHandlers` run in the same process as the page, and refuse until you give
them a render log. Create one, start it and pass it as `renderLog`:

```typescript
import {
  createActionExecutor,
  createRenderLogManager,
  getGlobalRegistry,
} from '@qontinui/ui-bridge';
import { createHandlers } from '@qontinui/ui-bridge-server';

const renderLog = createRenderLogManager();
renderLog.start();

const registry = getGlobalRegistry();
const handlers = createHandlers(registry, createActionExecutor(registry), { renderLog });
```

`start()` observes the document, so it needs a DOM. Once you call `renderLog.stop()`, `GET /render-log` still
answers the matching entries the log holds, and refuses when there are none.

Without the `renderLog` option, the handlers use the `getRenderLog`, `clearRenderLog` and `captureSnapshot`
methods of the registry you pass, if it has them. `UIBridgeRegistry` has none.

## Debug Endpoints

### Get Action History

```http
GET /debug/action-history?limit=10
```

**Response:**

```json
{
  "success": true,
  "data": [
    {
      "id": "action-122",
      "timestamp": 1234567889,
      "type": "element",
      "target": "email-input",
      "action": "type",
      "success": true,
      "durationMs": 150,
      "response": { "visible": true, "enabled": true, "focused": true }
    },
    {
      "id": "action-123",
      "timestamp": 1234567890,
      "type": "element",
      "target": "submit-btn",
      "action": "click",
      "success": true,
      "durationMs": 50,
      "response": { "visible": true, "enabled": true, "focused": true }
    }
  ]
}
```

Entries are oldest first, and `limit` keeps the newest. `response` holds the element's state after the action,
without its content. A failed entry also has `error`. A component action is an entry of `type` `component`, whose
`target` is the component's id. It has no `response`, because the action's result can hold page content. Its `action` is
`unknown` when the component declares no such action.

When no metrics collector is running in the page (the `debug` feature is off), the endpoint refuses. The history is
then unknown, which is not the same as empty. See [No Metrics Collector](#no-metrics-collector).

### Get Metrics

```http
GET /debug/metrics
```

**Response:**

```json
{
  "success": true,
  "data": {
    "totalActions": 156,
    "successfulActions": 150,
    "failedActions": 6,
    "successRate": 0.9615,
    "avgDurationMs": 75.5,
    "minDurationMs": 10,
    "maxDurationMs": 500,
    "p95DurationMs": 200,
    "actionsPerSecond": 2.5,
    "errorsByType": {
      "action failed (UB-ELEM-NOT-FOUND)": 3,
      "action failed (UB-ACTION-TIMEOUT)": 2,
      "action failed (UB-ACTION-FAILED)": 1
    },
    "actionsByType": {
      "element:click": 80,
      "element:type": 50,
      "element:select": 20,
      "component:submit": 6
    }
  }
}
```

Handlers that you build with `createHandlers` answer this from the collector you give them, and relay handlers ask the
page for its own. Both refuse when there is none. See [No Metrics Collector](#no-metrics-collector).

### No Metrics Collector

The refusal of `GET /debug/action-history`. `GET /debug/metrics` gives the same one, ending in
`so its interaction metrics are UNKNOWN (not zero)`:

```json
{
  "success": false,
  "error": "METRICS_UNAVAILABLE: No metrics collector is running in this page, so its action history is UNKNOWN (not none)",
  "code": "UB-OBS-PRODUCER-NOT-RUN",
  "data": {
    "failureDetails": {
      "errorCode": "METRICS_UNAVAILABLE",
      "message": "METRICS_UNAVAILABLE: No metrics collector is running in this page, so its action history is UNKNOWN (not none)"
    }
  },
  "timestamp": 1798129815020
}
```

In a React app, turn on the provider's `debug` feature. For handlers that you build with `createHandlers`, pass a
collector as `metrics`. `createHandlers` does not subscribe it, so connect a collector of your own to the registry's
action events:

```typescript
import {
  createActionExecutor,
  createMetricsCollector,
  getGlobalRegistry,
} from '@qontinui/ui-bridge';
import { createHandlers } from '@qontinui/ui-bridge-server';

const registry = getGlobalRegistry();
const metrics = createMetricsCollector();
registry.on('action:completed', (event) => metrics.recordEvent(event));
registry.on('action:failed', (event) => metrics.recordEvent(event));

const handlers = createHandlers(registry, createActionExecutor(registry), { metrics });
```

The collector that `UIBridgeProvider` creates is already connected. One that is not connected answers an empty list,
because it cannot tell that nothing feeds it.

The events carry the element and component actions that go through the handlers or through `UIBridgeProvider`'s
executor, whose workflow steps are included. An executor from `createActionExecutor` that you call yourself emits none.

A page that runs the [injected runtime](../advanced/cross-framework-support#action-history-and-metrics) collects its
own by default: the newest 1000 actions the runtime ran, in page memory only. Both reads refuse there when it was
injected with `metrics: false` (`ui-bridge-inject --no-metrics`), or once another registry has replaced its global one.

Without the `metrics` option, the handlers use the `getActionHistory` and `getMetrics` methods of the registry you
pass, if it has them. `UIBridgeRegistry` has neither.

### Highlight Element

```http
POST /debug/highlight/:elementId
```

Visually highlight an element in the UI.

**Request Body (optional):**

```json
{
  "color": "#ff0000",
  "duration": 2000
}
```

**Response:**

```json
{
  "success": true,
  "data": {
    "highlighted": true,
    "elementId": "submit-btn"
  }
}
```

## Examples

### Get Recent Snapshots

```bash
curl "http://localhost:3000/api/ui-bridge/render-log?type=snapshot&limit=5"
```

### Get Changes After a Time

```bash
curl "http://localhost:3000/api/ui-bridge/render-log?type=change&since=1798129846000"
```

### Capture a Snapshot and Read It

```bash
curl -X POST http://localhost:3000/api/ui-bridge/render-log/snapshot
curl "http://localhost:3000/api/ui-bridge/render-log?type=snapshot&limit=1"
```

### Get Action Metrics

```bash
curl http://localhost:3000/api/ui-bridge/debug/metrics
```
