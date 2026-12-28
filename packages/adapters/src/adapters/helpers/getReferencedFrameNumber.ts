import { Enums } from '@cornerstonejs/core';
import { utilities as metadataUtilities } from '@cornerstonejs/metadata';

const { MetadataModules } = Enums;

/**
 * The frame that an imageId names, counted from 1, or `undefined` when it
 * names none.
 *
 * No provider that the image loaders register answers `frameNumber` or
 * `frameModule`, so a writer asks the application for those first and this
 * second. The provider's `uriModule` has priority. A provider that is not the
 * default one may not answer it, and then the imageId is parsed here with the
 * same rule: `/frames/4`, `?frame=4` and `&frame=4` all name frame 4.
 */
export function getReferencedFrameNumber(
  metadataProvider: { get: (type: string, imageId: string) => unknown },
  imageId: string
): number | undefined {
  const uriModule = metadataProvider.get(
    MetadataModules.URI_MODULE,
    imageId
  ) as { frameNumber?: number } | undefined;
  const frameNumber = Number(
    uriModule?.frameNumber ??
      metadataUtilities.getUriModule(imageId)?.frameNumber
  );
  return Number.isInteger(frameNumber) && frameNumber > 0
    ? frameNumber
    : undefined;
}
