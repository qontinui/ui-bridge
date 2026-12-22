---
'@qontinui/ui-bridge-native': patch
---

The cloud relay sockets (`CloudRelayClient`, `DeviceAnnouncer`) no longer put the
auth token in a `?token=` query parameter. Native builds send it as an
`Authorization: Bearer` header on the upgrade request; web builds offer it as the
`qontinui.bearer` subprotocol pair. The relay server must accept those carriers
(qontinui-web does since qontinui-web#2615).
