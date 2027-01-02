import type { ElementDesignData } from '../../../core/types';
import type { QualityPageData, QualityRowSpace } from '../../quality-types';
import { isRendered } from '../../quality/geometry';
import { siblingRows } from '../../quality/sibling-rows';

/**
 * What the page reports for rows in which nothing stands but the elements
 * themselves: set spacing fills every distance. `kindOf` names another kind for
 * the space between two elements.
 */
export function rowsAsPainted(
  elements: readonly ElementDesignData[],
  kindOf: (before: string, after: string) => QualityRowSpace['kind'] = () => 'gap'
): QualityPageData {
  const rendered = elements.filter(isRendered);
  const rows = siblingRows(
    rendered,
    rendered.every((e) => e.structure !== undefined)
  );
  return {
    rowLines: rows.map(({ items }) => {
      const things: Array<{ x1: number; x2: number; last: string }> = [];
      const spaces: QualityRowSpace[] = [];
      const at = items.map(({ elementId, rect }) => {
        const box = things[things.length - 1];
        const x2 = rect.x + rect.width;
        // Elements that overlap are one thing on the line.
        if (box && rect.x < box.x2) {
          box.x2 = Math.max(box.x2, x2);
        } else {
          if (box) {
            const kind = kindOf(box.last, elementId);
            spaces.push({ kind, width: rect.x - box.x2, container: 0 });
          }
          things.push({ x1: rect.x, x2, last: elementId });
        }
        things[things.length - 1].last = elementId;
        return things.length - 1;
      });
      return {
        elementIds: items.map((i) => i.elementId),
        at,
        things: things.map(({ x1, x2 }) => ({ x1, x2 })),
        spaces,
      };
    }),
  };
}
