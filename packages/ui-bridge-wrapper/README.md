# `@qontinui/ui-bridge-wrapper`

Runtime library for building UI Bridge **wrapper apps** — tiny apps that
expose a set of semantic actions against a target system (a SaaS API, a
web UI, a running qontinui app) and let the same action code run against
any of four interchangeable transports:

| Kind       | What it does                                         | Typical use           |
| ---------- | ---------------------------------------------------- | --------------------- |
| `api`      | Delegates to user-defined handlers. No browser.      | Direct SDK/REST calls |
| `headless` | Launches Playwright Chromium with no visible window. | CI, background tests  |
| `headed`   | Launches Playwright Chromium with a visible window.  | Local debugging       |
| `live`     | Connects to a qontinui runner over WebSocket.        | Live orchestration    |

See `src/index.ts` for the full exported surface. React helpers ship
under the `./react` subpath so Node-only wrappers don't pay the React
import cost.

## Quick start

```ts
import { createTransport } from '@qontinui/ui-bridge-wrapper';

const transport = createTransport({
  kind: 'headless',
  options: { targetUrl: 'http://localhost:3001/vga/builder' },
});

transport.handlerRegistry.register('login', async (params, ctx) => {
  const { email, password } = params as { email: string; password: string };
  const { page } = ctx as { page: import('playwright').Page };
  await page.fill('#email', email);
  await page.fill('#password', password);
  await page.click('button[type=submit]');
});

await transport.ready();
await transport.dispatch('login', { email: 'a@b.c', password: '...' });
await transport.close();
```

## A live session the runner can capture

The runner's vision routes (`POST /ui-bridge/vision/capture` and the analyze,
OCR and audit routes beside it) frame a WebSocket-transport app by relaying
`getScreenshot` over its socket — and only to an app whose register frame
advertises the `screenshot` capability. A Node process that owns a Playwright
page opts in by handing that page to the live transport:

```ts
import WebSocket from 'ws';
import { createTransport } from '@qontinui/ui-bridge-wrapper';

const transport = createTransport({
  kind: 'live',
  runnerUrl: 'ws://127.0.0.1:9876/ui-bridge/ws',
  appId: 'my-app',
  appName: 'My app', // optional; defaults to appId (the runner requires both)
  options: { webSocketCtor: WebSocket, screenshotPage: page },
});
await transport.ready();
```

`screenshotPage` registers the `getScreenshot` handler and advertises
`screenshot` together, so the advertisement cannot drift from the behaviour.
The reply is `{ screenshot: <base64 png>, width, height }` (CSS pixels); a
capture is bounded at 10 s (`SCREENSHOT_TIMEOUT`, retryable) and a failed one
answers a typed `SCREENSHOT_FAILED`. Without `screenshotPage` the runner refuses
the app as a capture target by name (`FRAME_SOURCE_UNSUPPORTED`).
`registerScreenshotCapture(registrar, page)` registers the same handler on any
other transport that owns a page.

A browser bundle (an extension content script, a page) imports the
**browser-safe** entry `@qontinui/ui-bridge-wrapper/live` instead of the
package root: the root re-exports Node-only transports and cannot load where
there is no `require`. Both entries share one copy of `WrapperTransportError`,
`HandlerRegistry` and `LiveSessionTransport` within a module format, so they
may be mixed in one ESM (or one CJS) program — but not a `require` of one with
an `import` of the other, which load separate copies.

## Package layout

- `src/index.ts` — public surface (transports, helpers, types).
- `src/base-transport.ts` — `BaseTransport` with status/listeners/ready gating.
- `src/handler-registry.ts` — shared action registry used by every transport.
- `src/transports/{api,headless,headed,live}.ts` — the four concrete transports.
- `src/helpers/{retry,auth,schema}.ts` — `withRetry`, `withAuthRefresh`, `paramSchemaOf`.
- `src/react/*` — React hooks (`useWrapperStatus`, `useTransportSelector`) and the default `WrapperAppShell` layout.

