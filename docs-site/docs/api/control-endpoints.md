---
sidebar_position: 2
---

# Control Endpoints

Element and component control API endpoints.

> **See also:** [Runner Features](runner-features.md) covers the
> qontinui-runner's HTTP-API extensions in one place — soft-nav modes,
> tab activation, network stubs, snapshot metadata
> (`activeTab` / `availableTabs` / `registration`), `state.value` shape,
> the F2 error-envelope contract, page playbook, component-tree
> introspection. This page documents the cross-host element + component
> primitives every UI Bridge implementation supports.

## Elements

### List Elements

```http
GET /control/elements
```

Returns all registered elements.

**Response:**

```json
{
  "success": true,
  "data": [
    {
      "id": "submit-btn",
      "type": "button",
      "label": "Submit Button",
      "actions": [
        "click",
        "hoverClick",
        "doubleClick",
        "rightClick",
        "middleClick",
        "sendKeys",
        "focus",
        "blur",
        "hover",
        "unhover",
        "scroll",
        "scrollIntoView",
        "drag",
        "setFiles"
      ],
      "state": {
        "visible": true,
        "enabled": true,
        "focused": false
      }
    }
  ]
}
```

### Get Element

```http
GET /control/element/:id
```

Get details for a specific element.

**Response:**

```json
{
  "success": true,
  "data": {
    "id": "email-input",
    "type": "input",
    "label": "Email Input",
    "actions": [
      "click",
      "hoverClick",
      "doubleClick",
      "rightClick",
      "middleClick",
      "type",
      "sendKeys",
      "clear",
      "focus",
      "blur",
      "hover",
      "unhover",
      "scroll",
      "scrollIntoView",
      "setValue",
      "drag",
      "autocomplete",
      "setFiles"
    ],
    "identifier": {
      "uiId": "email-input",
      "xpath": "/html/body/form/input",
      "selector": "[data-ui-id=\"email-input\"]"
    },
    "state": {
      "visible": true,
      "enabled": true,
      "focused": false,
      "value": ""
    }
  }
}
```

### Get Element State

```http
GET /control/element/:id/state
GET /control/element/:id/state?properties=border-top-color,--color-accent&attributes=lang,aria-label
```

Get current state of an element.

`properties` and `attributes` ask for a request-scoped projection: the computed
values of the named CSS properties (`var()` resolved) and the allow-listed
attributes (`lang`, `dir`, `id`, `role`, `title`, `alt`, `href`, `aria-*`),
answered in `projection` beside the state. Each is a comma-separated list, a
repeated key (`?properties=hyphens&properties=outline-offset`), or both. The
names, bounds, redaction and the `unmeasured` and `redacted` lists are those of
[`POST /control/find`](./discovery-endpoints.md#style-and-attribute-projection);
a malformed list is refused with `UB-VALIDATION-ERROR`. Through the relay, a
tab whose UI Bridge SDK predates the projection answers without one, and that
answer is refused with `UB-OBS-CAPABILITY-UNAVAILABLE-IN-BUILD` rather than
passed on as a state that lacks the values asked for.

The projection is served by the `@qontinui/ui-bridge/server` adapters
(`createHandlers`, `createRelayHandlers`). **`@qontinui/ui-bridge-server` does
not serve it on this route**: that package routes
`GET /control/element/:id/state` with no query, so it ignores `properties` and
`attributes` and answers the state alone — no `projection`, and no refusal
either. Read a projection there through `POST /control/find`, which that
package forwards to the `@qontinui/ui-bridge` action executor it is given: its
rows carry `projection` when that executor's build serves one.

The id `document` names `<html>` itself, which has no registration: its state
read answers `{ id, sentinel: "document", tagName: "html" }` plus the
projection asked for (`?attributes=lang,dir&properties=--color-accent`). A
registered element with that id wins over the sentinel. As an `ai/assert`
target, `document` is first resolved like any other target, by id, label or
text: it names `<html>` only when no element matches.

**Response:**

```json
{
  "success": true,
  "data": {
    "visible": true,
    "enabled": true,
    "focused": false,
    "rect": {
      "x": 100,
      "y": 200,
      "width": 300,
      "height": 40,
      "top": 200,
      "right": 400,
      "bottom": 240,
      "left": 100
    },
    "value": "user@example.com",
    "textContent": ""
  }
}
```

### Execute Element Action

```http
POST /control/element/:id/action
```

Execute an action on an element.

**Request Body:**

```json
{
  "action": "type",
  "params": {
    "text": "Hello World",
    "clear": true
  },
  "waitOptions": {
    "visible": true,
    "enabled": true,
    "timeout": 5000
  }
}
```

`waitOptions` holds the action back until its target meets the conditions, up to
`timeout`. An element that remounts under the same id during the wait (a React
re-render that replaces its node) is followed to the new node, within the same
`timeout`, and the action runs on that node. While the element is off the page
no condition is met (except for `unhover`, which needs no element on the page); a
wait that runs out answers `UB-ACTION-TIMEOUT`. An element that is not there when
the request arrives is refused at once: as not found, or with `UB-STALE-ELEMENT`
when it is still registered, its node has left the page and nothing else there
answers to its id.

A param may also be sent at the request root, beside `action`, instead of
inside `params`: `{"action": "type", "text": "Hello World", "clear": true}`
sends the same `text` and `clear` as the body above. A root key is read as the
param of that name unless it is one of the request's own fields (the keys
`ControlActionRequest` declares, such as `waitOptions` and `fromSnapshotId`);
the HTTP executor and the React relay also leave out a tab key (`tabId`,
`targetTabId`), the caller key `__callerUserId`, a settle key (`settleTimeout`,
`skipSettle`) and the element's id (`id`, `elementId`). When a param is sent in
both places, the `params` value is used. The runner's control route
(`POST /ui-bridge/control/element/:id/action`) shares two parts of this: a
request field is never a param, and `params` wins. It folds the tab, caller,
settle and id keys into `params`. A `drag` names its drop target with `target`
or `targetPosition`: the React relay no longer reads a `targetId`, which the
HTTP executor never read.

`params` is an object. A `null` `params` is read as no `params`, on both doors
and on the runner's control route. A `params` that is an array, a string, a
number or a boolean, sent beside a root key that would be folded into it, is
refused before anything runs: `code` `INVALID_PARAMS`, `failureDetails.errorCode`
`UB-VALIDATION-ERROR`, and the message
`params must be an object when root fields are folded into it (found array)`
(naming the kind found). The root keys are never run alone in its place.

Each request field is read, or the request is refused by name: never run
without it. The HTTP executor and the React relay read the fields from one
table (`control/request-field-handling.ts`). A refusal answers
`failureDetails.errorCode` `UB-VALIDATION-ERROR`, names each field and why, and
lists them in `failureDetails.context.fields`.

