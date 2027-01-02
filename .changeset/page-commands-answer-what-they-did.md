---
'@qontinui/ui-bridge': minor
---

Page commands say what they did, and what they could not do. Each refusal named here has the same code over the relay and in process.

- `getNetworkRequest`, `getElementStateStyles` and `getClipboard` answer `success: false` with a code when the request or element does not exist or the clipboard is denied (`UB-ACTION-REJECTED`), not a success that holds an `error`. `setClipboard` uses the same codes. A page without a clipboard answers `UB-UNSUPPORTED-ACTION`.
- `fillForm` fills checkboxes, radios and selects, finds a field by its registered id, its name or its element id, and answers a `FillResult`. `formId` names the form to stay inside. The answer is a failure when a field could not be filled, and its `error` names every such field. A value that a `<select>`, a checkbox or a radio group does not offer is refused, and so is a list that does not hold exactly one value for a single `<select>`, or any list for a text field; the field keeps what it held. An empty `fields` map is refused (`UB-VALIDATION-ERROR`). Checkboxes and radios are clicked, so a field that React controls follows.
- `snapshotForms` and `diffForms` tell fields apart by form and field, count a radio group as one field that holds the chosen value, and report a ticked box. Forms that share an id are told apart by their order (`x`, `x#2`), in `getForms` over the relay too, and `formId` takes these ids. A snapshot that does not say whether a box is ticked gives no `checked` change. A changed field of the server's diff carries its `formId`.
- `waitForRouteChange` refuses an unknown `matchMode`, and `waitForElementByCondition` refuses a `selector` that names nothing. Before, the first ended on any route change and the second on any element.
- `aiFind` honours `strict` over the relay.
- `crossAppCompare` compares the two snapshots over the relay, and a request without both is refused.

Breaking in this release:

- `fillForm` in process answers `success: false` with `UB-ACTION-FAILED` when a field could not be filled. It used to answer a success whose `data.success` was `false`; `data` still holds the `FillResult`.
- `fillForm` over the relay takes a registered id before a field's name, as in process.
- `fillForm` refuses a list for a text field and a list of several values, or none, for a single `<select>`. It used to write the list as one comma-joined text, or to select its first value, and report the field as filled.
- `FormFieldDiff.formId` is required.
- A radio group is one entry of a form snapshot, keyed by its `name`, that has the chosen value and no `checked`. In process it used to be one entry for each radio, keyed by the radio's `id`. Over the relay the entry held the last radio of the group.
