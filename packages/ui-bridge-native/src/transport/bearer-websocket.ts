/**
 * The one way the relay diallers open an authenticated WebSocket.
 *
 * The bearer never goes on the URL: a URL may be recorded by any proxy, tunnel
 * and server log between the phone and the backend, and some of those layers
 * cannot filter it.
 *
 * - **Native (iOS, Android):** an `Authorization: Bearer` header on the upgrade
 *   request, through React Native's `WebSocket` `options.headers`.
 * - **Web (react-native-web):** a browser cannot set upgrade headers, so the
 *   token is offered as the `qontinui.bearer, <token>` subprotocol pair.
 */

import { Platform } from 'react-native';

/** The `Sec-WebSocket-Protocol` marker the backend reads a browser's bearer after. */
export const WS_BEARER_SUBPROTOCOL = 'qontinui.bearer';

/**
 * React Native's three-argument constructor. The DOM lib declares only the
 * two-argument browser one, so the RN signature is restated here.
 */
type HeaderWebSocketConstructor = new (
  url: string,
  protocols: string | string[] | undefined,
  options: { headers: Record<string, string> }
) => WebSocket;

/**
 * Open a WebSocket whose bearer stays off the URL.
 *
 * May throw, as the constructor does. A caller must not log the thrown
 * message: a browser that rejects a subprotocol offer can echo the offered
 * value, which is the token.
 */
export function openBearerWebSocket(url: string, token: string): WebSocket {
  if (Platform.OS === 'web') {
    return new WebSocket(url, [WS_BEARER_SUBPROTOCOL, token]);
  }
  // Resolved at call time, so the global in force when the socket opens is used.
  const Ctor = WebSocket as unknown as HeaderWebSocketConstructor;
  return new Ctor(url, undefined, { headers: { Authorization: `Bearer ${token}` } });
}
