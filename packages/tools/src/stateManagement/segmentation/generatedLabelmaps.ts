import { cache, utilities, type Types } from '@cornerstonejs/core';
import { getPolySeg } from '../../config';
import { mountedViews, mountOf } from '../../display/mounted';
import { SegmentationRepresentations } from '../../enums';
import type {
  LabelmapLayer,
  LabelmapSegmentationData,
} from '../../types/LabelmapTypes';
import type { Segmentation } from '../../types/SegmentationStateTypes';
import { isCurrent, onDetach, segmentationEntry, type Entry } from '../records';
import { shownContours } from './contourSource';
import { createOrExtendPhasedVolume } from './labelmapModel/dynamicLabelmapVolume';
import { seriesFor } from './labelmapModel/labelmapFrames';
import { tagLabelmapVolume } from './labelmapModel/labelmapLayerStore';
import {
  ensureLabelmapState,
  getPrimaryLabelmapId,
} from './labelmapModel/normalizeLabelmapSegmentationData';
import { retireMaskVolumes } from './labelmapModel/maskImageLifetime';

const { Labelmap } = SegmentationRepresentations;

/** Undefined for one mask that fits every phase, as of a 3D series. */
type Phase = number | undefined;
type Frames = { imageIds: string[]; referencedImageIds: string[] };
type Generated = {
  data: LabelmapSegmentationData;
  phases: Map<
    Phase,
    Frames & {
      /** The source that filled the voxels. An edit of it clears this. */
      madeFrom?: unknown;
    }
  >;
};
/** Draws the viewports after a conversion. `replaced` tells that voxels of a
 * mounted mask changed. */
type Redraw = (viewports: Types.IViewport[], replaced: boolean) => void;

/**
 * The labelmaps that the converter made of contours or surfaces, for display.
 * They are a cache of their source, as generated surfaces are. Contours of a 4D
 * series give one mask for each phase, made when a viewport first shows the
 * phase. Together these masks are one 4D labelmap.
 */
const generated = new WeakMap<Entry, Generated>();
// One conversion runs for each phase of a segmentation. No other phase or
// segmentation waits for it.
const jobs = new WeakMap<Entry, Map<Phase, Set<Types.IViewport>>>();
const edits = new WeakMap<Entry, number>();
const builds = new WeakMap<Entry, number>();
const count = (map: WeakMap<Entry, number>, owner: Entry) =>
  map.set(owner, (map.get(owner) ?? 0) + 1);

const dataOf = (owner: Entry) => owner.data() as Segmentation;

/** The labelmap that was made here. An update of the segmentation can clone the
 * record around the same voxels. */
function madeFor(owner: Entry): Generated | undefined {
  const made = generated.get(owner);
  if (!made) return;
  const live = dataOf(owner).representationData.Labelmap;
  if (made.data === live) return made;
  const { volumeId, imageIds } = made.data;
  if (
    !live ||
    live.volumeId !== volumeId ||
    (!volumeId && live.imageIds?.[0] !== imageIds[0])
  )
    return;
  made.data = live;
  return made;
}

/** Whether the labelmap of a segmentation is made from its source here. One that
 * the application supplied is its own. */
export function usesGeneratedLabelmap(mask: Segmentation): boolean {
  const owner = segmentationEntry(mask.segmentationId);
  return (
    !!owner &&
    mask.sourceRepresentation !== Labelmap &&
    (!mask.representationData.Labelmap || !!madeFor(owner))
  );
}

function sourceFor(owner: Entry, viewport: Types.IViewport) {
  const { sourceRepresentation, representationData } = dataOf(owner);
  if (
    !representationData.Contour ||
    sourceRepresentation === SegmentationRepresentations.Surface
  )
    return { phase: undefined, source: representationData.Surface };
  const { phase, contours } = shownContours(owner, viewport);
  return { phase, source: contours };
}

/**
 * The labelmap to draw on a viewport now. A conversion that is still needed runs
 * on its own and draws the viewport again when it ends. Until then an outdated
 * mask of the same phase stays, but never the mask of another phase.
 *
 * @returns `data` is undefined when there is nothing to draw. `pending` tells
 * that a conversion for this viewport runs.
 */
export function generatedLabelmapFor(
  segmentationId: string,
  viewport: Types.IViewport,
  redraw: Redraw
): { data?: LabelmapSegmentationData; pending?: boolean } {
  const owner = segmentationEntry(segmentationId);
  const { phase, source } = sourceFor(owner, viewport);
  if (!source) return {};
  let made = madeFor(owner);
  if (made && !isCached(made)) {
    // A purge of the cache took the voxels. They can be made again.
    discard(owner);
    made = undefined;
  }
  const frames = made?.phases.get(phase);
  const data = frames && made.data;
  if (frames?.madeFrom === source) return { data };
  if (
    !getPolySeg()?.canComputeRequestedRepresentation(segmentationId, Labelmap)
  )
    return { data };
  convert(owner, phase, viewport, redraw);
  return { data, pending: true };
}

