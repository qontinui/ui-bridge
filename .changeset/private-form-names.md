---
'@qontinui/ui-bridge': patch
---

The `name` of a form or a field inside a `data-bridge-redact="true"` region is redacted in every answer that reports forms, as its value and label already were. `analyzePageData` sends `[REDACTED]` as the name. `snapshotForms`, the server's form snapshot and the Formik and React Hook Form adapters key such a field by the element's `id`, else by its position in the form (`field-0`). A field without a name or an id now has that same stable position as its key instead of a random one.
