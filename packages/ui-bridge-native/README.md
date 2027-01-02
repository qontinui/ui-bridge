# ui-bridge-native

UI Bridge framework for React Native applications. Enables AI-driven UI automation and testing for mobile apps.

## Installation

```bash
npm install @qontinui/ui-bridge-native
# or
yarn add @qontinui/ui-bridge-native
```

## Quick Start

### 1. Wrap your app in the provider

```tsx
// app/_layout.tsx or App.tsx
import { UIBridgeNativeProvider } from '@qontinui/ui-bridge-native';

export default function RootLayout() {
  return (
    <UIBridgeNativeProvider
      features={{ server: __DEV__, debug: __DEV__ }}
      config={{ serverPort: 8087 }}
    >
      <Stack>{/* Your app content */}</Stack>
    </UIBridgeNativeProvider>
  );
}
```

### 2. Use hooks in your components

```tsx
import { useUIElement } from '@qontinui/ui-bridge-native';

function SubmitButton({ onPress }) {
  const { ref, onLayout, bridgeProps } = useUIElement({
    id: 'submit-button',
    type: 'button',
    label: 'Submit Form',
  });

  return (
    <Pressable ref={ref} onLayout={onLayout} {...bridgeProps} onPress={onPress}>
      <Text>Submit</Text>
    </Pressable>
  );
}
```

### 3. Control from Python (unchanged from web!)

```python
from ui_bridge import UIBridgeClient

# Over a cable or an emulator, after `adb forward tcp:8087 tcp:8087`. No token needed.
client = UIBridgeClient("http://localhost:8087")

# Find and interact with elements
client.press("submit-button")
client.type("email-input", "test@example.com")

# Get element state
state = client.get_element_state("submit-button")
print(f"Button visible: {state['visible']}")
```

## Hooks

### useUIElement

Register individual elements for control.

```tsx
const { ref, onLayout, bridgeProps, trigger, getState } = useUIElement({
  id: 'my-element',
  type: 'button', // or 'input', 'text', 'view', etc.
  label: 'My Button', // Human-readable label
});

// Spread onto your component
<Pressable ref={ref} onLayout={onLayout} {...bridgeProps}>
  <Text>Click Me</Text>
</Pressable>;
```

### useUIElementWithProps

Extended version that captures props for action execution.

```tsx
const { ref, onLayout, bridgeProps, captureProps } = useUIElementWithProps({
  id: 'text-input',
  type: 'input',
});

// Capture props so bridge can call onChangeText
captureProps({ onChangeText, value });

<TextInput
  ref={ref}
  onLayout={onLayout}
  {...bridgeProps}
  value={value}
  onChangeText={onChangeText}
/>;
```

### useUIComponent

Register component-level actions.

```tsx
useUIComponent({
  id: 'login-form',
  name: 'Login Form',
  actions: [
    {
      id: 'submit-login',
      label: 'Submit Login',
      handler: async ({ email, password }) => {
        setEmail(email);
        setPassword(password);
        await submitLogin();
      },
    },
    {
      id: 'clear-form',
      label: 'Clear Form',
      handler: () => {
        setEmail('');
        setPassword('');
      },
    },
  ],
});
```

### useUIBridge

Access bridge functionality from any component.

```tsx
const { available, elements, components, executeAction, find, createSnapshot } = useUIBridge();

// Find all buttons
const buttons = await find({ types: ['button'] });

// Execute action
await executeAction('submit-button', { action: 'press' });
```

### useRouteAwareness

Report the current screen as a route **template** (never the concrete path), emitted on every snapshot as `page.route`. Derive the template with `expoRouterPattern(useSegments())` (Expo Router) or `reactNavigationPattern(state)` (React Navigation), and set `patternSource: 'router'`.

```tsx
import { useSegments } from 'expo-router';
import {
  expoRouterPattern,
  isExpoRouterUnmatched,
  useRouteAwareness,
} from '@qontinui/ui-bridge-native';

const segments = useSegments();
useRouteAwareness(
  { pattern: expoRouterPattern(segments), patternSource: 'router' },
  { unmatched: isExpoRouterUnmatched(segments) }
);
```

