import imageIdToURI from '../utilities/imageIdToURI';
import type { DisplaySetDescriptor } from './DisplaySetDescriptor';

type Registration = Pick<
  DisplaySetDescriptor,
  'imageId' | 'imageIds' | 'volumeId'
> & {
  length: number;
  aliases: Set<string>;
  sources: Set<string>;
};

// Only canonical IDs have a registration. A cache alias points to one
// descriptor, while a frame may belong to several display sets.
export const registrations = new Map<string, Registration>();
const idsBySource = new Map<string, Set<string>>();

export function clearDisplaySetIndex(id?: string) {
  if (!id) {
    registrations.clear();
    idsBySource.clear();
    return;
  }
  for (const source of registrations.get(id)?.sources ?? []) {
    const ids = idsBySource.get(source);
    ids?.delete(id);
    if (!ids?.size) idsBySource.delete(source);
  }
  registrations.delete(id);
}

/** A registered object can receive its images later, when a viewport
 * mounts it. Refresh on read in constant time for unchanged descriptors.
 * Passing aliases explicitly (registration) always rebuilds the index. */
export function indexSources(
  id: string,
  { imageId, imageIds, volumeId }: DisplaySetDescriptor,
  aliases?: Set<string>
) {
  const previous = registrations.get(id);
  const length = imageIds?.length ?? 0;
  if (
    !aliases &&
    previous &&
    previous.imageIds === imageIds &&
    previous.length === length &&
    previous.imageId === imageId &&
    previous.volumeId === volumeId
  )
    return;

  aliases ??= previous?.aliases ?? new Set();
  clearDisplaySetIndex(id);
  const sources = new Set<string>();
  for (const alias of aliases) sources.add(imageIdToURI(alias));
  if (imageId) sources.add(imageIdToURI(imageId));
  for (const frame of imageIds ?? []) sources.add(imageIdToURI(frame));
  if (volumeId) sources.add(volumeId);
  registrations.set(id, {
    imageId,
    imageIds,
    volumeId,
    length,
    aliases,
    sources,
  });
  for (const source of sources) {
    const ids = idsBySource.get(source) ?? new Set<string>();
    ids.add(id);
    idsBySource.set(source, ids);
  }
}

export function findIds(sourceId: string): string[] {
  const ids =
    idsBySource.get(sourceId) ?? idsBySource.get(imageIdToURI(sourceId));
  return ids ? [...ids] : [];
}
