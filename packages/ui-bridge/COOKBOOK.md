# UI Bridge SDK Cookbook

Fast-path recipes for the endpoints added in the recent plan, plus the
pre-existing natural-language finder (`ai/find`). This is not a full API
reference — it's a set of copy-pasteable curl calls with enough "why/when"
context to pick the right tool.

All examples assume:

```bash
BASE=http://localhost:9877/ui-bridge
```

`BASE` is the UI Bridge HTTP root. In the runner this is mounted under
`/ui-bridge/` on the runner's MCP port; in the standalone SDK, it defaults to
`/ui-bridge` on whatever port you configured.

---

## Sensitive data — `data-bridge-redact` (§4.6)

Wrap a subtree in `data-bridge-redact="true"` to keep its human-readable
content out of every AI-client projection. Every `<input type="password">` is
redacted unconditionally (no attribute needed) — its **value** never ships.

**What is kept from clients.** For a redacted element, the SDK scrubs its
value, visible text, `aria-label`, accessible name, `title`, `placeholder`,
search aliases, the label-derived id slug, and media `alt`/`src`/`srcset`/
`poster` — across **all** element projections: snapshots (`/control/snapshot`,
`/control/elements`), search (`/ai/search`, the internal registry search),
discovery (`/control/find`, `/control/discover`) and its request-scoped
`properties` / `attributes` projection (free-text and URL attributes, custom
properties, `url()`/`paint()`/string values, `content`, and the properties that
name author data such as `font-family`, `list-style-type`, `grid-area` or
`view-transition-name`; colours and lengths pass), forms (`/control/forms`,
`getForms`), the page-analysis family (`/ai/analyze/*`, `/ai/summary`),
render-log capture, session recording, and the framework-store adapters
(Formik / React Hook Form) — **and** the arbitrary-selector reads
(`/control/page/read-value`, `/control/page/find-by-text`). Search/find paths
also cannot be used as a _confirmation oracle_ — a redacted element's secret
can't be confirmed by matching against it.

**How it's enforced (not best-effort).** Two mechanisms make omission a build
failure, not a silent leak:

- **Typed projections** carry the content on a branded `Scrubbed<T>` wire
  type; a raw DOM string cannot be assigned into a client-facing field without
  a compile error.
- **Inline/untyped projections** are covered by a CI lint guard that bans raw
  `.value` / `.textContent` / `getAttribute('aria-label'|…)` reads in every
  projection module — a new ungated read fails `npm run lint`.

**Addressability is preserved.** Redaction hides _content_, not _presence_: a
redacted element still ships its `id`, `role`, geometry, and `data-testid`, so
it stays findable and clickable by structural means. A bare password field
keeps its "Password" label and stays addressable — only its value hides. Match
redacted elements by `role` / `data-testid` / structural id, not by their
(now-scrubbed) text.