/** Whether a viewport shows a phase whose mask is still to be made. The images of
 * the masks so far do not tell whether the viewport can show the segmentation. */
export function lacksShownPhase(
  mask: Segmentation,
  viewport: Types.IViewport
): boolean {
  if (!mask.representationData?.Labelmap || !usesGeneratedLabelmap(mask))
    return false;
  const owner = segmentationEntry(mask.segmentationId);
  const { phase } = sourceFor(owner, viewport);
  return phase !== undefined && !madeFor(owner).phases.has(phase);
}

const isCached = ({ data, phases }: Generated) =>
  (!data.volumeId || !!cache.getVolume(data.volumeId)) &&
  [...phases.values()].every(({ imageIds: [first] }) => cache.getImage(first));

/** Not a viewport that is gone, or that shows another representation by now. */
function wants(viewport: Types.IViewport, segmentationId: string) {
  const mount = mountOf(viewport);
  return (
    !viewport.isDestroyed &&
    (!mount ||
      mount.current.some(
        (item) =>
          item.segmentationId === segmentationId && item.type === Labelmap
      ))
  );
}

function convert(
  owner: Entry,
  phase: Phase,
  viewport: Types.IViewport,
  redraw: Redraw
) {
  const running = jobs.get(owner) ?? new Map<Phase, Set<Types.IViewport>>();
  jobs.set(owner, running);
  if (running.has(phase)) {
    // Edits can come faster than conversions. The result under way shows first,
    // and then the viewport asks for a newer one.
    running.get(phase).add(viewport);
    return;
  }
  const viewports = new Set([viewport]);
  running.set(phase, viewports);
  const { segmentationId } = owner.target;
  // A viewport can turn away and back before the worker is free.
  let dropped = false;
  const isNeeded = () => {
    const needed =
      isCurrent(owner) &&
      usesGeneratedLabelmap(dataOf(owner)) &&
      [...viewports].some((pane) => wants(pane, segmentationId));
    dropped ||= !needed;
    return needed;
  };

  /** Whether voxels were replaced. Undefined without a result. */
  async function run(): Promise<boolean | undefined> {
    const { source } = sourceFor(owner, viewport);
    const edit = edits.get(owner);
    const raw = (await getPolySeg().computeLabelmapData(segmentationId, {
      viewport,
      dimensionGroupNumber: phase ?? dataOf(owner).source?.dimensionGroupNumber,
      isCurrent: isNeeded,
    })) as LabelmapSegmentationData | undefined;
    if (!raw) return;
    if (!isNeeded()) return void release(raw);
    return publish(owner, phase, raw, viewport, {
      madeFrom: edit === edits.get(owner) ? source : undefined,
    });
  }

  run()
    .finally(() => running.delete(phase))
    .then(
      (replaced) => {
        if (
          !isCurrent(owner) ||
          !usesGeneratedLabelmap(dataOf(owner)) ||
          (replaced === undefined && !dropped)
        )
          return;
        const panes = [...viewports].filter((pane) =>
          wants(pane, segmentationId)
        );
        if (panes.length) redraw(panes, !!replaced);
      },
      // The next render of the viewport tries again.
      (error) =>
        utilities.logger.toolsLog.getLogger('generatedLabelmaps').error(error)
    );
}

/** Adds the voxels to the labelmap of the segmentation. Returns whether they
 * replaced voxels that a viewport can already show. */
function publish(
  owner: Entry,
  phase: Phase,
  raw: LabelmapSegmentationData,
  viewport: Types.IViewport,
  mark: { madeFrom?: unknown }
): boolean {
  const frames = framesOf(raw);
  const made = madeFor(owner);
  const kept = made?.phases.get(phase);
  if (kept && sameVoxelGrid(kept, frames, true)) {
    frames.imageIds.forEach((id, i) => {
      const pixels = cache.getImage(id).voxelManager.getScalarData();
      const target = cache.getImage(kept.imageIds[i]);
      target.voxelManager.setFromScalarData(pixels as ArrayLike<number>);
    });
    kept.madeFrom = mark.madeFrom;
    release(raw);
    return true;
  }
  if (
    made &&
    !kept &&
    phase !== undefined &&
    !made.phases.has(undefined) &&
    sameVoxelGrid([...made.phases.values()][0], frames)
  ) {
    made.phases.set(phase, { ...frames, ...mark });
    joinPhases(made, viewport);
    releaseVolume(raw);
    return false;
  }
  // Another grid or voxel type. A new layer name makes every viewport mount it.
  discard(owner);
  const mask = dataOf(owner);
  const { segmentationId } = mask;
  const build = builds.get(owner);
  const labelmapId =
    getPrimaryLabelmapId(segmentationId) + (build ? '-' + build : '');
  count(builds, owner);
  const data = (
    phase === undefined ? { ...raw } : { ...frames }
  ) as LabelmapSegmentationData;
  const layer: LabelmapLayer = {
    labelmapId,
    storageKind: data.volumeId ? 'volume' : 'stack',
    ...(data.volumeId
      ? { volumeId: data.volumeId }
      : {
          imageIds: data.imageIds,
          referencedImageIds: data.referencedImageIds,
        }),
    labelToSegmentIndex: {},
  };
  data.primaryLabelmapId = labelmapId;
  data.labelmaps = { [labelmapId]: layer };
  mask.representationData.Labelmap = data;
  ensureLabelmapState(mask);
  const next: Generated = {
    data,
    phases: new Map([[phase, { ...frames, ...mark }]]),
  };
  generated.set(owner, next);
  if (phase !== undefined) {
    joinPhases(next, viewport);
    releaseVolume(raw);
  }
  return false;
}

