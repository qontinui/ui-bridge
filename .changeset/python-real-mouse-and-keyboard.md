---
'ui-bridge-python': minor
---

`ui_bridge.user` gives a model a real mouse and keyboard at a remote screen (RFB, the protocol of VNC), and nothing else. It needs the new extra `user`, which installs numpy and pillow: `pip install "ui-bridge-python[user]"`.

- `ui-bridge-user serve --socket <file> --run <folder>` is an MCP server over stdio with nine tools: look, click, move, drag, scroll, type, key, wait and report. None takes the name of an element. Every picture has a code, and an input that does not name the newest one is refused.
- `ui-bridge-user replay` repeats the inputs of a recorded run without a model, and stops when the screen is not as recorded.
- `ui_bridge.user.screen.RemoteScreen` is the same client for scripts: the picture, the time of every change, and all inputs.
- A run is written to a folder that only its owner can read. `ui_bridge.user.record.published` makes the record that may leave it; typed text and keys appear there only as a length, and a text of 8 signs or more also as a keyed hash.