Phase 3 of the wrapper plan adds a scaffold CLI on top of this package;
Phase 4 ships reference wrappers that exercise all four transports.

## CLI bins

The package ships three executables. Each resolves the engine bundle
(`@qontinui/ui-bridge/injected/bundle.global.js`) from the wrapper package's
own module tree via the injected transport's `createRequire(import.meta.url)`,
so **they run from any directory once installed** — there is no "must run from
the ui-bridge repo root" coupling. Run via `npx @qontinui/ui-bridge-wrapper`
or a global/dev install:

| Bin                       | What it does                                                                                                                                                                                                                                                                                                                 |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ui-bridge-inject`        | Drive the injected transport against a UI-Bridge-free page (exec one-shot actions, register as a relay tab, or capture frame-and-snapshot pairs — one, or a viewport × DPR × colour-scheme matrix).                                                                                                                          |
| `ui-bridge-login-web`     | Automated web login via the injected transport — drives the full Cognito OAuth redirect chain in one headless tab. Optionally asserts on-page text (`--expect-text`) and screenshots the authed landing (`--screenshot`/`--scroll-to`). Prints one JSON result line; exit 0 = login confirmed AND all expected text present. |
| `ui-bridge-capture-specs` | Log in (same flow) then `goto` + snapshot a set of authed pages, writing one `<slug>.snapshot.json` per page.                                                                                                                                                                                                                |
| `ui-bridge-end-session`   | End a captured session at its issuer: revoke the artifact's refresh token, send the hosted UI's logout, and read back that the token stopped working. No browser. Prints one JSON result line; exit 0 = seen working before and refused after.                                                                               |

Each bin supports `--help`.

The injected runtime records the history and metrics of the actions it runs (the
newest 1000, in page memory only). `ui-bridge-inject --no-metrics`, or the
`metrics: false` transport option, turns that off.

> **Version floor:** the bins exist only at `@qontinui/ui-bridge-wrapper` **>= 0.4.0**
> (the `scripts/` predecessors were deleted in the same release). A pin or cached
> npx resolution below that yields `command not found: ui-bridge-login-web` —
> upgrade rather than hunting for the bin. Also note: since 0.4.1 an explicit but
> EMPTY `--pages` errors (exit 2) instead of silently capturing the default page
> set, and (0.4.2) an empty `--success`/`--url` value is rejected rather than
> matching every landing page.

### Prerequisites for the browser-driving bins

`ui-bridge-inject`, `ui-bridge-login-web`, and `ui-bridge-capture-specs` all
launch Chromium via the injected transport, which dynamically imports
`@qontinui/ui-bridge-headless` (it carries `playwright` as a real dependency).
When installing the wrapper standalone you must therefore also:

1. Install the optional `@qontinui/ui-bridge-headless` peer alongside it, and
2. Run `npx playwright install chromium` once (or point `PLAYWRIGHT_BROWSERS_PATH`
   at an existing Chromium download).

> **A bare `npx @qontinui/ui-bridge-wrapper …` does NOT install peers** — it
> fetches only the wrapper, so the dynamic `import('@qontinui/ui-bridge-headless')`
> dies with `ERR_MODULE_NOT_FOUND`. For a zero-install one-off, name every package
> with `-p` so npx stages them together:
>
> ```bash
> npx -y \
>   -p @qontinui/ui-bridge-wrapper \
>   -p @qontinui/ui-bridge \
>   -p @qontinui/ui-bridge-headless \
>   -p playwright \
>   ui-bridge-login-web \
>   --url "https://qontinui.io/login?next=%2Fbuild%2Fworkflows" \
>   --success /build/workflows
> ```
>
> (Still run `npx playwright install chromium` once for the browser binary.) The
> bare-bin examples below assume a local/global/dev install where the peer is
> already on the module path.

Credentials for the login/capture bins come from `--email`/`--password` or the
env vars `UIB_LOGIN_EMAIL` / `UIB_LOGIN_PASSWORD`. `ui-bridge-login-web` also
takes `--password-stdin` (since 0.16.0), which reads the password from stdin —
`ui-bridge-login-web --email "$E" --password-stdin <<<"$PASS"` — so it is in
no argv and no environment, which matters for a `--keep-open` process that
stays alive for the whole run. Exactly one trailing newline is stripped, and
`--password` with it is refused. Git Bash callers should
prefix `MSYS_NO_PATHCONV=1` so a leading-slash `--success` / path value is not
rewritten into a Windows path before the bin sees it.

```bash
# log in and confirm the authed landing is /build/workflows
ui-bridge-login-web \
  --url "https://qontinui.io/login?next=%2Fbuild%2Fworkflows" \
  --success /build/workflows

