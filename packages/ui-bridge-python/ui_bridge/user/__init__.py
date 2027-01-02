"""
A real mouse and keyboard, for a model that may only use the screen.

Everything else in ``ui_bridge`` talks to the page and names its elements. This
part does not: it connects to a remote screen (RFB, the protocol of VNC) through
a socket file, sends pointer and key events as a person's hands do, and sees only
the picture.

- :mod:`ui_bridge.user.screen` - the client, for scripts
- :mod:`ui_bridge.user.keys` - what a keyboard sends for a text or a combination
- :mod:`ui_bridge.user.record` - the private folder of a run, and what may leave it
- ``ui-bridge-user serve`` - nine tools for a model, over MCP on stdio
- ``ui-bridge-user replay`` - repeats a recorded run without a model

It needs the extra ``user`` (numpy and pillow): ``pip install "ui-bridge-python[user]"``.
Importing this package alone does not need them.
"""