The rules, and a React Navigation example: [Route Awareness in the React Native / Expo guide](https://qontinui.github.io/ui-bridge/docs/guides/mobile#route-awareness).

## Element Types

- `button` - Pressable buttons
- `input` - Text inputs
- `text` - Text elements
- `view` - Generic views
- `scroll` - ScrollViews
- `list` - FlatList/SectionList
- `listItem` - List items
- `switch` - Toggle switches
- `checkbox` - Checkboxes
- `radio` - Radio buttons
- `image` - Images
- `touchable` - TouchableOpacity/TouchableHighlight
- `pressable` - Pressable components
- `modal` - Modals
- `custom` - Custom elements

## Actions

- `press` - Single tap
- `longPress` - Long press
- `doubleTap` - Double tap
- `type` - Type text (for inputs)
- `clear` - Clear text
- `focus` - Focus element
- `blur` - Blur element
- `scroll` - Scroll
- `scrollIntoView` - Scroll the element's declared `scrollAncestorId` container (vertical ScrollView / FlatList) so the element is on screen; advertised only on elements that declare one
- `swipe` - Swipe gesture
- `toggle` - Toggle switch/checkbox

## HTTP Server

The package includes an embedded HTTP server for external control. Configure with:

```tsx
<UIBridgeNativeProvider
  features={{ server: true }}
  config={{ serverPort: 8087 }}
>
```

### API Endpoints

The bridge serves **56** method+path pairs. Two of them tell you about the other
54, so this README does not try to be the list — it went stale at 7 rows while
the surface grew, and a partial table read as a complete one is worse than no
table:

| Method | Path                 | Description                                                   |
| ------ | -------------------- | ------------------------------------------------------------- |
| GET    | `/ui-bridge/_routes` | Every mounted route as `{method, path}` — ask the live server |
| GET    | `/ui-bridge/_help`   | The same list plus per-handler descriptions, actions and tips |

```bash
# Over `adb forward`, which arrives as loopback. On a device IP this route answers
# 401 PAIRING_REQUIRED, or PAIRING_UNCONFIGURED with no pairingStore; see "Device Pairing".
curl -s http://localhost:8087/ui-bridge/_routes | jq '.data.routes'
```

Statically, the same contract is the exported `UI_BRIDGE_NATIVE_ROUTES`:

```ts
import { UI_BRIDGE_NATIVE_ROUTES } from '@qontinui/ui-bridge-native';
```

Entries carrying `requiresTestHooks: true` are mounted only when the server
config sets `testHooks`; a production build answers those with a plain 404.
`route-table-parity.test.ts` pins the exported table against `_routes` in both
directions, and separately at `testHooks: false`, so neither can drift from the
router.

A wrong verb on a path the bridge does publish answers **405** with an `Allow`
header naming the verbs it accepts (and the same verbs in the JSON envelope's
`error`); a path it does not publish answers **404**.

### Device Pairing

The server admits callers as follows:

| Caller                                                                                                                                                                                                                                                                                                                                 | Answer                                                                                                |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Loopback peer with a loopback `Host` and nothing a web page sends (`Origin`, `Referer`, a `Sec-Fetch-Site` other than `none`)                                                                                                                                                                                                          | Admitted, no token                                                                                    |
| Any other caller with a valid `X-UI-Bridge-Auth` signature                                                                                                                                                                                                                                                                             | Admitted                                                                                              |
| Anyone, `GET /ui-bridge/health` (trimmed)                                                                                                                                                                                                                                                                                              | Answered                                                                                              |
| Anyone but a web page, `POST /ui-bridge/pair`                                                                                                                                                                                                                                                                                          | Answered                                                                                              |
| A web page, `POST /ui-bridge/pair`                                                                                                                                                                                                                                                                                                     | `403 PAIRING_WEB_CALLER_REFUSED`                                                                      |
| Signature outside the 300 s window, or older than this server will accept                                                                                                                                                                                                                                                              | `401 PAIRING_TIMESTAMP_REFUSED` with `data.serverTime`: re-sync and sign again, no new pairing needed |
| Signed body over `SIGNED_BODY_MAX_CHARS` (262,144 characters)                                                                                                                                                                                                                                                                          | `413 PAIRING_BODY_TOO_LARGE`                                                                          |
| Signed method over 16 characters, or target over `SIGNED_TARGET_MAX_CHARS` (8,192)                                                                                                                                                                                                                                                     | `414 PAIRING_TARGET_TOO_LONG`                                                                         |
| A peer whose last signature failed, until its backoff ends (1 s, doubling to 30 s per further failure; per source address, so a peer sharing a NAT with a paired phone shares its backoff; cleared by a valid signature, a successful pair from that address, or a cable pair; not applied when the adapter passes no `remoteAddress`) | `429 PAIRING_BACKOFF`, with `Retry-After` in seconds                                                  |
| Everyone else                                                                                                                                                                                                                                                                                                                          | `401 PAIRING_REQUIRED`                                                                                |
| Not loopback, on a server with no `pairingStore`                                                                                                                                                                                                                                                                                       | `401 PAIRING_UNCONFIGURED`                                                                            |
| WebSocket upgrade from anywhere but a trusted loopback caller, signed or not                                                                                                                                                                                                                                                           | `403 PAIRING_WS_LOOPBACK_ONLY`                                                                        |

`POST /ui-bridge/pair` refuses in its own terms: `401 PAIRING_NOT_ARMED` with no code live, `400 PAIRING_CODE_REQUIRED` with no well-formed code, `401 PAIRING_CODE_INVALID` for a wrong one, and `503 PAIRING_UNAVAILABLE` while the store or the device id is not ready, or, for a cable caller, while the store holds an unusable token (`PAIRING_TOKEN_UNUSABLE_MESSAGE`; a revoke replaces it).

`adb forward` was measured arriving as `::ffff:127.0.0.1` on an Android 11 emulator on 2026-10-31, which counts as loopback. Physical phones are unmeasured.

A `curl` over a cable keeps working with nothing new. A `curl` to a device IP can reach only health, because a hand `curl` cannot sign.

To accept LAN callers, pass a `pairingStore`. The app supplies persistence and secure randomness, since the SDK's only generator is `Math.random`:

```tsx
const pairingStore: PairingStore = {
  get: () => readToken(), // throw until loaded; return null only when there is no token
  set: (token) => writeToken(token), // pairing answers only after this settles
  clear: () => deleteToken(),
  randomBytes: (n) => Crypto.getRandomBytes(n),
};

<UIBridgeNativeProvider
  serverAdapter={adapter}
  deviceId={deviceId}
  pairingStore={pairingStore}
  // ...
/>;
```

`useUIBridgeNative()` gives Settings `armPairingCode()`, `disarmPairingCode()`, `getPairingState()` and `revokePairing()`. A code lasts about 2 minutes, works once, and is disarmed by 5 wrong attempts from anyone. `getPairingState().consumedBy` names the peer that used it. A correct code is not used up when the store fails, so the user can try it again. A revoke replaces the token, including a stored value that is empty or not a string, which never verifies. No signature verifies while it runs, and one checked against the old token is not served after it. While the store holds an empty or non-string value, `armPairingCode()`, a pair and every request whose signature gets as far as the token check are refused with `PAIRING_TOKEN_UNUSABLE_MESSAGE` (a `503 PAIRING_UNAVAILABLE` over HTTP) instead of the "not available yet" a store that has not loaded gets, so Settings can offer the revoke that fixes it. If a revoke fails, the old token is refused with `503 PAIRING_UNAVAILABLE` until a revoke succeeds, even after the server is rebuilt or the provider remounts over the same store object; a process restart forgets the failure. An app that passes a fresh object literal as `pairingStore` on every render and also remounts the provider forgets it too, so keep the store in one object. `revokePairing()` can also reject with `PAIRING_STORE_CHANGED_MESSAGE` when the store object changed while the revoke ran; revoke again. An inline object literal that re-renders while the write is pending gets that rejection, and a brief suspension until the next render, which is one more reason to keep the store stable.

A sample on a trusted network can opt out with `allowUnauthenticatedNetwork`. Anything that can reach the port can then drive the app over HTTP, with two exceptions. A web page is refused with `403 PAIRING_WEB_CALLER_REFUSED`: anything carrying `Origin`, `Referer` or a `Sec-Fetch-Site` other than `none`, and any `Host` other than an IP address, `localhost` or a `.local` name, which is how DNS rebinding shows up. A WebSocket upgrade stays loopback-only.

### Custom Server Adapter

The HTTP server requires a platform-specific adapter. See [documentation](./docs/server-adapters.md) for examples with:

- `react-native-http-bridge`
- `@aspect/react-native-http-server`

An adapter must also pass what the gate reads. Fill each `HTTPRequest` with `remoteAddress` from the accepted socket, never from a header, and with `rawTarget` and `rawBody` exactly as received, because a signature covers those bytes. Without `remoteAddress` a caller is treated as not loopback.

**Refuse on headers, then read the body.** Once the header block is complete, call `server.preflightNetworkRequest({ method, rawTarget, headers, remoteAddress, contentLength })`. An adapter that never sees the server (one handed to `UIBridgeNativeProvider` as `serverAdapter`) calls `adapter.onNetworkRequestHead?.(head)` instead: `start()` sets it to the same preflight before it starts the adapter. A non-null result is the response the gate would give (no store configured, a missing or malformed auth header, a timestamp outside the window, a backed-off peer, a declared body no signed body could fit in, or under `allowUnauthenticatedNetwork` a web page or rebindable `Host`): write it and close without buffering the body. **`null` is not admission**: it means the body is needed to decide, so read it and call `handleNetworkRequest`, which still runs the whole gate. Pass `rawBody` and leave `body` unset: the SDK parses it after admission (a body that is not JSON reaches a route as the raw string), so a caller that has proved nothing never costs a parse. A WebSocket adapter must call `onWebSocketUpgrade(req)` before sending the 101 and answer `decision.response` when `decision.admit` is false. Messages are refused on an adapter that never calls `onWebSocketUpgrade`.

### Design audit (`POST /ui-bridge/design/audit`)

The audit runs the web SDK's shared core (`auditDesign` from `@qontinui/ui-bridge/specs`), so a phone answers with the same request fields and report shape as the web transports: `limit`, `includePassed` and `maxResults` are validated and applied, a guide (in the request, or loaded with `/design/style-guide/load`) gives `mode: "style-guide"`, and no guide gives `mode: "heuristic"` with a `heuristicCoverage` row per check. It needs the optional peer `@qontinui/ui-bridge` 0.59.0 or later; without it the route answers `VALIDATOR_NOT_AVAILABLE`. Installing it is not enough on its own: Metro must resolve package exports (`/specs` is a subpath) and have `transformer.allowOptionalDependencies: true` (without it the bundle fails to build, with or without the peer). What React Native can and cannot measure (contrast from an element's own style only, no `<select>`, no layout or a collapsed 0x0 one counted as not measured) is described in the docs site's design-tokens page, "React Native". A style-guide rule on a property an element's style does not set answers `unknown(input_missing)` — the platform default is not read — and the report's `outcome` / `outcomeCounts` / `unknownCodes` fold every rule result, so an unknown is never counted as a pass.

**Breaking in 0.17.0:**

- The peer range is now `@qontinui/ui-bridge >=0.59.0 <1` (was `>=0.4.0 <1`).
- No guide answers `success: true, mode: "heuristic"`; the `NO_STYLE_GUIDE` error code is gone.
- The raw `StyleAuditReport` answer is gone: a style-guide answer is `NativeStyleGuideDesignAuditReport` (`summary` as counts, failures only unless `includePassed`, the selection bounds).
- `createDesignHandlers`' `styleValidator` option and the `StyleValidatorModule` export are removed; inject the core with the `designAudit` option (`DesignAuditCoreModule`, or `null` for none).

## Debug Inspector

Built-in visual inspector for development:

```tsx
import { UIBridgeInspector } from '@qontinui/ui-bridge-native/debug';

function App() {
  return (
    <UIBridgeNativeProvider features={{ debug: __DEV__ }}>
      <MainContent />
      {__DEV__ && <UIBridgeInspector />}
    </UIBridgeNativeProvider>
  );
}
```

## TypeScript

Full TypeScript support included. Import types as needed:

```tsx
import type {
  NativeElementState,
  NativeElementType,
  UseUIElementOptions,
} from '@qontinui/ui-bridge-native';
```

## License

MIT