# log in, land on /operations, assert the gates panel rendered, screenshot it
ui-bridge-login-web \
  --url "https://qontinui.io/login?next=%2Foperations" \
  --success /operations \
  --expect-text "option2-actions-outage-drill,metric_threshold" \
  --screenshot out.png

# capture the default admin coord pages
ui-bridge-capture-specs --out ./spec-capture
```

### Ending a captured session

`--storage-state-out` writes a refresh token to disk, and deleting the file does
not end that session. `ui-bridge-end-session` does. It needs no browser and none
of the peers above:

```bash
ui-bridge-login-web --url "https://qontinui.io/login" --storage-state-out auth.json
# ... drive pages with ui-bridge-inject --storage-state auth.json ...
ui-bridge-end-session --storage-state auth.json
```

| `refresh_token` | Exit | Meaning                                                                                                                               |
| --------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `revoked`       | 0    | The token worked before the revoke and is refused after it.                                                                           |
| `valid`         | 3    | The token still works.                                                                                                                |
| `unknown`       | 4    | Nothing settled it, or the artifact holds no refresh token. `reason` says which.                                                      |
| `refused`       | 5    | The issuer refuses the token, but this run never saw it work. A wrong token reads the same way, so this is not reported as `revoked`. |

A usage error exits 2. The exit code is about the refresh token only. The hosted
UI accepted the logout if `hosted_logout.redirects_to_logout_uri` is true and
`cookies_sent` is not empty; whether its server ended that session is not
measured. Delete `auth.json` only after exit 0 and an accepted logout. If only the
logout failed, run it again: it then exits 5, which is expected once an earlier
run said `revoked`. The access and ID tokens already issued stay usable until they
expire; `residue.bearer_exp` names when.

`--check` only reads, and answers `refused` once a session has ended. If the
issuer rotates refresh tokens, even that read uses the stored token up and ends
the session, and `rotation_detected` says so.

The issuer must be a Cognito-style hosted UI (`/oauth2/token`, `/oauth2/revoke`,
`/logout`). For an app other than qontinui.io pass it with `--hosted-ui`, and add
`--client-id` when the stored bearer does not name exactly one client.

### Reading and acting on one element (`ui-bridge-inject` exec mode)

Exec mode (`--exec` / `--exec-stdin`) reads and acts on single elements through
the injected runtime's in-page dispatcher, the same one the relay drives, with
no relay call:

```bash
# read one element, click it, read its state again
ui-bridge-inject --url http://127.0.0.1:3000/ \
  --exec 'getElement {"id":"open"}' \
  --exec 'executeElementAction {"id":"open","request":{"action":"click"}}' \
  --exec 'getElementState {"id":"open"}'