| Field                                               | HTTP executor                                                                                                                                                                          | React relay                                                                                                                    |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `action`, `params`, `waitOptions`, `fromSnapshotId` | read                                                                                                                                                                                   | read                                                                                                                           |
| `requestId`                                         | echoed on every answer                                                                                                                                                                 | echoed on every answer                                                                                                         |
| `windowLabel`                                       | `''` or the default `'main'`: runs as a bare call; any other label refused (this door serves one window; send a window label to the runner's control route, which resolves the window) | the same                                                                                                                       |
| `retryOptions`                                      | refused (no door retries an element action)                                                                                                                                            | refused                                                                                                                        |
| `captureAfter`                                      | honoured by this HTTP route, around the executor; refused by the bare executor                                                                                                         | refused                                                                                                                        |
| `waitAfter`                                         | read with an idle detector (this HTTP route wires one), refused without; a shape no wait reads is refused                                                                              | read with its own idle detector; refused when that detector failed to load, naming why; `waitAfterTimeout` bounded at 29000 ms |
| `waitAfterTimeout`, `waitAfterMinStable`            | read with `waitAfter`; nothing without it                                                                                                                                              | read with `waitAfter`; nothing without it                                                                                      |
| `verifyEffect`, `includeResolutionAlternates`       | read                                                                                                                                                                                   | refused                                                                                                                        |

A field asks when it carries any value but `null` (`0`, `''` and `{}` ask), except
the flags `captureAfter`, `verifyEffect` and `includeResolutionAlternates`,
which ask only when `true`, and `windowLabel`, where `''` and `'main'` ask for no
particular window. A `waitAfter` is `'idle'` or another signal name, a non-empty
array of signal names, or `{ "indicator": "<CSS selector>" }`; any other shape
(`0`, `true`, `{}`) is refused by name on both doors before the action runs.
An executor with an idle detector also refuses, by name and before the action
runs, a well-shaped `waitAfter` its detector cannot wait on: a signal name the
detector does not have (alone or in an array), or an indicator that is not a
valid CSS selector (`UB-VALIDATION-ERROR`). An executor with no idle detector
refuses every `waitAfter` the same way. It also refuses a `waitAfterTimeout` or
`waitAfterMinStable` that is not a finite number at or above 0, and this HTTP
route also refuses a `waitAfterTimeout` above 29000 ms. The React relay refuses
the same signals, indicators, modifiers and bound, by name and before the action
runs, with an idle detector of its own; when that detector failed to load, it
refuses `waitAfter` and the refusal names why. Both doors also hold the wait to
the request: each records when the request arrived, and the wait after the
action gets at most what is left of 29000 ms from then, so a slow action, or a
long `waitOptions` wait for the target, leaves it less time, down to none
(`idleWaitMs: 0`). A batch's steps share the batch's one deadline instead (the
relay's 29000 ms, this server's 60000 ms batch bound). A wait that runs and
does not settle stays non-fatal: the action succeeded and the wait ran, and the
answer is the same success as a wait that settled. `idleWaitMs` says how long
the wait took, and `idleWaitOutcome` how it ended: `settled`; `timed_out` when
`waitAfterTimeout` ran out; `target_gone` when what it waited on went away after
the request was checked (a signal unregistered before the wait began, or a
scene that unmounted); `detector_disposed` when the idle detector was torn down
under it; `budget_exhausted` when the request's deadline cut it short. Both
fields are present exactly when a wait ran, and absent on a refused wait or a
failed action. Read `GET /control/idle-status/{signal}` when it matters that the
signal is idle now.

Both doors check a request in one order, and answer the first defect: its
`params`, then its request fields, then `waitOptions`, then its verb, then the
freshness of a snapshot it cites, all before the element is resolved. On a
server with its own idle detector (the default in a page), this HTTP route
checks `waitAfter` and then `waitOptions` before it hands the request to the
executor, so a request with a defect there and another in its `params` is
answered here for its wait first. A server built without one
(`idleDetection: false`, or handlers built where there is no page) reads only
the shape of `waitAfter`, its modifiers and the 29000 ms bound here, then
`waitOptions`; its executor answers for the signal, the indicator or its own
lack of a detector in the order above.

**Response:**

```json
{
  "success": true,
  "data": {
    "success": true,
    "durationMs": 150.5,
    "timestamp": 1234567890,
    "elementState": {
      "visible": true,
      "enabled": true,
      "value": "Hello World"
    },
    "actuation": {
      "path": "programmatic-state",
      "userEquivalent": false,
      "reachability": { "status": "measured", "value": "reachable", "provenance": {} }
    }
  }
}
```

(`provenance` is shortened here.)

**How the action was actuated.** Every action that was dispatched, one that then
failed included, carries `actuation`. An action refused before its dispatch
carries none.

| `path`               | Actions                                                                                                                                             |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pointer-sequence`   | `click`, `doubleClick`, `rightClick`, `middleClick`, `drag`, the click-by endpoints, and `check` / `toggle` on a control that is toggled by a click |
| `key-sequence`       | `sendKeys` to a target that reads keys itself (a terminal, a code editor)                                                                           |
| `programmatic-state` | `type`, `setValue`, `clear`, `select`, `focus`, `blur`, `scroll`, `submit`, `sendKeys` into an `<input>` or `<textarea>`, and the rest              |
| `handler-invoke`     | a custom action, even one named like a built-in verb, and every component action                                                                    |
| `emulated-hover`     | `hover`, `unhover`, `hoverClick`                                                                                                                    |

`userEquivalent` is `true` only for a `pointer-sequence` on a target measured
`reachable`, or a `key-sequence` whose target held focus, and never under
`dispatchMode: "programmatic"`. It describes the path taken. It does not claim a
user acted: every activation is dispatched by script.

`reachability` is measured immediately before the dispatch: `reachable`,
`blocked` (then `occludedBy` names the cover), `off-screen` or `clipped`. When
the page could not judge it, `status` is `unknown` and `unknown.detail` says why.
Never read `unknown` as reachable.

**Failure response:**

An action that could not be performed is an **outer** failure. The envelope's
`success` is `false`, `code` carries the machine-readable reason, and the full
executor payload (including `failureDetails`) is preserved under `data`:

```json
{
  "success": false,
  "error": "Element terminal-pane exists but is not visible",
  "code": "UB-ELEM-NOT-VISIBLE",
  "data": {
    "success": false,
    "error": "Element terminal-pane exists but is not visible",
    "failureDetails": {
      "errorCode": "UB-ELEM-NOT-VISIBLE",
      "elementId": "terminal-pane",
      "suggestedActions": [],
      "retryRecommended": true
    }
  }
}
```

Branch on the **envelope**. A failure is never reported as
`{"success": true, "data": {"success": false}}` — that shape told every caller
that checks the envelope (which is all of them) that a refused action had
completed. It is identical on every transport: direct, relay, and the
`@qontinui/ui-bridge-server` adapters all emit the same verdict.

When a custom action handler throws with its own `code` (e.g.
`TERMINAL_EXITED`), that code is propagated **verbatim** rather than mapped into
the `UB-*` family — a handler's vocabulary is not the SDK taxonomy.

#### Action Types

**click**

```json
{ "action": "click" }
```

A pointer verb (`click`, `doubleClick`, `rightClick`, `middleClick`, `hover`,
`hoverClick`) aims at one point and dispatches every event there: the
element's centre, unless `position` aims it elsewhere.

```json
{
  "action": "click",
  "params": {
    "position": { "x": 120, "y": 45 },
    "modifiers": { "ctrl": true },
    "clickCount": 1,
    "holdDuration": 0
  }
}
```

| Param          | Read by                              | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `position`     | every pointer verb                   | `{ "x", "y" }` in CSS px from the element's border-box top-left (`{ "x": 0, "y": 0 }` is its top-left corner). Unset, the element's centre; an axis that is not a finite number falls back to the centre on its own.                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `clickCount`   | `click`, `hoverClick`                | How many primary clicks: a whole number from 1 to 10 (rounded, and a larger value is held to 10; absent, below 1 or not a finite number, 1). `detail` counts them, and a `dblclick` follows the second. `doubleClick` always clicks twice.                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `holdDuration` | `click`, `doubleClick`, `hoverClick` | Milliseconds each click holds the button between its press and its release: rounded, at most 10000; absent, 0, negative or not a finite number, no hold. The whole action holds at most 10000 ms in total: with `clickCount` n, each press holds at most `floor(10000 / n)` ms. Not the hover's `holdMs`, which is how long a forced hover stays held.                                                                                                                                                                                                                                                                                                                 |
| `modifiers`    | every pointer verb, and `drag`       | `{ "ctrl", "shift", "alt", "meta" }`, each a boolean: the modifier keys held for the whole action. `ctrlKey`, `shiftKey`, `altKey` and `metaKey` are set on EVERY pointer and mouse event the verb dispatches (press, release, `click`, `dblclick`, `contextmenu`, `auxclick`, the hover enter events and the move), and a flag not named, or not `true`, is false. A ctrl-, shift- or meta-click is how a page multi-selects, range-selects or opens a link in a new tab. Which button is pressed is the verb's, not a param. On `drag` the pointer and mouse events carry them, and so do the HTML5 `dragstart`, `dragover`, `drop` and `dragend` that `html5` adds. |

What each verb dispatches at that point:

| Verb          | Events                                                                                                                                                                                                   |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `click`       | Per click: `pointerdown`, `mousedown`, `pointerup`, `mouseup`, then a dispatched, bubbling `click`                                                                                                       |
| `doubleClick` | Two clicks (`detail` 1, then 2), then `dblclick`                                                                                                                                                         |
| `rightClick`  | The secondary button's `pointerdown`, `mousedown`, `pointerup`, `mouseup`, then `contextmenu`                                                                                                            |
| `middleClick` | The auxiliary button's `pointerdown`, `mousedown`, `pointerup`, `mouseup`, then `auxclick`                                                                                                               |
| `hover`       | Forces the CSS `:hover` state; `pointerover`, `mouseover`, `pointerenter`, `mouseenter` (on the nearest hover-revealing ancestor, if there is one, then on the element), then `pointermove`, `mousemove` |
| `hoverClick`  | The hover, then the click, at the same point                                                                                                                                                             |

Both clicks of `doubleClick` are full, activating clicks, as a browser's
double-click is: a checkbox toggles twice, and a link or a submit button
activates twice. Like `click`, it lands on a `<details>`'s `<summary>` and is
refused on a `<details>` that has none (use `toggle`). Before 0.84.0 the React
relay's `doubleClick` dispatched a lone `dblclick` on the element itself: no
clicks, so no activation, and no retargeting or refusal.

Every pointer event carries `pointerId: 1`, Chromium's always-active mouse id,
which `setPointerCapture` accepts (so a handler that captures the pointer on
`pointerdown` does not throw), and `buttons` is `0` from the release on. The
events are dispatched on the element, not on whatever lies at the point, and
the point is not clamped to the element's box. A canvas that
hit-tests the event's own point (React Three Fiber raycasts from `offsetX` /
`offsetY`) therefore sees the point that was aimed. `offsetX` / `offsetY` are
measured from the element's padding edge, not its border edge, so they equal
`position` only when the element has no border; on a bordered element they are
smaller by the border width (`clientLeft` / `clientTop`). On a `<details>`, `click`,
`doubleClick` and `hoverClick` (its hover as well as its click) land on its
`<summary>`, and `position` is measured from the `<summary>`; `hover` alone
aims at the `<details>` itself.
`drag` takes `sourceOffset` / `targetOffset`, measured from the same top-left
origin, and `params.offset` is not a click point: no pointer verb reads it.
`drag` also reads `html5`, which adds the HTML5 `dragstart`, `dragover`, `drop`
and `dragend` to its pointer and mouse events where the page has `DragEvent`.
Unset or `null`, the HTTP executor leaves them out and the React relay adds
them. Any other value decides on both, by JavaScript truthiness: `true` adds
them and `false` leaves them out. A drag whose source does not look draggable
(no `draggable` attribute, `aria-grabbed`, or grab/move cursor) still runs, and
answers `result: { "warning": "…" }` saying so, on both doors.

**A covered target is refused.** `click`, `doubleClick`, `rightClick`,
`middleClick`, `hoverClick`, `check`, `uncheck`, `toggle`, and `select` on a
combobox trigger hit-test the target first, at `position` when the caller aims,
else over its box. When every point a user could press belongs to another
element, nothing is clicked and the action answers `UB-ELEM-BLOCKED`, with
`occludedBy` and `occludedPct` in `failureDetails`. A cover that is animating
away is waited out first, and a target under a sticky header or footer is
scrolled clear where a user could scroll it. A partly covered target, and one the
page cannot measure, are dispatched. `params.dispatchMode: "programmatic"`
dispatches without the check:

```json
{ "action": "click", "params": { "dispatchMode": "programmatic" } }
```

`scroll` also reads `params.position`, with an unrelated meaning: it is not an
aim point and not measured from the element's top-left. It is an absolute
scroll target, `scrollTo` with `left: x, top: y` on the nearest scroll
container (the element itself included), in that container's scroll
coordinates; it wins over `deltaX` / `deltaY` and `direction` / `amount`, and
yields to `toElement`, over the HTTP executor and the React relay alike. See
**scroll** below.

**type**

```json
{
  "action": "type",
  "params": {
    "text": "Hello",
    "clear": true,
    "delay": 50
  }
}
```

`type` appends `text` to a text field, after emptying it when `clear` is
`true`. `delay` is the wait in milliseconds between characters: above 0, the
text is written one character at a time, each with its own focus, `input`,
React `onChange` and `change`, with that wait between them; unset or 0, it is
written at once. A date, time or colour `<input>` is written whole, its value
replaced, and ignores `delay`. Every write fires the full event sequence: no
param turns the events off. A `delay` that is not a finite number, 0 or more, or
whose waits between the characters add up past 29000 ms, is refused with
`UB-ACTION-FAILED` before anything is written; a date, time or colour input
never reads `delay`, and does not check it. A `type` with no `text` string is refused, on the
HTTP executor and the React relay alike, with
`Type action requires a 'text' string parameter (the characters to type into the field).`,
followed by a hint when a string `value` was sent in its place. The server
relay answers the same message under its own codes: `WRONG_TYPE_PARAM` when a
string `value` was sent, else `MISSING_PARAM` (HTTP 400 either way).

**select**

```json
{
  "action": "select",
  "params": {
    "value": "option-1",
    "byLabel": false
  }
}
```

On a native `<select>`, `value` names an option by its `value` attribute, or by
its text with `byLabel: true`. A value is a string or a number; a number names
the option of its string (`2` selects an option whose value is `"2"`). An array
of values selects every option it names on a `<select multiple>`, and
`additive: true` keeps the options already selected. A value that is neither a
string nor a number, an empty array, an array of more than one value on a
`<select>` that is not multiple, and a value that no option has are refused,
over the HTTP executor and the React relay alike, before the selection changes.
The refusal of a value that is neither a string nor a number, or that no option
has, names that value, up to its first 64 characters; the refusals of an empty
array and of too many values name none.

**scroll**

```json
{
  "action": "scroll",
  "params": {
    "direction": "down",
    "amount": 200,
    "smooth": true
  }
}
```

Both doors read the same params, in this order: `toElement` (a CSS selector;
the element it matches is scrolled into view, and a selector that matches
nothing or is not a valid CSS selector is refused), else `position` (`{ "x", "y" }`, the absolute scroll
offset described under **click**), else `deltaX` / `deltaY`, else `direction`
and `amount` (100 when unset).

Both scroll one element: the nearest scroll container, the element itself
included (an `auto` or `scroll` overflow whose content overflows it), else the
page's own scroll container, whether or not the page overflows. Both then wait,
bounded, for the scroll position to settle, on timers rather than animation
frames, so a scroll in a backgrounded tab still answers.

**setFiles**

```json
{
  "action": "setFiles",
  "params": {
    "files": [{ "name": "antrag.pdf", "mimeType": "application/pdf", "base64": "JVBERi0xLjcK..." }]
  }
}
```

`setFiles` hands the page files as their BYTES: each entry is a bare `name`,
an optional `mimeType`, an optional `lastModified`, and exactly one of
`base64` (RFC 4648, padded) or `bytes` (integers 0-255). It never takes a
path, a URL or a script: the page cannot read a file of the caller's, so the
caller reads it and sends the contents. The files are built into a
`DataTransfer`, the one way a page can be handed the `FileList` a real pick or
drop gives it.

- On an `<input type="file">` they become its `files`, followed by a bubbling,
  composed `input` and a bubbling `change`, as a user's pick fires them. An
  input without `multiple` takes exactly one file. A file input hidden with
  `hidden` or `display: none` (behind a styled upload button) still takes
  them: assigning `files` needs no rendering, so `setFiles` on a file input
  skips the "is it rendered" gate every other action meets. A natively
  `disabled` one is still refused.
- On any other element they are dropped: `dragenter`, `dragover` and `drop`,
  each bubbling, cancelable and composed and carrying the `DataTransfer`, at
  the element's centre. A browser fires `drop` only when a `dragover` listener
  called `preventDefault()`; `setFiles` fires it either way and answers
  whether one did. The `DataTransfer` carries `effectAllowed: "all"` and
  `dropEffect: "copy"`, as an OS file drag does. A drop target that is not
  rendered is refused.

The answer's `result` is
`{ "mode": "input" | "drop", "files": [{ "name", "type", "size" }] }`, plus
`dragoverPrevented` and `dropPrevented` on a drop. `files` missing, empty or a
string, a file entry that is a string or carries any other key (`path`,
`url` …), a param naming a path, a URL or a script (`path`, `paths`,
`filePath`, `filePaths`, `file`, `fileName`, `url`, `urls`, `uri`, `src`,
`script`, matched ignoring case, `_` and `-`), a name containing `/` or `\`, both or neither of `base64` and
`bytes`, malformed base64 or an out-of-range byte, more than one file on an
input without `multiple`, and a runtime without the `DataTransfer` constructor
(jsdom) are refused with `UB-ACTION-FAILED`, on the HTTP executor and the
React relay alike, before any event is dispatched. A natively `disabled`
input refuses it like every other mutating verb.

### Click by Text / Selector

```
POST /control/page/click-by-text
POST /control/page/click-by-selector
```

Clicks the first element whose visible text matches (`text`, with optional
`tag` and `exact`), or the element a CSS `selector` matches (`index` picks
among several), and echoes a descriptor of it. Neither needs a registered
element.

```json
{ "text": "Publish", "exact": true, "position": { "x": 30, "y": 40 } }
```

```json
{ "selector": "#publish", "position": { "x": 30, "y": 40 } }
```

The click is the shared primary-click sequence: `pointerdown`,
`mousedown`, `pointerup`, `mouseup` and a dispatched `click` are sent at
`position`, in CSS px from the matched element's border-box top-left, or at its
centre when `position` is unset (an axis that is not a finite number falls back
to the centre on its own). As a browser's press does, it focuses the nearest
focusable inclusive ancestor of the target right after an un-prevented
`mousedown`, so a previously focused field can see `blur` / `change`. The
standalone server and the React relay send the same sequence. A match meets the
`click` verb's refusals and answers their codes: not rendered, disabled, or
covered by another element (`UB-ELEM-BLOCKED`, with `occludedBy`). A match on a
`<details>` is clicked through its `<summary>`. The answer carries the same
`actuation` an element action's does.

## Components

### List Components

```http
GET /control/components
```

**Response:**

```json
{
  "success": true,
  "data": [
    {
      "id": "login-form",
      "name": "Login Form",
      "description": "User authentication form",
      "actions": ["login", "reset"]
    }
  ]
}
```

### Get Component

```http
GET /control/component/:id
```

**Response:**

```json
{
  "success": true,
  "data": {
    "id": "login-form",
    "name": "Login Form",
    "description": "User authentication form",
    "actions": [
      {
        "id": "login",
        "label": "Login",
        "description": "Authenticate user"
      },
      {
        "id": "reset",
        "label": "Reset Form"
      }
    ],
    "elementIds": ["login-email", "login-password", "login-submit"]
  }
}
```

### Execute Component Action

```http
POST /control/component/:id/action/:actionId
```

**Request Body:**

```json
{
  "params": {
    "email": "user@example.com",
    "password": "secret123"
  }
}
```

The body may also carry `waitAfter`, `waitAfterTimeout` and
`waitAfterMinStable`, read as an element action reads them: once the action
succeeds, the route waits until the signal, signals or indicator `waitAfter`
names is idle, and the answer carries `idleWaitMs` and `idleWaitOutcome`. As on
the element path, a wait that does not settle is not a failure: it answers the
same success, and `idleWaitOutcome` says how it ended (`settled`, `timed_out`,
`target_gone` for a scene that unmounted, `detector_disposed`, or
`budget_exhausted`). Read `GET /control/idle-status/{signal}` when it matters
that the signal is idle now. A wait that cannot run is refused by name with
`UB-VALIDATION-ERROR` before the action runs: a `waitAfter` of another shape,
an unknown signal, an indicator that is not a CSS selector, no idle detector to
wait with, a modifier that is not a finite number at or above 0, or a
`waitAfterTimeout` above 29000 ms. The route also counts the action's own time:
the wait gets at most what is left of 29000 ms from when the request arrived,
and none once the action has spent it (`idleWaitMs: 0`, `budget_exhausted`). On a server with its own idle detector
(the default in a page), the route checks the whole wait before it hands the
request to the executor, so a request with a defect in its wait is answered for
the wait first, before an unknown component or action and before a `timeoutMs`
the executor refuses. A server built without one (`idleDetection: false`, or
handlers built where there is no page) checks only the shape, the modifiers and
the bound first; its executor answers an unknown signal, an indicator that is
not a CSS selector, or its own lack of a detector after it has checked the
component, the action and `timeoutMs`.

**Response:**

```json
{
  "success": true,
  "data": {
    "success": true,
    "durationMs": 250.0,
    "timestamp": 1234567890,
    "result": {
      "userId": "123",
      "token": "abc..."
    },
    "actuation": {
      "path": "handler-invoke",
      "userEquivalent": false,
      "reachability": {
        "status": "unknown",
        "unknown": { "code": "input_missing", "detail": "component-action" },
        "provenance": {}
      }
    }
  }
}
```

`actuation` is described under Execute Element Action. A component has no box, so
its `reachability` is always `unknown`.

### Capture Component / Element

```http
GET /control/component/:id/capture
GET /control/element/:id/capture
```

Return a `ComponentCapture`, a structural record of how a component or element
is rendered. The `matches_isolated_render` vision assertion compares two of
them: one taken in isolation (a Storybook story wrapped in `UIBridgeProvider`)
and one taken in situ on the real page. It compares structure, not pixels.

- **Element target:** the root is that element.
- **Component target:** the root is the nearest common DOM ancestor of the
  component's mounted, non-portalled `elementIds`. Portalled elements are
  recorded as portal nodes. If every mounted element is portalled, the root
  is their common DOM ancestor, and a note says so.

**Query parameters:**

| Name    | Description                                                                                                                                                                                                                                                                                                                                       |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `props` | `true` (or `1`) reads the owning component's props and scrubs them. Any other value, or no value, answers `props: null` without reading them. Redaction fails closed: if the owner's subtree holds a redacted element, a password input, an open shadow root, a custom element, or more nodes than the scan budget, every prop value is redacted. |
| `tabId` | Per-tab routing, as on every queried route.                                                                                                                                                                                                                                                                                                       |

**Response:**

```json
{
  "success": true,
  "data": {
    "schemaVersion": 1,
    "target": { "kind": "component", "id": "date-range-picker" },
    "snapshotId": "ubs2_1k_1k_9a2c41e07b3d5f68_00000000000000a4",
    "route": "/bookings",
    "sourceSha": "7e8794d2",
    "viewport": { "width": 1280, "height": 800 },
    "dpr": 1,
    "root": {
      "bbox": { "x": 120, "y": 340, "width": 320, "height": 40 },
      "parentContentBox": { "x": 100, "y": 320, "width": 640, "height": 400 }
    },
    "nodes": [
      {
        "path": "",
        "tag": "div",
        "role": null,
        "registeredId": "date-range-picker",
        "componentName": "DateRangePicker",
        "bbox": { "x": 0, "y": 0, "width": 320, "height": 40 },
        "styles": { "display": "flex", "overflow": "visible", "fontSize": "14px", "...": "..." },
        "portal": null
      }
    ],
    "clipAncestors": [],
    "state": { "open": false },
    "props": null,
    "unknownChecks": [],
    "caveats": [
      "componentName/props: the component fiber is resolved heuristically as the deepest component owning all its elementIds, and may name a wrapper (e.g. Layout)"
    ]
  }
}
```

- `nodes` is depth-first pre-order, and `nodes[0]` is the root. Each node's
  `bbox` is relative to the root's origin. `root.bbox`, `parentContentBox` and
  every clip ancestor's `rect` are in page coordinates.
- `path` is the node's element-child index path from the root, separated by
  `/` (`"0/2"`). A
  portalled node is numbered under its React parent, after that parent's DOM
  children. Its `portal` gives the actual `mountTarget` and the
  `reactParentPath`.
- `componentName` is the registered `useUIComponent` id that owns the node if
  there is one, otherwise the name of the nearest owning React component. It is
  `null` when the name cannot be read (minified, redacted, or not managed by
  React). On a component target, the root's `componentName` is the React name
  of the component's resolved owner fiber (e.g. `DateRangePicker`) when one
  resolves and is readable; otherwise the root follows the per-node rule
  above. That owner is resolved heuristically, as the deepest component owning
  all of the component's `elementIds`. A note always says so, or says that no
  owner resolved.
- `styles` holds a fixed set of 27 computed styles (the example shows three):
  display, position, sizing and min/max sizing, flex, box-sizing, overflow,
  font, color, background color, visibility, opacity, z-index, text overflow
  and white-space.
- `clipAncestors` lists, nearest first, every ancestor outside the root (up to
  but excluding `<html>`) whose `overflowX` or `overflowY` clips. Each entry
  is `{ descriptor, overflowX, overflowY, rect }`.
- `snapshotId` names the registry snapshot the capture was taken against, or
  is `null` when there is none.
- `props` can still be `null` with `props=true`, when no React owner can be
  resolved for the target.
- `state` is the component's `state()` for a component target. It is `null`
  for an element target.
- `sourceSha` is read from `window.__QONTINUI_SOURCE_SHA__`, or else from
  `<meta name="qontinui-source-sha" content="…">`. It is `null` when the app
  exposes neither. The assertion uses it to report a baseline captured from a
  different build as stale.
- `unknownChecks` lists the facts the capture could not read. Examples are an
  exceeded node cap (2000 nodes), an unreadable `componentName` with its cause,
  portals that could not be enumerated, and prop values that were withheld. The list is bounded, and any notes
  past the bound are counted in one final note. While either side has an entry,
  `matches_isolated_render` answers `unknown` instead of `passed`.
- `caveats` lists limits on how a fact that was read was read: the heuristic
  used to find a component's owning fiber, and, with `?props=true`, that a
  closed shadow root cannot be detected. A caveat is reported beside a verdict
  and never decides one.

**Refusals** carry `error` and `reason` at the top level:

| `reason`              | Status | When                                                                                                                                                                                                          |
| --------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `not_found`           | 404    | No registered component or element has this id.                                                                                                                                                               |
| `no_mounted_elements` | 422    | The element is not mounted, or is a geometry-backed element (a 3D entity drawn in a canvas, with no DOM subtree of its own), or the component has no mounted element (or none sharing a common DOM ancestor). |

```json
{
  "success": false,
  "error": "component_capture_refused",
  "reason": "no_mounted_elements",
  "code": "UB-OBS-INPUT-MISSING",
  "data": { "error": "component_capture_refused", "reason": "no_mounted_elements" },
  "suggestions": ["Component date-range-picker has no mounted elementIds to root a capture on"],
  "timestamp": 1234567890
}
```

The refusal looks the same whether the request is served directly or through
the relay.

## Snapshot

### Get Control Snapshot

```http
GET /control/snapshot
```

Get a full snapshot of all controllable UI.

**Response:**

```json
{
  "success": true,
  "data": {
    "timestamp": 1234567890,
    "elements": [...],
    "components": [...],
    "workflows": [...],
    "activeRuns": []
  }
}
```

#### Response metadata (relay transport)

Over the relay, the snapshot carries a `_meta` block saying where its data
came from:

```json
{
  "success": true,
  "data": { "timestamp": 1234567890, "elements": [...], "...": "..." },
  "_meta": { "stale": false, "cacheAgeMs": 0, "answeredBy": "tab-b" }
}
```

| Field          | Meaning                                                                                                                                                                                            |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stale`        | `true` when the relay could not refresh the snapshot and answered from its cache, or the cache has aged past its staleness threshold.                                                              |
| `staleSinceMs` | How long the cache has been known stale, when it is.                                                                                                                                               |
| `cacheAgeMs`   | The age of the snapshot answered (`0` for a live read).                                                                                                                                            |
| `fallback`     | `true` when no tab gave a live answer (none connected, none answered, or the answer was malformed) and the relay answered from its cache instead.                                                  |
| `reason`       | With `fallback`: why there was no live answer, and that the cached snapshot answered.                                                                                                              |
| `answeredBy`   | The tab whose answer `data` is: the pinned tab, the primary, or the tab a failover re-sent the read to. For an answer from the cache, a `fallback` answer included, the tab that filled the cache. |

`answeredBy` is **absent** when the relay cannot name the tab (a broadcast with
no primary tab, or an older relay). A reader treats that absence as UNKNOWN,
**never as the tab it asked for**: after a failover the answering tab is not
the requested one. `GET /control/state-summary` carries the same `answeredBy`
for the snapshot it summarises.

The relay's AI reads carry the same `answeredBy`: `GET /ai/snapshot` (live, or
from its cache), and the diff reads `GET /ai/diff`,
`GET /ai/categorize-last-diff`, `POST /ai/scoped-diff`,
`POST /ai/summarize-diff` and `POST /ai/structured-changes`, on a success and
on the tab's own refusal (such as a `since` its history no longer holds). Each
tab's page keeps its own `/ai/diff` history, so `answeredBy` says whose history
a diff is; pin `?tabId=<answeredBy>` on the next diff to stay on that history.
A read no tab answered names no tab.

