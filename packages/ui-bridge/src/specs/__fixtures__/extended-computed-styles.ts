/**
 * Test-only typed `ExtendedComputedStyles` builder (plan
 * `2026-12-07-ui-bridge-test-escape-census-to-zero`, D2).
 *
 * Every property at a plain block element's computed default, then
 * `overrides` on top — so a test that cares about three properties states
 * those three and still hands the code under test the full declared type,
 * instead of a partial object cast to it.
 */

import type { ExtendedComputedStyles } from '../../core/types';

export function makeExtendedComputedStyles(
  overrides: Partial<ExtendedComputedStyles> = {}
): ExtendedComputedStyles {
  return {
    display: 'block',
    position: 'static',
    boxSizing: 'content-box',
    width: 'auto',
    height: 'auto',
    minWidth: '',
    maxWidth: '',
    minHeight: '',
    maxHeight: '',
    margin: '0px',
    marginTop: '0px',
    marginRight: '0px',
    marginBottom: '0px',
    marginLeft: '0px',
    padding: '0px',
    paddingTop: '0px',
    paddingRight: '0px',
    paddingBottom: '0px',
    paddingLeft: '0px',
    overflow: 'visible',
    overflowX: 'visible',
    overflowY: 'visible',
    flexDirection: 'row',
    flexWrap: 'nowrap',
    justifyContent: 'normal',
    alignItems: 'normal',
    alignSelf: 'auto',
    gap: 'normal',
    gridTemplateColumns: 'none',
    gridTemplateRows: 'none',
    fontFamily: 'Inter',
    fontSize: '16px',
    fontWeight: '400',
    lineHeight: '24px',
    letterSpacing: '0px',
    textAlign: 'left',
    textTransform: 'none',
    textDecoration: 'none',
    color: '#000000',
    backgroundColor: '',
    backgroundImage: 'none',
    border: '0px none rgb(0, 0, 0)',
    borderRadius: '0px',
    boxShadow: 'none',
    opacity: '1',
    outline: 'rgb(0, 0, 0) none 0px',
    transform: 'none',
    transition: 'all',
    cursor: 'default',
    zIndex: 'auto',
    visibility: 'visible',
    pointerEvents: 'auto',
    ...overrides,
  };
}