**Hosts that read the DOM over their own transport.** A host app that serves
its own element or DOM reads (outside the SDK's `/control/*` handlers) must
apply the same verdict rather than re-derive the boundary walk:

```ts
import { verdictOf, REDACTED_VALUE } from '@qontinui/ui-bridge/core';
import { readValuePrimitive } from '@qontinui/ui-bridge/control';

const v = verdictOf(el); // { content, value }
// CONTENT (boundary only): title, aria-label, text, accessible name.
// VALUE (boundary OR password input): the value, and the data-* values the
// SDK's `state.dataset` omits. Identifier attributes (`data-testid`,
// `data-ui-bridge-test-id`, `data-awas-element`) stay raw so the element stays
// addressable.
const title = v.content ? REDACTED_VALUE : el.getAttribute('title');

// read-value with the SDK's gate on every matched element
// (selector, index?, { all? }); returns { ok, data } or { ok: false, error, code }:
const result = readValuePrimitive('#password');
```

`isValueRedacted(el)` and `isContentRedacted(el)` are the single-axis forms,
and the package root re-exports all of these. `REDACTED_VALUE` is only for
producing the sentinel. Do not use it to detect redaction (see below).

**What §4.6 does NOT cover** (state these to anyone relying on it):

- **Shadow DOM / React portals.** The boundary walk follows `parentElement`
  only; content portalled to `document.body` from inside a boundary has no
  `data-bridge-redact` ancestor. **Re-declare the attribute on the portal
  root.**
- **Screenshots / pixels, network capture, console & application logging** —
  out of scope; a rendered secret or a logged one is not an element projection.
- **Existence & geometry** — a redacted element's id/role/bbox/visibility still
  ship. Content is hidden; presence is not (by design — removing it would break
  addressability).
- **Developer-set metadata _outside_ a boundary survives** — a `label` /
  `description` / `aliases` you set explicitly on a non-redacted element is kept
  (it isn't scraped DOM). _Inside_ a boundary, everything content-derived is
  scrubbed regardless of origin.
- **`[REDACTED]` is a display convention, not a security oracle** — don't branch
  on the string; it's page-forgeable. Redaction state travels as structured
  data on the element, not as this sentinel.
- **Not an adversarial control.** §4.6 is a developer-declared boundary against
  _incidental_ exposure of sensitive content to an AI client. A hostile page can
  always read its own DOM; this is not a defense against a malicious page.
- Media metadata and the `ControlSnapshot` a11y fields are currently scrubbed at
  runtime (correct today) rather than brand-enforced; a follow-up brings them
  under the same compile-time guarantee.

---

## 1. Discover what's on a page

Start here. Before you click anything you need to know what the registry
currently sees. `GET /control/elements` returns every registered element;
the query-string filters narrow it down to what you care about.

```bash
# Everything
curl -s "$BASE/control/elements"

# Narrow by visible title / button text
curl -s "$BASE/control/elements?title=Save"

# Narrow by aria-label specifically
curl -s "$BASE/control/elements?aria_label=Close%20dialog"

# Narrow by label/id substring
curl -s "$BASE/control/elements?text=zone-profile"
```

**Why:** These filters run through `matchesElementSelector` in
`src/server/selector-match.ts`, which uses case-insensitive substring matching.
`title` has an accessible-name fallback chain: it tries `title` → `ariaLabel`
→ `label`, so you don't need to know which attribute the developer used.
`aria_label` falls back `ariaLabel` → `label`. `text` matches against `label`
or `id`.

**When to use what:** If you know roughly what word appears on the thing,
`title=` is the most forgiving. If you have a stable `aria-label`, prefer
`aria_label=`. Everything is an AND across filters.

---

## 2. Find an element by natural language

When substring filters aren't enough — fuzzy phrasing, spatial descriptions
("the save button near the header"), or you just want the SDK to pick the
best candidate — use `POST /ai/find`. This endpoint has been around for a
while and is underused.

```bash
curl -s -X POST "$BASE/ai/find" \
  -H 'Content-Type: application/json' \
  -d '{"query": "save button", "confidenceThreshold": 0.6}'
```

Response (happy path):

```json
{
  "success": true,
  "data": {
    "found": true,
    "ambiguous": false,
    "element": { "id": "save-btn", "label": "Save", "type": "button" },
    "elementId": "save-btn",
    "confidence": 0.92,
    "matchReasons": ["label matches 'save'", "type=button"],
    "alternatives": [],
    "decomposed": { "target": "save button" },
    "durationMs": 7
  }
}
```

The response is a discriminated union — the three shapes are `{found:true,
ambiguous:false, ...}`, `{found:true, ambiguous:true, candidates:[...]}`,
and `{found:false, reason, partialMatches, consideredCount}`. Always branch
on `found` and `ambiguous` before using `elementId`.

**When to use `/ai/find` vs attribute filters:**

- `/control/elements?title=...` — you know the literal text. Fast, exact.
- `/ai/find` — the query is fuzzy, descriptive, or phrased like a human
  ("the red X at the top right", "confirm button in the modal"). It also
  auto-scopes to the active modal if one is detected.

---

## 3. Wait for an element to appear

After triggering navigation or opening a modal, poll for the element to
exist / become visible / become clickable before acting on it. Beats
sprinkling `sleep`s.

```bash
curl -s -X POST "$BASE/ai/wait-for-element-condition" \
  -H 'Content-Type: application/json' \
  -d '{
    "selector": { "aria_label": "Confirm deletion" },
    "condition": "visible",
    "timeout_ms": 3000
  }'
```

Conditions:

- `present` — element is registered (exists in the registry).
- `visible` — the canonical visibility verdict every element row reports as
  `state.visible` (`readElementVisibility`, `core/element-state`): laid out
  (non-zero size), not `display: none` / `visibility: hidden` / `opacity: 0`,
  inside the viewport, and not fully covered by another element or clipped
  away by an ancestor. A partially covered element is visible; one scrolled
  below the fold is not.
- `clickable` — the next click on THIS arm would not be refused, so it
  mirrors that arm's own click path rather than `visible`. Both arms share
  one render check (`isRenderedForAction`, `core/element-state`): the node is
  connected, has no `display: none` on itself or any flat-tree ancestor
  (shadow hosts and slots included), is taken by a slot when its parent hosts
  an open shadow root, and is not `visibility: hidden` or `collapse`; an
  `<option>` is refused when it is itself hidden or sits in a `display: none`
  `<optgroup>`, and is otherwise judged by its `<select>`. So a control inside
  a `display: none` subtree is `clickable` on neither arm, and an option in a
  closed dropdown is.
  - the standalone server (HTTP executor) arm: the node is the one the
    executor's click would act on, resolved by the executor's own chain (a
    connected registry node, else by identifier, the target registry or its
    discovery cache), so a detached registered node whose id now resolves to
    a re-rendered replacement is judged on the replacement, and one that
    resolves to nothing is not `clickable`. That node must pass the
    executor's click pre-check (`getClickVisibilityReason`): the render check,
    then no explicit zero inline size and no inline `-9999px` "visually
    hidden" offset;
  - the React relay arm: the relay dispatch gate's render check passes.
  Either way a control scrolled below the fold, one at `opacity: 0`, one that
  is `position: fixed` or one partly or fully covered is `clickable`. On top
  of that, on both arms, the interaction blockers: not `disabled`, not
  `aria-disabled="true"`, AND computed `pointer-events` is not `none`
  (including `none` inherited from an ancestor). This is the same
  predicate as `ElementState.enabled` and `UIQuery.enabled()`, and the one a
  click-like action (`click`, `doubleClick`, `toggle`, …) is refused on, over
  both the HTTP executor and the React IPC relay. A hover-revealed
  control (e.g. a `group-hover:pointer-events-auto` close button) is therefore
  NOT `clickable` until it is hovered — use a `hoverClick` action for it
  rather than waiting on `clickable`, or `hover` its container first: `hover`
  forces the real CSS `:hover` state (the target and its ancestors), reports
  what it revealed under `forcedHover`, and holds it until `unhover`, the next
  `hover`, a completed write-class action such as the `click`, or `holdMs`.
  A control hidden by its OWN style at rest (`opacity-0 group-hover:opacity-100`,
  `hidden group-hover:block`), or inside a container an `opacity-0` paints away
  (a `group-hover:opacity-100` toolbar wrapper), is not registered until then:
  the hover registers it and lists it in `revealed` with `appeared: true` and
  the id to click.
- `text-matches` — element exists AND its label/aria-label/title/textContent
  contains `text_match` (pass as a sibling field).

Success (HTTP 200):

```json
{
  "success": true,
  "data": {
    "matched": true,
    "element": { "id": "confirm-btn", "label": "Confirm" },
    "waited_ms": 240
  }
}
```

**Timeout:** when polling exhausts `timeout_ms` the **Rust proxy returns HTTP
408** (Request Timeout) with the `waited_ms` in the body. In pure-JS SDK
mode the handler returns 200 with `matched:false`, but agents talking to
the runner should branch on status code.

**Example — wait for a modal after a click:**

```bash
curl -s -X POST "$BASE/control/element/delete-btn/action" \
  -H 'Content-Type: application/json' -d '{"action":"click"}'

curl -s -X POST "$BASE/ai/wait-for-element-condition" \
  -H 'Content-Type: application/json' \
  -d '{"selector":{"title":"Confirm"},"condition":"clickable","timeout_ms":2000}'
```

**Element actions are refused before dispatch, not only clicks.** The gate
that `clickable` mirrors runs before every element action
(`POST /control/element/{id}/action` and the React relay alike). A non-click
action (`type`, `focus`, `setValue`, a custom action, …) on a node that fails
the render check is refused as `UB-ELEM-NOT-VISIBLE` over HTTP and
`ELEMENT_NOT_VISIBLE` over the relay. Only `unhover` and a page-level
`scroll` are exempt from that render check. A natively disabled control
refuses the verbs that would change or activate it — `type`, `sendKeys`,
`clear`, `select`, `setValue`, `autocomplete`, `submit`, `reset`, `drag`,
`focus`, the click-like actions and every custom action — as
`UB-ELEM-DISABLED` over HTTP and `ELEMENT_NOT_ENABLED` over the relay. It
still takes `hover`, `unhover`, `scroll`, `scrollIntoView` and `blur`, on both
arms, so hovering a disabled button to read its "why disabled" tooltip works.
Native disabled includes `disabled` inherited from a `<fieldset disabled>`
(except for a control in that fieldset's first `<legend>`) and from an
`<optgroup disabled>`.
In-process callers of the SDK's action executor get both refusals too:
`useUIElement().trigger`, workflow element-action steps and the
natural-language executor all go through it, so none of them acts on such a
node. `trigger` and the natural-language executor throw. A workflow
element-action or component-action step whose action resolves
`success: false` (a refusal, `focus_not_taken`, an element or component not
found) is a FAILED step: it reports `success: false` with the action's
`error` and `failureDetails` (the full response stays in `result`), the run's
`error` is that step's, and the run stops there instead of continuing to the
next step. An `<input type="hidden">` advertises no verb, since every verb is
refused on it as not rendered, and `focus` is advertised only on a node that
can take focus (refused with the element-kind refusal elsewhere).

### Wait until the page is done: `waitForIdle`

`waitForIdle` answers once nothing is pending, the DOM is quiet and the page does
not say it is busy. A request is pending until the **end** of its answer, not its
headers, so a page that writes a streamed answer word by word is not idle before
the last word.

```bash
ui-bridge-inject --url http://127.0.0.1:3000/ \
  --exec 'executeElementAction {"id":"ask","request":{"action":"click"}}' \
  --exec 'waitForIdle {"timeout":60000}' \
  --exec 'getElementState {"id":"answer"}'
```

What counts, and what does not:

- **A visible `aria-busy="true"`** alone keeps the page from being idle, and so
  does one on a rendered element with nothing in it yet. The other loading
  indicators (spinners, skeletons, a `loading` class) are guesses and only lower
  the score.
- **A GET event stream (`EventSource`, or `fetch` with `text/event-stream`) and a
  WebSocket are not waited for**: they are usually feeds that never end. If your
  page's answer comes over one, set `aria-busy="true"` on the answer's element
  while it is being written.
- A response the page never reads, one of which it reads only a `clone()`, and one it
  made itself (`new Response(…)` without an address, a mock), are not waited for.
- The end of a body is what the browser reports, measured in Chromium. A fetch
  wrapper of the page **below** the SDK's own can hide it. An answer is then not
  waited for where the wrapper wraps the body again or repeats the request inside one
  call, and the page stays busy until the body is given up where it holds the call
  back for over 2 s or gives one answer to two calls.
- A body is given up 25 s after the page's text last changed, and after 120 s in
  any case. Text written into a shadow root or a form field is not seen as a change;
  mark such an answer with `aria-busy` while it is being written.
- Ways out of a page that never gets idle: `waitForIdle {"exclude":["loading-indicators"]}`
  for a busy mark that stays and `{"exclude":["network"]}` for a request that stays
  open. `waitAfter` takes the signals to wait for instead, such as
  `["dom","loading-indicators"]`. `executeWithDiff` has no way out: it goes on when
  its own settle time is over. An app that builds its own detector can name the
  address, in the network signal's `ignorePatterns`.

A wait that ends unmet names what it waited for, addresses without their query:
`network: POST http://127.0.0.1:3000/api/ask, body still arriving for 4.2 s`. Over
the relay a wait's `timeout` is lowered to 1 s less than the relay's own command
timeout (the shorter of its two, so 7 s by default), so for a longer answer, wait
again or raise the relay's. The network signal's `pendingRequests` in
`getIdleStatus` tells the same: `phase` is `headers` or `body`.

---

## 4. Invoke a component action

Components are higher-level than elements — they expose named actions with
typed parameters (e.g. `load-profile`, `save-as`). `GET /control/components`
now returns, for each component, an `actionInvocationPath` like
`/control/component/<id>/action/{actionId}` and a `path` on each action.
Agents can discover the URL directly rather than hard-coding it.

```bash
# Discover
curl -s "$BASE/control/components" | jq '.data.components[] |
  {id, actions: [.actions[] | {id, path}], actionInvocationPath}'
```

Example fragment:

```json
{
  "id": "zone-profile-picker",
  "actionInvocationPath": "/control/component/zone-profile-picker/action/{actionId}",
  "actions": [
    { "id": "load-profile", "path": "/control/component/zone-profile-picker/action/load-profile" },
    { "id": "save-as", "path": "/control/component/zone-profile-picker/action/save-as" }
  ]
}
```

Invoke:

```bash
curl -s -X POST "$BASE/control/component/zone-profile-picker/action/load-profile" \
  -H 'Content-Type: application/json' \
  -d '{"params": {"name": "mobile"}}'
```

**Gotcha:** Components are registered by the React tree, so they only exist
while their page is mounted. If `load-profile` returns a "component not
found" error, navigate to the page that owns it first (e.g. the Terminal
page for terminal-related components).

---

## 5. Run a Tauri command over HTTP (runner only)

This endpoint exists only when UI Bridge is hosted inside the qontinui
runner (Tauri). It lets an external agent call a curated subset of Tauri
commands directly over HTTP — no `page/evaluate` + `__TAURI_INTERNALS__`
trick needed.

```bash
# Read a setting
curl -s -X POST "$BASE/tauri/invoke" \
  -H 'Content-Type: application/json' \
  -d '{"command":"setting_get","args":{"key":"zone-profiles"}}'

# Create a terminal (no UI click needed)
curl -s -X POST "$BASE/tauri/invoke" \
  -H 'Content-Type: application/json' \
  -d '{"command":"terminal_create","args":{"title":"agent-shell","cols":120,"rows":40}}'
```

Response envelope:

```json
{
  "success": true,
  "data": {
    /* command-specific */
  }
}
```

**Safelist** (verbatim from `qontinui-runner/src-tauri/src/mcp/tauri_proxy.rs`):

- `setting_get`
- `setting_set`
- `terminal_create`
- `terminal_write`
- `terminal_close`
- `list_terminals`
- `get_claude_config_dirs`
- `check_accounts_usage`

Anything else returns **HTTP 403** with the full safelist in the body:

```json
{
  "error": "command not in safelist",
  "command": "evil_command",
  "allowed": ["setting_get", "setting_set", "terminal_create", "..."]
}
```

Use `list_terminals` to check what you've opened, and `terminal_write` with
base64-encoded `data` to send keystrokes.

---

## 6. Batch-execute actions

When you need to do several things in sequence — click, wait, click, capture
a snapshot — one request beats N round-trips and gives you a structured
per-step result.

```bash
curl -s -X POST "$BASE/control/batch-execute" \
  -H 'Content-Type: application/json' \
  -d '{
    "stop_on_error": true,
    "actions": [
      { "type": "action", "element_id": "login-username", "action": "type", "params": {"text": "alice"} },
      { "type": "action", "element_id": "login-password", "action": "type", "params": {"text": "hunter2"} },
      { "type": "action", "element_id": "login-submit",   "action": "click" },
      { "type": "wait",   "ms": 500 },
      { "type": "snapshot" }
    ]
  }'
```

The step array is `actions` (alias `steps`); the stop flag is
`stop_on_error` (also `stopOnError` / `stopOnFailure`), default `true`. The
same body is served by the page (relay, `ui-bridge-inject --exec`) and
in-process, through one implementation (`src/control/control-batch.ts`). The
runner's own `/ui-bridge/control/batch-execute` is a separate implementation of
the same grammar. qontinui-runner 1.0.13 and older do not serve the
`componentAction` step there, and fail it with `Unknown step type:
componentAction`.

Supported step types, each with an optional string `label` echoed on its
result:

- `action` — an element-action payload: `{ type:"action", id, request:{action, …} }`,
  or `elementId` / the historical `element_id` in place of `id`, or a flat
  `{ type:"action", element_id, action, params? }`. Dispatched through the same
  path as `POST /control/element/:id/action`.
- `componentAction` — `{ type:"componentAction", componentId, actionId, params? }`.
  The body of `POST /control/component/:id/action/:actionId`, with the two ids
  beside it instead of in the URL: `params`, or the flat keys the action's
  `paramSchema` advertises (an explicit `params` wins), and the request fields
  `requestId`, `timeoutMs`, `verifyEffect`, `waitAfter`, `waitAfterTimeout` and
  `waitAfterMinStable`, which reach the executor as they do over the route. A
  step's `waitAfterTimeout` (10 s when its `waitAfter` sends none) counts toward
  the batch's planned wait, as an `action` step's waits do. `__callerUserId` never becomes a param, and neither do
  `tabId` or `targetTabId` inside `params`. A batch runs in one tab (on the
  relay, the one its request names with a top-level `tabId` or `targetTabId`, or
  `?tabId=` / `X-UI-Bridge-Tab-Id`; in-process and in `--exec` there is no tab
  to pick), so a `componentAction` step that carries `tabId` or `targetTabId`
  itself, with any value, fails as that step and runs nothing. Put the tab on
  the batch request. The other step kinds take no tab either, and treat the key
  differently: a `wait` or `snapshot` step refuses it as a key it does not read,
  and an `action` step's tab key is read by nothing (a canonical `targetTabId`
  is dropped, a flat one lands inside the request the executor receives, and a
  canonical `tabId` is refused by the element reader), so an `action` step
  always runs in the tab its batch was sent to. A param named `type`, `label`,
  `componentId` or `actionId` goes under `params`, since the step reads those
  keys itself. A refused action fails the step with its own answer in `data`
  and its own code, so a scene's `time.step` before `time.freeze` stops the
  batch with `time_not_frozen`. An action id the component does not have fails
  its step too, but its code differs by transport today: the page answers
  `UB-ELEM-NOT-FOUND` (the message lists the component's actions) and the
  in-process handlers `UB-UNSUPPORTED-ACTION`, so match `success: false` there,
  not the code. A component that is not registered reads `UB-ELEM-NOT-FOUND` on
  both. For either failure the message text and the step's `data` differ by
  transport as well: the page answers a bare `{ success, error, timestamp }`,
  and the in-process handlers also carry `failureDetails` with
  `suggestedActions`.
- `wait` — `{ type:"wait", ms }`. Plain `setTimeout`.
- `snapshot` — `{ type:"snapshot" }`. Captures the current registry snapshot
  and returns it as that step's `data`.

A malformed step fails as that step (`INVALID_REQUEST` in its `data`, code
`UB-VALIDATION-ERROR`) — for a `componentAction` step, one with no
`componentId` or `actionId`, a `params` that is not an object, or a `tabId` or
`targetTabId` of its own; it never fails the request. A body with neither
`actions` nor `steps` is refused.

Response to the request above when `login-submit` is disabled — a batch with a
failed or skipped step is a FAILURE envelope, the full batch kept under `data`:

```json
{
  "success": false,
  "error": "controlBatch: 1 of 5 steps failed (first: step 2 (action): Element login-submit is disabled); 2 skipped after it (stop_on_error)",
  "code": "UB-ELEM-NOT-ENABLED",
  "data": {
    "success": false,
    "results": [
      { "index": 0, "type": "action", "success": true, "durationMs": 12, "data": { "...": "..." } },
      { "index": 1, "type": "action", "success": true, "durationMs": 9, "data": { "...": "..." } },
      { "index": 2, "type": "action", "success": false, "durationMs": 3,
        "error": "Element login-submit is disabled", "code": "UB-ELEM-NOT-ENABLED",
        "data": { "success": false, "failureDetails": { "...": "..." } } }
    ],
    "completed": 3,
    "total": 5,
    "succeededCount": 2,
    "failedCount": 1,
    "skippedCount": 2,
    "durationMs": 24
  }
}
```

A failed step's `data` is its full answer. With `stop_on_error: true` (the
default) the loop halts on the first failure and the rest count in
`skippedCount` (`completed + skippedCount === total`). Set it to `false` to
power through and get a full per-step report; the batch is still a failure
if any step failed.

Component actions batch with the reads around them. This freezes a scene,
moves its camera, advances it three frames and reads it back, in one request.
On the runner's own route it needs a runner that serves the `componentAction`
step, which qontinui-runner 1.0.13 and older do not: they fail the first step
with `Unknown step type: componentAction`, and by default the batch stops there.

```bash
curl -s -X POST "$BASE/control/batch-execute" \
  -H 'Content-Type: application/json' \
  -d '{
    "actions": [
      { "type": "componentAction", "componentId": "scene:city", "actionId": "time.freeze" },
      { "type": "componentAction", "componentId": "scene:city", "actionId": "camera.set",
        "params": {"position": [14, 3, 8], "target": [14, 0.5, 0], "fov": 50} },
      { "type": "componentAction", "componentId": "scene:city", "actionId": "time.step",
        "params": {"n": 3} },
      { "type": "snapshot" }
    ]
  }'
```

Its response, copied from a run against the in-process handlers (the durations
and timestamps are that run's, and the snapshot step's `data` is cut down to the
scene's frame). A batch whose steps all succeed is a SUCCESS envelope with the
batch under `data`:

```json
{
  "success": true,
  "data": {
    "success": true,
    "results": [
      { "index": 0, "type": "componentAction", "success": true, "durationMs": 1.6154000000005908,
        "data": { "success": true, "result": { "frozen": true, "frame": 0, "worldTick": 0, "sunPosition": [0, 50, 0] },
                  "durationMs": 0.7101999999995314, "timestamp": 1796600807988 } },
      { "index": 1, "type": "componentAction", "success": true, "durationMs": 1.060099999999693,
        "data": { "success": true,
                  "result": { "camera": { "type": "PerspectiveCamera", "position": [14, 3, 8], "quaternion": [-0.150864, 0, 0, 0.988554],
                                          "near": 0.1, "far": 100, "zoom": 1, "fov": 50 } },
                  "durationMs": 1.042699999999968, "timestamp": 1796600807990 } },
      { "index": 2, "type": "componentAction", "success": true, "durationMs": 10.52179999999953,
        "data": { "success": true, "result": { "frozen": true, "frame": 3, "worldTick": 3, "sunPosition": [3, 50, -3] },
                  "durationMs": 10.500999999999294, "timestamp": 1796600808000 } },
      { "index": 3, "type": "snapshot", "success": true, "durationMs": 12.54989999999998,
        "data": { "scenes": [ { "sceneId": "city", "provenance": { "frame": 3, "...": "..." }, "...": "..." } ], "...": "..." } }
    ],
    "completed": 4,
    "total": 4,
    "succeededCount": 4,
    "failedCount": 0,
    "skippedCount": 0,
    "durationMs": 25.793800000000374
  },
  "timestamp": 1796600808013
}
```

The snapshot step read the scene after the three steps before it: its `frame`
is the 3 that `time.step` reported.

---

## 7. Track what changed

Wrap a sequence of actions in a change-buffer session to get a structured
log of DOM mutations, console errors, and network requests that fired —
useful for post-hoc debugging and for detecting "did my click actually do
anything?".

```bash
# 1. Turn it on
curl -s -X POST "$BASE/ai/change-buffer/enable"

# 2. Do stuff
curl -s -X POST "$BASE/control/element/save-btn/action" \
  -H 'Content-Type: application/json' -d '{"action":"click"}'

# 3. Drain and inspect
curl -s -X POST "$BASE/ai/change-buffer/drain"
```

Drain response:

```json
{
  "success": true,
  "data": {
    "changes": [
      /* registry-level diffs + SPA route changes */
    ],
    "dom": [
      /* MutationObserver entries, cap 500 */
    ],
    "console_errors": [
      /* console.error/warn, cap 100 */
    ],
    "network_requests": [
      /* fetch/XHR started, cap 200 */
    ],
    "count": 12,
    "enabled_at": 1713000000000,
    "fromTimestamp": 1713000001000,
    "toTimestamp": 1713000002500
  }
}
```

Each array drains independently — so a quiet click that still fired a
network request shows up in `network_requests` even if `changes` is empty.
Caps are per-drain: once you hit them, older entries are dropped.

Use `GET /ai/change-buffer/size` to poll without draining, and
`POST /ai/change-buffer/disable` to turn tracking off.

**Example — verify a Save actually hit the backend:**

```bash
curl -s -X POST "$BASE/ai/change-buffer/enable"
curl -s -X POST "$BASE/control/element/save-btn/action" -d '{"action":"click"}' \
  -H 'Content-Type: application/json'
sleep 1
curl -s -X POST "$BASE/ai/change-buffer/drain" \
  | jq '.data.network_requests[] | select(.url | contains("/api/save"))'
```

If that filter is empty, the click was cosmetic — no request fired.

## 8. Force a hover, see what it reveals, release it

`hover` puts the target into its real CSS `:hover` appearance. Every
same-origin `:hover` selector is rewritten in place to
`:is(:hover,[data-ui-bridge-pseudo-hover])` and the target plus all its
ancestors are marked, so `hover:` and `group-hover:` rules apply. The hover is
held until `unhover`, the next `hover`, a completed write-class action (`click`,
`type`, …) or `holdMs` (default 30 000, ceiling 300 000).

```bash
curl -s -X POST "$BASE/control/element/zone-header/action" \
  -H 'Content-Type: application/json' -d '{"action":"hover","params":{"holdMs":5000}}' \
  | jq '.data.forcedHover.applied | {rulesRewritten, unreadableSheets, complete, settled,
        rescanners, rescanMs, revealedComplete, revealedIncompleteReason, revealed}'
curl -s -X POST "$BASE/control/element/zone-header/action" \
  -H 'Content-Type: application/json' -d '{"action":"unhover"}' \
  | jq '.data.forcedHover.released | {released, restore, drift, selectorDrift, checked}'
```

`complete: false` means a sheet was unreadable (cross-origin) or a rewrite was
refused: what the hover reveals is then UNKNOWN-complete.

**Controls the hover reveals are registered by it.** Discovery admits only an
element that draws, so a control hidden by its own `opacity-0` / `hidden` /
`invisible`, or by an `opacity-0` ancestor on its paint-parent chain, has no id
at rest, and a pure-CSS reveal changes nothing discovery watches. So the hover asks the registry for a discovery rescan twice: before it
reads the `before` values (everything admissible at rest joins the baseline and
is never reported as revealed) and after the settle (what the hover made
admissible is registered now). Such a control is in `revealed` with
`appeared: true`, `changes` carrying `before: null`, and its new id, which a
following `click` accepts. It stays registered after the release, reporting
`visible: false`, so a later hover reports it with real `before` values and
`appeared: false`. Media elements keep their own debounce and never appear here.

- `rescanners`: how many discovery rescanners the registry ran (one per
  `AutoRegisterProvider` / `useAutoRegister` root).
- `rescanMs`: the time both rescans took, their synchronous scan included.
- `revealedComplete`: `true` only when both rescans returned without throwing,
  each within 250 ms, and each ran at least one rescanner. The 250 ms is
  counted from before the call, so a slow synchronous scan counts too; a call
  that overruns it is reported late even though its registrations landed, and
  a promise still pending at 250 ms is abandoned. Otherwise
  `revealedIncompleteReason` says why `revealed` may be wrong: `rescan-threw`,
  `rescan-timeout`, `no-rescanner` (no discovery ran after the settle: the page
  has no auto-registration, so `revealed` covers only what was registered
  before; read `rescanners: 0` as "no discovery ran", never as "nothing was
  revealed"), or `no-baseline-rescanner` (discovery ran after the settle but
  not before the hover, so a control that already drew at rest may be listed
  as `appeared`).

**A reveal through an ancestor's opacity is reported too.** A control inside an
`opacity-0` container (a `group-hover:opacity-100` toolbar wrapper) keeps its
OWN four computed values, so they cannot show the reveal. Each `changes` entry
may therefore carry a fifth, derived property, `effective-opacity`: the product
of `opacity` over the element's paint-parent chain (shadow roots and slots
crossed; a top-layer element is exempt from its ancestors' opacity), rounded to
4 decimals. A control that is already registered and is revealed this way reports
`appeared: false` with `before: '0'`, `after: '1'`; `before: null` is the
`appeared: true` shape only. A newly registered control that still draws nothing
through an ancestor is not listed, and the release verifies `effective-opacity`
like the other values (`drift` names it). The same product makes the canonical
`state.visible` false (`visibilityReason: 'hidden'`) for such a control, so
`find` with `include_hidden: false`, `waitFor visible` and the action `visible`
wait no longer call it visible while it paints nothing. `opacityHidden` still
means the element's OWN opacity is 0, and the action render check and the
`clickable` condition stay opacity-blind. A `display: contents` element has
no box, so its opacity is not in the product. Discovery reads the same product:
it refuses a control under an `opacity-0` ancestor on its paint-parent chain (a
top-layer element exempt), and a persistent element (`persistWhileMounted`,
`data-ui-bridge-persist="true"`) still bypasses the gate. It reads a refused
control again, and registers it once that ancestor's opacity is above 0, on:

- a `class`, `style` or `hidden` change on any element under the hook's root;
- a CSS `transitionend` of `opacity`, or a CSS `animationend`, on an element
  under the root (heard in the capture phase; a `transform` or `color`
  transition ending is ignored);
- while any control is refused because of an ancestor, wherever that ancestor
  sits: a `<style>` or stylesheet `<link>` REMOVED from `<head>` (how an
  anti-flicker snippet such as Adobe at.js lifts its hide), or a change to a
  `<link>`'s `disabled` or `href` attribute or either one's `media` attribute.
  A stylesheet added to `<head>`, and text a CSS-in-JS library appends to a
  `<style>`, are not heard: a control an added rule reveals is read by the next
  scan. Disabling a `<style>` (its `disabled` property or its sheet's), or
  editing a sheet through the CSSOM, changes no attribute and is not heard
  either;
- while such an ancestor is the hook's root itself or sits ABOVE it (`<body>`,
  the default root; `<html>`, as with Google Optimize's `async-hide` class; an
  app-shell element above a custom root): an attribute change on any of the
  root's ancestors, and the end of an opacity transition or an animation on
  one of them;
- while such an ancestor sits inside a SHADOW TREE (a light-DOM control
  slotted under a shadow-internal wrapper): an attribute change in that shadow
  tree or on its host (a `:host([open])` reveal), a node added to or removed
  from it that is or holds a `<style>`, a `<link>` or a `<slot>` (a faded
  wrapper swapped for a new one), and the end of an opacity transition or an
  animation in it. Text and other node changes there are not heard;
- a forced hover's rescan, a route change or an auth-complete event.

The injected runtime's seeder (`observeAndSeed`) reseeds on a fade end under
its root (capture phase, opacity transitions and animations only) that could
lift a refusal of its last seed: the target is, or lies inside, an ancestor that
painted something away, or it is a heading or image refused for its own
`opacity: 0` alone (a delayed fade-in of its own). A hover fade elsewhere costs
it nothing, on a card around text it never reveals and on an `aria-hidden` icon
included. It also reseeds on the same `<head>`, above-root and shadow-tree
changes, besides its own observer's.

A Web Animations API fade (`element.animate(...)`) is not heard: its `finish`
event fires on the Animation object, not on the element or the document, so
discovery does not hear it, and the fade changes no attribute. A control it
reveals is picked up by the next scan or a forced hover. The
snapshot row's top-level `visible` is a bounding-box hint and is unchanged; read
`state.visible`.

`effective-opacity` is read over the whole ancestor chain, not just the part the
hover forces. If an unrelated ancestor is mid-fade (an entrance animation, a
tooltip fading) across the hold, the release can report `effective-opacity`
drift on a child that the hover did nothing to, or a reveal can be listed for the
same reason. A `drift` on `effective-opacity` alone with no matching page
change is that case; hover again once the page is idle.

`restore` is `verified` only when every element in `checked` passed: each
previously registered revealed element (and the target) reads its pre-hover
values again, and each `appeared` element stopped drawing again (display `none`,
visibility `hidden`, opacity 0 or no box) or left the page. `checked` lists each
one as `{ id, appeared, verdict }`, `verdict` being `pass`, `drift`,
`disconnected` or `unreadable`. A release by a write-class action can drift
because of the action itself (a click that schedules an item may remove its
button's `opacity-0` for good); that is the app's state, reported the same way.

**Breaking (0.38.0): the relay `getElementStateStyles` response shape.** Over
the relay (qontinui-web, the runner's WS route) it used to return
`{ id, baseStyles, stateStyles: { hover: 'Requires interaction', … } }` without
interacting at all. It now returns the HTTP handler's shape,
`{ elementId, stateStyles: StateStyles[], timestamp }`, with each state really
applied: `hover`/`active` forced as above, `focus` through `el.focus()`. A held
agent hover is suspended for the read and re-applied afterwards.

**`focus` vs `focus-visible`.** `el.focus()` sets `:focus`, but whether
`:focus-visible` follows is the browser's input-modality heuristic. Measured in
Playwright Chromium (`src/ai/focus-visible.smoke.test.ts`, which asserts each
reading so a Chromium change turns it red), a programmatic focus matches
`:focus-visible` with no prior input, after a pointer click on a non-focusable
area, and after a keyboard `Tab` — but NOT after a pointer click on a focusable
element, a state the inspector is routinely in. So:

- the `focus` entry carries
  `focusVisible: true | false | 'not_focused' | 'document_unfocused' | 'unknown'`,
  the browser's own `el.matches(':focus-visible')` read while the focus was
  held — it says which focus appearance that entry's styles are.
  `'not_focused'` means the focus never landed (a non-focusable, disabled or
  inert element, or a focus handler that moved focus elsewhere), so the styles
  are the unfocused ones. `'document_unfocused'` means it landed, but the
  document (or its frame) has no focus — another window is in front — so the
  browser draws no ring. `'unknown'` means the match could not be read (an
  engine without the selector). None of these is ever reported as `false`;
- the `focus-visible` state (in the default set) focuses the element AND forces
  `:focus-visible` through the same in-place rewrite as `hover`
  (`:is(:focus-visible,[data-ui-bridge-pseudo-focus-visible])`, the target alone
  marked), so it reads the keyboard-focus appearance, and
  `:focus:not(:focus-visible)` rules stop matching while it is held. Its entry
  carries `forced` and `focused`. `forced` is decided at apply time: `false`
  means the focus did not land (`notForcedReason: 'not_focused'`), nothing was
  forced, and the element can never draw that ring. When the focus lands but
  the document or frame has no focus — an agent inspecting a background
  window — the ring IS forced (the rewrite does not depend on document focus),
  and the entry carries `focusCaveat: 'document_unfocused'`: rules that also
  need the real `:focus`, such as `:focus:focus-visible`, could not match.
  `focused` says whether the element held focus (including document focus)
  when the styles were read. The caveat is fixed when the state is applied
  and `focused` is read later, so they can disagree: `focused` is usually
  `false` alongside the caveat, but `true` if the window gained focus in
  between. With `forced: true` and no caveat, `focused: false` means the
  window lost focus, or something moved the focus, in between.

"Holds focus" is read by walking UP from the element: it must be its own
tree's `activeElement`, its shadow host must be the next tree's, and so on to
the document. The document must itself have focus (`document.hasFocus()` is
not `false`); in a frame, the frame element must hold focus in its parent the
same way. A cross-origin parent cannot be read, so it does not fail the
check: there the frame's own document is the last thing read. That works
inside open AND closed shadow roots. A host is its tree's `activeElement`
whenever anything inside it has focus, so a host whose OPEN shadow root holds
the focus is not itself focused, unless that root has `delegatesFocus`. A host
with a CLOSED shadow root cannot be told apart: it reads as holding focus
whenever the focus is anywhere in its closed tree.

The read puts the previous focus back, within limits:

- focusing an element inside a frame moves the page's focus into that frame.
  So the read also records what each same-origin ancestor document had
  focused, and puts it back afterwards, innermost first and the top document
  last: the page's focus ends where it was (an ancestor that had nothing
  focused gets the frame blurred instead). Documents above a cross-origin
  frame cannot be read, so they are not restored;
- the previous focus is found by walking UP from the inspected element, from
  its own shadow root to its host's root and so on: the first root that holds
  the focus is read, open or CLOSED. So a focus inside any shadow root that
  encloses the inspected element is restored to the element that had it, and
  a focus inside an open shadow root anywhere in the document is too. Each
  ancestor document of a frame is read the same way, walking up from the
  frame, so a focus in a closed tree that encloses the frame comes back too;
- a focus inside a CLOSED shadow root that does NOT enclose the inspected
  element (a sibling component's) can only be restored to its host: with
  `delegatesFocus` that is the host's first focusable element, and a host
  without `delegatesFocus` that is not itself focusable takes no focus at
  all, so the focus falls to the body;
- an element that was already focused before the read stays focused;
- in an ancestor document, a focus inside a closed shadow root that does NOT
  enclose the frame is recorded as its host, as above. If that host takes no
  focus back (it is not focusable and has no `delegatesFocus`), the focus is
  lost, but the frame is still blurred, so the page focus does not stay in
  the frame;
- the read itself never scrolls the page: its own focus and every restore
  pass `preventScroll`.

**An unknown state name is refused.** Every door (the HTTP handler, the
relay server, and the browser relay case) answers a `states` entry that is not
one of `default`, `hover`, `focus`, `focus-visible`, `active`, `disabled` with
`success: false` and code `UB-VALIDATION-ERROR`, and the message lists the
accepted names. The status is still HTTP 200, as for the other refusals a
handler makes (a body that does not parse is a 400). A `states` value that is
not an array is refused the same way. Without the check, a typo such as
`focus_visible` would come back as the DEFAULT styles labelled
`focus_visible`. The relay server checks before it queues the command, so the
refusal arrives even when no tab is connected. Omitting `states`, or sending
`null`, reads the default set: every state on the HTTP door, and every state
except `disabled` over the relay. An empty list, `"states": []`, reads only
`default`.

```bash
curl -s -X POST "$BASE/design/element/save-btn/state-styles" \
  -H 'Content-Type: application/json' -d '{"states":["focus","focus-visible"]}' \
  | jq '.data.stateStyles[] | {state, focusVisible, forced, notForcedReason, focusCaveat, focused, outline: .styles.outline}'
```

React Native (`@qontinui/ui-bridge-native`) checks `states` against its own
state names: `default`, `pressed`, `focused` and `disabled`. Any other name is
refused, and that includes a web-only name such as `hover`, so the request
above would be refused there. The refusal has code `INVALID_REQUEST` and HTTP
status 400: native maps its validation refusals to 400, where web answers 200.
Omitting `states`, or sending `null`, reads every native state, and `[]` reads
only `default`. For a given list the answer is `default`, then each named
state whose declared style differs from the default. The states come in
native's fixed order, not the order requested, and a name listed twice is
returned once. A named state with no differing style is left out. It is not
returned as a copy of `default`, as it would be on web.

## 9. Read the styles and attributes a check needs

`computedStyles` on an element's state is a fixed, light set — it rides in
every snapshot. A check that needs `border-inline-start-color`, the `outline-*`
longhands, `hyphens`, a design token, or an attribute such as `lang` asks for
exactly those names on the request that needs them:

```bash
# On every row a find returns
curl -s -X POST "$BASE/control/find" -H 'Content-Type: application/json' \
  -d '{"text":"Save","properties":["border-top-color","outline-offset","--color-accent"],"attributes":["lang","aria-label"]}' \
  | jq '.data.elements[] | {id, projection}'

# On one element
curl -s "$BASE/control/element/save-btn/state?properties=hyphens,--color-accent&attributes=lang" \
  | jq '.data.projection'
```

Values are COMPUTED (`var()` arrives resolved). An absent attribute reads
`null`. A name that could not be read — a custom property the element does not
set, a property the engine does not compute — is listed in
`projection.unmeasured` with its code instead of reading as `""`. Inside a
`data-bridge-redact` boundary a value that can carry page content reads
`[REDACTED]`, and its name is listed in `projection.redacted`. Only `lang`,
`dir`, `id`, `role`, `title`, `alt`, `href` and `aria-*` attributes are
readable; any other name, an invalid property name, a name over 128
characters, or more than 32 names is refused with `UB-VALIDATION-ERROR`. On the state route each list may also be a
repeated key (`?properties=hyphens&properties=outline-offset`). The 32 are
counted as sent: 33 array entries, or 33 values of a repeated key, are
refused even when they all name one property, and so is a query list longer
than 4160 characters, a repeated key's values together.

The same read backs the `ai/assert` style and attribute checks
(`cssProperty`, `cssPropertyInSet`, `cssPropertyRange`, `tokenCompliance`,
`attribute`), on both transports. Every result carries `outcome: "passed" |
"failed" | "unknown"`. A check that cannot read its value answers
`outcome: "unknown"`, with the reason in `code` (and the prose in
`unknownDetail`) — it is not a failure of the page, and it never passes a gate.
A batch answers its own `outcome`, folded from its results (an `"all"` batch:
any failed → failed, else any unknown → unknown, else passed), with
`outcomeCounts: { passed, failed, unknown }` and the distinct `unknownCodes`.
A value a redaction boundary withholds is unknown (`not_attempted_by_policy`):
`[REDACTED]` is never compared as the page's value. An `attribute` check of
`placeholder` (not on the projection's allow-list) reads the element's live
node, so an absent placeholder is a measured `null`; an element with no live
node, or one no longer in the document, is unknown, never judged against
nothing.

## 10. Address the elements a page hides from the registry

Auto-registration (`AutoRegisterProvider` / `useAutoRegister`) registers
interactive elements that look visible right now. Three kinds of element a
check still needs to name fall outside that, and each has an existing,
declarative way in — no new registration path:

**Text that is not a control — `data-ui-bridge-content`.** A span, card,
badge or pill is not interactive, so nothing registers it. Mark it and it
appears as a `kind: "content"` row whose id is the attribute's value:

```html
<span data-ui-bridge-content="order-total">€ 1.204,00</span>
```

**A skip link hidden until it is focused — `data-ui-bridge-persist="true"`.**
A skip link is built not to look visible until a keyboard user tabs to it
(`sr-only`, `opacity-0 focus:opacity-100`, `-translate-y-full
focus:translate-y-0`), so the visibility gate skips it. The persist attribute
bypasses that gate for the one element that carries it; the exclude selectors
and the interactive-selector match still apply:

```html
<a href="#main" class="sr-only focus:not-sr-only" data-ui-bridge-persist="true">
  Skip to content
</a>
```

It then registers like any link — `data-ui-bridge-id` is stamped on it — and
is addressable by that id, as an element-state read or an `ai/assert` target
(`{"target": {"idPattern": "<id>"}, …}`). The hook-wide `persistWhileMounted: true` does the
same for every element, which is rarely what you want.

**The page itself — the `document` sentinel.** `<html>` gets no registry
entry: a box that contains everything would sit in every snapshot and every
hit-test. The id `document` names it instead, for reads and assertion
operands, on every transport:

```bash
# <html lang>, <html dir> and a :root design token
curl -s "$BASE/control/element/document/state?attributes=lang,dir&properties=--color-accent" \
  | jq '.data'
# → { "id": "document", "sentinel": "document", "tagName": "html",
#     "projection": { "properties": { "--color-accent": "#00aaff" },
#                     "attributes": { "lang": "de", "dir": "ltr" }, "unmeasured": [] } }

curl -s -X POST "$BASE/ai/assert" -H 'Content-Type: application/json' \
  -d '{"target":"document","type":"attribute","attributeName":"lang","expected":"de"}' \
  | jq '.data | {outcome, actual}'
```

Only `document` names an element for a read. `body` and `window` remain what
they always were — page sentinels for a `scroll` action, where all three
scroll the page. An element an app registers under one of these ids wins over
the sentinel on a read and a scroll. An `ai/assert` target is a search, not an
id: any element it resolves wins, by id, label or text and a near match
included (`Document` finds a link labelled "Documents"), and `document` names
`<html>` only when the search finds no element at all.
