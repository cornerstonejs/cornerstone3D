import { cache, Enums, utilities, type Types } from '@cornerstonejs/core';
import type { Annotation } from '../../types/AnnotationTypes';
import { onAttach } from '../records';

// The handles each stored result was measured with, as a short hash. A
// result of other handles is outdated. It is never shown as current.
const measuredWith = new WeakMap<object, string>();

// The results that arrived with their annotation, such as those of a report.
const arrived = new WeakSet<object>();

// The quality of the image that a result was measured on.
const measuredQuality = new WeakMap<object, number>();

const TARGET_PREFIXES = [
  'imageId:',
  'volumeId:',
  'videoId:',
  'frameOfReference:',
];

const { FULL_RESOLUTION } = Enums.ImageQualityStatus;

/** A cached stats key that names a measured image, volume, video or frame
 * of reference. Other keys belong to the tool. */
export function isTargetId(key: string): boolean {
  return TARGET_PREFIXES.some((prefix) => key.startsWith(prefix));
}

function hash(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 =
    Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
    Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 =
    Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
    Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(36) + '.' + (h1 >>> 0).toString(36);
}

/** What a measurement is computed from. The label, the text box, the
 * active handle and the statistics themselves are not part of it. */
export function geometryOf(annotation: Annotation): string {
  const data = annotation?.data;
  const contour = data?.contour;
  return hash(
    JSON.stringify([
      data?.handles?.points ?? null,
      contour?.polyline ?? null,
      contour?.closed ?? null,
      contour?.holes?.map((hole) => hole.polyline) ?? null,
      data?.startCoordinate ?? null,
      data?.endCoordinate ?? null,
    ])
  );
}

/** True for a result of other handles, false for one of these handles, and
 * undefined when nothing recorded how the result was measured. */
export function isOutdated(
  annotation: Annotation,
  result: object,
  geometry = geometryOf(annotation)
): boolean | undefined {
  const measured = measuredWith.get(result);
  return measured === undefined ? undefined : measured !== geometry;
}

/** A result that a tool measured holds its samples, which a report does not. */
function isReported(result: object): boolean {
  return arrived.has(result) && !('statsArray' in result);
}

function resultsOf(annotation: Annotation): [string, object][] {
  return Object.entries(annotation.data?.cachedStats ?? {}).filter(
    (item): item is [string, object] =>
      isTargetId(item[0]) && !!item[1] && typeof item[1] === 'object'
  );
}

/**
 * Whether all results of an annotation came with it, as from a report. They say
 * what was read elsewhere, on the full pixels, so pixels that arrive here do not
 * make them outdated. A change of the annotation does.
 */
export function hasOnlyReportedResults(annotation: Annotation): boolean {
  const results = resultsOf(annotation);
  return (
    results.length > 0 && results.every(([, result]) => isReported(result))
  );
}

/** Whether a tool measured the annotation on this volume. */
export function isMeasuredOnVolume(
  annotation: Annotation,
  volumeId: string
): boolean {
  return resultsOf(annotation).some(
    ([targetId]) =>
      targetId.startsWith('volumeId:') &&
      utilities.getVolumeId(targetId) === volumeId
  );
}

/**
 * Tells which annotations a tool measured on worse pixels of an image than the
 * ones that a viewport shows now.
 *
 * @param isBetterStage - the image on display was replaced by a better stage
 */
export function measuredOnWorseImage(
  image: Types.IImage,
  isBetterStage: boolean
): (annotation: Annotation) => boolean {
  const targetId = 'imageId:' + image.imageId;
  const quality = qualityOf(image);
  return (annotation) => {
    const result = annotation.data?.cachedStats?.[targetId];
    if (!result || typeof result !== 'object' || isReported(result))
      return false;
    return isBetterStage || measuredQuality.get(result) < quality;
  };
}

const qualityOf = (image: Types.IImage | undefined): number =>
  image?.imageQualityStatus ?? FULL_RESOLUTION;

/** Records a result that the tool measured from the current handles. */
export function markMeasured(annotation: Annotation, result: object) {
  if (result && typeof result === 'object')
    measuredWith.set(result, geometryOf(annotation));
}

/**
 * Starts a pass that recalculates the stored results of an annotation, one
 * per measurement target. Call the returned function when the pass ends. A
 * result the pass wrote is current. A target the pass could not measure,
 * because its image is not available, keeps its result only while the
 * handles are the ones it was measured with: missing pixels alone do not make
 * a result outdated, but a result of older handles is removed, so the target
 * is measured again when it is shown.
 */
export function startStatsPass(annotation: Annotation): () => void {
  const cachedStats = annotation.data?.cachedStats as
    | Record<string, unknown>
    | undefined;
  const before = new Map(cachedStats ? Object.entries(cachedStats) : []);
  return () => {
    const stats = annotation.data?.cachedStats as
      | Record<string, unknown>
      | undefined;
    if (!stats) return;
    const geometry = geometryOf(annotation);
    for (const [targetId, result] of Object.entries(stats)) {
      if (!isTargetId(targetId) || !result || typeof result !== 'object')
        continue;
      if (before.get(targetId) !== result) {
        measuredWith.set(result, geometry);
        if (targetId.startsWith('imageId:'))
          measuredQuality.set(
            result,
            qualityOf(cache.getImage(targetId.slice('imageId:'.length)))
          );
      } else if (isOutdated(annotation, result, geometry))
        delete stats[targetId];
    }
  };
}

// A result that arrives with its annotation, such as one imported from a
// report, belongs to the handles it arrives with.
onAttach((entry) => {
  if (!entry.target.annotationUID) return;
  const annotation = entry.data() as Annotation;
  const stats = annotation?.data?.cachedStats;
  if (!stats || typeof stats !== 'object') return;
  let geometry: string;
  for (const result of Object.values(stats)) {
    if (result && typeof result === 'object' && !measuredWith.has(result)) {
      measuredWith.set(result, (geometry ??= geometryOf(annotation)));
      arrived.add(result);
    }
  }
});
