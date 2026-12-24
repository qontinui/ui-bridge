---
sidebar_position: 6
---

# Runner Features (HTTP API)

UI Bridge primitives shipped specifically for the qontinui-runner Tauri app
and any consumer driving it via HTTP. The SDK pieces are framework-agnostic;
the runner-only sections are called out.

This page is the **single source of truth** for the endpoints below — slash
commands, internal docs, and agent test rigs should link here rather than
duplicate the content.

## Breaking changes since previous release

Surfaced up top so existing scripts can be audited at a glance:

- **`GET /control/console-errors` filters by level by default.** Default
  response now includes only `error`-level and `unhandledrejection` entries.
  Pass `?level=all` (or `?level=*`) to restore the previous unfiltered shape.
  See "Console & network monitoring" below.
- **`GET /control/components` envelope (Direction B).** The direct path now
  returns `{success:true, data:{components:[...]}, components:[...]}` — the
  top-level `components` is **deprecated** and will be removed next release.
  The `/sdk/` relay now matches the direct path's `data:{components:[...]}`
  shape. Migrate readers to `data.components`. See "Components" below.
- **`wait-for-element` predicate/state-form timeouts default to HTTP 200
  with `found:false`.** Pass `?strictTimeout=true` to flip to HTTP 408 +
  flat-error today; `strictTimeout=true` will become the default in a future
  release. NL-form (`{query}` / `{elementId}`) timeouts already return HTTP 408. See "Wait-for-element" below.
- **`wait-for-element` duration key is now `durationMs` everywhere.** The
  NL/id happy path still emits `elapsed_ms` for one release of backward
  compatibility (removed after 2026-06); new code should read `durationMs`.

## First probe: page playbook

```http
GET /control/page/playbook
```

The "what can I do here?" call. Stitches data the bridge already has into
one envelope agents can read at the start of a task to skip a couple of
trial-and-error round-trips:

```json
{
  "route": "/specs",
  "activeTab": "specs",
  "tabs": [{ "id": "specs", "label": "Specs", "active": true }, ...],
  "components": [{ "id": "...", "actions": [...], "actionInvocationPath": "..." }],
  "intents": [...],
  "recipes": {
    "tab-activate": "POST /control/tab/activate {tabId}",
    "ai-find": "POST /ai/find {query}",
    "element-action": "POST /control/element/:id/action {action,params}"
  }
}
```

Use it as the first call after spawning a temp runner. For deeper inspection,
fall through to `/control/snapshot` and `/control/components`.

## Inspection & discovery

### Snapshot

```http
GET /control/snapshot
GET /control/snapshot?visibleOnly=true
GET /control/snapshot?currentRouteOnly=true
GET /control/snapshot?visibleOnly=true&currentRouteOnly=true
```

Returns elements + components + page state. Each element carries its
dynamic state under `state` (see "Reading element state" below).

**Snapshot, not the DOM, is the authoritative source of element existence.**
Elements are tracked in an in-memory SDK registry populated by `useUIElement`
(and similar hooks). They do NOT necessarily appear as `data-uib-id`
attributes on DOM nodes — running `document.querySelectorAll("[data-uib-id]")`
from `/control/page/evaluate` may return zero matches even when the snapshot
shows hundreds of registered elements. Always use `/control/snapshot` (or the
element-specific endpoints) to verify element existence and state; reach for
DOM queries only as a last-resort fallback for elements you know are
DOM-attribute-marked.

**Dotted ids need attribute-quoted CSS selectors.** Namespaced ids like
`productivity.file-activity-yield` are valid as `data-ui-bridge-id`
attribute values, but a bare `[data-ui-bridge-id=productivity.file-activity-yield]`
selector is a CSS parse error — the dot is read as a class delimiter.
Always quote the value: `[data-ui-bridge-id="productivity.file-activity-yield"]`.
When embedding inside JSON-encoded `/control/page/evaluate` expressions,
the quotes need an extra layer of JSON escaping
(`\\\"productivity.file-activity-yield\\\"`).

**Element ids are derived, not named after the React component.** Buttons
without an explicit `useUIElement` name get a slugified id from their
accessible label — `aria-label`, then `<label for>`, then the title attribute, then visible text
(`getAccessibleLabel` in `packages/ui-bridge/src/react/useAutoRegister.ts:280`,
slugged to 30 chars via `slugify` at `:367`). A `<button title="Promote this
session into an isolated git worktree">` lands in the snapshot as
`button-promote-this-session-into-an-i-1`, NOT `button-promote-to-worktree-*`.
When grepping snapshot output, search by partial visible text or icon rather
than a hardcoded prefix; for stable test ids, set an explicit `useUIElement`
name on the component.

The response also includes:

- `route` — `window.location.pathname`
- `activeTab` — runner-only; reflects the current tab id (e.g. `"specs"`).
  Decoupled from `route` because tab-based apps can switch tabs without
  changing the URL. Populated when the host supplies a `getActiveTab`
  callback (the runner does this automatically).
- `availableTabs` — runner-only; full tab catalogue:
  `[{ id, label, alias?, active }]`. Lets you switch tabs without a
  separate `/control/tabs` round-trip.
- `tabActivation` — runner-only; static hint object describing how to
  switch tabs (`{ method: "POST", path: "/control/tab/activate", body: {tabId} }`).
- `registration: { totalRegistered, everHadRegistrations, byRoute }` —
  metadata for distinguishing "page has no `useUIElement` coverage" from
  "bridge is broken / not yet mounted." `everHadRegistrations` is a
  sticky latch: it flips `true` on first register and never flips back.
  `registration.contentDropped` (from `@qontinui/ui-bridge` 0.42.0) is the
  exact number of registrable text elements (headings, paragraphs, cells) on
  the page that hold no row because a content cap was full — the injected
  seeder's 500, or an embedded `useAutoRegister`'s
  `contentDiscovery.maxContentElements`. Above 0, a check that reads text rows
  has not seen the whole page. It is a number only, and 0 when nothing was
  dropped. Absent is UNKNOWN, never 0: an older SDK, or a counting source
  that has not measured yet (before a hook's first content pass, or right
  after the registry was cleared on a route change).
- `snapshotTakenAtMs` — server epoch ms when the snapshot was built.

**Filtering tips:**

Elements registered via `useUIElement` linger in the registry across tab
switches because React Navigation keeps inactive tabs mounted. Their last
measured `layout` sticks around too. So a raw snapshot returns a mix of
on-screen and off-screen elements. Use:

- `visibleOnly=true` — only elements with a layout AND `visible: true`.
- `currentRouteOnly=true` — only elements registered on the current
  route (filters out cross-route persistence).
- Both together — tightest "what is the user seeing right now" snapshot.

When verifying "did the tab switch and did my new component render?",
always use at least `visibleOnly=true`. Offscreen-marking fires
synchronously via `RouteProvider.subscribe()`, so a snapshot taken
immediately after `/control/page/navigate` already reflects cleared
layouts for the departed route.

### Snapshot field provenance

`/control/snapshot` is served by three different code paths depending
on the host: the canonical SDK registry (`registry.createSnapshot`,
shared by every wrapper and SPA), the React/IPC relay handler
(`commandHandlers.ts:getControlSnapshot`, used when a CommandRelay sits
between HTTP and the page — supervisor dashboard, Next.js host), and
the Tauri runner's discovery enrichment
(`useDiscoveryEvents.ts: enrichedSnapshot`). Each path adds different
top-level keys, so the supervisor dashboard's snapshot has a strict
subset of the runner's keys. Tests that assume a single shape will
miss data on lean hosts or fail on rich ones — target the union and
branch on `appType` (or feature-detect the field) when a probe is
host-specific.

| Field               | Source             | What it carries                                                                                          |
| ------------------- | ------------------ | -------------------------------------------------------------------------------------------------------- |
| `timestamp`         | registry-native    | `Date.now()` when the snapshot was built (legacy alias of `snapshotTakenAtMs`).                          |
| `snapshotTakenAtMs` | registry-native    | Server epoch ms when the snapshot was built — same value as `timestamp`, kept for forward-compat.        |
| `route`             | registry-native    | `window.location.pathname` at snapshot time. Optional — omitted when `window` is absent (SSR/tests).     |
| `activeTab`         | registry-native\*  | Active tab id when the host supplies a `getActiveTab` callback. \*Runner is the only current provider.   |
| `registration`      | registry-native    | `{ totalRegistered, everHadRegistrations, byRoute, contentDropped }` — bridge-coverage diagnostics.      |
| `elements`          | registry-native    | All registered `useUIElement` records (each with nested `state`, `bbox`, `identifier`, etc.).            |
| `components`        | registry-native    | Registered components, each with `id`/`name`/`actions`/`elementIds`/`actionInvocationPath`.              |
| `workflows`         | registry-native    | Registered workflows. Shape differs by source — see "Shape drift" below.                                 |
| `activeRuns`        | relay-handler-only | Always `[]` from the relay path; the workflow-engine populates this on hosts that own a runtime.         |
| `availableTabs`     | runner-only        | `[{ id, label, canonical, active }]` — full tab catalogue, lets you switch tabs without `/control/tabs`. |
| `tabActivation`     | runner-only        | Static hint object — `{ description, method, path, bodyExample }` for `POST /control/tab/activate`.      |
| `page`              | runner-only        | `NavigationTracker.getSnapshotPageContext()` — current page metadata (title, route history, etc.).       |
| `modalStack`        | runner-only        | `ModalDetector.getSnapshotModalContext()` — active modals/dialogs/drawers in z-order.                    |
| `toasts`            | runner-only        | `ToastCapture.getSnapshotToastContext()` — active and recently dismissed toasts.                         |
| `relationships`     | runner-only        | `RelationshipTracker.getSnapshotRelationshipContext()` — declared + ARIA-derived element relationships.  |
| `dragDrop`          | runner-only        | `DragDropDetector.getSnapshotDragDropContext()` — drag sources and drop zones detected in the UI.        |
| `undoRedo`          | runner-only        | `UndoTracker.getSnapshotUndoContext()` — undo/redo availability and stack depth.                         |
| `shortcuts`         | runner-only        | `ShortcutTracker.getSnapshotShortcutContext()` — keyboard shortcuts discovered in the application.       |

**Shape drift on shared fields.** Even when a field name appears in
both paths, the shape is not always identical:

- `workflows[].steps` (relay) vs `workflows[].stepCount` (registry).
  The relay path keeps the full `steps` array because existing
  relay-driven callers read it directly; `createSnapshot` returns the
  leaner shape with just a count.
- `components[].state` (relay) is `c.getState?.() ?? {}`; the registry
  path omits `state` from the snapshot-level component summary
  entirely (state is read per-component via `/control/component/:id`).

**Optional fields not currently emitted by the runner enrichment** but
declared on the `ControlSnapshot` type for future use:
`viewport`, `errorSummary`, `fallbackScreenshot`. Tests should treat
their absence as "feature not on this build," not "bug."

### Discover

```http
POST /control/discover
{ "interactive_only": false }
```

Forces a re-scan of the page for unregistered elements. Useful when
`useUIElement` coverage is incomplete and elements are reachable only
via DOM walk.

### Get element

```http
GET /control/element/:id
GET /control/element/:id/tree?depth=N
```

`/element/:id` returns the registered element record (state under
`state`). `/element/:id/tree` BFS-walks the rendered DOM subtree, useful
for "where exactly does this element sit?" answers in one call:

```json
{
  "tagName": "div",
  "attributes": {
    "class": "...",
    "data-testid": "...",
    "role": "...",
    "aria-label": "...",
    "name": "...",
    "type": "..."
  },
  "childCount": 4,
  "children": [
    /* recursive same shape */
  ],
  "truncated": false
}
```

`depth` accepts `1..6` (default 2). 200-node cap; `truncated: true` when
hit. Class attribute trimmed to 80 chars; only `data-*`, `role`, `title`,
`aria-label`, `name`, `type` are surfaced.

The bare `/element/:id`:

```json
{
  "id": "input-foo",
  "type": "input",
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
    "autocomplete"
  ],
  "state": {
    "value": "user@example.com",
    "visible": true,
    "enabled": true,
    "focused": false,
    "rect": { "x": 100, "y": 200, "width": 300, "height": 40 }
  }
}
```

## Reading element state — `state.value`, not top-level

The dynamic state lives at `data.state.value`, NOT `data.value`. Inputs'
typed text, checkboxes' checked, focused/enabled/visible flags, and the
element's bounding rect are all under `state`.

