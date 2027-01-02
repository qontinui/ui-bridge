---
'@qontinui/ui-bridge': patch
---

`fillForm` and `fillFormFields` honour `clearFirst: false`: the value is added to what a textarea or a text, search, URL, telephone, email or password input holds. It was accepted and ignored, and every fill replaced the text. Every other control is set as before.