/** The images of a result, whether it came as a volume or as a stack. */
function framesOf(data: LabelmapSegmentationData): Frames {
  const volume = data.volumeId && cache.getVolume(data.volumeId);
  return {
    imageIds: volume?.imageIds ?? data.imageIds,
    referencedImageIds:
      volume?.referencedImageIds ?? data.referencedImageIds ?? [],
  };
}

function sameVoxelGrid(a: Frames, b: Frames, sameImages = false) {
  const [first, second] = [a, b].map(({ imageIds }) =>
    cache.getImage(imageIds[0])
  );
  return (
    a.imageIds.length === b.imageIds.length &&
    first.rows === second.rows &&
    first.columns === second.columns &&
    first.voxelManager.getConstructor() ===
      second.voxelManager.getConstructor() &&
    (!sameImages ||
      a.referencedImageIds.every((id, i) => id === b.referencedImageIds[i]))
  );
}

/** Makes one 4D labelmap of the phases so far. */
function joinPhases({ data, phases }: Generated, viewport: Types.IViewport) {
  const layer = data.labelmaps[data.primaryLabelmapId];
  const frames = [...phases.values()];
  // New lists tell every reader of the layer that it changed.
  data.imageIds = layer.imageIds = frames.flatMap((f) => f.imageIds);
  data.referencedImageIds = layer.referencedImageIds = frames.flatMap(
    (f) => f.referencedImageIds
  );
  // A phase without a mask is a hole. The number of phases must be right, or a
  // viewport on a later phase would show the shared one.
  const references: string[][] = [];
  for (const [phase, { referencedImageIds }] of phases)
    references[phase - 1] = referencedImageIds;
  const [first] = layer.referencedImageIds;
  const series =
    seriesFor(layer, first) ?? utilities.getViewportImageIds(viewport) ?? [];
  references.length = series.reduce(
    (last, id) =>
      Math.max(last, utilities.getImageDimensionGroup(series, id) ?? 0),
    references.length
  );
  layer.geometryVolumeId ??= 'labelmap-geometry:' + utilities.uuidv4();
  const volume = createOrExtendPhasedVolume(
    layer.geometryVolumeId,
    references,
    new Map(
      layer.referencedImageIds.map((id, i) => [id, layer.imageIds[i]] as const)
    )
  );
  if (volume) tagLabelmapVolume(volume);
  else delete layer.geometryVolumeId;
}

/** The volume of a result whose images joined a 4D labelmap. */
function releaseVolume({ volumeId }: LabelmapSegmentationData) {
  if (volumeId && cache.getVolume(volumeId))
    cache.removeVolumeLoadObject(volumeId);
}

/** A result that nothing shows. */
function release(raw: LabelmapSegmentationData) {
  retireMaskVolumes(raw.volumeId ? [raw.volumeId] : [], framesOf(raw).imageIds);
}

/** Takes the labelmap away. A viewport can still draw its volume until the next
 * render, so the voxels go after that. */
function discard(owner: Entry) {
  const made = madeFor(owner) ?? generated.get(owner);
  if (!made) return;
  generated.delete(owner);
  const { data, phases } = made;
  const { representationData } = dataOf(owner);
  if (representationData.Labelmap === data) delete representationData.Labelmap;
  retireMaskVolumes(
    [
      data.volumeId,
      ...Object.values(data.labelmaps ?? {}).map((l) => l.geometryVolumeId),
    ].filter(Boolean),
    [...phases.values()].flatMap(({ imageIds }) => imageIds)
  );
}

/** The source changed. A viewport that shows the labelmap keeps it until the new
 * one is there. Without one, nothing should read the outdated voxels. */
export function invalidateGeneratedLabelmaps(owner: Entry) {
  if (!generated.has(owner) && !jobs.has(owner)) return;
  count(edits, owner);
  const made = madeFor(owner);
  if (!made) return discard(owner);
  for (const frames of made.phases.values()) frames.madeFrom = undefined;
  const { segmentationId } = owner.target;
  const shown = [...mountedViews()].some(
    (pane) => mountOf(pane) && wants(pane, segmentationId)
  );
  if (!shown && !jobs.get(owner)?.size) discard(owner);
}

onDetach((entry) => discard(entry));