```bash
# Correct
curl -s $BASE/control/element/input-foo | jq '.data.state.value'

# Wrong — returns null on inputs even when typed
curl -s $BASE/control/element/input-foo | jq '.data.value'
```

Snapshot elements use the same nested shape. After a `type` / `clear` /
`setValue` action, `state.value` is updated synchronously by the SDK's
action-driven registry refresh — no polling needed.

## Interaction actions

```bash
# Click variants
$BASE/control/element/<id>/action  body:{"action":"click"}
                                       {"action":"doubleClick"}
                                       {"action":"rightClick"}
                                       {"action":"middleClick"}

# Type / Clear / SetValue / Select
# NOTE: `type` takes `{text: "string"}`; `setValue` / `select` take `{value: "string"}`. Not interchangeable.
# `delay`: ms between characters (a date, time or colour input is written whole and ignores it)
{"action":"type","params":{"text":"value","clear":true,"delay":50}}
{"action":"clear"}
{"action":"setValue","params":{"value":"new-value"}}
{"action":"select","params":{"value":"option1","byLabel":false}}

# Focus / Blur / Hover
{"action":"focus"} | {"action":"blur"} | {"action":"hover"}

# Scroll
{"action":"scrollIntoView"}
{"action":"scroll","params":{"direction":"down","amount":300,"smooth":true}}

# Checkbox
{"action":"check"} | {"action":"uncheck"} | {"action":"toggle"}

# Drag
{"action":"drag","params":{"target":{"elementId":"target-id"},"steps":20}}

# Submit / Reset
{"action":"submit"} | {"action":"reset"}

# Keyboard events (for terminals, canvas, etc.)
{"action":"sendKeys","params":{"keys":[{"key":"Enter"},{"key":"v","modifiers":{"ctrl":true}}]}}
```

Mutation actions (`type`, `sendKeys`, `clear`, `setValue`, `select`,
`check`, `uncheck`, `toggle`, `submit`, `reset`, `autocomplete`) push
the post-action `elementState` into the registry's overlay, so subsequent
reads (`/control/element/{id}`, `/control/snapshot`) reflect the new
value immediately. Click/hover/scroll do not write to the cache; the
live DOM stays authoritative there.

### Per-action param names (the easy mistakes)

Each action defines its own param shape — the names are NOT interchangeable.
Sending the wrong key now returns `success: false` with a descriptive error;
prior to v0.x.y the action returned silent success, which was an invisible
failure mode.

| Action     | Required param                                                                                                                                                                                                                                                  | Common mistake                                                     |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `type`     | `text: string`                                                                                                                                                                                                                                                  | Sending `value` (used by `select`/`setValue`)                      |
| `select`   | `value: string \| string[]`                                                                                                                                                                                                                                     | Sending `text` (used by `type`)                                    |
| `setValue` | `value: string`                                                                                                                                                                                                                                                 | Sending `text`                                                     |
| `sendKeys` | `keys: [{key, modifiers?}]` (a bare string element such as `"Enter"`, `"ctrl+a"` or a single character is shorthand for a descriptor, and is checked against the known key names, so an unusual key needs the `{key}` form; any other element fails the action) | Sending `value: "Enter"` (`keys` is an array, not a single string) |

If an action returns `success: false` with `error: "... requires a 'X' parameter ..."`, the param key was wrong or missing. Sending the wrong key for `type` triggers a hint pointing at the correct one.

> **Field name: `type` takes `text:`, not `value:`.** Sending
> `{"action":"type","params":{"value":"foo"}}` returns a recoverable HTTP
> 400 with `type: 'value' is unknown; did you mean 'text'?`. Skip the
> round-trip — use `{"action":"type","params":{"text":"foo"}}` directly.
> `value` is for `select` / `setValue`; `type` is for `type` / `clear`'s
> input fields.

> **`sendKeys` now carries `keyCode` / `which`.** Synthetic keyboard events
> used to be built from `key` and `code` alone, so `event.keyCode` and
> `event.which` both read `0`. Any handler written the common way —
> `if (e.keyCode === 13)` for Enter, `e.which || e.keyCode` — saw nothing and
> silently did nothing, while the action still returned `success: true`. That
> is fixed: every event this SDK dispatches (`sendKeys`, the page-scoped
> `/control/page/send-keys`, and the undo/redo fallback) now sets the legacy
> `keyCode`, `which` and `charCode` alongside `key` and `code`, following the
> browsers — `keyCode` is the virtual key on `keydown`/`keyup` (Enter 13,
> ArrowDown 40, `b` 66) and the character on `keypress`, where `charCode`
> matches it. If you saw a `sendKeys` that reported success and changed
> nothing, retry it against a build newer than this note before digging
> further.

> **A per-element action list can be narrower than the global one.** An action
> being documented here does not mean every element accepts it: the element's
> own `actions` array is the authority, and a component that declares, say,
> `["click", "hover"]` will reject `sendKeys` with `UNSUPPORTED_ACTION` even
> though `sendKeys` is a first-class action. Read the list before dispatching:
>
> ```bash
> curl -s $BASE/control/element/term-pane | jq '.data.actions'
> ```
>
> The same array appears on every element of `/control/snapshot`, so one
> snapshot answers it for the whole page. An `UNSUPPORTED_ACTION` failure means
> the verb is absent from THAT element's list — not that the verb is unknown to
> the bridge.