When the registry has no elements, the snapshot (and the DOM fallback of
`POST /control/find`) lists DOM-fallback rows (`_domFallback: true`). A fallback
row's `visible` and `state.visible` are the same verdict every other path
reports. It accounts for the viewport and for occlusion, so a fallback button
that is off-screen or covered reads `visible: false`. `state` carries
`visibilityReason` (`hidden`, `off-screen`, `occluded`, `clipped` or
`no-layout`), `occludedBy` and `occludedPct`, as a registered element's state
does. A registered element's state has one more reason, `unmeasured`: no
measurement reached the element (a geometry-backed element, such as a 3D
entity drawn in a canvas, whose reader returned none), so whether it is
visible is UNKNOWN. It reads `visible: false` but never means "not rendered",
and a DOM-fallback row never carries it. A fallback row's `state.textContent` is the canonical text capped at 500
code points: an element with no text (an icon-only button) reads its scrubbed
`aria-label` or `title`, and inside a redaction boundary the redaction sentinel.
`state.checked` is the canonical one: set for a checkbox or radio input and for
an `aria-checked` checkbox, radio, switch, menuitemcheckbox or menuitemradio
role, absent for anything else. The top-level `label` is the element's canonical
accessible name, the one name algorithm every reader shares
(`resolveAccessibleName`): the W3C accessible name, else a text-like input's own
`placeholder`, else a name derived from developer affordances (a `data-testid`,
an `id`, an icon token). It is capped at 200 code points, and is the redaction
sentinel inside a redaction boundary. It is the value a registered element
reports as `state.accessibleName`; a fallback row's `state` does not carry that
field. The top-level `accessibleName` depends on which serializer produced the
row:

- the registry serializer (`serializeRegisteredElement`: the registry snapshot,
  the React `getControlSnapshot` command and the in-page executor's snapshot)
  emits the scrubbed `resolveAccessibleName` name, so it equals
  `state.accessibleName`;
- the server's `materializeElements` (`POST /control/find` and `discover` over
  the registry, and the server snapshot's registry fallback) emits the W3C
  algorithm alone (`computeAccessibleNameSafe`), without the `placeholder` and
  derived rungs;
- the React `find` command emits the element's scrubbed `aria-label`, else its
  registered `label`;
- the in-page action executor's `find` builds it with its own name chain;
- a DOM-fallback row carries NO top-level `accessibleName`: its element
  reference is dropped before `materializeElements` runs.

A fallback row's `id` is built from a separate, frozen input so it does not move
when the name does: `dom-<testid>`, `dom-<html id>`, a slug of the element's
text (`dom-button-save`), or `dom-<type>-<index>`. The text slug is skipped, and
the id falls to `dom-<type>-<index>`, when the element is inside a redaction
boundary or its text would come from an `aria-labelledby` target that touches
one, so an id never carries redacted text. One consequence: a NON-redacted
element whose text matches a redacted sibling's can lose its collision suffix.
Two `Save` buttons, the first inside a boundary, used to read `dom-button-save`
and `dom-button-save-2`; they now read `dom-button-0` and `dom-button-save`.
Keeping the `-2` would reveal that a redacted sibling shares the text.

The same rows, and so the same `visible`, feed the other in-page responses that
fall back to a DOM scan when nothing is registered: `GET /ai/summary` (an
element that is not visible is listed as hidden, and the visible-input and
visible-link lists skip it) and the visible-only filter that `POST /ai/search`
and `POST /ai/find` apply by default to a non-fuzzy search. The semantic
snapshot (`GET /ai/snapshot`) reads the registry only, never these rows.

`include_hidden: false` on `POST /control/find` filters on this same verdict,
read from where each arm reports the row's `state`, so it drops the rows whose
returned `state.visible` is `false`: an occluded, off-screen (scrolled out of
the viewport) or fully ancestor-clipped row is left out, and a partially
covered one is kept. A registered element (the server's registry pass and the
React `find` command) is judged by its `getState().visible`, the value the row
reports, including a post-action override the registry holds. A DOM-fallback
or executor row is judged by the `state.visible` it already carries. A relay
row from a cached snapshot is judged by its cached `state.visible`, else its
top-level `visible`. A row with no visibility signal at all is kept, and so is
a row whose `state.visibilityReason` is `unmeasured`: its visibility was not
measured. A
registered row's top-level `visible` is a separate bounding-box hint and is
not what this filter reads. To get below-the-fold rows, pass
`include_hidden: true`, which is the default.

Unreleased (after 0.61.0). Up to 0.61.0, a fallback row's `visible` only checked
`offsetParent` and a non-zero size, so an off-screen or covered fallback button
read `visible: true`. Its `state` carried none of the three fields,
`state.textContent` was `""` for an element with no text, and `state.checked`
read the `checked` property of any element that has one (so a text input read
`false`) and ignored `aria-checked`. Also unreleased: `include_hidden: false`
used to judge a live node by its own check
(`offsetParent !== null || position: fixed`), so it kept occluded and off-screen
rows (and a `display: none` element that is itself `position: fixed`) while
those rows read `visible: false`. It now drops occluded, off-screen and fully
clipped rows. A fallback row's `label` used to come from a separate label chain
that read only a single-id `aria-labelledby` and ignored a wrapping `<label>`,
`alt` and the rest of the accessible-name algorithm; it is now the canonical
name (and `resolveAccessibleName` gained HTML-AAM's last-resort `placeholder`
rung, `nameSource: 'placeholder'`, for a text-like input or textarea). The
executor's `find()` rows (`POST /control/find`, `discover()`) now carry the same
canonical name: every interactive row's `accessibleName` (scanned, registered
or not) is its `state.accessibleName`, and an unregistered row's `label` (capped
at 200 code points; a registered row keeps its registry label) equals it and the
fallback row's `label` for the same node; a nameless, non-redacted unregistered
row has no `label` (the fallback row's is `''`). Content and media rows are unchanged. Both used to come from two private chains that cut
text at 50 characters, kept raw whitespace and missed a wrapping `<label>`,
`alt` and the derived rung (and, for `label`, `<label for>`). A
content-redacted unregistered executor row's `label` now reads `[REDACTED]`
rather than being absent, so a case-insensitive `label` / `text` filter for
`redacted` (or `exact_text: '[REDACTED]'`) now matches such rows, as it already
did on the fallback arm; it reveals which nodes are redacted, never their
content. A NAMED content-redacted executor row's `accessibleName` (and
`state.accessibleName`) likewise now reads `[REDACTED]` where it was absent; a
nameless redacted row's `accessibleName` stays absent. Executor ids are unchanged. Fallback
ids are unchanged, except for an element whose id was a slug of redacted text
(it was inside a redaction boundary, or labelled by an `aria-labelledby` target
touching one): those now read `dom-<type>-<index>`. A non-redacted element whose
text matches such a redacted sibling's can lose its `-2`-style collision suffix
(`dom-button-save-2` becomes `dom-button-save`), because keeping it would reveal
that a redacted sibling shares the text. The derived name rung (an icon's
`svg > title` or class) no longer reads a descendant that touches a redaction
boundary. The same canonical verdict now backs three more readers that kept
their own check: `findByText`'s per-hit `visible` (it read
`offsetParent !== null || position: fixed`); the `visible` condition of
`POST /ai/wait-for-element-condition` (it read `offsetParent !== null` and a
non-zero size); and `POST /ai/wait-for-element`'s `requirement: "visible"`. Both
waits read the verdict live, on both arms, whenever the element has a node,
because a registered row's state carries the registry's post-action override,
which nothing expires. Without a node they differ by arm: the server arm of
either wait falls back to the row's `state.visible`; the relay arm of
`wait-for-element` falls back to the registry's tracked `visible` (a
bounding-box hint); the relay arm of `wait-for-element-condition` has no
fallback and is not visible. An occluded or off-screen element now reads
`visible: false` from `findByText` and satisfies neither `visible` wait. When a
`visible` wait times out on an element whose visibility was not measured
(`visibilityReason: "unmeasured"`), it answers that as unknown, with
`reason: "unmeasured"` and `code: "hit_test_unmeasurable"`: `wait-for-element`
in place of `reason: "timeout"`, beside `closestMatch`, and
`wait-for-element-condition` beside `matched: false`. The
`clickable` condition is deliberately NOT the visibility verdict: it means the
next click on that arm would not be refused, so it mirrors each arm's own click
path. Both arms share one render check: the node is connected, has no
`display: none` on itself or a flat-tree ancestor, is taken by a slot when its
parent hosts an open shadow root, and is not `visibility: hidden` or
`collapse`; an `<option>` is judged by its own style and its `<optgroup>`, then
by its `<select>`. The server
(HTTP executor) arm judges the node the executor's click would act on, resolved
by the executor's own chain (a connected registry node, else by identifier, the
target registry or its discovery cache), and runs the executor's click pre-check
on it (`getClickVisibilityReason`: the render check, then no explicit zero
inline size and no inline `-9999px` offset); it is not `clickable` when nothing
resolves. The React relay arm runs the relay dispatch gate's render check. Both
add the interaction blockers. A below-the-fold, `opacity: 0`, `position: fixed`
or covered control is `clickable` on both arms; one inside a `display: none`
subtree is `clickable` on neither. The relay's `executeElementAction` dispatch
gate uses the same render check, so it no longer refuses a `position: fixed`
control, which its old `offsetParent` test did.

