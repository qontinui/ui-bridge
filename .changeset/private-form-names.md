---
'@qontinui/ui-bridge': patch
---

The `name` of a form or a field inside a `data-bridge-redact="true"` region is redacted in every answer that reports forms, as its value and label already were. `analyzePageData` sends `[REDACTED]` as the name. In a private region, `snapshotForms`, the server's form snapshot and the Formik and React Hook Form adapters key a field by the element's `id`, else by its position in the form (`field-0`), and do not say whether a checkbox is ticked. The validation message that `fillForm` reports for a private field is redacted too. A field without a name or an id now has that same stable position as its key instead of a random one.

A Formik or React Hook Form field with no element of its own keeps its name: one that is not mounted, and an object or a list whose parts have the elements. When an element of one of its parts (`address.city`, `address[0]`) is in a private region, the field is keyed by its position instead. Its value is redacted in both cases, as before.

Breaking in this release:

- A private field's key in a form snapshot is no longer its `name`. `fillForm` does not take a position key such as `field-0`: it finds a field by its registered id, its name or its element `id`.