```

- `getElement {"id":"<id>"}` answers one element as a snapshot carries it:
  identity (`id`, `type`, `tagName`, `label`, `role`, `accessibleName`),
  `state`, box (`bbox`, `visible`) and `actions`, the same object as the
  matching `getControlSnapshot` element, redaction included.
  `{"elementId":"<id>"}` is accepted too; given both, they must name the same
  element. Nothing settles first, so run `waitForSelector` before it for a
  settled read. Beside the id it tolerates, and ignores, `settleTimeout` and
  `skipSettle` (it does not settle), `targetTabId`, and the WebSocket
  protocol's `includeState` (the state is always included); any other key is
  refused with `INVALID_REQUEST`. An unknown id, or one whose DOM node is gone,
  is a returned `ELEMENT_NOT_FOUND` (an `error` line and exit 1), never a
  `null` result.
- `getElementState {"id":"<id>"}` answers the state alone. It reads `id` only,
  and an unknown id is a thrown error (`HANDLER_ERROR`).
- `executeElementAction {"id":"<id>","request":{"action":"click"}}` acts on one
  element. `request` holds the verb and the fields it reads (`value`, `text`,
  `clear`, `params`, `fromSnapshotId`, …). Two other spellings are accepted:
  `elementId` in place of `id`, and a flat payload such as
  `{"id":"<id>","action":"type","text":"hi"}`, which, minus `id` / `elementId`,
  _is_ the request. No key _beside_ a `request` object is silently dropped: a
  top-level `action` or request field there must equal the same field inside
  `request` (an agreeing duplicate is accepted); one that is only at the top
  level, or at both levels with different values, is refused, and so are an
  `id` and an `elementId` that name different elements. The dispatcher keys
  stay allowed at the top level. The request fields themselves (the keys
  inside `request`, or every key of a flat payload but the id) reach the
  action as sent, so a misspelt one there (`txt` for `text`) is not caught.
  Every refused shape is a returned `INVALID_REQUEST` (an `error` line and
  exit 1, never a thrown `TypeError`) whose message names the canonical shape
  `{"id":"<elementId>","request":{"action":"<action>", …}}` and both accepted
  spellings, and names keys and the kinds of values, never a value, with one
  exception: an `"id"` and an `"elementId"` that disagree are both named (they
  are the element ids the caller sent, and naming both is what makes the
  conflict diagnosable); `error.details` adds `expectedPayload` and
  `receivedKeys`. A well-formed payload with an unknown verb is refused with
  `UNSUPPORTED_ACTION`, naming the accepted verbs.

These need `@qontinui/ui-bridge` 0.47.0 or later, the first injected runtime
that serves `getElement` and the payload grammar. Against an older one,
`getElement` fails with `Unknown command action: getElement`, a flat
`executeElementAction` throws a `TypeError`, and an `elementId` one answers
`Element undefined not found`.

**Checks and the exit code.** `aiAssert`, `aiAssertBatch`, `assert_element`,
`expectElement` and `visionAssert` answer with a verdict on the page. One that does
not pass puts an `error` beside its unchanged `result`, and the process exits 1:

| `error.code`        | Meaning                                                                                                                       |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `ASSERTION_FAILED`  | The page is not what the check expects.                                                                                       |
| `ASSERTION_UNKNOWN` | Nothing was compared: element not found or not measurable, an empty list of checks or `spec`, or an answer without a verdict. |

```bash
ui-bridge-inject --url http://127.0.0.1:3000/ \
  --exec 'aiAssert {"target":{"idPattern":"send"},"type":"hasText","expected":"Send"}' \
  || echo 'the page is not as expected'
