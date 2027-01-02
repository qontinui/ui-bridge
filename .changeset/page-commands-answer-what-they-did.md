---
'@qontinui/ui-bridge': minor
---

Page commands answered over the relay say what they did, and what they could not do, as the in-process handlers already said.

- `getNetworkRequest`, `getElementStateStyles` and `getClipboard` answer `success: false` with a code when the request or element does not exist or the clipboard is denied (`UB-ACTION-REJECTED`), not a success that holds an `error`.
- `fillForm` fills checkboxes, radios and selects, finds a field by its name or its id, and answers a `FillResult`. It is a failure when a field could not be filled, and its `error` names every such field. A value that a `<select>`, a checkbox or a radio group does not offer is refused, and the field keeps what it held. Checkboxes and radios are clicked, so a field that React controls follows.
- `snapshotForms` and `diffForms` tell fields apart by form and field, count a radio group as one field that holds the chosen value, and report a ticked box. A changed field of the server's diff carries its `formId`.
- `waitForRouteChange` refuses an unknown `matchMode`, and `waitForElementByCondition` refuses a `selector` that names nothing. Before, the first ended on any route change and the second on any element.
- `aiFind` honours `strict` over the relay.
- `crossAppCompare` compares the two snapshots over the relay, and a request without both is refused.
