import { metaData, Enums, type Types } from '@cornerstonejs/core';

type SeriesSequence = Types.RtssModule['ReferencedSeriesSequence'];
type Series = SeriesSequence[number];

function uid(series: Series) {
  return series.SeriesInstanceUID ?? series.ReferencedSeriesInstanceUID;
}

/** Accumulate one instance per SOP. The provider can reuse its metadata
 * across exports, including between two views of the same dynamic series. */
export default function getReferencedSeriesSequence(
  sequence: SeriesSequence | undefined,
  metadata: { referencedImageId?: string },
  options?: { metadataProvider?: Pick<typeof metaData, 'get'> }
): SeriesSequence {
  const provider = options?.metadataProvider ?? metaData;
  const source: Series = provider.get(
    Enums.MetadataModules.REFERENCED_SERIES_REFERENCE,
    metadata.referencedImageId
  );
  sequence ??= [];
  if (!source) {
    return sequence;
  }

  let destination = sequence.find((series) => uid(series) === uid(source));
  if (!destination) {
    destination = { ...source, ReferencedInstanceSequence: [] };
    sequence.push(destination);
  }

  const instances = destination.ReferencedInstanceSequence;
  for (const item of source.ReferencedInstanceSequence ?? []) {
    if (
      !instances.some(
        (entry) =>
          entry.ReferencedSOPInstanceUID === item.ReferencedSOPInstanceUID
      )
    ) {
      instances.push({ ...item });
    }
  }
  return sequence;
}