```

`aiAssert`, `aiAssertBatch` and `expectElement` answer `failed`, not `unknown`, for
an element they cannot find. Reports and queries (`evaluateQuality`, `verifyNetworkStub`, …) are
not checks and never set the exit code by what they find. An idle wait ends after
a streamed answer's last word; its rules are in the
[cookbook](../ui-bridge/COOKBOOK.md#wait-until-the-page-is-done-waitforidle).

**Recording the traffic.** `--record-har <file>` writes the page's requests and
answers to a HAR file when the browser closes. It holds cookies, tokens and answers
in the clear. The file is `0600` and a directory it creates is `0700`; an earlier
recording there is replaced. Keep it out of version control.

### Frames, device pixel ratio and the capture matrix (`ui-bridge-inject`)

`--screenshot <path>` captures a PNG frame **in lockstep** with every
`getControlSnapshot` action: snapshot, frame, snapshot again, retried until the
two snapshots agree on every element's box. The action's output line gains a
`frame` object whose every field is read off the page or the PNG at capture time
— `width`/`height`, `devicePixelRatio`, `cssViewport`, `colorScheme`,
`capturedAt` and `lockstep: {verified, attempts, changedElements}` — never
copied from the flags. `{n}` in the path's file name becomes the action's
1-based position and is required when a run takes more than one snapshot (a
`{n}` in a directory name is refused). A frame that cannot be produced leaves
`"frame": null` plus `"frameError": {code, message}` (the snapshot still
stands) and the process exits 1.

A frame is **raw pixels** of the page: `data-bridge-redact` masks elements in
snapshots and over the relay, never in a screenshot, so a frame shows whatever
the page showed — including anything an authenticated session displays.
Directories created for frames (and the capture matrix's snapshots) are
`0700` and every file `0600`.

`--dpr <n>` and `--color-scheme <dark|light>` set the browser context's
`deviceScaleFactor` and `prefers-color-scheme`, and the page is checked after
launch: one that reports anything else fails with `EMULATION_NOT_APPLIED`
rather than being measured as if it had applied. (Chromium's
`--force-device-scale-factor` passed through `--launch-arg` does **not** reach
the page — Playwright's viewport emulation overrides it.) Needs
`@qontinui/ui-bridge-headless` with `deviceScaleFactor`/`colorScheme` support
(0.6.0 or later).

```bash
# one frame at a Retina DPR in dark mode, paired with its snapshot
ui-bridge-inject --url http://127.0.0.1:3000/ --viewport 1280x720 --dpr 2 \
  --color-scheme dark --screenshot ./frame.png --exec 'getControlSnapshot {}'

# every combination: 2 breakpoints x 2 schemes x 2 DPRs = 8 cells
ui-bridge-inject --url http://127.0.0.1:3000/ --capture-matrix ./matrix \
  --viewport 390x844,1280x720 --color-scheme light,dark --dpr 1,2
```

`--capture-matrix <dir>` runs the plan (`--exec`/`--exec-stdin`, default one
`getControlSnapshot {}`) once per combination in a fresh browser context and
writes `<dir>/<cell>/frame-<n>.png`, `snapshot-<n>.json` and `results.ndjson`,
plus `<dir>/matrix.json`: the URL, the producer and its version, the axes, the
plan and every cell's requested values, status (`captured` / `incomplete` /
`failed`) and pairs with their frame provenance. An action that failed, or a check
that did not pass, makes its cell `incomplete`, and the run exits 1. An axis left out stays at the
browser default and says so in the cell id (`390x844_dpr-default_dark`). The
directory must be empty or not exist yet: a non-empty one is refused before any
browser launches, and is never cleared. `--viewport` sides are at most 8192 CSS
pixels.

### HAR and video recording, service workers and routes (`createTransport` headless/injected)

The `headless`, `headed` and `injected` transports pass four options to
`@qontinui/ui-bridge-headless`'s browser context: `recordHar` (Playwright's
`recordHar` shape, unchanged), `recordVideo` (`{ dir, size?, … }`; the
launcher records at the viewport size when `size` is unset),
`serviceWorkers: 'allow' | 'block'`, and `initRouter(context)`, which runs
before the first page exists so a `context.route('**/*', …)` it installs
catches the first document request. The HAR and the video are complete once
`transport.close()` resolves. A launch that fails inside the launcher writes no
HAR, but a `ready()` that fails after the launch (an emulation refusal, an
injected-runtime wait) can still leave a complete archive, so a missing file is
not how to tell that `ready()` failed. A malformed value fails construction
with `INVALID_CONFIG`, and a headless peer older than 0.8.1 (the four came in
ui-bridge#381 as 0.8.0, which never reached npm) ignores all four, so the transport then fails `ready()` with
`CONTEXT_OPTIONS_NOT_APPLIED` and closes the browser it opened.
`serviceWorkers: 'allow'` alone is exempt, since it is Playwright's default.
They have no CLI flags: `initRouter` is a function.

```ts
const transport = createTransport({
  kind: 'injected',
  options: {
    targetUrl: 'https://example.com/',
    recordHar: { path: './capture.zip', content: 'attach', mode: 'minimal' },
    serviceWorkers: 'block',
  },
});
await transport.ready();
// …
await transport.close(); // the HAR is written
```

### Candidates in situ: the media override, a slow network and a timeline

The injected runtime serves the SDK's `mediaOverride` dev control, so a
candidate image can be judged in the slot it is meant for, then removed:

```bash
ui-bridge-inject --url http://127.0.0.1:3000/ --throttle slow-3g --no-cache \
  --exec 'mediaOverride {"slotId":"hero","src":"http://127.0.0.1:8080/cand.png"}' \
  --exec 'captureTimeline {"dir":"./tl","frames":6,"intervalMs":200,"reload":false}' \
  --exec 'mediaOverrideRestore {}' --exec 'mediaOverrideList {}'
