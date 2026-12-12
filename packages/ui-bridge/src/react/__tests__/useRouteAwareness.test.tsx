/**
 * useRouteAwareness Hook Tests
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useRouteAwareness } from '../useRouteAwareness';
import type { UIBridgeContextValue } from '../UIBridgeProvider';
import { makeUIBridgeContextValue } from '../__fixtures__/bridge-context';
import { NavigationTracker } from '../../navigation';
import type { RouteInfo } from '../../navigation/types';

// Mock the UIBridgeProvider module to control what useUIBridgeOptional returns
const mockUseUIBridgeOptional = vi.fn<() => UIBridgeContextValue | null>();
vi.mock('../UIBridgeProvider', () => ({
  useUIBridgeOptional: () => mockUseUIBridgeOptional(),
}));

/** A real (uninstalled) tracker whose asserted methods are spies. */
function createMockNavigationTracker() {
  return Object.assign(new NavigationTracker(), {
    setPageContext: vi.fn<NavigationTracker['setPageContext']>(),
    setRouteInfo: vi.fn<NavigationTracker['setRouteInfo']>(),
  });
}

function createMockBridgeContext(navigationTracker: NavigationTracker): UIBridgeContextValue {
  return makeUIBridgeContextValue({ navigationTracker });
}

describe('useRouteAwareness', () => {
  let mockTracker: ReturnType<typeof createMockNavigationTracker>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockTracker = createMockNavigationTracker();
  });

  it('should set route info on mount', () => {
    const bridgeContext = createMockBridgeContext(mockTracker);
    mockUseUIBridgeOptional.mockReturnValue(bridgeContext);

    const info: RouteInfo = {
      pattern: '/tasks/:id',
      params: { id: '42' },
    };

    renderHook(() => useRouteAwareness(info));

    expect(mockTracker.setRouteInfo).toHaveBeenCalledWith(info);
  });

  it('should clear route info on unmount', () => {
    const bridgeContext = createMockBridgeContext(mockTracker);
    mockUseUIBridgeOptional.mockReturnValue(bridgeContext);

    const info: RouteInfo = {
      pattern: '/settings',
      params: {},
    };

    const { unmount } = renderHook(() => useRouteAwareness(info));

    expect(mockTracker.setRouteInfo).toHaveBeenCalledTimes(1);
    expect(mockTracker.setRouteInfo).toHaveBeenCalledWith(info);

    unmount();

    expect(mockTracker.setRouteInfo).toHaveBeenCalledTimes(2);
    expect(mockTracker.setRouteInfo).toHaveBeenLastCalledWith(undefined);
  });

  it('should update when route info changes', () => {
    const bridgeContext = createMockBridgeContext(mockTracker);
    mockUseUIBridgeOptional.mockReturnValue(bridgeContext);

    const initialInfo: RouteInfo = {
      pattern: '/tasks',
      params: {},
      queryParams: { page: '1' },
    };

    const updatedInfo: RouteInfo = {
      pattern: '/tasks/:id',
      params: { id: '99' },
      queryParams: {},
    };

    const { rerender } = renderHook(({ info }: { info: RouteInfo }) => useRouteAwareness(info), {
      initialProps: { info: initialInfo },
    });

    expect(mockTracker.setRouteInfo).toHaveBeenCalledTimes(1);
    expect(mockTracker.setRouteInfo).toHaveBeenCalledWith(initialInfo);

    rerender({ info: updatedInfo });

    // 3 calls: mount(initial) + cleanup(undefined) + mount(updated)
    expect(mockTracker.setRouteInfo).toHaveBeenCalledTimes(3);
    expect(mockTracker.setRouteInfo).toHaveBeenLastCalledWith(updatedInfo);
  });

  it('should not crash outside UIBridgeProvider (no-op when bridge is null)', () => {
    mockUseUIBridgeOptional.mockReturnValue(null);

    const info: RouteInfo = {
      pattern: '/orphan',
    };

    // Should not throw
    const { unmount } = renderHook(() => useRouteAwareness(info));

    expect(mockTracker.setRouteInfo).not.toHaveBeenCalled();

    // Unmount should also not throw
    unmount();

    expect(mockTracker.setRouteInfo).not.toHaveBeenCalled();
  });

  it('should not re-call setRouteInfo when re-rendered with identical values', () => {
    const bridgeContext = createMockBridgeContext(mockTracker);
    mockUseUIBridgeOptional.mockReturnValue(bridgeContext);

    const { rerender } = renderHook(({ info }: { info: RouteInfo }) => useRouteAwareness(info), {
      initialProps: {
        info: { pattern: '/tasks', params: { id: '1' } },
      },
    });

    expect(mockTracker.setRouteInfo).toHaveBeenCalledTimes(1);

    // Re-render with a new object that has the same field values
    rerender({
      info: { pattern: '/tasks', params: { id: '1' } },
    });

    // The effect deps serialize to the same values, so it should NOT re-fire
    expect(mockTracker.setRouteInfo).toHaveBeenCalledTimes(1);
  });

  it('should update when queryParams change', () => {
    const bridgeContext = createMockBridgeContext(mockTracker);
    mockUseUIBridgeOptional.mockReturnValue(bridgeContext);

    const { rerender } = renderHook(({ info }: { info: RouteInfo }) => useRouteAwareness(info), {
      initialProps: {
        info: {
          pattern: '/tasks',
          queryParams: { page: '1' },
        },
      },
    });

    expect(mockTracker.setRouteInfo).toHaveBeenCalledTimes(1);

    rerender({
      info: {
        pattern: '/tasks',
        queryParams: { page: '2' },
      },
    });

    // 3 calls: mount(initial) + cleanup(undefined) + mount(updated)
    expect(mockTracker.setRouteInfo).toHaveBeenCalledTimes(3);
  });

  it('should update when routeStack changes', () => {
    const bridgeContext = createMockBridgeContext(mockTracker);
    mockUseUIBridgeOptional.mockReturnValue(bridgeContext);

    const { rerender } = renderHook(({ info }: { info: RouteInfo }) => useRouteAwareness(info), {
      initialProps: {
        info: {
          pattern: '/tasks',
          routeStack: ['/', '/tasks'],
        },
      },
    });

    expect(mockTracker.setRouteInfo).toHaveBeenCalledTimes(1);

    rerender({
      info: {
        pattern: '/tasks',
        routeStack: ['/', '/tasks', '/tasks/new'],
      },
    });

    // 3 calls: mount(initial) + cleanup(undefined) + mount(updated)
    expect(mockTracker.setRouteInfo).toHaveBeenCalledTimes(3);
  });
  it('should pass a null pattern and its patternSource through unchanged', () => {
    const bridgeContext = createMockBridgeContext(mockTracker);
    mockUseUIBridgeOptional.mockReturnValue(bridgeContext);

    const info: RouteInfo = { pattern: null, patternSource: 'router' };
    renderHook(() => useRouteAwareness(info));

    expect(mockTracker.setRouteInfo).toHaveBeenCalledWith({
      pattern: null,
      patternSource: 'router',
    });
  });

  it('should update when only patternSource changes', () => {
    const bridgeContext = createMockBridgeContext(mockTracker);
    mockUseUIBridgeOptional.mockReturnValue(bridgeContext);

    const initial: RouteInfo = { pattern: '/tasks/[id]' };
    const { rerender } = renderHook(({ info }: { info: RouteInfo }) => useRouteAwareness(info), {
      initialProps: { info: initial },
    });

    expect(mockTracker.setRouteInfo).toHaveBeenCalledTimes(1);

    rerender({ info: { pattern: '/tasks/[id]', patternSource: 'router' } });

    // 3 calls: mount(initial) + cleanup(undefined) + mount(updated)
    expect(mockTracker.setRouteInfo).toHaveBeenCalledTimes(3);
    expect(mockTracker.setRouteInfo).toHaveBeenLastCalledWith({
      pattern: '/tasks/[id]',
      patternSource: 'router',
    });
  });

  it('should update when the pattern changes to null (a 404)', () => {
    const bridgeContext = createMockBridgeContext(mockTracker);
    mockUseUIBridgeOptional.mockReturnValue(bridgeContext);

    const { rerender } = renderHook(({ info }: { info: RouteInfo }) => useRouteAwareness(info), {
      initialProps: { info: { pattern: '/search/[term]', patternSource: 'router' } },
    });

    rerender({ info: { pattern: null, patternSource: 'router' } });

    expect(mockTracker.setRouteInfo).toHaveBeenCalledTimes(3);
    expect(mockTracker.setRouteInfo).toHaveBeenLastCalledWith({
      pattern: null,
      patternSource: 'router',
    });
  });
});
