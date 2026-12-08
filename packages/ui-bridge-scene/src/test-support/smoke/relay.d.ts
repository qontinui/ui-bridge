/** Types `relay.js`: core's relay dispatcher, `executeCommand(action, payload, bridge)`. */
export interface RelayBridgeAccess {
  elements: unknown[];
  getElement: (id: string) => undefined;
  components: unknown[];
  workflows: unknown[];
}

export function executeCommand(
  action: 'executeElementAction',
  payload: { id: string; request: Record<string, unknown> },
  bridge: RelayBridgeAccess
): Promise<unknown>;