```

`mediaOverride` answers only after the browser decoded the candidate and its
`currentSrc` names it (inside a `<picture>` every `<source srcset>` is replaced
too); one it cannot confirm is rolled back and fails the step.
On Chromium 158 a candidate URL the document already decoded is served with no
request, even under `--no-cache` (Chromium 147 refetched it); only a new URL or
a reload reaches the network. A candidate a timeline (or `captureTimeline`'s
`during`) should observe ARRIVING therefore needs a URL that document has not
decoded, such as a per-candidate query string (`cand.png?2`).
A `loading="lazy"` slot is loaded eagerly while overridden, so an offscreen one
still decodes. `mediaOverrideRestore` puts every attribute back and verifies
what the browser then RENDERS (the slot's `currentSrc` back on an original URL,
or the computed `background-image` off the candidate): only `verified: true`
with `status: "restored"` is a clean restore, and `restored_with_drift` (the app
rewrote a value meanwhile) or `verified: false` is an unknown one.
`mediaOverrideList` returning `active: []` proves nothing is still overridden.
`--throttle <slow-3g|fast-3g|latency=<ms>,down=<kbps>,up=<kbps>>` applies CDP
network emulation once the page is ready (it persists across a reload) and
`--no-cache` disables the HTTP cache (not the document's in-memory image cache:
on Chromium 158 a URL the page already decoded is answered at once, throttle or
not, so give a repeated `mediaOverride` candidate its own URL, e.g.
`cand.png?2`); what Chromium accepted is stamped as `network` on timeline
results, matrix cells and the relay info line.
`captureTimeline` screenshots the page `frames` times, `intervalMs` apart, each
frame stamped with its offset; `"reload":true` starts the clock at a fresh
navigation commit (the loading-to-loaded timeline) and waits for the runtime to
settle again. Frame 1 of a reload is the first frame the page produced after
the commit. Right after it the new document can have no compositor frame yet,
and Chromium refuses the screenshot (`Unable to capture screenshot`), so frame 1
retries that refusal every 16 ms until `readyTimeoutMs` (default 30000) after
the commit. A frame's `offsetMs` is when the screenshot that produced it was
requested, so a frame 1 that had to wait reads tens of milliseconds, not 0, and
a frame that took more than one attempt carries `attempts`. Under `--throttle`
that first frame can still be the previous document's held frame; `offsetMs`
dates it either way. Every other frame retries the same refusal only while the
retry falls due before the next frame's due time (`"intervalMs":0` is one
attempt), so retries never take a later frame's slot; an attempt still under
way when the next frame falls due delays it by what is left of that attempt, as
any slow screenshot does. No other error is retried; a frame still refused at
its deadline carries `error` and fails the step. `"during":{"action":"mediaOverride","payload":{...}}` runs the
override concurrently with the frames, so the timeline shows the candidate
arriving (under `--throttle`, its slow-network load) while the override still
confirms decode before it answers. In `--capture-matrix` a relative `dir` lands
in each cell's directory.

### Text hidden for one frame: text over images on real pixels

A snapshot from the injected runtime holds a page's headings, paragraphs and other
static text as content rows, beside its controls and media, so this measures a hero's
own heading as well as a link laid over it. Content rows do not count toward settle:
a `<h1>Loading…</h1>` splash is not the page having arrived. They do reach every
analyzer that reads the snapshot, so a layout check can report text it could not see
before: python.org's layout criticals went from 1 to 4 on upgrading. At most 500 are
registered, with headings and prose ahead of table cells and list items within a
seed pass; nothing evicts a row already held, so text mounted after the cap is full
gets none.

The injected runtime also serves the `textVisibility` dev control, which makes
every glyph on the page transparent for one frame and then restores the page
exactly. Frame A (normal) and frame B (text hidden) against one snapshot differ,
inside each text element's box, exactly where its glyphs paint, and frame B
shows what they sit on:

```bash
ui-bridge-inject --url http://127.0.0.1:3000/ --screenshot './frames/frame-{n}.png' \
  --exec 'getControlSnapshot {}' \
  --exec 'textVisibility {"hidden":true}' --exec 'getControlSnapshot {}' \
  --exec 'textVisibility {"hidden":false}'