Behaviour change, also unreleased: an HTTP (`POST /control/element/{id}/action`)
click-like action on a control inside a `display: none` subtree is now refused
with `UB-ELEM-NOT-VISIBLE` (`visibilityReason: hidden`). The executor's click
pre-check used to read only the control's own style, so it dispatched the
click and reported success on a node no user could reach. Content inside a
closed `<details>` is refused the same way. An `<option>` is refused on both
arms when it is itself hidden (`hidden`, `display: none` or
`visibility: hidden` / `collapse`) or sits in a `display: none` `<optgroup>`; otherwise it
is judged by its `<select>`. Measured in headless Chromium, an option inside a
closed dropdown reports no box (its select does), yet clicking it to select it
stays supported, while an option inside a `display: none` subtree is refused
because its select is. The server
`clickable` wait resolves the click's target as a read-only probe, so polling
it never re-ranks Central Target Registry selectors, emits `ctr:*` events or
prunes the discovery cache.

Both arms run this render check before every element action, not only clicks:
the React relay's `executeElementAction` dispatch gate and the HTTP executor's
pre-dispatch gate refuse any action on an unrendered node, custom actions
included. Over HTTP the refusal is `UB-ELEM-NOT-VISIBLE` with
`visibilityReason: hidden`; over the relay it is `ELEMENT_NOT_VISIBLE`, with
no `visibilityReason`.
Exactly two actions are exempt on both: `unhover`, which releases the page's
single forced hover and whose element is often the one that release hides, and
a page-level `scroll` (an id of `document`, `body` or `window`), which scrolls
the page rather than an element. The two arms decide "page-level"
differently. Over HTTP, the id is a page sentinel only when nothing else
resolves it first: not the registry, not an element identifier
(`data-testid`, an HTML `id`, the id read as a CSS selector, …), not the
Central Target Registry and not the discovery cache. The relay checks only
the element registry. So the arms differ for an id that is not registered
but does identify an element. `body` is the everyday case: read as a CSS
selector it names the `<body>` element, so over HTTP a `scroll` on `body`
acts on that element and is gated like any other, while the relay scrolls the
page ungated. `document` and `window` name no element and reach the sentinel
on both arms unless something else claims them. An element registered under
such an id is gated on both arms. So a `type`,
`focus` or `setValue` on a node
inside a `display: none` subtree, or one whose computed visibility is
`hidden` or `collapse` (including one inside a collapsed table row), is
refused over HTTP and over the relay alike. Both arms also refuse a mutating
non-click action on a natively `disabled` control (`UB-ELEM-DISABLED` with
`disabledReason: native` over HTTP, `ELEMENT_NOT_ENABLED` over the relay):
`type`, `sendKeys`, `clear`, `select`, `setValue`, `autocomplete`, `submit`,
`reset`, `drag`, `focus` and every custom action, whatever its name.
Native disabled includes `:disabled` inherited from a `<fieldset disabled>`
(but not for a control in its first `<legend>`) or from an
`<optgroup disabled>`. The non-mutating verbs pass on both arms: a `hover`,
`unhover`, `scroll`, `scrollIntoView` or `blur` on a natively `disabled`
control is dispatched, since browsers apply `:hover` and deliver `mouseover`
to a disabled control (hovering one to read its "why disabled" tooltip is the
everyday case). Click-like actions keep the fuller click refusal (`disabled`,
`aria-disabled`, `pointer-events: none`). The HTTP executor adds
its click-only reads on top: an explicit zero inline size (`no-layout`) and an
inline `-9999px` offset (`off-screen`).

