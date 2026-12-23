import {
  directMarks,
  hasSession,
  type DirectMarks,
} from '../../display/proposals';
import {
  getEntry,
  protectedBy,
  type Entry,
} from '../../stateManagement/records';
import {
  bindingForEdit,
  getLabelmap,
  getLabelmaps,
  getSegmentBinding,
} from '../../stateManagement/segmentation/labelmapModel';
import {
  slicesOf,
  storedSlice,
  type LayerSlice,
  type SliceStore,
} from '../../stateManagement/segmentation/labelmapModel/layerSlices';
import type { Segmentation } from '../../types/SegmentationStateTypes';
import { LabelmapFrame } from './labelmapFrame';
import {
  planLabelmapWrite,
  type FrameEdits,
  type LabelmapEdit,
  type LabelmapPlan,
} from './planLabelmapWrite';

/** Another segment keeps every voxel, so the copy gets a layer of its own where
 * the two overlap. */
const KEEP_OTHERS = new Set<Entry>();

const sizeOf = ({ pixels: { dimensions } }: SliceStore) =>
  dimensions[0] * dimensions[1];

/** The voxels of a segment on one slice. Several images can share it. */
function held({ stores }: LayerSlice, label: number, size: number) {
  const found = new Uint8Array(size);
  for (const store of stores) {
    const values = storedSlice(store, size);
    for (let i = 0; i < size; i++) if (values[i] === label) found[i] = 1;
  }
  return found;
}

/**
 * Plan a copy of the voxels of one segment. The two masks pair by source image,
 * whatever the order of their images. `skipped` counts the voxels that locked
 * segments keep out, and `reason` tells why nothing can be copied.
 */
export function planCopy(
  source: Entry,
  target: Entry,
  phase?: number
): {
  plan: LabelmapPlan;
  skipped: number;
  reason?: 'readOnly' | 'locked';
  /** The marks, for a proposal that is open. */
  direct: Map<LabelmapFrame, DirectMarks[]>;
} {
  const from = source.parent.data() as Segmentation;
  const mask = target.parent.data() as Segmentation;
  const binding = getSegmentBinding(from, source.target.segmentIndex);
  const input = binding && slicesOf(getLabelmap(from, binding.labelmapId));
  const home = bindingForEdit(mask, target.target.segmentIndex);
  const layer = home && getLabelmap(mask, home.labelmapId);
  const output = layer && slicesOf(layer);
  if (!input || !output)
    throw new Error('copySegment needs the images of both masks');

  const groups = new Map<object, FrameEdits>();
  const direct = new Map<LabelmapFrame, DirectMarks[]>();
  let marked = 0;
  let move = false;
  let phaseFound = phase === undefined;
  let blocked: { frame: LabelmapFrame; index: number };
  for (const [reference, slice] of input) {
    if (phase !== undefined && slice.group !== phase) continue;
    phaseFound = true;
    const size = sizeOf(slice.stores[0]);
    const marks = held(slice, binding.labelValue, size);
    if (!marks.includes(1)) continue;
    const place = output.get(reference);
    if (
      !place?.stores.every(
        ({ pixels }) =>
          pixels.dimensions[0] === slice.stores[0].pixels.dimensions[0]
      ) ||
      sizeOf(place.stores[0]) !== size
    )
      throw new Error(
        'copySegment requires the same source images and dimensions'
      );
    const offsets: number[] = [];
    const own = held(place, home.labelValue, size);
    const values = place.stores.map((store) => storedSlice(store, size));
    for (let i = 0; i < size; i++) {
      if (!marks[i]) continue;
      offsets.push(i);
      if (own[i]) continue;
      marked++;
      // A label without a segment is data of the application.
      move ||= values.some(
        (labels) => labels[i] && !layer.labelToSegmentIndex?.[labels[i]]
      );
    }
    // Nobody can tell which of several images should take the copy.
    move ||= place.stores.length > 1;
    const [{ pixels, imageId, volume, offset, single }] = place.stores;
    let group = groups.get(pixels);
    if (!group) {
      const frame = new LabelmapFrame(
        mask,
        home.labelmapId,
        pixels,
        { volume, imageId: single ? imageId : undefined },
        place.group ?? slice.group
      );
      groups.set(pixels, (group = { frame, edits: [] }));
    }
    const { frame, edits } = group;
    const k = offset / size;
    const edit: LabelmapEdit = {
      target,
      policy: KEEP_OTHERS,
      marks: {
        slices: new Set([k]),
        visit(_slice, { paint }) {
          for (const i of offsets) paint(i);
        },
      },
      onBlocked(index) {
        blocked = { frame, index };
      },
    };
    edits.push(edit);
    if (hasSession(target.parent, frame.group))
      direct.set(frame, [...(direct.get(frame) ?? []), directMarks(edit)]);
  }
  if (!phaseFound) throw new Error('Unknown dimension group');
  const plan = planLabelmapWrite(
    [...groups.values()],
    false,
    move ? [target] : []
  );
  const copied = plan.writes.reduce((sum, { runs }) => sum + runs.size, 0);
  const skipped = marked - copied;
  return {
    plan,
    skipped,
    reason:
      plan.empty && skipped > 0
        ? whyBlocked(target.parent, blocked)
        : undefined,
    direct,
  };
}

function whyBlocked(
  owner: Entry,
  { frame, index }: { frame: LabelmapFrame; index: number }
) {
  const { segmentationId } = owner.target;
  const slice = Math.floor(index / frame.size);
  const offset = index - slice * frame.size;
  const readOnly = getLabelmaps(owner.data() as Segmentation).some((layer) =>
    frame.at(slice, layer.labelmapId).some((store) => {
      const label = store.pixels.getAtIndex(store.offset + offset);
      const segmentIndex = layer.labelToSegmentIndex?.[label];
      const occupant =
        segmentIndex && getEntry({ segmentationId, segmentIndex });
      return occupant && protectedBy(occupant, 'readOnly');
    })
  );
  return readOnly ? 'readOnly' : 'locked';
}