```

Hiding writes inline `!important` values on every element: `color`,
`-webkit-text-fill-color` and SVG text `fill` go transparent, `text-shadow`
goes `none` and transitions are switched off, so frame B is never caught
mid-fade. Paint that only followed the text colour (a `currentColor` border or
icon) is pinned to the colour it had, so only glyphs change. `{"hidden":false}`
writes every `style` attribute back byte for byte (`restore.verified: true`),
without the text fading back in; a TTL (`ttlMs`, default 30000) restores the
page by itself if the run dies.

A restore that is not verified says why, with one field per cause, and
`verified` is computed from those fields alone:

| Field                                      | Set when                                                                                                                                                                                             |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `driftCount`                               | the app changed a property this control owns after the hide last re-asserted it; it is left as the app set it (a change the hide already re-asserted over is adopted and restored, and is not drift) |
| `mismatchCount`                            | a style the restore wrote did not read back as recorded                                                                                                                                              |
| `sheetStillAdopted`                        | the pseudo-element stylesheet is still adopted in a root the hide put it into                                                                                                                        |
| `sheetStillHasRules`                       | the pseudo-element stylesheet could not be emptied, so every root still listing it keeps its rules                                                                                                   |
| `untrustedMarkers` / `unrestorableMarkers` | a copy of a hidden element carried a marker the control cannot vouch for, or one with no usable original                                                                                             |

So a restore with `driftCount` non-zero and every other cause field present
and clear is drift alone: the page's own change, with everything the hide wrote
taken back. `mismatchCount`, `sheetStillAdopted` and `sheetStillHasRules` can
be missing from a reply. An SDK version that predates them does not send them,
and the current one can pass such a restore on: a show with nothing hidden
hands back the page's last restore as it is, and another copy of the SDK in the
same page (an older app bundle beside the injected runtime, say) may have made
it. Treat a missing field as unknown, not as clear.

#### Sourcing credentials from SSM (qontinui operators)

The bins read credentials from env / flags only — they intentionally do **not**
embed any SSM lookup, since `@qontinui/ui-bridge-wrapper` is a general-purpose
package. Operators with access to the operator parameters can populate the env
vars before invoking a bin. On this fleet `aws` resolves under PowerShell (the
git-bash profile diverges), so prefer the PowerShell form:

```powershell
$env:UIB_LOGIN_EMAIL    = (aws ssm get-parameter --name /qontinui/operator/email    --with-decryption --region eu-central-1 --query Parameter.Value --output text)
$env:UIB_LOGIN_PASSWORD = (aws ssm get-parameter --name /qontinui/operator/password --with-decryption --region eu-central-1 --query Parameter.Value --output text)
```

```bash
# bash equivalent (only where `aws` is on PATH for this shell)
export UIB_LOGIN_EMAIL="$(aws ssm get-parameter --name /qontinui/operator/email --with-decryption --region eu-central-1 --query Parameter.Value --output text)"
export UIB_LOGIN_PASSWORD="$(aws ssm get-parameter --name /qontinui/operator/password --with-decryption --region eu-central-1 --query Parameter.Value --output text)"
```