`focus` is refused before `element.focus()` is called on a node that cannot
take focus (no `tabindex`, not natively focusable, not an editing host, not a
shadow host that delegates focus), on both arms, with `UB-ACTION-FAILED` and
the element-kind refusal (`failureDetails.context.refusal: "element-kind"`);
such a node does not advertise `focus`. Two shapes are judged by tag rather
than by what the page does: a custom element (any hyphenated tag) whose shadow
root cannot be read is advertised `focus`, since it may carry a closed root
that delegates focus, and a light-DOM one then fails after dispatch with
`focus_not_taken`; a built-in host such as a `div` whose CLOSED root delegates
focus is refused, since it cannot be told apart from a plain `div` (give it a
`tabindex` to make `focus` advertised). On a focusable node, `focus` reports
whether focus landed. After `element.focus()`,
focus counts as taken when the focused element (descending into open shadow
roots) is the target or inside it in the flat tree, so a focusable wrapper that
forwards focus to an inner input succeeds, as does one whose `<slot>` takes the
light-DOM input that received focus. Focus also counts as taken when a
`focusin` reached the target during the call and focus is still at the target
or inside it afterwards: a focus trap or roving container that hands focus
straight back to the descendant that already held it succeeds, while a focus
that a document-level modal trap pulls back OUT of the target does not. When it
did not land, the action fails with `UB-ACTION-FAILED` and
`failureDetails.context.reason: "focus_not_taken"`. Neither arm dispatches a
synthetic `focus` or `blur` event for these two verbs: the real `focus()` /
`blur()` call fires the page's handlers at most once (`blur` on an element that
does not hold focus fires none, and still reports success).

