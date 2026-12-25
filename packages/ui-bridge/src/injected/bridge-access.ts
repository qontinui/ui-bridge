/**
 * `bridgeAccessOver` — a real {@link BridgeAccess} backed by a populated
 * {@link UIBridgeRegistry}, with no React and no app cooperation.
 *
 * `executeCommand` reads elements/components/workflows from the **global**
 * registry (`getGlobalRegistry()`), so for Tier-1 injected semantics
 * (find / act / snapshot / state-read) the bridge object is mostly a
 * formality — what matters is that the bootstrap installs the populated
 * registry via `setGlobalRegistry()`. The `BridgeAccess` returned here is
 * still real (its `getElement` resolves against the same registry), so the
 * handful of dispatcher branches that consult `bridge` directly behave
 * correctly. The author-supplied state-machine / workflow layer is
 * structurally absent on an uninstrumented page (plan §3.3 Tier-gap), so
 * `registry` (the state-machine accessor) is intentionally omitted.
 */

import { getGlobalRegistry, type UIBridgeRegistry } from '../core/registry';
import type { MetricsSource } from '../debug/metrics-source';
import type { BridgeAccess } from '../react/commandHandlers';

/**
 * Build a registry-backed {@link BridgeAccess}. `metrics` is the collector fed
 * from `registry`'s action events. The history and metrics reads answer
 * `undefined` (unknown) without one, and while the global registry is not
 * `registry`: commands then act on, and emit from, a registry nothing here
 * listens to.
 */
export function bridgeAccessOver(registry: UIBridgeRegistry, metrics?: MetricsSource) {
  const source = (): MetricsSource | undefined =>
    getGlobalRegistry() === registry ? metrics : undefined;
  return {
    getActionHistory: () => source()?.getHistory(),
    getMetrics: () => source()?.getMetrics(),
    get elements() {
      return registry.getAllElements();
    },
    getElement: (id: string) => registry.getElement(id),
    get components() {
      return registry.getAllComponents() as unknown as BridgeAccess['components'];
    },
    get workflows() {
      return registry.getAllWorkflows() as unknown as BridgeAccess['workflows'];
    },
  } satisfies BridgeAccess;
}
