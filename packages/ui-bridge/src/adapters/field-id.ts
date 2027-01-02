import { isContentRedacted, type RedactionVerdict } from '../core/redaction';
import { cssStringBody } from '../core/selector-literals';

/**
 * The id a form-library adapter gives the field the library calls `name`: the
 * name, unless an element shows that it is private. A field with no element of
 * its own (not mounted, or an object or a list whose parts have the elements)
 * is asked about through its form, where the page has one for it, and through
 * the elements of its parts: `name.part`, `name[0]`.
 */
export function adapterFieldId(
  name: string,
  position: number,
  element: HTMLElement | null,
  form: HTMLFormElement | undefined,
  verdict: RedactionVerdict
): string {
  if (element) return verdict.content ? element.id || `field-${position}` : name;
  const parts = ['.', '['].map((sep) => `[name^="${cssStringBody(name + sep)}"]`).join(', ');
  const isPrivate =
    isContentRedacted(form) ||
    Array.from(document.querySelectorAll<HTMLElement>(parts)).some((el) => isContentRedacted(el));
  return isPrivate ? `field-${position}` : name;
}