The read-back judges where focus ended up, not whether the page meant to move
it. A page whose own focus handling forwards focus to a DESCENDANT of the
target (a wrapper focusing its inner input) reports success; one that forwards
it OUTSIDE the target's subtree (for example a combobox that moves focus into
an input rendered in a portal) reports `focus_not_taken`, because the target
and everything inside it are left unfocused. Target the element that ends up
holding focus, or treat that failure as expected for such a control.

## Diagnostics

Two page-level diagnostic routes share the `diagnostics` category in
`GET /capabilities`. [`POST /control/page-health`](runner-features.md#page-health-diagnostics)
is documented with the runner features, because the runner and the web SDK both
implement it. The occlusion sweep below is **web-SDK only** — see
[Availability](#availability).

### Occlusion Sweep

```http
POST /control/visibility
```

Reports **what is covering what**, page-wide.

`/control/page-health` and `/control/find` both report per-element visibility,
but neither answers the question asked after a layout regression: _is a floating
widget hiding something?_ That needs the **directed** relation — occluder over
occluded — rather than a per-element boolean. "These two boxes intersect" does
not tell you which one the user can actually read.

**Request body** (all fields optional; send `{}` for defaults):

| Field             | Type    | Default               | Meaning                                                                                                                                                                                                                                                                                        |
| ----------------- | ------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `minRatio`        | number  | `0.02`                | Drop occlusions covering less than this fraction of the covered element, and clipped entries clipped less than it. Filters hairline overlaps.                                                                                                                                                  |
| `includeExpected` | boolean | `false`               | Keep occlusions caused by a tracked modal. See [Expected overlays](#expected-overlays).                                                                                                                                                                                                        |
| `recency`         | string  | relay cache TTL (5 s) | **Relay transport only.** How fresh the backing snapshot must be: `"any"` (accept any non-empty cache), `"current"` (always refetch), or a max age in ms. Omitted, it falls back to the relay's configured `cacheTtlMs`. Ignored by the in-page handler, which always reads the live registry. |

**Response:**

```json
{
  "success": true,
  "data": {
    "occlusions": [
      {
        "element": "checkout-submit",
        "label": "Place order",
        "text": "Place order",
        "occludedBy": "cookie-banner",
        "ratio": 0.72,
        "isExpectedOverlay": false,
        "hidesText": true,
        "source": "hit-test"
      }
    ],
    "clipped": [
      {
        "element": "button-gates-12",
        "label": "Gates",
        "text": "Gates",
        "ratio": 1,
        "scrollReachable": true
      }
    ],
    "unmeasured": [],
    "elementCount": 184,
    "minRatio": 0.02,
    "includeExpected": false,
    "expectedOverlayDetection": "modal-stack",
    "expectedOverlaysFiltered": 0,
    "verdict": "occlusions_found"
  }
}
```

Occlusions are sorted worst-first, with text-hiding entries ranked above blank
ones: a covered label destroys information the reader cannot recover.

`source` is always `hit-test` from this package — the sweep reads the registry's
`elementFromPoint` result, which observes what the compositor actually painted
and so catches `clip-path`, transformed ancestors and scroll clipping that a
bounding-box model cannot derive. The field is a union (`"geometry" | "hit-test"`)
because a consumer merging these findings with `@qontinui/ui-bridge-auto`'s
geometric z-order model needs to say which probe produced which entry.

#### Clipped is not covered

An element whose own paint is cut off by an ancestor's `overflow` — a nav item
scrolled out of its sidebar, the tail of a `truncate`d label — is **not
occluded**: nothing paints over it. The sample pass tells the two apart. A
sample point outside the element's **clip box** (the padding box of every
ancestor whose overflow applies to it, following the containing-block chain, so
a `position: fixed` or escaping `absolute` element is not clipped by a scroller
it does not belong to) counts as clipped and is never hit-tested or blamed.

Clipped elements are listed in `clipped`, never in `occlusions`:

| Field             | Meaning                                                                                                                              |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `element`         | Registry id of the clipped element.                                                                                                  |
| `label`, `text`   | As for an occlusion entry.                                                                                                           |
| `ratio`           | Fraction of the element's sample points clipped away, 0..1. Filtered by `minRatio`; worst first.                                     |
| `scrollReachable` | `true` when every clipping ancestor is `auto`/`scroll` on the clipped axis (scroll to reveal it); `false` for a `hidden`/`clip` cut. |

`scrollReachable` speaks for a user's scroll, and it is a bound rather than a
proof in both directions. `false` is not "unreachable by an agent": script or a
`scrollIntoView` action can still reveal a `hidden` cut (a carousel item). `true`
can over-report: content cut on the side before a scroller's scroll origin (above
or left of it, or right of / below it on a reversed axis) reads `true` although
no scroll reveals it.

`clipped` never affects `verdict` or `hidesText`: a page whose only findings are
clipped entries reads `clear`, with the list beside it. An element both partly
clipped and partly covered appears in both lists; its `occlusions` ratio is
measured over the in-clip sample points only.

The same measurement is on each element's state: `visibilityReason: "clipped"`
(with `visible: false`) when every sample is clipped, otherwise
`clippedPct` (0-100) and `clipScrollable`, with `visible` following the
occlusion verdict over the in-clip sample points.

#### Unmeasured is not clear

An element whose visibility was not measured (`visibilityReason: "unmeasured"`)
names no occluder, but nothing shows that it is uncovered. It is listed in
`unmeasured` as `{ element, label? }`, always present. When no occlusion was
found and `unmeasured` is not empty, `verdict` is `unknown_unmeasured`.

#### Verdicts

| `verdict`                | Meaning                                                   |
| ------------------------ | --------------------------------------------------------- |
| `clear`                  | Elements were swept and nothing (unexpected) is covered.  |
| `occlusions_found`       | At least one entry in `occlusions`.                       |
| `unknown_unmeasured`     | No occlusion was found, but some elements were not measured. UNKNOWN. |
| `unknown_empty_registry` | The registry held no elements, so nothing could be swept. |

`unknown_empty_registry` exists so an empty `occlusions` list is never mistaken
for a pass. **It means UNKNOWN, not "nothing is covered."**

#### Expected overlays

An open dialog covering the page it opened over is the UI working, not a layout
regression. Occluders that are **tracked modals** are therefore classified as
expected and, by default, dropped from the response.

Classification runs against the snapshot's `modalStack`, populated by the
`modalDetector` enricher (registered automatically by `UIBridgeProvider`).
Matching is deliberately narrow: only identity-bearing forms count — the
occluder registered under the modal's own id, or an unregistered occluder whose
DOM id is the modal's. Class and bare-tag descriptors are not identities and
never match, because an entry marked expected is _removed_ from the default
response, and a loose rule would hide the very regressions this endpoint exists
to surface.

| `expectedOverlayDetection` | Meaning                                                                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `modal-stack`              | A modal stack was available and used to classify every occluder. An empty stack is still `modal-stack` — that genuinely means no modals are open. |
| `unavailable`              | No `modalDetector` enricher, so nothing could be classified: every `isExpectedOverlay` is `false` and nothing was filtered.                       |

`unavailable` is **UNKNOWN, not "no expected overlays"** — the same
absence-is-not-zero distinction `unknown_empty_registry` draws. `includeExpected`
has no effect in this state.

`expectedOverlaysFiltered` counts what was dropped, so a filtered list stays
distinguishable from a genuinely clean one. It is always `0` when
`includeExpected` is `true` or detection is `unavailable`. Pass
`includeExpected: true` to see expected overlays in place, each flagged with
`isExpectedOverlay: true`.

#### Snapshot freshness (relay transport)

Over the relay, the sweep reads a cached snapshot and refreshes it first
according to `recency`. The response carries a `_meta` block reporting which
snapshot the finding came from:

```json
{
  "success": true,
  "data": { "verdict": "clear", "...": "..." },
  "_meta": { "stale": true, "staleSinceMs": 12000, "cacheAgeMs": 31000 }
}
```

Check it. A `clear` derived from a snapshot the relay could not refresh is
exactly the UNKNOWN-reading-as-a-PASS trap the `verdict` field exists to
prevent, and `stale` is the only thing that distinguishes the two.

#### Availability

This route is implemented by the **web SDK only** (`@qontinui/ui-bridge`), on
both the in-page and relay transports. qontinui-runner does not expose it, and
`@qontinui/ui-bridge-native` returns a route miss for it. Discover it at runtime
under the `diagnostics` category of `GET /capabilities` rather than assuming it
is present.

```bash
curl -sX POST http://localhost:3001/api/ui-bridge/control/visibility \
  -H 'Content-Type: application/json' -d '{"minRatio":0.1}' \
  | jq '.data.verdict, .data.expectedOverlayDetection, (.data.occlusions | length)'
# "occlusions_found"
# "modal-stack"
# 3
```

Every field is optional: a request with an empty body, `{}`, or no body at all
returns the defaults.
