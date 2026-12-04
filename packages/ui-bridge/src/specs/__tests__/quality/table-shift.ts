/**
 * Test helper for the primary-content cases: move one table group (its
 * members' rects and the group rect) so the group starts at a given top.
 */

import type { ElementDesignData } from '../../../core/types';

/** Move every member of group `key` down (or up) so the group starts at `top`. */
export function shiftTable(
  page: ElementDesignData[],
  top: number,
  key = 'list.table'
): ElementDesignData[] {
  return page.map((e) => {
    const g = e.structure?.group;
    if (!e.structure || g?.key !== key) return e;
    const dy = top - g.rect.y;
    return {
      ...e,
      rect: { ...e.rect, y: e.rect.y + dy },
      structure: { ...e.structure, group: { ...g, rect: { ...g.rect, y: top } } },
    };
  });
}

/** Move every element, and every group rect, down by `dy` (up when negative). */
export function shiftAll(page: ElementDesignData[], dy: number): ElementDesignData[] {
  return page.map((e) => ({
    ...e,
    rect: { ...e.rect, y: e.rect.y + dy },
    ...(e.structure
      ? {
          structure: {
            ...e.structure,
            ...(e.structure.group
              ? {
                  group: {
                    ...e.structure.group,
                    rect: { ...e.structure.group.rect, y: e.structure.group.rect.y + dy },
                  },
                }
              : {}),
          },
        }
      : {}),
  }));
}
