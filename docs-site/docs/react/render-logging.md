---
sidebar_position: 5
---

# Render Logging

The render log is a list of what the page showed and when: snapshots of its visible elements, the DOM changes
between them, and navigations. A test or an AI agent reads it to see what happened on the page.

It reads the DOM, so it runs in a web page: a browser tab, or the webview of a Tauri app. For React Native,
which has no DOM, the [Mobile guide](../guides/mobile) shows a log that you build in your app.

## Turn It On

The log is off until you turn the feature on:

```tsx
import { UIBridgeProvider } from '@qontinui/ui-bridge/react';

export function App({ children }: { children: React.ReactNode }) {
  return (
    <UIBridgeProvider
      features={{ renderLog: true }}
      config={{ maxLogEntries: 500, captureChanges: true }}
    >
      {children}
    </UIBridgeProvider>
  );
}
```

The provider creates the log when it mounts, so turning the feature on later has no effect.

Two `config` options belong to it:

| Option           | Default | Description                                                                   |
| ---------------- | ------- | ----------------------------------------------------------------------------- |
| `maxLogEntries`  | `1000`  | Entries kept in memory. When the log is full, each new entry drops the oldest |
| `captureChanges` | `true`  | Record DOM changes. Turn it off to use less memory                            |

## When an Entry Is Written

| Entry type                       | Written                                                                                                                                 |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `snapshot`                       | When the log starts, after each navigation, and whenever you capture one                                                                |
| `navigation`                     | When the address changes through `pushState`, `replaceState`, or back and forward                                                       |
| `change`                         | Just before the next snapshot: one entry with the changes since the last one (past 2000 waiting changes, only the newest 1000 are kept) |
| `interaction`, `error`, `custom` | Only when your app calls `logInteraction()`, `logError()` or `logCustom()`                                                              |

A change is therefore not in the log until something captures a snapshot. To see the changes that an action
made, capture a snapshot after it.

A snapshot that a navigation caused has `metadata: { trigger: 'navigation' }`.

## Use It in a Component

### The hook's three methods

`useUIBridge()` has three methods for the log:

```tsx
import { useUIBridge } from '@qontinui/ui-bridge/react';

export function RenderLogButtons() {
  const { captureRenderLog, getRenderLogEntries, clearRenderLog } = useUIBridge();

  return (
    <>
      <button onClick={() => captureRenderLog()}>Capture</button>
      <button onClick={async () => console.log(await getRenderLogEntries())}>Print</button>
      <button onClick={() => clearRenderLog()}>Clear</button>
    </>
  );
}
```

They are safe to call when the feature is off: `getRenderLogEntries()` then resolves to an empty list, and the
other two do nothing.

### The manager

For everything else, take the manager from the context. It is `undefined` when the feature is off:

```tsx
import { useUIBridgeOptional } from '@qontinui/ui-bridge/react';

export function SaveButton({ save }: { save: () => Promise<void> }) {
  const renderLog = useUIBridgeOptional()?.renderLog;

  const onClick = async () => {
    await save();
    await renderLog?.captureSnapshot({ trigger: 'saved' });
    const latest = await renderLog?.getLatestSnapshot();
    console.log(latest?.data.elements.length);
  };

  return <button onClick={onClick}>Save</button>;
}
```

| Method                                      | What it does                                                              |
| ------------------------------------------- | ------------------------------------------------------------------------- |
| `captureSnapshot(metadata?)`                | Writes a snapshot, with your metadata on the entry, and returns the entry |
| `flushChanges()`                            | Writes the changes that are waiting, without a snapshot                   |
| `getEntries({ type, since, until, limit })` | Returns entries, oldest first. `limit` keeps the newest                   |
| `getLatestSnapshot()`                       | Returns the newest snapshot entry, or `null`                              |
| `logInteraction(eventType, details)`        | Writes an `interaction` entry                                             |
| `logError(message, details?)`               | Writes an `error` entry                                                   |
| `logCustom(data, metadata?)`                | Writes a `custom` entry                                                   |
| `count()`                                   | Returns the number of entries                                             |
| `clear()`                                   | Removes every entry, and the changes that are waiting                     |

## What a Snapshot Holds

A snapshot entry's `data` is a `DOMSnapshot`:

| Field               | Description                                                 |
| ------------------- | ----------------------------------------------------------- |
| `timestamp`         | When it was taken                                           |
| `url`, `title`      | The page's address and title                                |
| `viewport`          | `width`, `height`, `scrollX`, `scrollY`                     |
| `elements`          | The visible elements, in document order                     |
| `totalNodeCount`    | How many elements the capture visited, hidden ones included |
| `captureDurationMs` | How long the capture took                                   |

