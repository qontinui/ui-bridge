/**
 * The explicit-ARIA-role predicate family (`core/a11y`: `ariaRoleFromAttr`,
 * `explicitAriaRole`, `hasExplicitAriaRole`, `closestWhere`,
 * `closestWithExplicitRole`) and the one interactive definition built on it
 * (`core/interactive`).
 *
 * ARIA reads `role` as a token list, ASCII case-insensitively, and the FIRST
 * recognised token wins — so `role="Dialog"` and `role="x-custom dialog"` are
 * dialogs, and `role="button dialog"` is a button. An exact `[role="dialog"]`
 * selector or `getAttribute('role') === 'dialog'` misses the first two; every
 * helper here must not.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ariaRoleFromAttr,
  closestWhere,
  closestWithExplicitRole,
  explicitAriaRole,
  explicitRoleSelector,
  hasExplicitAriaRole,
} from '../a11y';
import {
  INTERACTIVE_CLOSEST_ROLES,
  INTERACTIVE_NON_ROLE_SELECTOR,
  INTERACTIVE_ROLES,
  matchesNonRoleOrRole,
  queryByNonRoleOrRole,
} from '../interactive';

let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(() => {
  container.remove();
});

function el(html: string): Element {
  container.innerHTML = html;
  return container.firstElementChild as Element;
}

describe('ariaRoleFromAttr', () => {
  it('reads a mixed-case role and the first recognised token of a list', () => {
    expect(ariaRoleFromAttr('Dialog')).toBe('dialog');
    expect(ariaRoleFromAttr('DIALOG')).toBe('dialog');
    expect(ariaRoleFromAttr('x-custom dialog')).toBe('dialog');
    expect(ariaRoleFromAttr('  x-custom   Dialog  ')).toBe('dialog');
  });

  it('takes the FIRST recognised token, so "button dialog" is a button', () => {
    expect(ariaRoleFromAttr('button dialog')).toBe('button');
  });

  it('answers null for absent, empty, whitespace-only and unrecognised values', () => {
    expect(ariaRoleFromAttr(null)).toBeNull();
    expect(ariaRoleFromAttr(undefined)).toBeNull();
    expect(ariaRoleFromAttr('')).toBeNull();
    expect(ariaRoleFromAttr('   ')).toBeNull();
    expect(ariaRoleFromAttr('x-custom')).toBeNull();
  });
});

describe('explicitAriaRole', () => {
  it('applies the same token rule to the element attribute', () => {
    expect(explicitAriaRole(el('<div role="Dialog"></div>'))).toBe('dialog');
    expect(explicitAriaRole(el('<div role="x-custom dialog"></div>'))).toBe('dialog');
    expect(explicitAriaRole(el('<div role="button dialog"></div>'))).toBe('button');
  });

  it('answers null with no role attribute, an empty one, or no recognised token', () => {
    expect(explicitAriaRole(el('<dialog></dialog>'))).toBeNull();
    expect(explicitAriaRole(el('<div role=""></div>'))).toBeNull();
    expect(explicitAriaRole(el('<div role="x-custom"></div>'))).toBeNull();
  });
});

describe('hasExplicitAriaRole', () => {
  it('answers role="Dialog" and role="x-custom dialog" as a dialog', () => {
    expect(hasExplicitAriaRole(el('<div role="Dialog"></div>'), 'dialog')).toBe(true);
    expect(hasExplicitAriaRole(el('<div role="x-custom dialog"></div>'), 'dialog')).toBe(true);
  });

  it('refuses role="button dialog" as a dialog and answers it as a button', () => {
    const node = el('<div role="button dialog"></div>');
    expect(hasExplicitAriaRole(node, 'dialog')).toBe(false);
    expect(hasExplicitAriaRole(node, 'button')).toBe(true);
  });

  it('matches any of several roles', () => {
    expect(hasExplicitAriaRole(el('<div role="AlertDialog"></div>'), 'dialog', 'alertdialog')).toBe(
      true
    );
    expect(hasExplicitAriaRole(el('<div role="menu"></div>'), 'dialog', 'alertdialog')).toBe(false);
  });

  it('never counts an implicit role, an absent role or a null element', () => {
    expect(hasExplicitAriaRole(el('<dialog open></dialog>'), 'dialog')).toBe(false);
    expect(hasExplicitAriaRole(el('<button></button>'), 'button')).toBe(false);
    expect(hasExplicitAriaRole(el('<div role=""></div>'), 'dialog')).toBe(false);
    expect(hasExplicitAriaRole(null, 'dialog')).toBe(false);
    expect(hasExplicitAriaRole(undefined, 'dialog')).toBe(false);
  });

  it('answers false when no roles are named', () => {
    expect(hasExplicitAriaRole(el('<div role="dialog"></div>'))).toBe(false);
  });
});

describe('closestWhere', () => {
  it('returns the nearest of the element and its ancestors that the predicate accepts', () => {
    container.innerHTML =
      '<section id="outer"><section id="inner"><span id="leaf"></span></section></section>';
    const leaf = container.querySelector('#leaf');
    const isSection = (e: Element) => e.tagName === 'SECTION';
    expect(closestWhere(leaf, isSection)?.id).toBe('inner');
    expect(closestWhere(container.querySelector('#outer'), isSection)?.id).toBe('outer');
    expect(closestWhere(leaf, (e) => e.tagName === 'TABLE')).toBeNull();
    expect(closestWhere(null, isSection)).toBeNull();
    expect(closestWhere(undefined, isSection)).toBeNull();
  });
});

describe('closestWithExplicitRole', () => {
  it('walks the ancestors with the token rule', () => {
    container.innerHTML =
      '<div id="d1" role="x-custom Dialog"><div id="mid" role="group"><span id="leaf"></span></div></div>';
    const leaf = container.querySelector('#leaf');
    expect(closestWithExplicitRole(leaf, 'dialog')?.id).toBe('d1');
    expect(closestWithExplicitRole(leaf, 'dialog', 'group')?.id).toBe('mid');
  });

  it('includes the element itself, like Element.closest', () => {
    const node = el('<div id="self" role="Dialog"><span></span></div>');
    expect(closestWithExplicitRole(node, 'dialog')).toBe(node);
    expect(closestWithExplicitRole(node.parentElement, 'dialog')).toBeNull();
  });

  it('skips an ancestor whose first recognised token is another role', () => {
    container.innerHTML =
      '<div id="real" role="dialog"><div id="btn" role="button dialog"><span id="leaf"></span></div></div>';
    expect(closestWithExplicitRole(container.querySelector('#leaf'), 'dialog')?.id).toBe('real');
  });

  it('answers null with no match, and for a null element', () => {
    const node = el('<dialog open><span></span></dialog>');
    expect(closestWithExplicitRole(node.firstElementChild, 'dialog')).toBeNull();
    expect(closestWithExplicitRole(null, 'dialog')).toBeNull();
  });
});

describe('the interactive definition', () => {
  it('keeps its role tokens lower-case and recognised, and the closest roles a subset', () => {
    for (const role of [...INTERACTIVE_ROLES, ...INTERACTIVE_CLOSEST_ROLES]) {
      expect(ariaRoleFromAttr(role)).toBe(role);
    }
    for (const role of INTERACTIVE_CLOSEST_ROLES) expect(INTERACTIVE_ROLES).toContain(role);
    expect(INTERACTIVE_NON_ROLE_SELECTOR).not.toContain('[role');
  });

  it('the interactive definition answers a non-role match, a mixed-case role and a token list', () => {
    expect(
      matchesNonRoleOrRole(
        el('<button></button>'),
        INTERACTIVE_NON_ROLE_SELECTOR,
        INTERACTIVE_ROLES
      )
    ).toBe(true);
    expect(
      matchesNonRoleOrRole(
        el('<a href="#">x</a>'),
        INTERACTIVE_NON_ROLE_SELECTOR,
        INTERACTIVE_ROLES
      )
    ).toBe(true);
    expect(
      matchesNonRoleOrRole(
        el('<div role="Button"></div>'),
        INTERACTIVE_NON_ROLE_SELECTOR,
        INTERACTIVE_ROLES
      )
    ).toBe(true);
    expect(
      matchesNonRoleOrRole(
        el('<div role="x-custom link"></div>'),
        INTERACTIVE_NON_ROLE_SELECTOR,
        INTERACTIVE_ROLES
      )
    ).toBe(true);
    expect(
      matchesNonRoleOrRole(
        el('<div tabindex="0"></div>'),
        INTERACTIVE_NON_ROLE_SELECTOR,
        INTERACTIVE_ROLES
      )
    ).toBe(true);
  });

  it('the interactive definition refuses a non-interactive first token and plain content', () => {
    expect(
      matchesNonRoleOrRole(
        el('<div role="dialog button"></div>'),
        INTERACTIVE_NON_ROLE_SELECTOR,
        INTERACTIVE_ROLES
      )
    ).toBe(false);
    expect(
      matchesNonRoleOrRole(
        el('<div role="x-custom"></div>'),
        INTERACTIVE_NON_ROLE_SELECTOR,
        INTERACTIVE_ROLES
      )
    ).toBe(false);
    expect(
      matchesNonRoleOrRole(el('<a>no href</a>'), INTERACTIVE_NON_ROLE_SELECTOR, INTERACTIVE_ROLES)
    ).toBe(false);
    expect(
      matchesNonRoleOrRole(
        el('<div tabindex="-1"></div>'),
        INTERACTIVE_NON_ROLE_SELECTOR,
        INTERACTIVE_ROLES
      )
    ).toBe(false);
    expect(
      matchesNonRoleOrRole(el('<p>text</p>'), INTERACTIVE_NON_ROLE_SELECTOR, INTERACTIVE_ROLES)
    ).toBe(false);
  });

  it('keeps a non-role match whatever its role says', () => {
    expect(
      matchesNonRoleOrRole(
        el('<button role="x-custom"></button>'),
        INTERACTIVE_NON_ROLE_SELECTOR,
        INTERACTIVE_ROLES
      )
    ).toBe(true);
    expect(
      matchesNonRoleOrRole(
        el('<button role="presentation"></button>'),
        INTERACTIVE_NON_ROLE_SELECTOR,
        INTERACTIVE_ROLES
      )
    ).toBe(true);
  });

  it('the interactive query keeps document order, returns each element once, and catches div role="Button"', () => {
    container.innerHTML = [
      '<div id="a" role="Button">a</div>',
      '<p id="skip" role="note">not interactive</p>',
      '<button id="b" role="x-custom">b</button>',
      '<div id="c" role="x-custom Link" tabindex="0">c</div>',
      '<section id="d-wrap"><span id="d" role="switch"></span></section>',
      '<input id="e" />',
      '<div id="f" role="dialog button">not a button</div>',
      '<a id="g" href="#" role="button">g</a>',
    ].join('');
    const ids = queryByNonRoleOrRole(
      container,
      INTERACTIVE_NON_ROLE_SELECTOR,
      INTERACTIVE_ROLES
    ).map((e) => e.id);
    expect(ids).toEqual(['a', 'b', 'c', 'd', 'e', 'g']);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('queryByNonRoleOrRole / matchesNonRoleOrRole', () => {
  it('serve a site-specific list: `button, a[href], [role="button"]`', () => {
    container.innerHTML = [
      '<a id="a" href="#">a</a>',
      '<div id="b" role="BUTTON">b</div>',
      '<span id="c" role="link">c</span>',
      '<button id="d" role="x-custom">d</button>',
    ].join('');
    const found = queryByNonRoleOrRole(container, 'button, a[href]', ['button']).map((e) => e.id);
    expect(found).toEqual(['a', 'b', 'd']);
    expect(
      matchesNonRoleOrRole(container.querySelector('#c')!, 'button, a[href]', ['button'])
    ).toBe(false);
  });

  it('with an empty non-role part match by role alone', () => {
    container.innerHTML =
      '<button id="x"></button><div id="y" role="x-custom Alert"></div><div id="z" role="status"></div>';
    expect(queryByNonRoleOrRole(container, '', ['alert']).map((e) => e.id)).toEqual(['y']);
    expect(matchesNonRoleOrRole(container.querySelector('#x')!, '', ['alert'])).toBe(false);
  });
});

describe('explicitRoleSelector (role-token nomination)', () => {
  it('nominates by token in any case, with an optional compound prefix', () => {
    expect(explicitRoleSelector(['dialog'], '[aria-modal="true"]')).toBe(
      '[aria-modal="true"][role~="dialog" i]'
    );
    container.innerHTML = [
      '<div id="a" role="x-custom Navigation"></div>',
      '<div id="b" role="gridcell"></div>',
      '<div id="c" role="NAVIGATION"></div>',
      '<div id="d" role="navigationx"></div>',
    ].join('');
    const ids = Array.from(container.querySelectorAll(explicitRoleSelector(['navigation']))).map(
      (e) => e.id
    );
    expect(ids).toEqual(['a', 'c']);
  });

  it('refuses anything but a role literal, and an empty list is the empty string', () => {
    expect(() => explicitRoleSelector(['x"] *, [a'])).toThrow(/not an ARIA role literal/);
    expect(() => explicitRoleSelector(['Dialog'])).toThrow(/not an ARIA role literal/);
    expect(explicitRoleSelector([])).toBe('');
  });

  it('queryByNonRoleOrRole does not nominate an element with an unrelated role', () => {
    container.innerHTML =
      '<div id="g" role="gridcell"></div><div id="b" role="x-custom button"></div><a id="l" href="#"></a>';
    const seen: string[] = [];
    const real = container.querySelectorAll.bind(container);
    container.querySelectorAll = ((sel: string) => {
      const found = real(sel);
      found.forEach((e) => seen.push(e.id));
      return found;
    }) as typeof container.querySelectorAll;
    expect(queryByNonRoleOrRole(container, 'a[href]', ['button']).map((e) => e.id)).toEqual([
      'b',
      'l',
    ]);
    expect(seen).toEqual(['b', 'l']);
    expect(queryByNonRoleOrRole(container, '', [])).toEqual([]);
  });
});

describe('ariaRoleFromAttr folds and splits by ASCII rules only (ARIA, and CSS [role~="x" i])', () => {
  it('does not fold a KELVIN SIGN or a dotted capital I into a role', () => {
    expect(ariaRoleFromAttr('LIN\u212A')).toBeNull();
    expect(ariaRoleFromAttr('L\u0130NK')).toBeNull();
    expect(ariaRoleFromAttr('LINK')).toBe('link');
  });

  it('does not split a token list on NBSP or a vertical tab', () => {
    expect(ariaRoleFromAttr('x-custom\u00a0button')).toBeNull();
    expect(ariaRoleFromAttr('x-custom\u000bbutton')).toBeNull();
    expect(ariaRoleFromAttr('x-custom\tbutton')).toBe('button');
  });
});
