# Framework Support

UI Bridge ships **one** framework binding — React — plus an **injected mode**
that drives any page at all, including one built with a framework UI Bridge has
never heard of and one that ships zero UI Bridge code.

There are no Vue, Angular or Svelte adapter packages. Framework coverage beyond
React comes from injected mode, not from a per-framework plugin.

| Situation                                                         | Use                                                                                                                                 |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Your app is React (web)                                           | [`@qontinui/ui-bridge/react`](../react/provider.md)                                                                                 |
| Your app is React Native                                          | [`@qontinui/ui-bridge-native`](../guides/mobile.md), the only entry point with [device pairing](../guides/mobile.md#device-pairing) |
| Any other framework, or no framework, or an app you cannot modify | **Injected mode** — below                                                                                                           |
| You are driving from outside the browser                          | The HTTP + WebSocket API, which is language-agnostic                                                                                |

## Injected Mode

Injected mode gets its element registry from the **DOM itself** rather than
from annotations the app author added. A driver injects the runtime bundle
before the page's first paint; the bundle scans the DOM for interactive
elements, media and text content, registers each one, and keeps the registry
live through a `MutationObserver`. From there the same semantic engine embedded
apps use — find by label / text / role / type, click / type / clear / focus,
snapshot, state read — works against a page that knows nothing about UI Bridge.

What the scan registers, and the limits on it:

- **Interactive elements** — buttons, links, inputs, `details > summary`, and
  anything with an interactive role, a `tabindex` other than `-1`,
  `contenteditable="true"`, an `onclick` attribute, `data-ui-element` or
  `data-testid`. These carry actions. A `data-testid` alone is enough, so a
  heading or a `div` that carries one gets an interactive row.
- **Media** — `img`, `svg` outside a `button`, `video`, `canvas` and
  `[role="img"]`, at
  most 200 rows, as `useAutoRegister`'s default. Background images are not
  registered.
- **Content** — headings, paragraphs, list items, table cells and the rest of
  `CONTENT_NON_ROLE_SELECTORS` plus the `CONTENT_ROLES` role tokens, at most
  500 rows, registered through the same `registerContentInRegistry` the React scanner uses, so a heading gets one id
  in either runtime. Within a pass, headings and prose are seeded before list
  items, table cells and code, so the cap binds on bulk content first. Nothing
  evicts a row already held: a heading that mounts after the cap filled gets no
  row. Content rows have no actions. Under `observeAndSeed` (and so in the
  bundle), a content row that later becomes interactive (a `<th>` given a
  `tabindex`) is promoted to an interactive row on the next re-seed and keeps an
  authored `data-content-id`, numbered only if another row already holds it. A
  repeated one-shot `seedRegistryFromDom` call with no `tracked` map does not
  promote; it adds a second, numbered interactive row beside the content row.
  `data-ui-bridge-content` is not read here, and text in a plain `div` matches no
  content selector.
- **Duplicate ids** — two elements deriving one id become two content rows, the
  later one numbered (`heading-2-featured`, `heading-2-featured-2`). An authored
  `data-content-id` is not numbered when a content row is registered; the later
  element gets no row.
- **Redaction** — inside a `data-bridge-redact="true"` boundary no element text
  reaches a content row's id, label, content or `stableTextPrefix`.

### The Prebuilt Bundle

The runnable artifact is a single IIFE:

```
@qontinui/ui-bridge/injected/bundle.global.js
```

Inject it as an init-script so it runs at `document_start`. With Playwright:

```typescript
await context.addInitScript({
  path: require.resolve('@qontinui/ui-bridge/injected/bundle.global.js'),
});
```

The bundle installs its API on `window.__uiBridgeInjected`:

```typescript
import type { InjectedRuntimeApi } from '@qontinui/ui-bridge/injected';

declare const runtime: InjectedRuntimeApi;

runtime.ready; // registry populated, execute() will resolve elements
runtime.settled; // DOM went quiet after content appeared — gate here
runtime.settledByTimeout; // settle was forced by the hard cap, not by quiet
runtime.expectSatisfied; // the settle gating condition was actually met
runtime.expectSelector; // the CSS gate in effect, or null
runtime.elementCount; // interactive and media elements in the registry commands read (content rows excluded)
runtime.registrySource; // which registry that is: 'injected' (seeded from the DOM) or 'page' (the page's own provider)
runtime.version; // SDK version the bundle was built from
runtime.dispose(); // tear the runtime down: observer, settle timers, relay, capture; idempotent
```

`dispose()` also removes `window.__uiBridgeInjected`, so a later injection installs a fresh runtime instead of finding a stopped one. Call it when a page or test case is done with the runtime; a relayed command that arrives afterwards runs against whatever runtime (if any) is then on `window`.

Gate your first read on `settled`, not `ready`. On a client-rendered SPA the
registry is empty at `ready` and fills in as the app paints:

```typescript
const state = await runtime.whenSettled(15_000);
// { settled, elementCount, settledByTimeout, expectSatisfied, registrySource }
```

On a page that mounts its own `UIBridgeProvider`, that provider's registry
replaces the seeded one, and commands read it from then on. `settled` then
returns to `false` until the new registry holds elements and has gone quiet. A
server-rendered page can go quiet before it hydrates, so when you know the page
has a provider, set `expectPageRegistry` (below): the runtime then does not
settle before that provider's registry has.

A result with `settled: true`, `settledByTimeout: true` and
`expectSatisfied: false` means the expected content never appeared inside the
cap. Treat that as blocked or unverified — not as a clean settle.

Content rows do not count toward `elementCount`, nor toward settle's default
gate (`elementCount > 0`). A `<h1>Loading…</h1>` splash with no `data-testid`
therefore does not read as the page having arrived, and a page of static text
with nothing interactive or media on it keeps its BLOCKED answer. When
`expectSelector` is set, the selector decides the gate instead, and a content
element that matches it does satisfy settle. `elementCount` counts every
non-content row in the registry, not only the rows the seeder added.

### Driving It

`execute(action, payload)` runs a relay command against the seeded registry —
the identical dispatcher embedded apps use, so the action vocabulary is the
same:

```typescript
await runtime.execute('clickByText', { text: 'Sign in', exact: true });
await runtime.execute('typeInto', { label: 'Email', text: 'user@example.com' });
await runtime.execute('clickBySelector', { selector: 'button[type=submit]' });
await runtime.execute('getControlSnapshot');
await runtime.execute('find', { role: 'button', text: 'Sign in' });
```

From a Playwright driver that is a `page.evaluate` away:

```typescript
await page.waitForFunction('window.__uiBridgeInjected?.settled === true');

const result = await page.evaluate(() =>
  window.__uiBridgeInjected!.execute('clickByText', { text: 'Sign in' })
);
```

### Configuring It

Inject `window.__uiBridgeInjectedConfig` as a sibling init-script _ahead_ of the
bundle:

```typescript
import type { InjectedRuntimeConfig } from '@qontinui/ui-bridge/injected';

const config: InjectedRuntimeConfig = {
  // Quiet window (ms) with no re-seed before the runtime declares itself
  // settled. Default 500.
  settleQuietMs: 500,
  // Hard cap (ms) after which it settles regardless of ongoing mutations.
  // Default 10000.
  settleTimeoutMs: 10_000,
  // Don't settle until this selector matches — use it when the control you
  // care about mounts lazily after unrelated chrome. A malformed selector is
  // ignored rather than throwing.
  expectSelector: '#login-form',
  // The page mounts its own UIBridgeProvider: settle only on its registry.
  // Default false.
  expectPageRegistry: true,
  // Action history and metrics for the driver's own actions. Default true.
  metrics: true,
};

await context.addInitScript((cfg) => {
  window.__uiBridgeInjectedConfig = cfg;
}, config);
```

Adding a `uiBridgeBase` to that config switches the bundle from direct-drive to
**relay mode**: it registers as a tab against your bridge server and becomes
drivable through the standard `/control/*` plane, exactly like an embedded app.

```typescript
const config: InjectedRuntimeConfig = {
  uiBridgeBase: 'https://example.com/api/ui-bridge',
  authToken: process.env.UI_BRIDGE_TOKEN,
  appId: 'legacy-admin',
  appName: 'Legacy Admin',
};
```

### Action History And Metrics

The runtime records the actions it runs, so `getActionHistory` and `getMetrics`
answer, and an error snapshot lists the recent actions. This is on by default.

- **What is kept:** only what the `action:*` events carry: the target id, the
  action verb or declared action id, the verdict, the duration, the timestamp,
  the failure code and an allowlisted element-state projection. No params, result
  or error text.
- **Retention:** the newest 1000 entries, in page memory only. They are gone on
  navigation, reload or `dispose()`. Nothing is written to storage, or sent
  anywhere unless a caller reads it.
- **Off switch:** `metrics: false` in the config above, `metrics: false` in the
  `injected` transport's options, or `ui-bridge-inject --no-metrics`. Both reads
  then refuse with `METRICS_UNAVAILABLE`, and a snapshot's `recentActions` is
  `null`.

The two reads also refuse once another registry has replaced the runtime's global
one, as an app's provider that mounts after injection does: the runtime would see
none of the later actions. See
[No Metrics Collector](../api/render-log-endpoints#no-metrics-collector).

### Pinning The Tab

By default each document resolves its own per-tab id. A driver that needs one
stable identity across navigations, including a hop to another origin such as an
OAuth sign-in, pins it with `tabId`. A loopback runner cannot bind a pinned tab
to an origin, because the tab leaves that origin by design. Publish a `tabKey`
next to the pin and the runner binds the tab to the key instead:

```typescript
import { randomBytes } from 'node:crypto';

// Generate once per launch, keep it in the driver process, and publish the
// same value on every document.
const tabKey = randomBytes(32).toString('base64url');

const config: InjectedRuntimeConfig = {
  uiBridgeBase: 'http://127.0.0.1:9876/ui-bridge',
  tabId: 'agent-login-flow',
  tabKey,
};
```

The relay client sends the key as `X-UI-Bridge-Tab-Key` on the command stream,
the result POST and the heartbeat. It sends the key **only** when `uiBridgeBase`
resolves to a loopback host (`localhost`, `127.0.0.1` or `[::1]`), so a remote
relay never sees it. The key lives only in the injected global and is never
written to `sessionStorage`. A page that learns the pinned id therefore still
cannot attach as that tab.

`ui-bridge-inject --tab-id` does all of this for you. A document with an opaque
origin, such as the `about:blank` page a browser opens before the first
navigation, makes no relay requests at all. The runner would refuse them, and
the real document starts its own client.

## Building On The Pieces

If you are writing your own tooling rather than using the bundle, the same
building blocks are exported from `@qontinui/ui-bridge/injected`:

```typescript
import {
  seedRegistryFromDom,
  observeAndSeed,
  bridgeAccessOver,
  startRelayClient,
  resolveTabId,
} from '@qontinui/ui-bridge/injected';
import { UIBridgeRegistry } from '@qontinui/ui-bridge';

const registry = new UIBridgeRegistry();

// One-shot scan: register every interactive, media and content element under `root`.
const { registered, total } = seedRegistryFromDom(registry, document.body);

// Or keep it live — re-seeds on DOM mutation, unregisters removed nodes,
// and returns a disconnect function.
const disconnect = observeAndSeed(registry, document.body, {
  debounceMs: 100,
  // elementCount is the registry's interactive and media count; content rows are excluded.
  onSeed: (elementCount) => console.log(`${elementCount} interactive and media rows`),
});
```

`bridgeAccessOver(registry)` builds a registry-backed `BridgeAccess` — the
object the command dispatcher consults — with no React and no app cooperation:

```typescript
const bridge = bridgeAccessOver(registry);
```

`startRelayClient` opens the SSE command stream, executes inbound commands,
posts results back and beats a heartbeat. It is framework-agnostic — it needs
`fetch`, `TextDecoder` and `AbortController`, nothing else:

```typescript
import type { RelayClientConfig, RelayClientHandle } from '@qontinui/ui-bridge/injected';

const relayConfig: RelayClientConfig = {
  basePath: '/api/ui-bridge',
  execute: (action, payload) => runtime.execute(action, payload),
  tabId: resolveTabId(),
  heartbeatIntervalMs: 10_000,
  appId: 'legacy-admin',
  appName: 'Legacy Admin',
};

const handle: RelayClientHandle = startRelayClient(relayConfig);
// handle.tabId, handle.streamId, handle.forceReconnect(), handle.stop()
```

Every stream it opens declares `caps=rotate,dedupe` and a `cid` naming this
client instance, so a relay that knows them can replace the stream
make-before-break and redeliver into the replacement; a relay that does not
ignores both. `handle.streamId` is the current stream's id. Whether an ended
stream is reopened at once or after a delay is decided by
`HEALTHY_STREAM_MIN_MS` in `relay/relay-client.ts`.

`resolveTabId()` returns a stable per-tab id, reusing the one persisted in
`sessionStorage` when there is one so a reconnect keeps its identity.

## Known Limits

Injected mode is honest about what it cannot infer from a bare DOM:

- **Semantic find and the standard actions work.** Find by label / text / role /
  type, click / type / clear / focus, interactive-element snapshot, and
  visibility/state reads all ride the DOM-seeded registry.
- **The author-supplied layer is structurally absent.** An uninstrumented page
  has no declared components, no workflows and no state machine, because those
  come from annotations the app author writes. Commands that depend on them
  have nothing to resolve against.
- **The structural `ElementQuery` language and DOM-inferred state machine are
  not wired in.** Ranked semantic `find` does not depend on them, so it is
  unaffected.
- **The action history holds only what the runtime itself runs.** What a person
  does on the page is not recorded. See
  [Action History And Metrics](#action-history-and-metrics).

## Framework-Agnostic By Another Route

None of the above is required to automate a UI Bridge app from a non-JavaScript
stack. The HTTP and WebSocket surfaces are plain protocol:

- [HTTP API](../api/overview.md) — find, act, snapshot, assert.
- [WebSocket Communication](./websocket-communication.md) — the same operations
  plus event subscriptions.
- The Python client (`ui_bridge`) wraps the HTTP surface directly.

A driver in any language that can speak HTTP gets the full control plane
without importing a single JavaScript package.