Each of its `elements`:

| Field            | Description                                                                                  |
| ---------------- | -------------------------------------------------------------------------------------------- |
| `identifier`     | The ways to find the element again: test id, `id`, selector, XPath                           |
| `bestId`         | The best of those as one string                                                              |
| `tagName`        | The tag, in lower case                                                                       |
| `role`           | The `role` attribute, when it has one                                                        |
| `accessibleName` | Its accessible name. The field is absent when it has none                                    |
| `textContent`    | Its text, cut to 200 characters                                                              |
| `state`          | The same state that the control endpoints report: visible, enabled, `rect` and so on         |
| `attributes`     | The attributes that matter for automation, such as `id`, `href`, `value` and `aria-expanded` |
| `childCount`     | How many child elements it has                                                               |
| `depth`          | How deep it is below `<body>`                                                                |

`accessibleName` is the element's `state.accessibleName`, the name the control endpoints report. It follows the
standard order, so `aria-labelledby` wins over `aria-label`.

A snapshot visits elements up to 50 levels deep and holds at most 5000 of them.

### Without the log

`captureDOMSnapshot()` takes the same snapshot and writes it nowhere. Its options narrow it:

```ts
import { captureDOMSnapshot } from '@qontinui/ui-bridge';

const buttonsAndLinks = captureDOMSnapshot({
  interactiveOnly: true,
  excludeSelectors: ['nav a'],
  maxElements: 200,
});
```

## What a Change Holds

A `change` entry's `data` is a list. Each change has a `timestamp`, the `elementId` and `tagName` of the element
it happened on, a `type`, and `details`:

| `type`      | `details`                               |
| ----------- | --------------------------------------- |
| `attribute` | `attributeName`, `oldValue`, `newValue` |
| `added`     | `addedNodes`: how many nodes were added |
| `removed`   | `removedNodes`: how many were removed   |

An edit inside an existing text node is not recorded.

## Private Data

Mark an element with `data-bridge-redact="true"` and it becomes a redaction boundary: text, names and attribute
values inside it read `[REDACTED]`, in snapshots and in changes. The `value` of a password field is always redacted.

An element's `id` and test id are never redacted: they appear in `identifier`, `bestId` and a change's
`elementId`. Do not put private data in them.

Changes are recorded shortly after they happen. When the same batch of changes also removed a node, moved a
boundary or changed an input's `type`, the log cannot tell what was private before, so every attribute value in
that batch is redacted.

What your app writes with `logInteraction()`, `logError()` or `logCustom()` is stored as you pass it.

## Read It From Outside the Page

### HTTP

```bash
# The five newest snapshots
curl "http://localhost:3000/api/ui-bridge/render-log?type=snapshot&limit=5"

# Capture one now
curl -X POST http://localhost:3000/api/ui-bridge/render-log/snapshot
```

When the feature is off, these answer `RENDER_LOG_UNAVAILABLE` instead of an empty list. See
[Render Log Endpoints](../api/render-log-endpoints).

### Python

```python
from ui_bridge import UIBridgeClient

client = UIBridgeClient("http://localhost:3000", api_path="/api/ui-bridge")

client.render_log.snapshot()  # {'captured': True, 'timestamp': ...}

for entry in client.render_log.get(entry_type="snapshot", limit=1):
    print(entry.id, entry.type, entry.timestamp)
    print([element["bestId"] for element in entry.data["elements"]])

client.render_log.clear()
```

`get()` returns a list of `RenderLogEntry`, with the fields `id`, `type`, `timestamp`, `data` and `metadata`.
`data` is the entry's data as plain dictionaries and lists. All three methods raise `UIBridgeError` with the code
`UB-OBS-PRODUCER-NOT-RUN` when the feature is off.

## Keep It Somewhere Else

The provider keeps its log in memory, and a reload empties it. To write entries to a file or a database, build
your own `RenderLogManager` with a `storage` that implements `RenderLogStorage` (`append`, `getEntries`, `clear`,
`count`). The [Tauri guide](../guides/tauri#2-add-render-logging-with-tauri-storage) has a complete one that writes
to a file. The render log endpoints and the hook read the provider's log, not one that you build.

Your own manager also takes `captureOnNavigation`, `snapshotInterval` (a snapshot every so many milliseconds),
`captureOptions` (the options of `captureDOMSnapshot`) and `onEntry` (called with each entry). Call its `start()`
and `stop()` yourself.

## Next Steps

- [Auto-Registration](./auto-registration) - Automatic element registration
- [Render Log Endpoints](../api/render-log-endpoints) - The HTTP API
- [Platform Guides](../guides/web) - Platform-specific setup
