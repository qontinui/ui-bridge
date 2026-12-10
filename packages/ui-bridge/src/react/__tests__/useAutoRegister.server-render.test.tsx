// @vitest-environment node
/**
 * The hook rendered on the server, where there is no `window` and no
 * `document`. The hook draws its source key during render (`nextSourceKey`),
 * so the draw runs on the server as well; its effects do not.
 *
 * UIBridgeProvider also sets itself up during render, and tears down in an
 * effect's cleanup, which never runs on the server. Each render here must
 * leave the console methods the browser capture wraps as it found them: a
 * capture that wrapped them on the server would wrap them once more on every
 * render.
 */

import type { ReactElement } from 'react';
import { describe, it, expect } from 'vitest';
import { renderToString } from 'react-dom/server';
import { AutoRegisterProvider } from '../AutoRegisterProvider';
import { UIBridgeProvider } from '../UIBridgeProvider';
import { useAutoRegister } from '../useAutoRegister';

/** The console methods the browser capture wraps in a page. */
const CONSOLE_METHODS = ['error', 'warn', 'debug', 'log', 'info'] as const;

/**
 * `node`'s markup, rendered where there is no `window` and no `document`,
 * after checking that the render left each of `CONSOLE_METHODS` as it found
 * it. The methods are put back either way, so a failed check leaves no
 * wrapper behind for the next test.
 */
function renderOnServer(node: ReactElement): string {
  expect(typeof window).toBe('undefined');
  expect(typeof document).toBe('undefined');
  const before = CONSOLE_METHODS.map((method) => console[method]);
  try {
    const markup = renderToString(node);
    CONSOLE_METHODS.forEach((method, i) => {
      expect(console[method], `console.${method}`).toBe(before[i]);
    });
    return markup;
  } finally {
    CONSOLE_METHODS.forEach((method, i) => {
      console[method] = before[i];
    });
  }
}

/** A component that calls the hook and renders `label`. */
function Labelled({ label }: { label: string }) {
  useAutoRegister({ enabled: true });
  return <span>{label}</span>;
}

describe('useAutoRegister rendered on the server', () => {
  it('renders AutoRegisterProvider inside UIBridgeProvider', () => {
    expect(
      renderOnServer(
        <UIBridgeProvider>
          <AutoRegisterProvider enabled>
            <p>content</p>
          </AutoRegisterProvider>
        </UIBridgeProvider>
      )
    ).toBe('<p>content</p>');
  });

  it('renders AutoRegisterProvider scoped to its children inside UIBridgeProvider', () => {
    expect(
      renderOnServer(
        <UIBridgeProvider>
          <AutoRegisterProvider enabled scopeToChildren>
            <p>content</p>
          </AutoRegisterProvider>
        </UIBridgeProvider>
      )
    ).toBe('<div style="display:contents"><p>content</p></div>');
  });

  it('renders a component that calls the hook with no provider', () => {
    expect(renderOnServer(<Labelled label="hook" />)).toBe('<span>hook</span>');
  });
});
