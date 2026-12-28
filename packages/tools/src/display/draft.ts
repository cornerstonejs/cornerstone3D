import { cache, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import type { Segmentation } from '../types/SegmentationStateTypes';
import { storeGesture } from './commitDrafts';
import { guardMarkers } from './gesture';
import { previewChange } from './previewChange';
import { inputHeld } from '../eventListeners/pointerState';
import { segmentColor } from './colors';
import { activeSegmentationEntry, check } from './evaluation';
import { scopeContext } from './scope';
import {
  getLabelmapForSegment,
  getLabelmap,
  getLabelmapIds,
  bindingForEdit,
} from '../stateManagement/segmentation/labelmapModel';
import { MaskDelta } from '../utilities/segmentation/maskDelta';
import { EditRules, Role } from '../utilities/segmentation/editRules';
import {
  GridMismatch,
  LabelmapFrame,
  volumeShowing,
  type FrameLink,
} from '../utilities/segmentation/labelmapFrame';
import {
  storedSlice,
  type SliceStore,
} from '../stateManagement/segmentation/labelmapModel/layerSlices';
import { sparseMarks, wordsOf } from '../utilities/segmentation/editRegions';
import { StrokeMarks } from '../utilities/segmentation/strokeMarks';
import { planLabelmapWrite } from '../utilities/segmentation/planLabelmapWrite';
import { separateLayers } from '../utilities/segmentation/separateLayers';
import {
  replaces,
  resolveOverwritePolicy,
  type OverwritePolicy,
} from '../utilities/segmentation/overwritePolicy';
import { labelmapFrameGroup } from '../stateManagement/segmentation/labelmapModel/labelmapFrames';
import { getShownGroup } from '../stateManagement/segmentation/labelmapModel/shownTimePoint';
import { onVolumeMade } from '../stateManagement/segmentation/labelmapModel/labelmapLayerStore';
import { getReferencedImageIdForImageIndex } from '../stateManagement/segmentation/labelmapModel/labelmapImageIdMapping';
import {
  followEdits,
  performEdit,
  recordStorage,
  replaying,
  type StorageChange,
} from '../stateManagement/editHistory';
import {
  findHome,
  layoutOf,
  originsOf,
  type DraftHome,
  type Origins,
} from './draftHome';
import { addPreviewColor, removePreviewColor } from './previewColors';
import { DraftProjection, draftPixels } from './draftProjection';
import {
  getDynamicLabelmapDimensionGroup,
  getVoxelManagerDimensionGroup,
} from '../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';
import { released } from './lifetime';
import {
  checkWrite,
  displayChanged,
  editEntry,
  isCurrent,
  keepDestinations,
  onAccessChange,
  onAttach,
  onDetach,
  onWithdraw,
  pendingSegment,
} from '../stateManagement/records';
import type { Entry } from '../stateManagement/records';
import {
  cancelPendingOf,
  closeIfEmpty,
  hasPending,
  leavePending,
  openProposal,
  pendingProposals,
  proposalOf,
  proposalsOf,
  renewProposal,
  showPrompt,
  type DirectMarks,
  type Prompt,
  type Proposal,
} from './proposals';
import type { SegmentTarget } from './types';

type Pixels = Types.IVoxelManager<number>;
type Viewport = Types.IViewport;
type Changes = StrokeMarks | MaskDelta;
type DraftOptions = {
  target: SegmentTarget;
  /** The segment, when the caller has found it before. */
  entry?: Entry;
  /** Missing for a prediction that an application adds without a pane. */
  viewport?: Viewport;
  pixels: Pixels;
  imageId?: string;
  volumeId?: string;
  color?: Types.Color;
  hover?: boolean;
  /** A stroke that is stored on release. It reads the stored voxels, is drawn
   * above every pending one, and never becomes a part of the proposal. */
  direct?: boolean;
  /** The policy of a planned edit. A stroke resolves it with its first mark. */
  policy?: OverwritePolicy;
  /** A finished result that nobody has corrected. A newer one replaces it. */
  prediction?: boolean;
  /** Stays below the strokes of the user, also when it is newer. */
  beneathStrokes?: boolean;
};

const log = utilities.logger.toolsLog.getLogger('display.draft');

/** Voxels of a layer where a locked segment can be. */
type Held = Pick<SliceStore, 'pixels' | 'offset'> &
  Partial<Pick<SliceStore, 'current'>> & { roles: Uint8Array };

/** The bounds of the marks since the previous repaint, on their own grid. */
export type DraftRegion = { pixels: Pixels; bounds: Types.BoundsIJK };

let repaint: (
  segmentationId: string,
  layers?: ReadonlySet<string>,
  region?: DraftRegion
) => void = (segmentationId) => displayChanged(undefined, { segmentationId });
/** The panes draw the marks of a stroke in progress without an event. */
export function drawStrokesWith(callback: typeof repaint) {
  repaint = callback;
}

/** The strokes on display. History alone holds the closed ones. */
const drafts = new Set<LabelmapDraft>();
keepDestinations((entry) =>
  [...drafts].some((draft) => draft.entry === entry && !draft.options.hover)
);
const writing = new WeakMap<Pixels, LabelmapDraft>();

/**
 * Follow the current storage. A stroke stays with its segment and its source
 * images when the library moves the segment to another layer. A replacement
 * by an application discards just the work tied to that storage. Both end the
 * outstanding handles, even when other strokes keep the proposal open.
 *
 * @param voxelsChanged - An application can have stored other voxels.
 */
export function refreshDrafts(segmentationId?: string, voxelsChanged = false) {
  // A request writes into the storage that it was made for.
  cancelPendingOf(
    ({ target }, draft) =>
      (!segmentationId || target.segmentationId === segmentationId) &&
      !draft.follow()
  );
  if (!drafts.size) return;
  const changed = new Set<Proposal>();
  const stale: LabelmapDraft[] = [];
  const layouts = new Map<Entry, string>();
  for (const draft of [...drafts]) {
    const { parent, target } = draft.entry;
    if (segmentationId && target.segmentationId !== segmentationId) continue;
    let layout = layouts.get(parent);
    if (layout === undefined) layouts.set(parent, (layout = layoutOf(parent)));
    const { pixels } = draft;
    const follows = draft.follow(layout);
    // Another volume over the same images is no other storage.
    if (follows && draft.pixels === pixels) continue;
    if (draft.proposed) changed.add(proposalOf(parent, draft.group));
    if (!follows) stale.push(draft);
  }
  for (const draft of stale) draft.discard();
  for (const proposal of changed)
    if (proposal) renewProposal(proposal.owner, proposal.group);
  for (const draft of stale) {
    displayChanged(undefined, draft.entry.target);
    draft.leavePrompt();
  }
  if (stale.length) utilities.HistoryMemo.DefaultHistoryMemo.notify();
  if (!replaying()) makeRoom(segmentationId, voxelsChanged);
}

/**
 * A new segment gets its place on the shared layer, and an application can write
 * a label without a segment there. A proposal that waits on the layer can have a
 * policy that leaves them alone, and then both have to show. So the segment of
 * the proposal moves to a layer of its own.
 */
function makeRoom(segmentationId?: string, voxelsChanged = false) {
  for (const draft of [...drafts]) {
    if (segmentationId && draft.entry.target.segmentationId !== segmentationId)
      continue;
    // One move settles every stroke of the segment.
    if (
      draft.active &&
      draft.finished &&
      draft.proposed &&
      (draft.sharesLayer ||
        ((voxelsChanged || draft.reopened) && draft.coversLabel))
    )
      try {
        for (const change of draft.moveAway()) recordStorage(change);
      } catch (error) {
        // The edit that brought the segment is stored already.
        log.error('Cannot show a proposal on a layer of its own', error);
      }
  }
}

followEdits(() => refreshDrafts());
onAccessChange(() => refreshDrafts());

// A stroke itself can ask for the volume, so wait until it is done.
let volumeMade = false;
onVolumeMade(() => {
  if (volumeMade || !drafts.size) return;
  volumeMade = true;
  queueMicrotask(() => {
    volumeMade = false;
    refreshDrafts();
  });
});

/** Even an empty starting state needs an identity. A newer result can
 * arrive and be rejected while the worker runs. In that case there is
 * no visible preview at either end, but the old result is stale. */
export function capturePreviewSession(owner: Entry, group?: number) {
  refreshDrafts(owner.target.segmentationId);
  const proposal = openProposal(owner, group);
  const empty = !proposal.open;
  return () =>
    proposalOf(owner, group) === proposal && (!empty || !proposal.open);
}

/**
 * An edit in progress, or one that waits for a decision. It stores only its
 * marks: paint and erase of one segment. The read side overlays them on the
 * live buffer. A zero is a real erase and a missing entry reads the committed
 * data. A voxel that is put back leaves the marks again. The planner decides
 * again from these marks what is stored, so nothing here writes a voxel. No
 * preview value is allocated in the label space or in a shared color table.
 */
export class LabelmapDraft {
  readonly entry: Entry;
  readonly view: utilities.VoxelManager<number>;
  readonly options: Omit<DraftOptions, 'entry'>;
  readonly memo: ReturnType<typeof createDraftMemo>;
  readonly group?: number;
  readonly reference: Types.ViewReference;
  /** The markers that this result was calculated from. */
  prompt?: Prompt;
  /** An eraser clears every segment that the policy lets it take, and not the
   * selected one alone. */
  everySegment = false;
  /** The marks by voxel. A stroke has its own label for paint and 0 for
   * erase. */
  changes: Changes;
  private home: DraftHome;
  private origins: Origins = new Map();
  private layout: string;
  private overwrite?: OverwritePolicy;
  private rules?: EditRules;
  private frame?: LabelmapFrame;
  /** Where locked segments can be, by slice of the marks. */
  private readonly held = new Map<number, Held[]>();
  private shown = false;
  /** The gesture is complete, so history and a decision can own it. */
  private sealed = false;
  /** A mark lies over a label that stays on the same layer. */
  private hidesNeighbor = false;
  /** The layer that the segment has for the picture of this stroke. */
  private storage: StorageChange[] = [];
  /** Closed for the moment. A step can open it again unless it is gone. */
  private closed = false;
  /** An application can have changed the voxels while it was closed. */
  reopened = false;
  private gone = false;
  private updateQueued = false;
  /** Includes any layers changed on opening, before the first microtask. */
  private readonly changedLayers = new Set<string>();
  private region?: DraftRegion;
  /** Voxels that the application changed after Accept. */
  private readonly omitted = new Set<number>();
  private readonly projection: DraftProjection;
  /** The slices whose marks reach the other layers. */
  private readonly claimed = new Set<number>();
  private swatch?: ReturnType<typeof addPreviewColor>;

  constructor(
    options: DraftOptions,
    changes: Changes | ReadonlyMap<number, number> = new Map()
  ) {
    const { entry, ...rest } = options;
    // An accepted edit may outlive every pane that showed it.
    const origin = options.viewport && new WeakRef(options.viewport);
    this.options = {
      ...rest,
      get viewport() {
        return origin?.deref();
      },
    };
    const { target, pixels, viewport, imageId, volumeId } = options;
    this.entry = entry ?? editEntry(target);
    if (!this.entry) throw new Error('Cannot preview an unknown segment');
    this.changes =
      changes instanceof MaskDelta || changes instanceof StrokeMarks
        ? changes
        : StrokeMarks.from(changes, frameSizeOf(pixels));
    const mask = this.entry.parent.data() as Segmentation;
    const binding = bindingForEdit(mask, target.segmentIndex);
    const layer =
      getLabelmapForSegment(mask, target.segmentIndex) ??
      (binding && getLabelmap(mask, binding.labelmapId));
    const id = volumeId ?? layer?.volumeId ?? layer?.geometryVolumeId;
    const volume = id && cache.getVolume(id);
    this.home = {
      labelmapId: binding?.labelmapId,
      label: binding?.labelValue ?? target.segmentIndex,
      layer,
      pixels,
      volume,
      imageId,
    };
    this.layout = layoutOf(this.entry.parent);
    // An image belongs to its own phase, whichever one the panes show.
    this.group =
      getVoxelManagerDimensionGroup(pixels) ??
      (imageId && layer?.imageIds
        ? labelmapFrameGroup(
            layer,
            getReferencedImageIdForImageIndex(
              layer,
              layer.imageIds.indexOf(imageId)
            )
          )
        : getDynamicLabelmapDimensionGroup(volume, viewport)
            ?.dimensionGroupNumber);
    if (imageId) this.origins = originsOf(this.home, [0], this.group);
    this.reference = viewport?.getViewReference?.();
    this.overwrite = options.policy;
    this.view = new utilities.VoxelManager<number>(pixels.dimensions, {
      _get: (i) => this.read(i),
      _set: (i, value) => this.write(i, value),
      _getConstructor: () => this.pixels.getConstructor(),
      _getScalarData: () => this.readAll(),
      _id: 'draft-' + utilities.uuidv4(),
    });
    this.projection = new DraftProjection(
      this.home,
      this.changes,
      this.group,
      () => this.invalidate(),
      options.beneathStrokes
    );
    this.projection.takes = (value) => this.erases(value);
    this.memo = createDraftMemo(this.view, (index) => this.replaced(index));
  }

  /** What a strategy reads: the stroke over the older pending ones, or over
   * the stored voxels when it is direct. */
  private read(index: number) {
    if (!this.options.direct) return draftPixels(this.pixels).getAtIndex(index);
    return this.over(this.pixels.getAtIndex(index), this.changes.get(index));
  }

  private readAll() {
    if (!this.options.direct) return draftPixels(this.pixels).getScalarData();
    const values = this.pixels.getScalarData().slice();
    this.changes.forEach((mark, index) => {
      values[index] = this.over(values[index], mark);
    });
    return values as ArrayLike<number>;
  }

  /** A stored value with a mark over it. */
  private over(value: number, mark: number | undefined) {
    if (mark) return mark;
    return mark === 0 && this.erases(value) ? 0 : value;
  }

  /** The value that a mark replaced. */
  private replaced(index: number) {
    if (!this.changes.has(index)) return;
    return this.options.direct
      ? this.pixels.getAtIndex(index)
      : this.projection.beneath(index);
  }

  private writable() {
    if (
      this.changes instanceof MaskDelta ||
      this.closed ||
      this.sealed ||
      released(this.options.viewport) ||
      !isCurrent(this.entry)
    )
      return;
    return this.changes;
  }

  /** The label of the segment paints, 0 erases and null puts the voxel back.
   * A stroke never paints another label. The result tells whether the voxel
   * belongs to the region of the stroke, also when nothing had to change. */
  private write(index: number, value: number | null) {
    const changes = this.writable();
    if (
      !changes ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index >= this.pixels.getScalarDataLength()
    )
      return false;
    if (value === this.home.label) return this.paint(index, changes);
    if (value === 0) return this.erase(index, changes);
    return (
      (value == null || value === this.replaced(index)) && this.putBack(index)
    );
  }

  /** A clipped row or column of the brush in one slice. Check the open
   * stroke once, but apply the same lock and overwrite rules at each voxel.
   * Opening can change the layer, so the first row uses ordinary writes. */
  writeRun(first: number, last: number, step: number, value: number) {
    if (
      !this.shown ||
      (value !== 0 && value !== this.home.label) ||
      step <= 0 ||
      !Number.isSafeInteger(first) ||
      !Number.isSafeInteger(last) ||
      first < 0 ||
      last >= this.pixels.getScalarDataLength()
    )
      return false;
    const changes = this.writable();
    if (!changes) return true;

    let from: number;
    let to: number;
    for (let i = first; i <= last; i += step) {
      if (value ? this.paint(i, changes) : this.erase(i, changes)) {
        from ??= i;
        to = i;
      }
    }
    if (from !== undefined) {
      this.view._markModified(from);
      if (from !== to) this.view._markModified(to);
    }
    return true;
  }

  private paint(index: number, changes: StrokeMarks) {
    const { label } = this.home;
    if (changes.get(index) === label) return true;
    if (this.blocked(index)) return false;
    this.putBack(index);
    // Holding the voxel already is no reason to mark it, unless the mark takes
    // it from a segment on another layer.
    const held = this.below(index).every((value) => value === label);
    if (held && !this.takesBeside(index)) return true;
    this.hidesNeighbor ||= this.staysAt(index);
    changes.set(index, label);
    this.reveal(index);
    return true;
  }

  /** Whether the stored label is one that a paint mark leaves alone. */
  private staysAt(index: number) {
    const { appliedRules: rules } = this;
    return (
      (rules.sharesLayer || rules.policy === 'none') &&
      rules.keeps(this.pixels.getAtIndex(index))
    );
  }

  private erase(index: number, changes: StrokeMarks) {
    if (changes.get(index) === 0) return true;
    if (this.everySegment && this.blocked(index)) return false;
    this.putBack(index);
    const found =
      this.below(index).some((value) => this.erases(value)) ||
      (this.everySegment && this.takesBeside(index));
    if (!found) return true;
    changes.set(index, 0);
    this.reveal(index);
    return true;
  }

  /** The values that a mark decides about. A direct stroke is newer than the
   * proposal and writes the stored voxel under it. */
  private below(index: number, pixels = this.pixels) {
    const shown =
      pixels === this.pixels
        ? this.projection.beneath(index)
        : draftPixels(pixels).getAtIndex(index);
    return this.options.direct ? [shown, pixels.getAtIndex(index)] : [shown];
  }

  /** What an erase mark clears on the layer of the segment. No mark counts on a
   * stored voxel of a locked segment. */
  private erases(value: number) {
    if (!this.everySegment) return value === this.home.label;
    return !!value && !this.appliedRules.keeps(value);
  }

  /** Whether no segment of any layer holds the voxel, stored or pending. */
  isEmpty(index: number) {
    let held = !!draftPixels(this.pixels).getAtIndex(index);
    const layers = getLabelmapIds(this.entry.parent.data() as Segmentation);
    this.visitLayers(index, layers, ({ pixels }, at) => {
      held ||= !!draftPixels(pixels).getAtIndex(at);
    });
    return !held;
  }

  private reveal(index: number) {
    if (!this.shown) {
      if (!this.options.hover) clearHover(this.options.viewport);
      this.open();
      // A color of its own has to reach the actors first.
      if (this.swatch || !this.options.direct)
        displayChanged(undefined, this.entry.target);
    } else {
      this.claim(Math.floor(index / frameSizeOf(this.pixels)));
      this.projection.changed(index);
    }
    this.invalidate(index);
  }

  /** Nothing of the stroke stays at this voxel: it shows, and Accept stores,
   * what was there before, on every layer. */
  putBack(index: number) {
    if (this.changes instanceof MaskDelta || !this.changes.delete(index))
      return false;
    this.projection.dropped(index);
    this.invalidate(index);
    return true;
  }

  private get frameHere() {
    const { appliedRules, pixels, volume, options, group } = this;
    return (this.frame ??= new LabelmapFrame(
      this.entry.parent.data() as Segmentation,
      appliedRules.labelmapId,
      pixels,
      { volume, imageId: this.home.imageId, viewport: options.viewport },
      group
    ));
  }

  private visitLayers(
    index: number,
    layers: readonly string[],
    visit: (store: SliceStore, at: number) => void
  ) {
    if (!layers.length) return;
    const frame = this.frameHere;
    const slice = Math.floor(index / frame.size);
    const offset = index - slice * frame.size;
    try {
      for (const id of layers)
        for (const store of frame.at(slice, id))
          visit(store, store.offset + offset);
    } catch (error) {
      // Accept refuses this storage and names the reason.
      if (!(error instanceof GridMismatch)) throw error;
    }
  }

  /** Whether a locked segment has the voxel, on any layer. Accept leaves such a
   * mark out. */
  private blocked(index: number) {
    if (!this.appliedRules.locks) return false;
    const size = frameSizeOf(this.pixels);
    const slice = Math.floor(index / size);
    const at = index - slice * size;
    return this.heldOn(slice).some(
      ({ pixels, offset, roles }) =>
        roles[pixels.getAtIndex(offset + at)] === Role.Locked
    );
  }

  /** The same for a whole slice, with the values that it has now. */
  private lockedIn(slice: number) {
    const size = frameSizeOf(this.pixels);
    const layers = this.heldOn(slice).map((store) => ({
      values: storedSlice(store, size),
      roles: store.roles,
    }));
    if (!layers.length) return;
    return (offset: number) => {
      for (const { values, roles } of layers)
        if (roles[values[offset]] === Role.Locked) return true;
      return false;
    };
  }

  private heldOn(slice: number): Held[] {
    const known = this.held.get(slice);
    if (known) return known;
    const { appliedRules: rules, pixels } = this;
    const size = frameSizeOf(pixels);
    const held: Held[] = [];
    this.held.set(slice, held);
    const own = rules.rolesOn(rules.labelmapId);
    if (own.includes(Role.Locked))
      held.push({ pixels, offset: slice * size, roles: own });
    try {
      for (const id of rules.others) {
        const roles = rules.rolesOn(id);
        if (!roles.includes(Role.Locked)) continue;
        for (const store of this.frameHere.at(slice, id))
          held.push({ ...store, roles });
      }
    } catch (error) {
      // Accept refuses this storage and names the reason.
      if (!(error instanceof GridMismatch)) throw error;
    }
    return held;
  }

  private get appliedRules() {
    return (this.rules ??= new EditRules(this.entry, this.policy));
  }

  /** Whether a paint mark takes the voxel from a segment on another layer. */
  private takesBeside(index: number) {
    const { appliedRules: rules } = this;
    let takes = false;
    this.visitLayers(index, rules.others, ({ labelmapId, pixels }, at) => {
      const roles = rules.pendingRolesOn(labelmapId);
      takes ||= this.below(at, pixels).some(
        (value) => roles[value] === Role.Replaced
      );
    });
    return takes;
  }

  /** Connect the marks of a slice with the other layers. What they take there
   * follows from the voxels at the moment of each read. */
  private claim(slice: number) {
    if (this.claimed.has(slice)) return;
    this.claimed.add(slice);
    const { appliedRules: rules } = this;
    try {
      for (const id of rules.others) {
        const roles = rules.pendingRolesOn(id);
        if (!roles.includes(Role.Replaced)) continue;
        const takes = (value: number) => roles[value] === Role.Replaced;
        for (const store of this.frameHere.at(slice, id))
          this.projection.claim(store, slice, takes, this.everySegment);
      }
    } catch (error) {
      // Accept refuses this storage and names the reason.
      if (!(error instanceof GridMismatch)) throw error;
    }
  }

  private invalidate(index?: number) {
    // A change of placement or an edit of another draft can affect older
    // marks too. Only narrow the repaint for known marks on the same grid.
    if (index === undefined || !this.volume || this.home.imageId) {
      this.region = undefined;
    } else if (!this.updateQueued) {
      const [x, y, z] = this.pixels.toIJK(index);
      this.region = {
        pixels: this.pixels,
        bounds: [
          [x, x],
          [y, y],
          [z, z],
        ],
      };
    } else if (this.region) {
      utilities.VoxelManager.addBounds(
        this.region.bounds,
        this.pixels.toIJK(index)
      );
    }
    if (this.updateQueued) return;
    this.updateQueued = true;
    queueMicrotask(() => {
      this.updateQueued = false;
      const { region } = this;
      this.region = undefined;
      this.projection.flush(this.changedLayers);
      if (!this.shown) {
        this.changedLayers.clear();
        return;
      }
      const { target } = this.entry;
      // The pointer only adds marks, so draw them and tell nobody.
      if (this.sealed) displayChanged(undefined, target);
      else {
        const { labelmapId } = this.home;
        if (labelmapId) this.changedLayers.add(labelmapId);
        repaint(
          target.segmentationId,
          labelmapId ? this.changedLayers : undefined,
          region
        );
      }
      this.changedLayers.clear();
    });
  }

  /** Resolved with the first mark and kept until the decision. */
  get policy(): OverwritePolicy {
    return (this.overwrite ??= resolveOverwritePolicy(
      this.entry.parent,
      this.options.viewport
    ));
  }
  get active() {
    return this.shown;
  }
  /** The complete result of one action, not a gesture in progress. */
  get finished() {
    return this.sealed;
  }
  /** Cancelled or discarded. No step brings it back. */
  get removed() {
    return this.gone;
  }
  get proposal() {
    return proposalOf(this.entry.parent, this.group);
  }
  get automatic() {
    return !!this.options.prediction || !!this.prompt?.carry;
  }
  get pixels() {
    return this.home.pixels;
  }
  get volume() {
    return this.home.volume;
  }
  matches(viewport: Viewport) {
    const { volume, group, home } = this;
    return (
      group === undefined ||
      getDynamicLabelmapDimensionGroup(volume, viewport)
        ?.dimensionGroupNumber === group ||
      (!!home.imageId &&
        !!home.layer &&
        getShownGroup(home.layer, viewport) === group)
    );
  }
  /** A prediction that can be stored as it is, without its voxel list. */
  get singleMask() {
    if (this.changes instanceof MaskDelta && this.projection.isSoleWriter())
      return this.changes;
  }

  /** Accept applies the strokes in this order, from the bottom up. */
  above(other: LabelmapDraft) {
    return this.projection.above(other.projection);
  }

  get labelmapId() {
    return this.home.labelmapId;
  }
  /** Where the marks are stored, to find them in a frame. */
  get place(): DraftHome & { group?: number } {
    return (this.placed ??= { ...this.home, group: this.group });
  }
  private placed?: DraftHome & { group?: number };

  /** What a direct edit does to the other segments under an erase mark. */
  get scope() {
    return this.everySegment ? ('everySegment' as const) : undefined;
  }

  get slices(): Iterable<number> {
    return this.changes.slices;
  }

  /** The marks that are still part of the proposal, paint or erase. */
  forEachMark(
    visit: (index: number, paints: boolean) => void,
    from?: number,
    to?: number
  ) {
    const { label } = this.home;
    this.changes.forEach(
      (value, index) => {
        if (!this.covered(index)) visit(index, value === label);
      },
      from,
      to
    );
  }

  /** Whether a mark is left, apart from the given voxels and those that a write
   * of the application won. A mark under a newer edit counts, because Undo of
   * that edit shows it again, and so does one that a lock blocks. */
  hasMarks(except?: ReadonlySet<number>) {
    const { changes, omitted } = this;
    if (!except?.size && !omitted.size) return changes.size > 0;
    let left = false;
    changes.forEach((_value, index) => {
      if (!except?.has(index) && !omitted.has(index)) left = true;
    });
    return left;
  }

  /** Whether a newer stored stroke won this voxel. */
  covered(index: number) {
    return this.projection.covered(index);
  }

  /** The marks that a newer stored edit wins. */
  claimsOf({ target, policy, scope, marks }: DirectMarks, link: FrameLink) {
    const own = this.entry === target;
    const lost: number[] = [];
    if (!own && !replaces(policy, this.entry)) return lost;
    const erased =
      own || (scope === 'everySegment' && checkWrite(this.entry).allowed);
    marks.forEach((inside, index) => {
      if (!erased && !inside) return;
      const i = link.voxelOutside(index);
      if (i !== undefined && this.changes.has(i) && !this.covered(i))
        lost.push(i);
    });
    return lost;
  }

  cover(indices: number[], cover: boolean) {
    this.projection.cover(indices, cover);
  }

  /** Leave out voxels where the application stored something else after Accept.
   * A reopened preview then shows what Redo will store. */
  omit(indices: Iterable<number>) {
    const next = [...indices].filter(
      (index) => this.changes.has(index) && !this.covered(index)
    );
    for (const index of next) this.omitted.add(index);
    this.projection.cover(next, true);
  }

  /**
   * Stay with the segment and the source images. Returns false when they or
   * their storage were replaced. Marks keep their index, because the library
   * only moves a segment to a layer with the same grid.
   */
  follow(layout = layoutOf(this.entry.parent)): boolean {
    const { entry, home, origins, group, options } = this;
    if (this.gone || !isCurrent(entry)) return false;
    const next = findHome(entry, home, origins, group, options.viewport);
    if (!next) return false;
    if (next !== home || layout !== this.layout || !this.claimsHold)
      this.settle(next, layout);
    return true;
  }

  /** The stroke takes voxels from the images that the other layers have now,
   * and the volumes that draw them show it. It leaves the locked ones there. */
  private get claimsHold() {
    const mask = this.entry.parent.data() as Segmentation;
    return (
      [...this.held.values()]
        .flat()
        .every(({ current }) => current?.() ?? true) &&
      this.projection.claimedStores.every((store) => {
        const drawn = volumeShowing(mask, store, this.group);
        return store.current() && (!drawn || drawn === store.volume);
      })
    );
  }

  /** Show the same marks on the current layers. */
  private settle(next: DraftHome, layout: string) {
    const { home, shown } = this;
    if (shown) this.undraw();
    if (writing.get(home.pixels) === this) {
      writing.delete(home.pixels);
      writing.set(next.pixels, this);
    }
    this.region = undefined;
    this.home = next;
    this.placed = undefined;
    this.layout = layout;
    this.rules = undefined;
    this.frame = undefined;
    this.held.clear();
    const { changes } = this;
    if (next.label !== home.label) {
      if (changes instanceof MaskDelta)
        this.changes = changes.relabel(next.label);
      else
        changes.forEach((mark, index) => {
          if (mark) changes.set(index, next.label);
        });
    }
    this.projection.place(next, this.changes);
    if (shown) this.draw();
  }

  private draw() {
    const { target, viewport } = this.options;
    const { layer, label } = this.home;
    // A segment without a row yet has no color on the actors.
    const color =
      this.options.color ??
      (viewport && pendingSegment(this.entry)
        ? segmentColor(viewport, target.segmentationId, target.segmentIndex)
        : undefined);
    this.swatch = addPreviewColor(layer, target.segmentIndex, label, color);
    this.projection.color = this.swatch;
    // An erase of one segment never touches another one.
    this.projection.locks = this.appliedRules.locks
      ? {
          has: (index) => this.blocked(index),
          within: (slice) => this.lockedIn(slice),
          erases: this.everySegment,
        }
      : undefined;
    for (const slice of this.changes.slices) this.claim(slice);
    this.projection.open();
    this.projection.flush(this.changedLayers);
  }

  private undraw() {
    this.projection.close();
    this.claimed.clear();
    removePreviewColor(this.home.layer, this.swatch);
    this.swatch = undefined;
    this.projection.color = undefined;
  }

  /** Show the marks. This and `conceal` send no event. Returns false when the
   * voxels that the marks were made for are gone. */
  open(): boolean {
    if (this.shown) return true;
    if (!this.follow()) return false;
    this.closed = false;
    this.reopened = this.sealed;
    this.shown = true;
    drafts.add(this);
    if (this.proposed)
      openProposal(this.entry.parent, this.group).strokes.add(this);
    if (!this.sealed) writing.set(this.pixels, this);
    this.draw();
    return true;
  }

  /** Whether a step could show the marks again. */
  get reopens(): boolean {
    const { entry, home, origins, group, options } = this;
    return (
      !this.gone &&
      isCurrent(entry) &&
      !!findHome(entry, home, origins, group, options.viewport)
    );
  }

  /** The step that made this stroke runs again, so what the application did
   * after a later Accept counts no more. */
  restart() {
    this.projection.cover([...this.omitted], false);
    this.omitted.clear();
  }

  conceal() {
    this.closed = true;
    if (!this.shown) return;
    this.shown = false;
    drafts.delete(this);
    if (writing.get(this.pixels) === this) writing.delete(this.pixels);
    const { proposal } = this;
    if (proposal?.strokes.delete(this)) closeIfEmpty(proposal);
    this.undraw();
  }

  /** The gesture is complete. From now on the marks belong to these voxels. */
  seal() {
    if (this.sealed) return;
    this.sealed = true;
    if (writing.get(this.pixels) === this) writing.delete(this.pixels);
    this.origins = originsOf(this.home, this.markedSlices(), this.group);
  }

  private markedSlices(): Iterable<number> {
    return this.home.imageId ? [0] : this.slices;
  }

  /** The user decides about these marks later. */
  get proposed() {
    return !this.options.hover && !this.options.direct;
  }

  /** Everything that the pointer drew since it went down. A brush can reach
   * several images that have no common volume. They share one step. */
  private get gesture() {
    return strokesOf(this.options.viewport).filter(
      ({ entry, options }) =>
        entry === this.entry && !options.direct === !this.options.direct
    );
  }

  /** The tool calls this once on release, regardless of the number of
   * pointer moves. A hover never owns a step or ends a redo. */
  finishStroke() {
    if (!this.shown || this.sealed || !this.proposed) return;
    const frames = this.gesture;
    // Every mark was put back, so there is nothing to undo or to accept.
    if (!frames.some((frame) => frame.changes.size)) {
      for (const frame of frames) frame.cancel();
      return;
    }
    // A proposal keeps the layer, because it stays on display.
    const storage = frames.flatMap((frame) => frame.storage.splice(0));
    if (this.needsLayer) {
      storage.push(...this.moveAway());
      refreshDrafts(this.entry.target.segmentationId);
    }
    for (const frame of frames) frame.seal();
    performEdit(
      {
        affected: frames.map((frame) => frame.entry),
        parts: [previewChange(frames)],
      },
      true,
      storage
    );
  }

  /** A stroke in progress on a layer with a segment that keeps its voxels, or
   * over a label that belongs to none and stays. */
  get needsLayer(): boolean {
    return (
      !this.sealed &&
      this.changes.size > 0 &&
      (this.sharesLayer || this.coversLabel)
    );
  }

  /** The segment and those that keep their voxels under it are both visible
   * only on two layers. */
  get sharesLayer(): boolean {
    return this.appliedRules.sharesLayer;
  }

  /** The same for a label without a segment. Nobody lists those, so only the
   * voxels under the paint can tell. Most slices of a mask are empty. */
  get coversLabel(): boolean {
    this.reopened = false;
    const { appliedRules: rules, changes, pixels } = this;
    if (rules.policy !== 'none') return false;
    const size = frameSizeOf(pixels);
    for (const slice of changes.slices) {
      const offset = slice * size;
      const stored = storedSlice({ pixels, offset }, size);
      const words = wordsOf(stored);
      for (let i = 0; i < size; i++) {
        if (words && !(i & 3) && !words[i >> 2]) i += 3;
        else if (
          rules.keeps(stored[i]) &&
          changes.get(offset + i) &&
          !this.covered(offset + i)
        )
          return true;
      }
    }
    return false;
  }

  /**
   * A layer shows one label for each voxel, so a stroke hides a label that
   * stays under it. Once it covers one, give the segment the layer that it
   * would get on release, and both show while it is drawn. The next move draws
   * on that layer.
   */
  showNeighbor() {
    if (!this.hidesNeighbor || !this.needsLayer) return;
    this.hidesNeighbor = false;
    const made = this.moveAway();
    if (!made.length) return;
    this.storage.push(...made);
    const { target } = this.entry;
    refreshDrafts(target.segmentationId);
    displayChanged(undefined, target);
  }

  /** The picture of the stroke is no longer needed. The edit that stores it
   * makes the layer again, as a part of its step, when the segments overlap. */
  returnLayer() {
    const storage = this.storage.splice(0).reverse();
    for (const change of storage) {
      const { part } = change;
      if (part.check(true) === true) part.replay(true);
      else recordStorage(change);
    }
    if (storage.length) refreshDrafts(this.entry.target.segmentationId);
  }

  /** Give the segment a layer of its own. */
  moveAway(): StorageChange[] {
    try {
      return separateLayers([this.entry], this.frameHere.sources());
    } catch (error) {
      // The paint covers the other segment until Accept, as during the drag.
      if (!(error instanceof GridMismatch)) throw error;
      return [];
    }
  }

  /** Drop the marks for good, without a step and without an event. */
  discard() {
    this.gone = true;
    this.conceal();
    this.returnLayer();
    this.changes = new StrokeMarks(frameSizeOf(this.pixels));
    this.projection.place(this.home, this.changes);
  }

  /** The mask is gone without a step, and its markers go with it. */
  leavePrompt() {
    if (this.prompt) showPrompt(this.proposal?.prompt, this.prompt);
  }

  cancel() {
    if (this.gone) return;
    const { shown, entry } = this;
    this.discard();
    if (shown) {
      displayChanged(undefined, entry.target);
      this.leavePrompt();
    }
    utilities.HistoryMemo.DefaultHistoryMemo.notify();
  }

  /** Plan the foreground of a model for the place that this draft stands for,
   * under the overwrite policy of its first result. */
  predict(
    indices: ReadonlySet<number>,
    automatic: boolean
  ): { result: LabelmapDraft; storage: StorageChange[] } {
    const { entry, policy, options } = this;
    const length = this.pixels.getScalarDataLength();
    const { frameHere: frame } = this;
    const marks = sparseMarks(frame.size, (visit) => {
      for (const index of indices)
        if (Number.isSafeInteger(index) && index >= 0 && index < length)
          visit(index, true);
    });
    const plan = () => {
      const { frameHere: frame } = this;
      const edits = [{ target: entry, policy, marks }];
      return planLabelmapWrite([{ frame, edits }], true);
    };
    let planned = plan();
    let storage: StorageChange[] = [];
    if (planned.splits.size && (!planned.empty || planned.held)) {
      storage = separateLayers(planned.splits, planned.covers);
      // This place moves along with its segment.
      this.follow();
      planned = plan();
    }
    const {
      records: [record],
    } = planned;
    const { home } = this;
    const result = new LabelmapDraft(
      {
        target: options.target,
        entry,
        viewport: options.viewport,
        color: options.color,
        pixels: this.pixels,
        imageId: home.imageId,
        volumeId: home.imageId ? undefined : home.volume?.volumeId,
        policy,
        prediction: automatic,
        beneathStrokes: true,
      },
      record?.changes
    );
    result.seal();
    return { result, storage };
  }

  /** Whether a finished result can become the proposal. One with markers or
   * with corrections stays, and so does a gesture in progress. */
  static canShow(owner: Entry, group?: number, viewport?: Viewport) {
    if (inputHeld() || (viewport && released(viewport))) return false;
    refreshDrafts(owner.target.segmentationId);
    const proposal = proposalOf(owner, group);
    return (
      !proposal?.pending &&
      ![...(proposal?.strokes ?? [])].some((d) => d.prompt || !d.automatic)
    );
  }

  /** Publish the planned result of one action in one render pass. Several
   * segments share the step and the later decision. */
  static show(
    parts: readonly { options: DraftOptions; changes: Changes }[],
    viewport?: Viewport,
    storage?: readonly StorageChange[]
  ): boolean {
    if (!parts.length) return false;
    const next = parts.map(
      ({ options, changes }) =>
        new LabelmapDraft({ ...options, prediction: true }, changes)
    );
    const [{ entry, group }] = next;
    if (!LabelmapDraft.canShow(entry.parent, group, viewport)) return false;
    const prior = [...(proposalOf(entry.parent, group)?.strokes ?? [])];
    clearHover(viewport);
    for (const draft of next) draft.seal();
    performEdit(
      {
        affected: next.map((draft) => draft.entry),
        parts: [previewChange(next, prior)],
      },
      true,
      storage
    );
    return true;
  }

  /** Store a gesture right away. It never was a proposal, so the stroke and
   * the decision are one step. */
  accept() {
    if (!this.shown || this.sealed) return false;
    return storeGesture(this.gesture, this.options.viewport);
  }

  /** Drop what the pointer drew so far. */
  cancelGesture() {
    for (const frame of this.gesture) frame.cancel();
  }
}

function frameSizeOf({ dimensions: [width, height] }: Pixels) {
  return width * height;
}

/** The strokes that a pane did not finish yet. */
function strokesOf(viewport?: Viewport) {
  return [...drafts].filter(
    (draft) =>
      !draft.finished &&
      !draft.options.hover &&
      draft.options.viewport === viewport
  );
}

/** What the pointer draws in a pane at the moment. */
export function openStroke(viewport: Viewport): LabelmapDraft | undefined {
  return strokesOf(viewport)[0];
}

export function sessionFor(viewport: Viewport): Proposal | undefined {
  if (released(viewport)) return;
  const owner = activeSegmentationEntry(scopeContext(viewport));
  if (!owner) return;
  // A cache entry can be replaced without a segmentation event.
  refreshDrafts(owner.target.segmentationId);
  for (const proposal of proposalsOf(owner)) {
    if (!proposal.open) continue;
    const [draft = proposal.pending.source.draft] = proposal.strokes;
    if (draft.matches(viewport)) return proposal;
  }
}

/** The markers of all open masks except the one that this pane works on. */
export function markersElsewhere(viewport: Viewport): Set<string> {
  const open = new Set(pendingProposals());
  for (const { proposal } of drafts) if (proposal) open.add(proposal);
  open.delete(sessionFor(viewport));
  return new Set(
    [...open].flatMap(
      ({ prompt }) =>
        prompt?.annotations.map(({ annotationUID }) => annotationUID) ?? []
    )
  );
}

const held = ['hidden', 'locked', 'readOnly', 'view', 'editingDisabled'];
/** Why a prompt cannot change a mask in this pane now: the open one, or else
 * the selected segment. */
export function promptsHeld(viewport: Viewport, selected?: SegmentTarget) {
  const open = sessionFor(viewport)?.prompt?.source.draft.entry.target;
  const target = open ?? selected;
  const decision = target && check(viewport, 'paint', target);
  if (decision && 'reason' in decision && held.includes(decision.reason))
    return { reason: decision.reason, target };
}

/** A marker moves while the pane works on its mask, and only then. */
guardMarkers((viewport, annotationUID) => {
  if (!drafts.size && !hasPending()) return true;
  if (markersElsewhere(viewport).has(annotationUID)) return false;
  const { prompt } = sessionFor(viewport) ?? {};
  return (
    !prompt?.annotations.some((item) => item.annotationUID === annotationUID) ||
    !promptsHeld(viewport)
  );
});

export function visibleIn(viewport: Viewport) {
  return [...(sessionFor(viewport)?.strokes ?? [])];
}

export function clearHover(viewport?: Viewport) {
  for (const d of drafts) {
    if (d.options.hover && (!viewport || d.options.viewport === viewport))
      d.cancel();
  }
}

export function hasDraft(viewport: Viewport) {
  return !!sessionFor(viewport);
}

/** Only transient feedback, a request and a stroke still in progress belong to
 * a pane. Navigation and tool changes never decide about finished work. */
export function leaveDrafts(viewport?: Viewport) {
  leavePending(viewport);
  for (const draft of drafts) {
    if (!viewport || (!draft.finished && draft.options.viewport === viewport))
      draft.cancel();
  }
}

export function cancelDrafts(collectionId: string) {
  let changed = cancelPendingOf((entry) => entry.collectionId === collectionId);
  for (const draft of drafts) {
    if (draft.entry.collectionId !== collectionId) continue;
    draft.cancel();
    changed = true;
  }
  return changed;
}

// A deleted segment takes its strokes along, and Undo brings both back.
const removed = new WeakMap<Entry, LabelmapDraft[]>();
onDetach((entry, remember) => {
  cancelPendingOf((target) => target === entry);
  const pending: LabelmapDraft[] = [];
  for (const draft of drafts) {
    if (draft.entry !== entry) continue;
    if (remember && draft.proposed) {
      draft.conceal();
      draft.leavePrompt();
      pending.push(draft);
    } else draft.cancel();
  }
  if (pending.length) removed.set(entry, pending);
});
function bringBack(entry: Entry) {
  const pending = removed.get(entry);
  if (!pending) return;
  removed.delete(entry);
  for (const draft of pending)
    if (draft.open() && draft.prompt) showPrompt(draft.prompt);
}
onAttach(bringBack);
onWithdraw(bringBack);

/** The writer of a strategy. It writes into the stroke, and never into a stored
 * buffer. Like a history writer it knows only the voxels that it changed, gives
 * the value before the change, and takes a change back on null. */
function createDraftMemo(
  view: Pixels,
  replaced: (index: number) => number | undefined
) {
  const voxelManager = new utilities.VoxelManager<number>(view.dimensions, {
    _get: replaced,
    _set: (index, value) => view.setAtIndex(index, value),
    _getConstructor: () => view.getConstructor(),
  });
  voxelManager.sourceVoxelManager = view;
  return {
    id: utilities.uuidv4(),
    operationType: 'preview',
    segmentationVoxelManager: view,
    voxelManager,
    commitMemo: () => false,
    restoreMemo: () => {},
  };
}

export function draftFor(options: DraftOptions) {
  refreshDrafts(options.target.segmentationId);
  const current = writing.get(options.pixels);
  if (
    current?.entry === editEntry(options.target) &&
    current?.options.viewport === options.viewport &&
    !!current.options.hover === !!options.hover &&
    !!current.options.direct === !!options.direct
  ) {
    return current;
  }
  return new LabelmapDraft(options);
}

/** Called only by rendering. Readers of cached images and volumes are unaffected. */
export function renderPixels(pixels: Pixels): Pixels {
  return utilities.VoxelManager.forRender(pixels);
}

export function renderImage(image: Types.IImage) {
  const voxelManager = utilities.VoxelManager.forRender(image?.voxelManager);
  if (!image || voxelManager === image.voxelManager) return image;
  return {
    ...image,
    voxelManager,
    getPixelData: () => voxelManager.getScalarData(),
  } as Types.IImage;
}
