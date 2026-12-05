/**
 * Per-worker test setup. React's `act` warns unless the environment says it
 * supports it; @react-three/test-renderer wraps every render in `act`.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