> **One list, whichever path found the element.** Because that list is
> enforced, it must name exactly what the SDK performs: a verb missing from it
> is unreachable, and a verb it names but the SDK refuses tells an agent to do
> something that fails. Auto-registration, `registerElement` without `actions`,
> `find()` / `discover()` rows and the DOM fallback used to infer it four
> different ways; they now read one table (see
> [Actions](../concepts/actions.md)). So an auto-registered `<input>` advertises
> `setValue`, `sendKeys` and `autocomplete`, a `<form>` (or a control a form
> owns) `submit` and `reset`, a `role="switch"` `toggle`, and every element —
> a canvas included — `sendKeys`. A date, time or colour `<input>`
> keeps `type`, `clear` and `setValue` (`type "10:30"` sets a time input), and a
> file `<input>` keeps `clear`. A hidden `<input>` advertises nothing (it is
> never rendered, so every verb is refused on it as not visible), and `focus`
> is listed only on a focusable node (natively, through `tabindex`, a
> contenteditable, or a shadow host that delegates focus), recomputed each time
> the row is served for a registration that did not declare its `actions`. `select` is listed only on a node that opens a
> listbox (`role="combobox"`, `aria-haspopup="listbox"`, or an `aria-haspopup`
> whose `aria-controls` / `aria-owns` is a listbox), not on every
> `aria-expanded` trigger: an accordion button `toggle`s. A toggle button
> (`aria-pressed`) and a `role="menuitemcheckbox"` list `toggle`; a
> `role="menuitemradio"`, like a radio, lists `check`. A verb an element does not list is refused
> with `failureDetails.context.refusal: "element-kind"` instead of reported as a
> success that did nothing (`clear` on a `<div>`, `check` on a text field,
> `toggle` on a plain button).
>
> If you previously worked around `UNSUPPORTED_ACTION` on an input — driving it
> with `type` plus a `clear`, or declaring `actions` by hand purely to get
> `sendKeys` — that workaround is no longer needed against a build newer than
> this note. `setValue` on an element with no value to set (a `<div>`, say) now
> fails with a message naming the tag instead of reporting success against an
> unchanged page.
>
> Some verbs one of the four paths used to list are **no longer listed**,
> because on that element they failed, did nothing, or did something other than
> the verb means (rewrote a button's label, clicked a radio on but never off,
> wrote a clamped range value). A workflow that relied on one of those effects
> stops working with this release. Use the replacement:
>
> - reset / image `<input>`: `type`, `clear`, `setValue` (they rewrote the
>   button's label) — use `click`, or `reset` / `submit` on the form;
> - radio `<input>` and `role="radio"`: `toggle` — use `check`;
> - radio, `<option>`, `role="option"`, `role="tab"`: `select` (listed by
>   auto-registration only, refused by `select`) — use `click`;
> - range `<input>`: `type` (wrote a wrong value) and `clear` (changed
>   nothing) — use `setValue`;
> - `role="textbox"` and contenteditable: `type`, `clear`, `setValue` (failed,
>   or changed nothing) — use `sendKeys`;
> - `role="listbox"`: `select`, `setValue` — `click` its option, or `select` on
>   the combobox that opens it;
> - a `role="combobox"` that is not an `<input>`: `setValue`, `type` — use
>   `select`;
> - a non-native `role="slider"` / `role="spinbutton"`: `setValue` — use
>   `sendKeys` (arrow keys), or `drag` a slider;
> - file `<input>`: `type`, `setValue` (threw) — nothing writes a file; `clear`
>   empties the selection;
> - a `<summary>` outside a `<details>`: `toggle` — use `click`.
>
> The full per-element table is in [Actions](../concepts/actions.md#verbs-no-longer-advertised).

## Page navigation

### Soft vs hard

```bash
# Omitted mode (back-compat) — the app's registered navigate-handler
# (e.g. Next.js router.push) when there is one, else a full reload.
curl -X POST $BASE/control/page/navigate \
  -H "Content-Type: application/json" \
  -d '{"url":"/fleet"}'

# Hard — always a full reload, even with a navigate-handler registered.
# Wipes injected globals (test mocks, fetch patches, bookmarks).
curl -X POST $BASE/control/page/navigate \
  -H "Content-Type: application/json" \
  -d '{"url":"/fleet","mode":"hard"}'

# Soft — history.pushState + popstate, preserves window.<globals>
# and SDK state (network stubs, bookmarks).
curl -X POST $BASE/control/page/navigate \
  -H "Content-Type: application/json" \
  -d '{"url":"/fleet","mode":"soft"}'
```

With `mode` omitted (the pre-2026-04-23 `{url}`-only envelope) and a
navigate-handler registered, the navigation is a client-side push through
that handler and answers `mode: "soft"`, `hard: false`,
`clientSideNavigation: true`; with no handler registered it is a full
reload. An explicit `mode: "hard"` (or `hard: true`) never calls the
handler: it assigns `window.location.href` and reloads, which on the
runner kills the webview session — omit `mode` there to stay
client-side, including for a tab switch by bare name.

Response shape: `{ url, hard, mode, clientSideNavigation }`. `hard` is
the only reload witness (`true` only when the location was assigned);
`mode` names the path taken — the in-process tab-ID branch answers
`mode: "hard"`, `hard: false`. Invalid `mode` returns HTTP 400.

### Refresh

```http
POST /control/page/refresh
```

### Close-request (runner only)

```http
POST $RUNNER_BASE/control/page/close-request
```

Simulates a user clicking the window's X button. Fires Tauri's native
`WindowEvent::CloseRequested` on the main webview, which is the only
reliable way to exercise the runner's shutdown path through UI Bridge.
`window.close()` via `/control/page/evaluate` is a no-op for top-level
webviews, and Win32 `WM_CLOSE` messages don't consistently reach Tao's
event pump.

### Mobile transport paths — required reading before testing

> **Precondition.** Installing and launching the qontinui-mobile app on a
> phone is necessary but **not sufficient** for the runner to see the
> device. A transport must also be active before `localhost:8087`
> resolves to the device's UI Bridge or `GET http://localhost:9876/ui-bridge/devices`
> returns a non-empty list. Set up one of:
>
> - **USB:** `adb forward tcp:8087 tcp:8087` from the host. Verify with
>   `adb forward --list | grep tcp:8087`.
> - **LAN:** an app on `@qontinui/ui-bridge-native` 0.11.0 or later, unless it
>   sets `allowUnauthenticatedNetwork`, refuses its control routes from the LAN
>   with `401 PAIRING_REQUIRED` (`PAIRING_UNCONFIGURED` on an app with no
>   `pairingStore`) until the runner pairs with it. Pair once with
>   `POST http://localhost:9876/ui-bridge/devices/<id>/pair`. Over USB, on the
>   phone's USB row (its adb serial), send `{}`: no code is needed, and the runner
>   also does it by itself whenever it forwards or connects to a phone over a
>   cable that adb lists. An `adb connect` over Wi-Fi is not a cable. On Wi-Fi
>   send the 6-digit code the app's Settings shows after Pair is tapped, as
>   `{"code": "123456"}`, within about 2 minutes; a code-less pair off a cable is
>   refused. Prefer the cable. A Wi-Fi pairing is plain HTTP, so anyone on that
>   network can read the token in the phone's answer. They can also pose as the
>   phone, pass the code on to it, and get the same token, so nothing tells you
>   it happened. From then on the runner signs every request to that phone. After the app's
>   Settings revoke the pairing, pair again over USB, or on Wi-Fi with
>   `"replace": true` added: any other pair that brings a different token is
>   refused with `PAIRING_TOKEN_HELD`, and that refused pair has spent its code,
>   so tap Pair in the app again for a new one. A local emulator needs no
>   pairing. See
>   [device pairing](../guides/mobile.md#device-pairing).
> - **Cloud relay:** the app connects to the relay under the same account. Verify
>   with `GET http://localhost:9876/ui-bridge/devices` returning at least one entry.
> - **Local dev server:** `npx expo start` with the mobile app running
>   in dev mode. Verify the same way.
>
> If `GET http://localhost:9876/ui-bridge/devices` returns `count: 0`, no transport is active —
> driving the mobile app via UI Bridge will fail with empty snapshots
> regardless of how the app appears on the phone screen.

`MOBILE_BASE=http://localhost:8087/ui-bridge` only works _after_ a
transport has been established. The mobile app does NOT bind to
`localhost:8087` on the host machine on its own — it binds on the
device, and one of the transports below has to bridge that to localhost
before any UI Bridge endpoint becomes reachable. Skipping this step is
the #1 cause of "the mobile app is running but I can't reach the
bridge".

| Transport          | Setup                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | When to use                                                                          |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| **USB**            | `adb forward tcp:8087 tcp:8087` after a USB debug-enabled device is connected. Verify with `adb devices` (must show your device) and `adb forward --list` (must show the forward).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Device is wired in, fastest, most reliable.                                          |
| **LAN, mDNS**      | Mobile app announces over mDNS; the runner's discovery service picks it up. From the host, `POST http://localhost:9876/ui-bridge/devices/<deviceId>/connect` makes it the SDK target, and control goes through the runner's `/ui-bridge/sdk/*` routes. On an app with `@qontinui/ui-bridge-native` 0.11.0 or later, unless it sets `allowUnauthenticatedNetwork`, pair first (`POST /ui-bridge/devices/<deviceId>/pair`, above): the connect then reports `authPath: "device-signed"` and the runner signs every request. Unpaired, the connect fails with `code: "PAIRING_REQUIRED"` and `hint.authPath: "pairing_required"`. Calling the returned `proxyUrl` yourself sends no signature, so such an app refuses it. | Phone on the same Wi-Fi as the dev box.                                              |
| **LAN, direct IP** | The mobile UI Bridge server binds `0.0.0.0:8087`, so a same-LAN host can reach the phone's LAN IP directly, but from `@qontinui/ui-bridge-native` 0.11.0, unless the app sets `allowUnauthenticatedNetwork`, an unsigned caller gets only `curl http://<phone-lan-ip>:8087/ui-bridge/health` and, with a code armed in the app, `POST /ui-bridge/pair`. Health reports `pairing`, `deviceId` (null until set), and `uiBridge.version` when the app passes `appInfo`. Find the IP via `Get-NetNeighbor` (Windows) / `arp -a`, or fall back to a fast parallel TCP scan (`for ip in 192.168.x.{1..254}: probe :8087`).                                                                                                   | Finding a phone and reading its version when adb is dark. It does not drive the app. |
| **Cloud relay**    | Mobile app connected to the relay under the same account. Visible in `GET http://localhost:9876/ui-bridge/devices` with `transports[].kind: "cloud"`. Connect through the runner the same way as LAN; the relay needs no pairing, because the backend has already authenticated the account. A phone also seen on the runner's LAN keeps both transports, and LAN is tried first: when it refuses an unpaired runner, the connect moves on to the relay and makes it the device's active transport. A later pair makes the LAN the active transport again and drops the device's live connections, so connect again afterwards.                                                                                        | Phone is remote (different network); use sparingly — round-trip latency dominates.   |

**One-shot detection** — which transport is active?

```bash
echo "USB:"
adb forward --list | grep -q "tcp:8087" && echo "  forwarded — try localhost:8087" || echo "  not forwarded"
echo "Runner-relayed (LAN or cloud):"
curl -s http://localhost:9876/ui-bridge/devices | python -c "import sys,json; d=json.load(sys.stdin)['data']; print(f\"  {d['count']} device(s)\"); [print(f\"  - {x['info']['id']} via {[t['kind'] for t in x['transports']]}\") for x in d.get('devices',[])]"
```

A device whose list shows `lan` first, on `@qontinui/ui-bridge-native` 0.11.0 or
later and without `allowUnauthenticatedNetwork`, is driven over that LAN path only
once the runner has paired with it. The runner's health check reads only the open
health route, so the device reads healthy either way; a connect says which.

If both show empty: the device isn't reachable from this machine. The
mobile app may still be running and connected to qontinui-web's
backend (via HTTPS, not the bridge) — that login channel doesn't
expose UI Bridge state. Either set up one of the transports
above, or limit testing to server-side artifact verification (AAB
manifest grep, `eas-cli channel:view`, backend logs).

### Mobile→Runner transports

The reverse direction — the mobile app's API client calling the
runner's HTTP API — uses one of three transports. Selection logic
lives in `qontinui-mobile/src/api/core/HttpTransport.ts` (constructor
L88-100 chooses cloud-relay vs direct; `fetch<T>` L188-195 handles the
adb-reverse fallback).

1. **Cloud relay** (default when a `proxyBaseUrl` is configured):
   requests go to `{apiUrl}/api/v1/device-bridge/runner-proxy/*`,
   where `apiUrl` is the mobile's configured backend URL. The backend
   forwards through the device WebSocket to the runner co-located with
   the backend. Note the literal path segment is
   `device-bridge/runner-proxy` — other plausible-looking variants
   under `/api/v1/devices/{id}/*` return 404.

2. **Direct LAN**: the mobile hits the runner's HTTP API directly
   (e.g. `http://192.168.x.x:9876/*`) when on the same LAN and the
   runner accepts unauthenticated LAN requests. Selected by passing a
   LAN host/port to the `HttpTransport` constructor with no
   `proxyBaseUrl`.

3. **adb-reverse fallback** (USB-tethered dev only): after
   `adb reverse tcp:9876 tcp:9876` on the host, the runner is
   reachable from the device at `http://localhost:9876`. The mobile
   `HttpTransport` flips to this automatically on Android when a
   LAN-host fetch fails with a network-layer error (see
   `enableAndroidLoopbackFallback` / `canAttemptAndroidLoopback`), and
   it sticks for the lifetime of the transport instance.

### Mobile route navigation

```bash
curl -X POST $MOBILE_BASE/control/page/navigate \
  -H "Content-Type: application/json" \
  -d '{"url":"/"}'        # dashboard
  -d '{"url":"/settings"}'
  -d '{"url":"/processes"}'
```

Uses Expo Router's `router.push()` via UIBridgeNativeProvider's
navigationProvider. Prefer this over clicking tab buttons: React
Navigation's `tabBarButton onPress` is wired through internal gesture
state, so calling it via UI Bridge press often no-ops.

**NOTE:** use plain routes like `/`, `/settings`. Do NOT use
`/(tabs)/index` — the explicit index segment can crash Expo Router and
take down the UI Bridge server.

## Tab activation (runner only)

```http
GET /control/tabs
POST /control/tab/activate { "tabId": "specs" }
POST /control/page/set-tab  { "tab":   "specs" }
```

`GET /control/tabs` returns `{ activeTab, tabs: [{id, label}] }`.
`POST /control/tab/activate` fires the same `ui-bridge-set-tab` event a
user click dispatches — lazy-mounts and URL-state-sync fire as usual.

`POST /control/page/set-tab` is a sibling that dispatches the same
event via `page/evaluate` and reads back `[data-page-id]` so you get a
verification signal in the response. The `tab` value is the **bare
slug** (`llm-analytics`, `prompt-home`, `specs`, …) matching
`snapshot.activeTab` — NOT a `page-`-prefixed name. Sending
`page-llm-analytics` returns HTTP 400 with the list of valid slugs in
the error body.

Unknown `tabId` / `tab` returns HTTP 400 with `{ error: "unknown_tab",
knownTabs: [...] }` so you don't have to guess.

The snapshot response also surfaces `activeTab` alongside `route` so
you can confirm a tab activation without a separate `/control/tabs`
call.

## Terminal sessions (runner only)

```http
GET /control/terminal-sessions
GET /control/terminal-sessions/{id}
```

Inspect the runner's PTY-backed terminal tabs (plain pwsh + AI
sessions) without screen-scraping. The list endpoint returns
`{ sessions: [{id, title, task_run_id, claude_session_id, working_dir,
state, is_alive, exit_code, type, created_at}] }`. `task_run_id` is
`null` for plain tabs and for AI tabs that haven't yet captured a
Claude session id (the JSONL-capture window — typically `<2s` after
spawn). Per-id GET returns 404 with `{error: "unknown_terminal_session",
knownIds: [...]}` so callers polling a freshly-spawned tab can recover.

Pair with the `terminal-launch-menu` component's `create-best-account`
/ `create-ai-session` / `create-with-command` / `create-plain` actions
— each now returns `{success: true, tab_ids: string[], task_run_ids:
(string | null)[]}` in the action response, so automation can capture
the new `tab_ids[i]` and poll `/control/terminal-sessions/{tab_ids[i]}`
for `state === "idle"`/`"working"` and `task_run_id !== null`.

### Reading rendered terminal output

```http
GET /ui-bridge/sdk/terminal/sessions/{tab_id}/buffer?lines=N
GET /ui-bridge/sdk/terminal/sessions/{tab_id}/grid
GET /ui-bridge/sdk/terminal/sessions/{tab_id}/text
```

The same `tab_id` returned by `terminal-launch-menu` actions also keys
the **VT-parser cell grid** maintained per-session (see the
[grid-snapshot architecture note](#)). `/buffer?lines=N` returns
`{session_id, lines: string[], total_lines, truncated}` — the last N
rendered rows post-ANSI-parsing, capped at `MAX_RETURNED_LINES`.
`/grid` returns the full `GridSnapshot` (cells + cursor + title). Use
these to assert on what's _visibly rendered_ in a terminal pane
without screen-scraping or replaying the raw PTY byte stream
(replay-as-bytes is fundamentally lossy for TUI streams — the parser
already collapsed cursor-positioning + DEC 2026 sync-output into the
final frame). Sibling `GET /terminals/{tab_id}/buffer` / `/output`
serves the same data on the runner's non-`/ui-bridge/` route family.

### Auto-yield-on-idle (file-lock policy)

The runner runs an optional background policy that releases held
file locks when their holder has been stdout-idle and another
session has been waiting (lock-yield-protocol-plan §Open Q4).
Configured under `settings.lock_yield_policy`:

| Key                   | Default | Meaning                                           |
| --------------------- | ------- | ------------------------------------------------- |
| `enabled`             | `false` | Toggle the background task.                       |
| `idle_threshold_secs` | `60`    | Minimum holder idle (no stdout) before yieldable. |
| `min_wait_secs`       | `30`    | Minimum waiter wait before auto-yield fires.      |

Trigger predicate (AND-gated):
`holder_idle_secs >= idle_threshold_secs && waiter_waited_secs >= min_wait_secs`.

When the policy fires, the runner emits two Tauri/SSE events for the
released lock — a new `file-lock-auto-yielded` payload AND a
matching `file-lock-released` event (so existing
`useFileLockTracking` listeners clear waiter banners without any
frontend changes):

```json
{
  "type": "file-lock-auto-yielded",
  "file_path": "src/foo.rs",
  "holder_task_run_id": "task-…",
  "holder_name": "Session alpha",
  "holder_idle_secs": 73,
  "oldest_waiter_task_run_id": "task-…",
  "oldest_waiter_waited_secs": 42,
  "auto_yielded_at": 1715539200000
}
```

The holder-side `HoldingLockBanner` surfaces an advisory countdown
`(auto-yield in Ns)` when the policy is enabled and a waiter is
present, so the holder isn't surprised by the involuntary release.

## Network stubs (fetch short-circuit, runner only)

Prefer this over monkey-patching `window.fetch` via `page/evaluate`.
Stubs live in a module-level SDK singleton — they survive React
re-renders and soft navigations; they clear on hard reload.

> **POST body shape** (camelCase over the wire): `{urlPattern, method, response, times: 1|"always"}`. `urlPattern` is required (substring match); `method` defaults to any; `response` carries `{status?, body? | bodyJson?, headers?}`; `times` is either a positive integer (consumed per match) or the string `"always"`.

```bash
# Install — substring URL match, first-registered wins on overlaps.
curl -X POST $BASE/control/network/stubs \
  -H "Content-Type: application/json" \
  -d '{
    "urlPattern": "/api/v1/runners",
    "method": "GET",
    "response": { "status": 200, "bodyJson": [{"id":"fake","name":"e2e"}] },
    "times": "always"
  }'
# → {"success":true,"data":{"id":"stub_abc"}}

# List active stubs (shows hitCount + timesRemaining)
curl $BASE/control/network/stubs

# Remove one or all
curl -X DELETE $BASE/control/network/stubs/stub_abc
curl -X DELETE $BASE/control/network/stubs

# Verify match without consuming (peek)
curl -X POST $BASE/control/network/verify-stub \
  -H "Content-Type: application/json" \
  -d '{"urlPattern":"/api/v1/runners","method":"GET"}'
# → {"success":true,"data":{"matched":true,"stubId":"stub_abc",
#      "response":{"status":200,"headers":{...},"body":"..."},
#      "stubEntry":{"id":"stub_abc","urlPattern":"/api/v1/runners","method":"GET",
#                   "timesRemaining":"always","hitCount":0}}}
# A miss answers data:{"matched":false,"stubId":null,"response":null,"stubEntry":null}.
```

`times: 1` stubs are consumed on the first matched fetch. `verify-stub`
is non-consuming — `hitCount` and `timesRemaining` stay unchanged.

**Asserting that the UI made the request.** An agent-issued
`page/evaluate` is never user evidence: no user could have issued it, so
a request it makes says nothing about what the UI does. Stub the
request, trigger it through the UI, and read the stub's `hitCount`. In
the example the control is a refresh button that requests
`GET /api/v1/runners?limit=50`:

```bash
# 1. Stub it with times: "always", and keep its id. A times: 1 stub is
#    REMOVED from the registry on its first match, so step 3 would answer
#    matched:false with no hitCount left to read. With -e, a refused
#    register (exit 1; ID reads null) or no answer (exit 4; ID empty) is
#    reported on stderr, and step 3's id check then fails rather than
#    reading a count.
ID=$(curl -s -X POST $BASE/control/network/stubs \
  -H "Content-Type: application/json" \
  -d '{"urlPattern":"/api/v1/runners","method":"GET",
       "response":{"status":200,"bodyJson":[]},"times":"always"}' \
  | jq -er '.data.id') || echo "stub not registered" >&2

# 2. Trigger it through the UI: act on the control a user would use, in a
#    state a user could act on (visible, enabled, unobstructed).
curl -X POST $BASE/control/element/<refresh-button-id>/action \
  -H "Content-Type: application/json" \
  -d '{"action":"click"}'

# 3. Read the hit count, and only when YOUR stub answered. Probe with the
#    control's own request, its URL as the page passes it to fetch and its
#    method, not with your pattern: verify-stub reads urlPattern as the URL
#    to test and answers with the first-registered stub whose pattern that
#    URL contains, the rule the real request was matched by, so it answers
#    with the stub that took the hit. A verify-stub with no "method"
#    probes as "*", which matches only a stub registered with "*".
curl -s -X POST $BASE/control/network/verify-stub \
  -H "Content-Type: application/json" \
  -d '{"urlPattern":"/api/v1/runners?limit=50","method":"GET"}' \
  | jq -e --arg id "$ID" '
      if .success != true then error("verify-stub refused: \(.error // "?")")
      elif .data.stubEntry.id == $id then .data.stubEntry.hitCount
      else error("answered by stub \(.data.stubEntry.id // "none"), not \($id)") end'

# 4. Delete YOUR stub by its id, whatever step 3 answered. Never the
#    clear-all DELETE /control/network/stubs: it drops other sessions'
#    stubs too. Skip it when step 1 got no id, so no request is ever
#    sent to /control/network/stubs/ or /control/network/stubs/null.
[ -n "$ID" ] && [ "$ID" != null ] && curl -X DELETE "$BASE/control/network/stubs/$ID"
# → {"success":true,"data":{"id":"stub_…","deleted":true}}
```

Stubs clear only on a hard reload, and the bridge cannot hard-reload the
runner's page (navigate uses `pushState`, refresh does not reload), so a
stub nobody deletes outlives your session. While it lives, its body
replaces the real response for every request it matches, from every
session using that page. Step 4 is what ends it.

Stubs live in the page, so on a shared runner the registry holds other
sessions' stubs too, and a request is credited to the first-registered
stub whose pattern its URL contains. Because step 3 probes with that
same URL, `verify-stub` answers with that same stub: when another
session's stub registered before yours takes the request — a broader
pattern such as `/api/v1`, or a longer one the URL still contains such
as `/api/v1/runners?limit` — step 3 fails naming it instead of reporting
a count, unless that stub is gone by step 3 (a `times: N` stub this
request used up, or one its owner deleted); then your stub answers with
an unchanged count. Run step 3 once before step 2 as well, for a
baseline: the click's own hits are the difference, and the baseline
read catches such a stub that was already registered then. A probe
with your own pattern would miss the longer one and report your stub's
unchanged count, a false "the UI made no request". With `-e`, step 3
also fails when the runner does not answer (exit 4, no output) or
refuses the verify-stub call (it names the refusal).

`hitCount` counts every `window.fetch` call that matched since the stub
was registered — requests the page makes on its own (a poll) and any
fetch issued from `page/evaluate` included. Pick a `urlPattern` that
only the control's request matches, and send no evaluate fetch to it.
Only `window.fetch` calls are intercepted. These are neither stubbed nor
counted:

- a request the UI makes through `XMLHttpRequest`,
  `navigator.sendBeacon`, a `WebSocket` or an `EventSource`;
- a Tauri `invoke()` command (the runner UI's main channel to its
  backend), or a request the Rust side makes on the UI's behalf;
- a call through a `fetch` reference a module captured before any
  stub-matching interceptor wrapped `window.fetch`. The first stub
  registration installs one, and so does the SDK's relay
  `getNetworkRequests` (`installNetworkInterceptor`, which reads the same
  stub registry). The tracker that `GET /control/network-requests`
  installs matches no stub, so a reference captured after it but before
  the first stub registration still calls the real `fetch`.

For those a count of 0 means "not counted", not "not sent". So this
recipe applies only to a control whose request is a page `window.fetch`
call.

**A network call from `page/evaluate`** needs the request to opt in.
The static guard refuses `fetch(`, `XMLHttpRequest`,
`navigator.sendBeacon` and `WebSocket` unless the request sets
`allowNetworkRequests: true`, which lifts those four network patterns
and nothing else (see "JavaScript evaluation" below):

```bash
# A health probe of the runner's API (use the port $BASE points at): plumbing, not evidence.
curl -X POST $BASE/control/page/evaluate \
  -H "Content-Type: application/json" \
  -d '{"expression":"(async()=>{const r=await fetch(\"http://127.0.0.1:<port>/health\");return r.status})()",
       "allowNetworkRequests":true}'
```

Its answer is never user evidence either: the request came from the
agent, not from anything a user did.

## Wait-for-element (state predicates)

Element-level wait primitive — replaces the snapshot-poll-in-a-loop
pattern. Resolves the moment the predicate flips, or returns
`found: false` after `timeoutMs`.

```http
POST /ai/wait-for-element
{
  "elementId": "input-foo",
  "state": "value-not-empty",
  "timeoutMs": 5000,
  "pollMs": 50
}
```

Response:

```json
{
  "success": true,
  "data": {
    "found": true,
    "durationMs": 123,
    "finalState": { "value": "hi", "visible": true, ... }
  }
}
```

States: `present`, `visible`, `enabled`, `disabled`, `value-not-empty`,
`value-empty`, `checked`, `unchecked`, `absent`. Default timeout
5000ms (max 30000ms); default poll 50ms (min 10ms).

`value-not-empty` also returns true for a checked checkbox.

### Predicate-shape (registry-driven)

Same path; selected when the body has a `predicate` key. Resolves on
the first registered element that matches `id` / `label` / `testId` /
CSS `selector`, or returns `reason: "timeout"` after `timeoutMs`.

```http
POST /ai/wait-for-element
{
  "predicate": { "label": "Save" },
  "requirement": "visible",
  "pollMs": 100,
  "timeoutMs": 5000
}
```

`requirement`: `"registered"` (default) | `"visible"` | `"has-layout"`.
`predicate.selector` falls back to `document.querySelector` per poll;
the other keys hit the registry directly. Defaults: `pollMs` 100
(clamped `[50,1000]`), `timeoutMs` 5000 (clamped `[100,60000]`).

Response on match: `{ element: {id, label, type, ...}, durationMs }`.
Response on timeout: `{ reason: "timeout", durationMs, closestMatch? }`
where `closestMatch` is populated when a predicate-matching element
exists but fails the `requirement` filter. A `"visible"` wait answers
`{ reason: "unmeasured", code: "hit_test_unmeasurable", … }` instead when the
last poll matched an element whose visibility could not be measured: it may be
visible. (Pre-2026-05 builds used
`elapsedMs` — see "Duration key — `durationMs` is canonical" below.)

The legacy state-shape above (with `elementId` + `state`) and the
predicate-shape are routed by body shape on the same path — both keep
working.

### Timeout response shape — per body shape

The wire response to a timeout differs across the three body shapes the
endpoint accepts. This is a transitional state — pass `?strictTimeout=true`
to opt every shape into the flat HTTP 408 contract today; that mode will
become the default in a future release.

| Body shape                                                | Timeout response (current default)                                                                                                                                                                                                                  |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{query: "..."}` or `{elementId: "..."}` (NL/id form)     | HTTP 408 + `{success: false, error: "wait-for-element: timeout after ..."}`. `data.durationMs` is emitted on the response; `elapsed_ms` is mirrored alongside it for one release of backward compatibility.                                         |
| `{predicate: {...}}` (predicate form)                     | HTTP 200 + `{success: true, data: {found: false, durationMs, lastObservedState}}`. Pass `?strictTimeout=true` to get HTTP 408 + `{success: false, error: "wait_for_element_timeout", data: {found: false, durationMs, lastObservedState}}` instead. |
| `{state: "...", elementId\|selector: "..."}` (state form) | Same default as predicate — HTTP 200 + `{success: true, data: {found: false, durationMs, lastObservedState}}`. `?strictTimeout=true` is supported on this shape too.                                                                                |

**Migration window.** New code on predicate / state shapes should pass
`?strictTimeout=true` and treat HTTP 408 as the timeout signal. Existing
callers that branch on `data.found === false` continue to work until the
flip. Plan to flip default-strict in a release once known callers have
migrated.

### Duration key — `durationMs` is canonical

All three body shapes now emit `durationMs` (camelCase) on both the
match-success and timeout responses. The NL/id happy path additionally
emits `elapsed_ms` (snake_case) for one release of backward compatibility;
new code should read `durationMs`. The `elapsed_ms` mirror will be removed
after 2026-06.

```json
// Match (NL/id form) — durationMs canonical; elapsed_ms still mirrored
{"success":true,"data":{"found":true,"durationMs":123,"elapsed_ms":123,"finalState":{...}}}

// Timeout (predicate / state form, default)
{"success":true,"data":{"found":false,"durationMs":5000,"lastObservedState":{...}}}

// Timeout with ?strictTimeout=true (predicate / state form)
// HTTP 408 + flat error envelope, but data is still carried for diagnostics.
{"success":false,"error":"wait_for_element_timeout","data":{"found":false,"durationMs":5000,"lastObservedState":{...}}}
```

## Wait-for-route-change

Drop-in for `sleep 2` after a click that triggers SPA navigation.
Resolves on the first matching `navigation:change` from the
ChangeTracker. Has a recent-buffer fast-path: if a matching transition
fired within the last `timeoutMs` ms, returns immediately with
`elapsedMs: 0`.

```http
POST /ai/wait-for-route-change
{
  "fromRoute": "/settings",
  "toRoute": "^/dashboard(/.*)?$",
  "matchMode": "regex",
  "timeoutMs": 5000
}
```

`matchMode`: `"exact"` (default) | `"prefix"` | `"regex"`. Invalid
regex returns 400. Defaults: `timeoutMs` 5000 (clamped `[100,60000]`).
`fromRoute` and `toRoute` are both optional — omit either to wildcard
that side.

Response on match: `{ from, to, elapsedMs }`.
Response on timeout: `{ reason: "timeout", lastKnownRoute?, elapsedMs }`.

Aliased at `/control/wait-for-route-change` for symmetry with the rest
of the `/control/` path family.

## ai/find — natural-language element lookup

Resolves a free-form query (`"home button"`, `"the email field"`) to a
single best-match registered element. This is the workhorse for
"click the X" agent steps — it's a level above `/control/snapshot` +
client-side filtering because it knows the host's labels, aliases, and
synonym table.

```http
POST /ai/find
{
  "query": "home button"
}
```

The body is `{ query: string, includeHidden?: bool }`.

- `includeHidden` (bool, optional, **default true**): match elements regardless of visibility — preserves historical front-end behaviour (the registry contains hidden elements like collapsed-sidebar children). Pass `false` to opt into the visibility filter.

### Response shape

The response is **single-best-match**, not a list. The chosen element
lives at `data.element`; runner-up candidates (if any) live at
`data.alternatives`.

```json
{
  "success": true,
  "data": {
    "found": true,
    "elementId": "button-home-0",
    "element": {
      "id": "button-home-0",
      "label": "Home",
      "tagName": "button",
      "type": "button",
      "semanticType": "action-button",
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
        "drag"
      ],
      "aliases": ["btn", "home", "main", "click", "start", "button", "dashboard"],
      "description": "\"Home\" button",
      "labelText": "Home",
      "parentContext": "nav[Main navigation]",
      "registered": true,
      "state": {
        "accessibleName": "Home",
        "rect": {
          /* ... */
        },
        "computedStyles": {
          /* ... */
        }
      }
    },
    "confidence": 1,
    "matchReasons": [
      "exact label match",
      "alias match: \"home\"",
      "synonym match: \"home\" ~ \"main\""
    ],
    "decomposed": {
      "ariaLabel": "Home",
      "elementText": "Home",
      "label": "Home",
      "name": "Home",
      "placeholder": "Home"
    },
    "suggestedActions": ["click \"home\""],
    "alternatives": [],
    "ambiguous": false,
    "durationMs": 5.2
  }
}
```

Fields under `data`:

- `found: bool` — cheap success check. `false` means nothing scored
  above the match threshold; `element` and `elementId` will be absent
  or null.
- `elementId: string` — id of the chosen element. Pass straight to
  `/control/element/:id/action`.
- `element: ElementSummary` — the full chosen element, including its
  registered actions, aliases, semantic type, and dynamic `state`
  (rect, computed styles, accessibleName, etc.). **Single object,
  not an array.**
- `confidence: number` — 0..1 score for the chosen element. `1` is an
  exact label/alias hit; lower scores typically come from synonym or
  partial-text matches. Treat anything below ~0.6 as worth confirming.
- `matchReasons: string[]` — human-readable explanations for _why_
  this element won (e.g. `"exact label match"`, `"alias match: \"home\""`,
  `"synonym match: \"home\" ~ \"main\""`). Useful for logs and for
  surfacing "did the agent click the right thing" diagnostics.
- `alternatives: ElementSummary[]` — runner-up candidates that also
  scored. Empty when the win was unambiguous. Look here when you want
  the "all reasonable matches" list a `matches[]` field would have
  given you.
- `ambiguous: bool` — `true` when the top score isn't a clear winner
  over `alternatives[0]`. Pair with `alternatives` to disambiguate.
- `suggestedActions: string[]` — natural-language hints like
  `click "home"` you can pipe back into a higher-level planner.
- `decomposed: object` — the parsed query terms broken out by signal
  source (`label`, `ariaLabel`, `placeholder`, `name`, `elementText`).
  Reflects what the matcher actually searched for.
- `durationMs: number` — server-side match time.

> **Common mistake:** `data.element` is a single object, not an array.
> Earlier docs and some cheatsheets imply a `matches[]` list — that's
> wrong. Use `data.alternatives` if you need the runner-up list, and
> `data.found` to gate "did we find anything at all."

### What gets matched

The query is matched against the following element signals, in
precedence order:

1. associated `<label>` text (via `htmlFor` or wrapping ancestor)
2. visible `textContent`
3. input `value`
4. `aria-label`
5. `placeholder`
6. `name` attribute

So an `<input placeholder="What would you like to do?">` matches
`query: "What would you like"` (substring of placeholder) but NOT
`query: "prompt"` (no signal contains "prompt"). **Use phrases the
user actually sees** — labels, button text, placeholders. Don't search
by abstract concepts unless the abstract word literally appears
on-screen.

### Using the response

Gate downstream logic on `data.found`:

```bash
RESP=$(curl -s -X POST $BASE/ai/find \
  -H "Content-Type: application/json" \
  -d '{"query":"home button"}')

if [ "$(echo "$RESP" | jq -r '.data.found')" = "true" ]; then
  ID=$(echo "$RESP" | jq -r '.data.elementId')
  curl -X POST "$BASE/control/element/$ID/action" \
    -H "Content-Type: application/json" \
    -d '{"action":"click"}'
fi
```

Handle ambiguity by checking `confidence` and `alternatives`:

```bash
CONF=$(echo "$RESP" | jq -r '.data.confidence')
AMBIG=$(echo "$RESP" | jq -r '.data.ambiguous')

if [ "$AMBIG" = "true" ] || awk "BEGIN { exit !($CONF < 0.6) }"; then
  # Top match is shaky — surface alternatives to the planner / user
  echo "$RESP" | jq '.data.alternatives[] | {id, label, semanticType}'
fi
```

## Change tracking & bookmarks

```bash
# Buffer DOM mutations between two interactions
curl -X POST $BASE/ai/change-buffer/enable
# ... perform actions ...
curl -X POST $BASE/ai/change-buffer/drain
curl -X POST $BASE/ai/change-buffer/disable

# One-shot diff against the previous implicit baseline
curl $BASE/ai/diff

# Bookmark + diff
curl -X POST $BASE/ai/bookmarks \
  -H "Content-Type: application/json" \
  -d '{"name":"before-test"}'
# ... perform actions ...
curl $BASE/ai/bookmarks/before-test/diff
```

Bookmarks live in a process-wide singleton — `save` and `list` always
agree, regardless of which dispatcher path served the request.

**Path naming.** The list/save endpoints use the plural `/ai/bookmarks`;
the per-resource endpoints historically used the singular
`/ai/bookmark/:name` and `/ai/bookmark/:name/diff`. As of 2026-05-01 the
plural variants are also accepted (`/ai/bookmarks/:name`,
`/ai/bookmarks/:name/diff`) for symmetry with list/save. Both forms hit
the same handlers; prefer the plural for new code.

## Forms

```bash
# Discover all forms on the page
curl $BASE/ai/forms

# Multi-field fill
curl -X POST $BASE/ai/fill-form \
  -H "Content-Type: application/json" \
  -d '{
    "fields": [
      {"elementId":"input-name","value":"Test"},
      {"elementId":"input-email","value":"test@example.com"}
    ]
  }'
```

`ai/forms` walks the DOM and finds inputs even when `ai/find` cannot
reach them by element-text matching — useful as a fallback for
form-heavy pages.

## Wait-for-idle — the canonical `sleep 2` replacement

The blocking primitive to use after any UI mutation that triggers async
follow-on work (tab switch, route navigation, network-triggering click).
Replaces the `sleep 2` anti-pattern: instead of hoping the UI is settled,
ask the bridge.

```http
POST /control/wait-for-idle
POST /ai/wait-for-idle              # alias
```

Request body:

```json
{
  "timeout": 5000, // ms — max wall time before resolving (default 5000)
  "minStableMs": 250, // ms — signals must stay idle this long to count as settled (default 250)
  "exclude": [] // optional string[] — signal names to ignore
}
```

Response: `{success: true, data: <CompositeIdleStatus>}` with `idle: true|false`
and a per-signal breakdown in `signals`, keyed by signal name (`network`,
`dom`, `loading-indicators`, `form-mutation`, and any registered signal, see
below). Resolves the moment every non-excluded signal has been idle for
`minStableMs`, or when the `timeout` elapses (in which case `data.idle` will be
`false` and per-signal flags show which signals never settled).

### Canonical recipe — wait for the UI to settle after a tab switch

```http
POST /control/tab/activate    {"tabId":"productivity"}
POST /control/wait-for-idle   {"timeout":5000,"minStableMs":250}
GET  /control/snapshot
```

This **replaces** the previous `activate → sleep 2 → snapshot` pattern.
The slash-command sweep in this release migrated
`.claude/commands/ufix.md` accordingly; other slash commands and scripts
should follow.

### Per-signal variant

```http
POST /control/wait-for-idle/{signal}
```

Where `{signal}` is one of `network`, `dom`, `loading-indicators`,
`form-mutation`, or the name of a signal an app registered on the
registry. Useful when you only care about a specific signal
(e.g. network for a known-fetch click, dom for a known-render
mutation) and don't want to block on the others. Body shape and
response are the same as the composite endpoint, scoped to that signal.

**Registered signals.** A producer adds its own signal with
`registry.registerIdleSignal(signal)`. From then on the signal is listed in
`GET /control/idle-status` and in the composite's per-signal breakdown, is
waited on by `wait-for-idle` and by an element action's `waitAfter`, and is
served by `GET /control/idle-status/{signal}` and
`POST /control/wait-for-idle/{signal}`, whether the idle detector was built
before or after the registration. Unregistering removes it from all of them.

The scene package (`@qontinui/ui-bridge-scene`) registers `scene:<sceneId>`. It
is busy while a frame a bridge action asked for has not rendered (only while
the loop renders by itself: a frozen scene marks none, and a mark on a hidden
page expires), for 100 ms after the scene's entity set changes, and while the
app holds it busy with `useSceneBusy`. An entity action takes `waitAfter` like
any element action. `camera.set`, `camera.frame` and `time.resume` are
component actions, and a component action takes `waitAfter` too: send
`{"waitAfter": "scene:<sceneId>"}` in the action's body, and it answers once the
frame it asked for has rendered and the scene has then stayed idle for
`waitAfterMinStable` (300 ms by default), or once `waitAfterTimeout` (10 s by
default) runs out. Both answers are the same success, and so is the answer of a
wait cut short because the scene unmounted: `idleWaitMs` says how long the wait
took, and `idleWaitOutcome` how it ended (`settled`, `timed_out`,
`target_gone`, `detector_disposed`, or `budget_exhausted` when the request's
29 s budget, counted from its arrival, ran out first). Through the runner, send it on the SDK route,
`POST /ui-bridge/sdk/component/{id}/action/{actionId}`, which forwards the body
whole. The runner's own `POST /ui-bridge/control/component/{id}/action/{actionId}`
still folds every flat body key into `params`, so there the wait does not run
(Phase 7 of the runner plan
`2026-11-11-ui-bridge-request-path-loses-fields-successor-runner-twins-and-non-recurrence`
carries the fix). For a change the client did not cause, wait with
`POST /control/wait-for-idle/scene:<sceneId>`. The package README ("Waiting for
the scene to settle") has the detail.

A registered signal lives in the SDK app's registry, so the runner reaches it
through its `/ui-bridge/sdk/*` proxy, which passes the signal name on to the
SDK app.

### Instantaneous check

```http
GET /control/idle-status
GET /ai/idle-status              # alias — byte-identical to /control/idle-status
```

Non-blocking — returns the current composite idle state without
waiting. Use this when you want a snapshot of the signal pipeline (e.g.
to log why a previous `wait-for-idle` timed out) rather than to block.
Same `CompositeIdleStatus` payload as the blocking variant.

**Aliasing rule.** `/control/idle-status` is **canonical** (it matches the
`/control/*` family convention). `/ai/idle-status` is a byte-identical
alias kept for semantic-search / AI consumers that already query under
the `/ai/*` namespace — both paths point at the same handler on both
the runner (`add_dual!(router, get, "idle-status", …)` in
`qontinui-runner/src-tauri/src/mcp/ui_bridge/errors.rs`) and the web SDK
(`UI_BRIDGE_ROUTES` in `packages/ui-bridge/src/server/types.ts`). The
two responses are identical modulo per-request `timestamp` (the
`CompositeIdleStatus` body is recomputed each call from live state, so
back-to-back hits can differ on `timestamp` and ms-precision signal
counters — that's expected variance, not aliasing drift). Use
`/control/idle-status` in new code.

## Page health diagnostics

```http
POST /control/page-health
```

Runs a structured health analyzer over the current snapshot and returns a
machine-readable report covering spatial coverage, layout regions, element
diversity, text + CSS class signal scanning, interactive readiness, and
visual anomalies. The same `POST /control/page-health` route is exposed
by both the runner (Rust, `qontinui-runner/src-tauri/src/mcp/ui_bridge/
screenshots.rs::ui_bridge_page_health_handler`) and the web SDK
(TypeScript, `@qontinui/ui-bridge` `packages/ui-bridge/src/server/
page-health.ts`), and the report shape is the same on both so the
`page-health` Claude skill works against either base URL.

Body is optional and reserved for future per-check toggles
(`{ options: { … } }`); current builds accept an empty body or none at
all.

**The answer is an observation envelope.** Read `data.status` FIRST:

| `data.status` | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `measured`    | The analyzer looked; the report is in `data.value`. `data.provenance.coverage.unmeasured` counts the elements it could NOT place, by the input that stopped it: `geometry` (visible, but no `normalizedRect`; mobile: no measured layout) or `visibility` (the snapshot carried no boolean `state.visible` (`input_missing`), or the element's visibility was not measured (`visibilityReason: 'unmeasured'`, `hit_test_unmeasurable`), so the element may be on screen — it is never assumed hidden). A non-empty list means the report is degraded, not that the page is empty. |
| `unknown`     | The analyzer could not look. `data.unknown.code` says why; there is no `value` and no severity. Never read this as a healthy page OR a broken one.                                                                                                                                                                                                                                                                                                                                                                                                                                |

`unknown.code` values page-health emits:

| Code                    | Cause                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Next action                                                                                                                                                                                                                                 |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `input_missing`         | The snapshot carried no `elements` array; or elements exist but **none is both visible and carrying geometry** — the visible ones lack geometry, some never stated `state.visible`, or **every element reports `visible: false`** (`unknown.detail` tallies why — web/server from `state.visibilityReason`: `hidden` / `off-screen` / `occluded` / `no-layout`, e.g. `hidden=1, occluded=2`; mobile: `unmounted=N, off-screen route or otherwise=M`); or (mobile) the viewport is unknown | Re-snapshot once the page has settled; on mobile supply `viewport`. In the all-hidden case whatever IS on screen is not a registered element — on the web SDK, `POST /control/visibility` names the occluder; never read it as a blank page |
| `hit_test_unmeasurable` | (Web/server) No element is visible, and at least one was not measured (`visibilityReason: 'unmeasured'`), so it may be on screen: UNKNOWN, never "not rendered" or a blank page. Or the visible elements leave the page nearly empty (what would otherwise read `CRITICAL` / `critical`), unmeasured ones could fill it, and no other check is critical                                                                                                                                   | Re-snapshot once the page has settled; `POST /control/visibility` lists the ids under `unmeasured`                                                                                                                                          |
| `producer_not_run`      | Zero registered elements and zero registered components — nothing has registered yet                                                                                                                                                                                                                                                                                                                                                                                                      | Wait for the page to load / the UI Bridge provider to mount                                                                                                                                                                                 |
| `app_unreachable`       | (Relay) the browser tab could not be reached and nothing is cached                                                                                                                                                                                                                                                                                                                                                                                                                        | Reconnect the tab                                                                                                                                                                                                                           |
| `producer_failed`       | The snapshot or the analyzer threw; `unknown.detail` names it                                                                                                                                                                                                                                                                                                                                                                                                                             | Retry once, then read the detail                                                                                                                                                                                                            |

Response shape:

```json
{
  "success": true,
  "data": {
    "status": "measured",
    "value": {
      "summary": "OK" | "WARNING" | "CRITICAL",   // worst severity across findings
      "findings": [
        {
          "check": "spatial_coverage",
          "severity": "OK" | "WARNING" | "CRITICAL",
          "detail": "Elements cover 47% of viewport. Left=58%, Right=36%",
          "data": { "coverage_pct": 47, "left_half_pct": 58, "right_half_pct": 36 }
        },
        { "check": "layout_regions",       ... },
        { "check": "element_diversity",    ... },
        { "check": "text_signals",         ... },
        { "check": "interactive_readiness", ... },
        { "check": "visual_anomalies",     ... }
      ],
      "heatmap": [ "....######....", ... ],         // 20 rows of 20 chars each
      "element_count": 184,
      "visible_count": 117                          // visible AND carrying geometry
    },
    "provenance": {
      "producer": { "id": "sdk/page-health", "version": "0.29.0" },
      "observedAt": "2026-09-30T12:00:00.000Z",    // snapshot time
      "evaluatedAt": "2026-09-30T12:00:00.012Z",   // analyzer run time
      "coverage": {
        "considered": 120,                          // visible elements + those with no boolean state.visible
        "measured": 117,                            // ... of which carried geometry
        "unmeasured": [{ "dimension": "geometry", "count": 3, "code": "input_missing" }]
      },
      "confidence": null,                           // a deduction, not an estimate
      "cache": null,                                // no cache
      "source": null
    }
  }
}
```

An `unknown` answer is still `success: true` — it is an answer, not a
transport error:

```json
{
  "success": true,
  "data": {
    "status": "unknown",
    "unknown": {
      "code": "producer_not_run",
      "detail": "the bridge reports zero registered elements and zero registered components — …"
    },
    "provenance": {
      "producer": { "id": "sdk/page-health", "version": "0.29.0" },
      "observedAt": "…",
      "evaluatedAt": "…",
      "coverage": { "considered": 0, "measured": 0, "unmeasured": [] },
      "confidence": null,
      "cache": null,
      "source": null
    }
  }
}
```

`provenance.producer.id` names which implementation answered:
`sdk/page-health` (web SDK: in-page, relay and
`@qontinui/ui-bridge-server`), `sdk-native/page-health` (React Native), `runner/page-health`.

**Heuristics.** Both implementations agree on these thresholds:

| Check                   | Severity rule                                                                                                     |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `spatial_coverage`      | CRITICAL when coverage < 15% OR right < 5% with left > 20%; WARNING when coverage < 30%; otherwise OK             |
| `layout_regions`        | CRITICAL when content region is empty; WARNING when < 3 elements there                                            |
| `element_diversity`     | WARNING when > 5 elements present and _all_ types are navigation-only (button / heading / badge / status-message) |
| `text_signals`          | CRITICAL on any error-phrase match; WARNING on loading / empty-state / CSS-class signal matches                   |
| `interactive_readiness` | WARNING when > 50% of `category: "interactive"` elements are disabled                                             |
| `visual_anomalies`      | WARNING on any zero-size or off-viewport visible element                                                          |

Smoke test:

```bash
curl -sX POST http://localhost:9876/ui-bridge/control/page-health | jq '.data.status, .data.value.summary, (.data.value.findings | length)'
# "measured"
# "OK"
# 6

# Web SDK route (after pairing a browser tab)
curl -sX POST http://localhost:3001/api/ui-bridge/control/page-health | jq '.data.status, .data.value.summary, (.data.value.findings | length)'
# "measured"
# "OK"
# 6
```

The page-health Claude skill (`.claude/skills/page-health/SKILL.md`)
reads the same payload — no transport-aware branching is required.

**The other route in this category is web-SDK only.**
`POST /control/visibility` — the occlusion sweep, reporting which elements
cover which — shares the `diagnostics` category with page-health in
`GET /capabilities`, but the runner does **not** implement it: only
`@qontinui/ui-bridge` does, so it answers against the web SDK's base URL and
not against `localhost:9876`. It is documented with the SDK control endpoints:
[Occlusion Sweep](control-endpoints.md#occlusion-sweep).

## Console & network monitoring

```http
GET /control/console-errors                          # default: error + unhandledrejection only
GET /control/console-errors?level=all                # restore legacy unfiltered shape
GET /control/console-errors?level=error,warn         # comma-separated allow-list
GET /control/console-errors?sinceId=N&limit=M        # cursor form (level filter applies)
GET /sdk/network-requests
```

`console-errors` returns the captured browser-console error buffer.
Each entry has a monotonic `id`.

> **As of this release:** the default response includes only `error`-level
> entries and `unhandledrejection`s (previously: every captured entry
> regardless of level). To restore the legacy unfiltered shape, pass
> `?level=all` or `?level=*`.
>
> The `level` query param accepts a single value or a comma-separated
> allow-list. Recognised values: `error`, `warn`, `unhandledrejection`,
> `info`, `log`, `debug`, plus the wildcards `all` and `*`. Unknown
> values return HTTP 400.

The cursor form (when `sinceId` is present) returns:

```json
{
  "errors": [...],          // entries with id > sinceId, up to limit (level-filtered)
  "nextSinceId": 42,         // pass back as sinceId on the next call
  "droppedCount": 3,         // running total of evictions; growth between
                             // calls means you fell behind the buffer
  "bufferedCount": 250,      // current buffer size (PRE-filter — total)
  "count": 9                 // legacy, still present
}
```

Default limit 50, max 500; buffer capacity 250 by default
(`QONTINUI_UI_BRIDGE_ERROR_BUFFER_CAPACITY` env var to tune).
Without `sinceId`, the response keeps the legacy `{errors, count}`
shape verbatim — only the set of entries inside `errors` is affected
by the level filter.

`sdk/network-requests` is populated when an SDK is connected;
otherwise empty.

## JavaScript evaluation (runner only)

```bash
curl -X POST $BASE/control/page/evaluate \
  -H "Content-Type: application/json" \
  -d '{"expression":"document.title"}'
# -> { "data": { "value": "Qontinui Runner", "type": "scalar" } }
```

Returns the value of the expression. Async expressions are awaited.

`data` is always the one discriminated shape `{ value, type }`, where
`type` is one of `scalar | object | null | undefined | function`. There
is no opt-in and no opt-out — an `unwrap` field on the request is
accepted and ignored, so old callers keep working, but it changes
nothing.

`type` is the load-bearing key, not `value`. An expression evaluating to
`undefined` answers `{ "type": "undefined" }` with **no `value` key at
all** — `value: undefined` is dropped by JSON serialisation — so read
`type` to tell "returned undefined" apart from "returned an empty
object". The direct-eval fallback emits the same shape plus
`source: "direct_eval"`.

**Statement-form expressions return their last value.** A body such as
`var q = 1 + 1; q` is compiled through a guarded transform: the rewritten
body is compiled first and discarded unless it parses. Where the
transform cannot safely find the completion value — a trailing comment,
a semicolon inside a string/template/regex literal, ASI, or a final
block statement — the call degrades to `type: "undefined"` rather than
returning a silently wrong value.

**Static guard:** the evaluator refuses an expression that matches a
prohibited pattern, with HTTP 400 and a `hint` (see "Error envelopes"
below). The structural patterns (code injection, prototype pollution,
cookie access, `window.open`, redirects and reloads, `crypto.subtle`)
apply to every request. The four network patterns (`fetch(`, `XMLHttpRequest`,
`navigator.sendBeacon`, `WebSocket`) apply unless the request sets
`allowNetworkRequests: true`. The runner applies the same guard on both
of its evaluate paths: the frontend handler, and the direct-eval
fallback it takes when its IPC evaluate to the main window fails, which
refuses with the same message and `hint`. Do not work around the guard:
set the flag, or stub the request and trigger it through the UI (see
"Network stubs" above). An agent-issued `page/evaluate` is never user evidence.

### Tauri command errors — JSON.stringify, not String

When you invoke a Tauri command via `evaluate` and wrap the call in a
try/catch, **always serialize the error with `JSON.stringify(e)` and
inspect `e.kind` / `e.message` directly**. The default `String(e)`
returns `"[object Object]"` because Tauri error envelopes (`{kind,
message}` objects) don't have a useful `toString`.

Idiomatic shape that recovers structured errors:

<!-- prettier-ignore -->
```js
"(async () => {                                                 \
  try {                                                          \
    const out = await window.__TAURI__.core.invoke('cmd', args); \
    return { ok: true, result: out };                            \
  } catch (e) {                                                  \
    return {                                                     \
      ok: false,                                                 \
      error: {                                                   \
        kind: e?.kind,                                           \
        message: e?.message,                                     \
        raw: JSON.stringify(e)                                   \
      }                                                          \
    };                                                           \
  }                                                              \
})()"
```

Tauri error envelopes are stable: every command's `Result<_, E>` Err
arm is serialized with `kind` (string discriminant) and `message`
(human-readable). `raw` is a fallback for commands that emit a
non-standard shape. `String(e)` swallowing this loses both fields.

## Components (preferred over button clicks)

```http
GET /control/components
GET /control/component/:id
POST /control/component/:id/action/:actionId
```

⭐ **Prefer component actions over button clicks.** Before driving an
interactive flow by fighting `button-*` element IDs in the snapshot,
list `/control/components`. Features like `zone-profile-picker`,
`zone-layout-picker`, and `terminal-page` register high-level actions
(`load-profile`, `select-layout`, `create-terminal`) that invoke the
React handler directly — no dropdown state dance, no ordering bugs,
and each action exposes a `paramSchema` so you know exactly what to
POST.

### Listing — envelope shape (Direction B)

The list endpoint has two URLs (direct + SDK relay) and they now share
a `data.components` slot. Read from `data.components` in new code.

| URL                                       | Shape (this release)                                                                                                                                                       |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /control/components` (direct)        | `{success: true, data: {components: [...]}, components: [...]}` — top-level `components` is **deprecated** and will be removed next release. Migrate to `data.components`. |
| `GET /sdk/control/components` (SDK relay) | `{success: true, data: {components: [...]}}` — now matches the direct path's `data` slot. Previous shape was `{data: {components: [...]}}` with no `success` field.        |

**Deprecation window: one release.** The top-level `components` mirror on
the direct path is a compatibility shim for existing readers that grew up
on the legacy shape; the next release removes it, leaving a single
canonical reader (`data.components`).

**Rationale.** Object-shaped `data` matches every other rich endpoint in
this doc: `ai/find` returns `data: {found, elementId, element, ...}`,
`console-errors` returns `data: {errors, count, droppedCount, ...}`,
`wait-for-element` returns `data: {found, durationMs, finalState}`, and so
on. Returning a bare array under `data` (as the legacy SDK-relay shape
did) is the odd one out — promoting `components` into an object opens the
slot for future top-level fields (`registration`, `byRoute`, etc.) without
another shape break.

```bash
# Canonical read — works on both URLs
curl -s $BASE/control/components | jq '.data.components | length'
curl -s $BASE/sdk/control/components | jq '.data.components | length'
```

### Route scoping — empty list on a route with no components is expected

`GET /control/components` returns the current contents of the in-memory
SDK registry — every component registered via `useUIComponent` that is
**currently mounted**. There is no cross-route catalogue: when the SPA
navigates, React unmounts the departing route's components, which fires
their cleanup effects and calls `registry.unregisterComponent(id)`. The
arriving route's components register on mount. The endpoint always
reflects "what is mounted right now," scoped to the current route.

**Consequence.** A route that doesn't call `useUIComponent` anywhere
(detail pages, landing pages, modals-only views) returns
`data.components: []` — **this is not a bug or a stale cache.** Confirm
your assumption with two cheap probes:

```bash
# 1. What route is the bridge currently on?
curl -s $BASE/control/snapshot | jq '.data.route'

# 2. Has any route ever registered components in this session?
curl -s $BASE/control/snapshot | jq '.data.registration'
# { totalRegistered: N, everHadRegistrations: true|false, byRoute: {...} }
```

If `everHadRegistrations: false`, no `useUIComponent` call has run in
this session — either the host page has no component coverage, or the
SDK hasn't fully mounted yet. If `everHadRegistrations: true` but
`data.components` is empty on the current route, the registry is
working as designed: navigate to a route that owns components, or use
`/control/snapshot` + `byRoute` to see which routes have coverage.

To drive a component, navigate to its owning route first
(`POST /control/page/navigate {url}` or `POST /control/tab/activate
{tabId}`), then re-list. Components are not addressable across routes
in this build.

### Per-component detail & invocation

```bash
# Invoke
curl -X POST $BASE/control/component/zone-profile-picker/action/load-profile \
  -H "Content-Type: application/json" \
  -d '{"params":{"name":"mobile"}}'
```

Each component detail also includes `actionInvocationPath` templates
and per-action `path` fields — the response itself tells you how to
call it.

### JSON field convention (camelCase)

All `/ui-bridge/apps/*` and `/ui-bridge/control/*` endpoints use **camelCase**
JSON field names. The Rust DTOs derive `#[serde(rename_all = "camelCase")]`
so a typo like `keep_alive_secs` is silently dropped without `deny_unknown_fields`
— and on the register endpoint, _with_ `deny_unknown_fields` (since 2026-05-03)
typos return HTTP 400 with the offending field name in the error envelope.
Example: pass `keepAliveSecs`, not `keep_alive_secs`. `appId`, not `app_id`.
`baseUrl`, not `base_url`. `pageUrl`, not `page_url`.

**The same camelCase convention applies to runner-internal HTTP endpoints**
under `/coordinator/*`, `/terminals/*`, `/sessions/*`, `/plans/*`, and
`/task-runs/*`. Reading the response, expect `liveSessions` not
`live_sessions`, `taskRunId` not `task_run_id`, `assignedSessionId` not
`assigned_session_id`. The Rust struct fields are snake_case; the wire
representation isn't.

### Driving a specific app (transport-agnostic)

```http
POST /ui-bridge/apps/:appId/dispatch
```

When multiple apps are registered with the runner — wrappers, source-
integrated SDK apps, the runner itself — pick the target explicitly.
Body shape: `{action, params}`. Routing is automatic: HTTP-transport
apps go via `reqwest`, WebSocket-transport wrappers go via the
command relay. Returns the dispatched call's result wrapped in
`ApiResponse::success`.

```bash
curl -X POST $BASE/apps/example.com/dispatch \
  -H "Content-Type: application/json" \
  -d '{"action":"ping","params":{}}'
```

Two related per-app affordances on the existing component-action route:

- `POST /sdk/control/component/:id/action/:actionId?app_id=<id>` —
  the optional `?app_id` query param routes the call to that specific
  registered app instead of relying on the active SDK connection.
  Without it, the dispatcher falls back to whichever app
  `state.sdk_connection` currently has installed (the WS-handshake
  path mirrors WS wrappers into that slot automatically, but only one
  at a time).
- `GET /sdk/control/snapshot?app_id=<id>` — same query-param routing
  for snapshot reads against a specific WS-transport app.

### Wait for an app to (dis)appear

```http
POST /ui-bridge/control/wait-for-app
```

Polling primitive that mirrors the `wait-for-element` shape but checks
the registry instead of the DOM. Body: `{appId, transport?, present?,
timeoutMs?, pollMs?}`. Defaults: `present=true`, `timeoutMs=5000`,
`pollMs=100`. Resolves with `{satisfied, elapsedMs, timedOut?, app?}` —
`200` either way; branch on `satisfied`. When `satisfied:true && present:true`,
the response also carries the matched `app` (a `RegisterAppResponse` with the
flattened `DiscoveredApp` fields plus `transport`) so callers can act on
its url/transport without a follow-up `/apps/registered` round-trip.
Disappearance waits (`present:false`) omit `app` since there's no entry
to surface. Useful in scripts that spawn a wrapper and need to know when
it's actually visible to the runner.

### Pinning an entry past the default TTL

`POST /ui-bridge/apps/register` accepts an optional `keep_alive_secs`
field. Default eviction TTL is 30s; entries that explicitly opt in
stay alive longer without sending heartbeats — useful for tests,
scripted injections, and synthetic UI fixtures. Server-side cap is
24 hours; values over the cap return HTTP 400.

## Design audit

```http
POST /ai/design-audit
```

Runs the accessibility / visual audit pass. Requires a style guide to
be loaded first (`design_load_style_guide`). Returns HTTP 400 with a
flat `{success:false, error}` envelope when no guide is loaded.

## Error envelopes (response contract)

Every IPC-backed UI Bridge handler funnels through a single unwrapper
(`wrap_ipc_result`). The wire shape:

- **Success:** HTTP 200 with `{ success: true, data: <result> }`.
- **Soft failure** (operation rejected the request — bad input, missing
  preconditions, element not found, etc.): HTTP 400 with a flat
  `{ success: false, error: "..." }` body. **No nested `data`, no inner
  `success` field.** This is the F2 contract — agents check the outer
  status code and the outer `error` string.
- **Transport failure** (frontend not mounted yet, IPC timeout): HTTP
  503 / 500 with `{ success: false, error_detail: { code, message,
recovery } }` so the caller can branch on whether to retry.

Three high-friction errors carry `hint` objects to short-circuit
trial-and-error:

```json
// element-not-found 404
{
  "success": false,
  "error": "Element not found: foo-btn",
  "hint": { "closestMatches": ["foo-button-0", "fooBtn", ...] }
}

// action-not-allowed
{
  "success": false,
  "error": "Action 'check' not allowed on this element",
  "hint": { "allowedActions": ["click", "focus", "blur", "hover"] }
}

// page/evaluate rejected by the static guard (a fetch without allowNetworkRequests)
{
  "success": false,
  "error": "JS evaluation error: Expression rejected: contains prohibited pattern (\\bfetch\\s*\\()",
  "hint": "Network calls are blocked in page/evaluate unless the request sets allowNetworkRequests: true. To stub a response, POST /control/network/stubs and confirm it with verify-stub; to exercise a real request, trigger it through the UI. An agent-issued page/evaluate is never user evidence."
}
```

`closestMatches` is Levenshtein-ranked, capped at 5, edit-distance ≤ 50%
of element-id length.

The `page/evaluate` hint above is the same for all four network patterns
(`fetch(`, `XMLHttpRequest`, `navigator.sendBeacon`, `WebSocket`); only
the matched pattern in `error` differs. A structural-pattern refusal
carries a generic hint instead.

### Transport-layer error codes

Beyond the soft-failure `error` string, the runner's HTTP transport layer
emits a top-level SCREAMING_SNAKE_CASE `code` for request-level rejections
that never reach a handler — a malformed body, the wrong `Content-Type`, or
an unmatched route. These originate in the axum JSON extractor and the
router fallback (not in an application handler) but are surfaced through the
same canonical envelope, so callers branch on `code` uniformly:

| `code`                   | Meaning                                                                                                 | HTTP  |
| ------------------------ | ------------------------------------------------------------------------------------------------------- | ----- |
| `UNSUPPORTED_MEDIA_TYPE` | Body sent with no (or a non-`application/json`) `Content-Type`.                                         | `415` |
| `INVALID_JSON`           | Body not parseable as JSON (syntax error), or unreadable.                                               | `400` |
| `INVALID_REQUEST`        | Body parsed as JSON but failed to deserialize into the target type (missing/unknown field, wrong type). | `422` |
| `PAYLOAD_TOO_LARGE`      | Body exceeded the configured size limit.                                                                | `413` |
| `NOT_FOUND`              | No route matched the request method + path (router fallback).                                           | `404` |

## Health (Tauri runner)

```http
GET /health
```

Returns runner liveness signals. The fields worth knowing:

- `responsive` — IPC round-trip succeeds (the React side is alive
  enough to acknowledge a ping).
- `ready` — the runner has completed its bootstrap routine.
- `frontendReady` — **derived**, each time `/health` is called, from the
  runner's frontend-state classification: `true` only while that state is
  `Responsive`. It is not a latch, so it can go back to `false` if the
  frontend stops responding.
- `frontendState` — the reason string behind `frontendReady`, for when
  you need to know _why_ it is false rather than just that it is.
- `uiBridgeIpcObserved` — the raw one-way latch: flips `true` the first
  time any UI Bridge IPC response comes back from the React frontend, and
  stays true for the rest of the process lifetime.

Use `frontendReady` to distinguish "Tauri shell is up but the React
app is still loading" from "the app is fully usable." External
pollers spawning a temp runner should wait until `frontendReady: true`
before issuing UI Bridge calls — otherwise the first few requests may
hit the 503 transport-failure path until the React listener attaches.

:::caution Changed contract

`frontendReady` used to _be_ the one-way latch now exposed as
`uiBridgeIpcObserved`. That was wrong in both directions: nothing internal
drove the latch, so it stayed `false` indefinitely on a healthy but idle
runner, and being one-way it stayed `true` through a dead WebView2. A
booting frontend and a hung one were indistinguishable.

If you depend on the old semantics — specifically, "has anyone exercised
the UI Bridge IPC path yet", which is the right gate for a test that must
force a round-trip before probing routes — read `uiBridgeIpcObserved`, not
`frontendReady`.

:::

## Health stream (SSE — supervisor only)

```http
GET http://localhost:9875/health/stream
```

Server-Sent Events stream of supervisor-aggregated health snapshots.
**This endpoint lives on the supervisor (port 9875), not the runner.**
The Tauri runner exposes only the one-shot `GET /health` documented
above.

- **Event name:** `health`. Each non-empty frame is wire-encoded as
  `event: health\ndata: <json>\n\n`.
- **Cadence:** ticks every 3 seconds. The supervisor diffs the JSON
  against the previous tick — if nothing changed, it emits an SSE
  comment (`: keepalive`) instead of a `health` event, so consumers
  only see frames when state actually moved.
- **Keep-alive:** the underlying `Sse` writer also injects a comment
  every 15 seconds via `KeepAlive::interval`. The server does not set
  an explicit `retry:` directive — clients use the EventSource default
  (~3s).
- **Reconnection:** standard `EventSource` auto-reconnect. Because the
  payload always includes the full snapshot (not a delta), a missed
  tick is harmless: the next emitted event is fully self-describing.

Top-level payload fields (sample taken from a live supervisor,
truncated for readability):

```json
{
  "status": "healthy",
  "runner": { "running": true, "pid": 23036, "api_responding": true, "started_at": null },
  "ports": { "api_port": { "port": 9876, "in_use": true } },
  "watchdog": { "enabled": false, "restart_attempts": 0, ... },
  "build": {
    "in_progress": false,
    "available_slots": 3,
    "error_detected": false,
    "last_build_at": "2026-04-26T19:02:29.267175100+00:00",
    "frontend_stale_any": false,
    "lkg": { "built_at": "2026-04-26T19:07:30.711213500+00:00", "source_slot": 0, "exe_size": 243111424 }
  },
  "expo": { "running": false, "pid": null, "port": 8081, "configured": false },
  "supervisor": { "version": "0.1.0", "project_dir": "..." },
  "runners": [
    { "id": "primary", "name": "Primary", "port": 9876, "is_primary": true,
      "running": true, "pid": 23036, "api_responding": true,
      "derived_status": { "kind": "healthy" }, ... },
    { "id": "test-19dcb32b9d2-e", "name": "test-9877", "port": 9877,
      "is_primary": false, "running": true, "api_responding": true,
      "derived_status": { "kind": "healthy" }, ... }
  ],
  "sdkFeatures": ["softNavigate", "snapshotActiveTab", "waitForElement", ...],
  "sdkFeaturesDocUrl": "https://github.com/qontinui/ui-bridge/blob/main/docs-site/docs/api/runner-features.md",
  "buildId": "2026-04-26T18:21:02+00:00"
}
```

The `runners[]` shape mirrors `RunnerInstanceHealth` from
`GET /health` — same fields, same `derived_status` enum
(`healthy` / `degraded` / `errored` / `offline` / `starting`).

**Use cases.**

- **Build-id watcher.** Pair the stream's `buildId` field with the
  `<meta name="build-id">` tag the supervisor injects into every HTML
  serve. When the streamed value diverges from the meta tag, the
  supervisor binary has been rebuilt and the open dashboard tab is
  serving a stale bundle — prompt the user to refresh. The reference
  consumer is the [`useBuildIdWatcher`](../react/hooks-integration.md#usebuildidwatcher)
  hook in `@qontinui/ui-bridge/react`
  (`packages/ui-bridge/src/react/useBuildIdWatcher.ts`), which the
  dashboard's `BuildRefreshBanner` mounts at the root. (The dashboard's
  `BootIdWatcher` is a _different_, unrelated component — it polls
  `/supervisor-bridge/boot-id` to catch a wiped `boot_id`, and does not
  use this hook.)

  This pairing is valid because the supervisor is a real HTTP server: it
  re-injects the meta tag on every serve, so a rebuild+restart under a
  live tab genuinely diverges and a reload genuinely fetches new HTML.
  Do **not** port the pattern to a host where both sides are
  compile-time constants of one process — see the warning on the hook.

- **Live fleet status.** Subscribe to `runners[]` instead of polling
  `GET /runners` every few seconds. The supervisor's background
  health-cache refresher feeds this array, so it carries the same
  `api_responding` / `derived_status` data without the per-tick HTTP
  cost.

Quick smoke-test:

```bash
curl -s -N -m 3 http://localhost:9875/health/stream | head -5
```

## Driving the auth-gated web relay

The runner endpoints above hit a runner directly on `localhost:9876`. The
**production web relay** at `https://qontinui.io/api/ui-bridge/*` is a
different surface: it proxies commands into a browser tab (the operator
co-pilot, the workflow builder, etc.) via the SDK's CommandRelay, and it
is **auth-gated**. An unauthenticated call returns:

```json
// HTTP 401
{
  "success": false,
  "code": "UNAUTHENTICATED",
  "message": "UI Bridge relay requires a valid session token"
}
```

(The gate is `frontend/src/app/api/ui-bridge/[...path]/_auth.ts` in
qontinui-web; it is active when `UI_BRIDGE_REQUIRE_AUTH=1`.) This section
is the repeatable recipe for driving that relay — it replaces the tribal
knowledge of hand-minting a JWT and guessing which tab is live.

### 1. Mint a session bearer (Cognito USER_PASSWORD_AUTH)

The relay accepts an `Authorization: Bearer <jwt>` whose token is verified
along one of two disjoint paths in `_auth.ts`:

- a **Cognito operator bearer** — verified via the backend
  `GET /api/v1/auth/users/me`; resolves a `kind:"user"` principal. **This
  is the path the recipe below uses.**
- a **coord device-JWT** — verified via `GET /api/v1/devices/me`; resolves
  a `kind:"device"` principal scoped to the paired operator's tabs.

Mint the operator bearer with Cognito `USER_PASSWORD_AUTH` in
**`us-east-1`**, using the runner/CI app-client id and the operator
credentials stored in SSM:

| Parameter             | Value / source                                                                     |
| --------------------- | ---------------------------------------------------------------------------------- |
| Region                | `us-east-1`                                                                        |
| Cognito app-client id | `67f2a1a0cmgileob23lniud5t7` (the runner/CI client named in the auth-pairing plan) |
| Auth flow             | `USER_PASSWORD_AUTH`                                                               |
| Username              | SSM SecureString `/qontinui/operator/email`                                        |
| Password              | SSM SecureString `/qontinui/operator/password`                                     |

> **Git Bash note.** SSM parameter names start with `/`, which MSYS will
> rewrite into a Windows path. Prefix the command with `MSYS_NO_PATHCONV=1`
> so the leading slash survives:
>
> ```bash
> MSYS_NO_PATHCONV=1 aws ssm get-parameter \
>   --name /qontinui/operator/email \
>   --with-decryption --query Parameter.Value --output text --region us-east-1
> ```

Inline boto3 helper — reads the creds from SSM and prints a bearer to
stdout. The relay's user path verifies against `/auth/users/me`, which
accepts the Cognito **access token**; print whichever token your backend's
`users/me` accepts (access by default, swap to `IdToken` if your deployment
verifies the id token):

```python
# mint-web-relay-token.py — prints a Cognito bearer for the UI Bridge relay.
#   python mint-web-relay-token.py            # -> AccessToken
# Requires: boto3, AWS creds with ssm:GetParameter + cognito-idp:InitiateAuth.
import boto3

REGION = "us-east-1"
CLIENT_ID = "67f2a1a0cmgileob23lniud5t7"  # runner/CI app-client (per auth-pairing plan)

ssm = boto3.client("ssm", region_name=REGION)
def ssm_get(name):
    return ssm.get_parameter(Name=name, WithDecryption=True)["Parameter"]["Value"]

email = ssm_get("/qontinui/operator/email")
password = ssm_get("/qontinui/operator/password")

idp = boto3.client("cognito-idp", region_name=REGION)
resp = idp.initiate_auth(
    ClientId=CLIENT_ID,
    AuthFlow="USER_PASSWORD_AUTH",
    AuthParameters={"USERNAME": email, "PASSWORD": password},
)
print(resp["AuthenticationResult"]["AccessToken"])
```

```bash
TOKEN="$(python mint-web-relay-token.py)"
```

> **Do not hard-code the client id from this doc into a tenant-specific
> script without confirming it.** The id above is the value recorded in the
> `2026-06-13-copilot-manual-test-harness-auth-pairing` plan for the
> runner/CI client in `us-east-1`. If a deploy rotates it, read the current
> value from your environment rather than trusting this literal.

### 2. Send `Authorization: Bearer` on every call

Every `/api/ui-bridge/*` request — reads and writes — must carry the
bearer. The gate runs **before** route resolution, so a missing or invalid
token yields the same 401 regardless of the path (no route-existence
signal to an anonymous caller).

```bash
BASE="https://qontinui.io/api/ui-bridge"
AUTH="Authorization: Bearer $TOKEN"
```

### 3. `GET /tabs` to find a live co-pilot tab

```bash
curl -s -H "$AUTH" "$BASE/tabs?detailed=true&activeOnly=true" | jq .
```

Response shape (`success:true`, tabs under `data.tabs`):

```json
{
  "success": true,
  "data": {
    "tabs": [
      {
        "tabId": "a78b8a0a-…",
        "url": "https://qontinui.io/co-pilot",
        "pathname": "/co-pilot",
        "title": "Co-Pilot",
        "lastHeartbeat": 1718200000000,
        "isPrimary": true,
        "isDemoted": false,
        "isActive": true
      }
    ],
    "tabActiveWindowMs": 30000
  },
  "timestamp": 1718200000123
}
```

- `?detailed=true` issues a per-tab round-trip so each entry carries the
  live `url` / `pathname` / `title` — that's how you identify the co-pilot
  tab (`pathname` of `/co-pilot`) rather than guessing by id.
- `?activeOnly=true` drops tabs whose heartbeat has gone stale, so you pin
  a tab that won't be swept out from under the next command.
- **Per-user scoping caveat.** The relay filters `/tabs` to the tabs
  _owned by the authenticated principal_ (`X-Caller-User-Id`, spliced by
  the gate from the verified identity). The minted operator MUST be the
  same operator whose browser session opened the co-pilot tab — otherwise
  `data.tabs` comes back empty even though the gate accepted the token and
  a tab is live for a different user.

### 4. Pin the tab with `?tabId=` on subsequent control calls

Carry the discovered `tabId` on every command so the relay routes it to
that exact tab (not the relay's primary-tab fallback):

```bash
TAB="a78b8a0a-…"   # data.tabs[].tabId from step 3

# Read the co-pilot tab's snapshot
curl -s -H "$AUTH" "$BASE/control/snapshot?tabId=$TAB" | jq '.data.route'

# Drive it — e.g. submit the co-pilot prompt
curl -s -X POST -H "$AUTH" -H "Content-Type: application/json" \
  "$BASE/control/component/co-pilot-submit/action/click?tabId=$TAB" \
  -d '{}'
```

`tabId` may be supplied as the `?tabId=` query param (shown), an
`X-UI-Bridge-Tab-Id` header, or a `tabId` body field. An unknown id is
rejected with `code:"TAB_NOT_FOUND"`; a registered-but-stale tab returns
`code:"TAB_STALE"` — re-run step 3 with `activeOnly=true` to refresh.

> **Note on deployed-web restrictions.** Some powerful runner endpoints
> (notably `POST /control/page/evaluate`) are hard-rejected on the deployed
> web surface (`web-forbidden-routes.ts`). Use component actions
> (`/control/component/:id/action/:actionId`) and `/ai/find` to drive the tab,
> not raw `page/evaluate`.

## Multi-instance registry

Endpoints for the runner's view of every other runner that's been
spawned, registered, or saved as a slot.

```http
GET    /runners                       # supervisor-compatible listing
GET    /instances                     # in-memory registered map
POST   /instances/register            # external runner reports in
POST   /instances/{id}/heartbeat      # external runner pulses
DELETE /instances/{id}                # deregister immediately
POST   /instances/purge-stale         # heartbeat-based sweep
```

`GET /runners` merges the primary's self-view, the Postgres
`runner_instances` table, and the in-memory `registered` map into one
list with `running`/`api_responding` flags. The runner UI's
Orchestration Loop and Settings → Runner Instances panels go through
the Tauri command `get_runner_instances` instead, which adds a live
`/status` probe per row and tags each entry with
`source: "configured" | "discovered"`. The HTTP endpoint reflects DB
heartbeat status, the Tauri command reflects current liveness — prefer
the Tauri command when accuracy matters more than cross-process reach.

**Polling cadence is a consumer concern.** Both the HTTP endpoint and
the Tauri command answer on demand — they don't push. The OL panel
re-polls `get_runner_instances` every 5s, the run-status pane every 3s.
External pollers should pick a cadence matched to how stale they can
tolerate the data; under the hood each call costs one DB read plus a
parallel sweep of `/status` probes (1s timeout each, but run via
`join_all` so the wall time is bounded by the slowest single probe).

`DELETE /instances/{id}` reclaims a slot immediately rather than
waiting on `purge-stale` to mark it unhealthy. Returns 200 with
`{removed_in_memory, removed_db}` flags, or 404 if the id wasn't
known on either side. Use this to clean up after a crashed external
runner that didn't get a chance to deregister itself.
