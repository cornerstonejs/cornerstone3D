import type { Types } from '@cornerstonejs/tools';

/** Lists belong to the application. One annotation can occur in several
 * lists, in a different position in each one. */
export function adjacentAnnotation(
  list: ReadonlySet<string>,
  current: string,
  direction: 1 | -1
) {
  const ids = [...list];
  if (!ids.length) return;
  const i = ids.indexOf(current);
  if (i < 0) return direction === 1 ? ids[0] : ids[ids.length - 1];
  return ids[(i + direction + ids.length) % ids.length];
}

/** Compare the two unions. Shared members keep their eyes. */
export function showLists(
  view: Types.ViewportDisplay,
  previous: ReadonlySet<string>[],
  next: ReadonlySet<string>[]
) {
  const union = (lists: ReadonlySet<string>[]) =>
    new Set(lists.flatMap((list) => Array.from(list)));
  const before = union(previous);
  const after = union(next);
  const overrides: Types.TargetSettings[] = [];
  for (const annotationUID of new Set([...before, ...after])) {
    const visible = after.has(annotationUID);
    if (before.has(annotationUID) === visible) continue;
    const target = { annotationUID };
    if (view.inspect(target)) overrides.push({ target, visible });
  }
  if (overrides.length) view.update({ overrides });
}
