import { cache, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import type { Segmentation } from '../types/SegmentationStateTypes';
import { storeGesture } from './commitDrafts';
import { previewChange } from './previewChange';
import { inputHeld } from '../eventListeners/pointerState';
import { segmentColor } from './colors';
import { activeSegmentationEntry } from './evaluation';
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
import { sparseMarks } from '../utilities/segmentation/editRegions';
import { StrokeMarks } from '../utilities/segmentation/strokeMarks';
import {
  planLabelmapWrite,
  type DisplacedVoxels,
} from '../utilities/segmentation/planLabelmapWrite';
import { separateLayers } from '../utilities/segmentation/separateLayers';
import {
  replaces,
  resolveOverwritePolicy,
  type OverwritePolicy,
} from '../utilities/segmentation/overwritePolicy';
import { labelmapFrameGroup } from '../stateManagement/segmentation/labelmapModel/labelmapFrames';
import { onVolumeMade } from '../stateManagement/segmentation/labelmapModel/labelmapLayerStore';
import { getReferencedImageIdForImageIndex } from '../stateManagement/segmentation/labelmapModel/labelmapImageIdMapping';
import {
  followEdits,
  performEdit,
  type StorageChange,
} from '../stateManagement/editHistory';
import {
  findHome,
  frameOf,
  layoutOf,
  originsOf,
  type DraftHome,
  type Origins,
} from './draftHome';
import { addPreviewColor, removePreviewColor } from './previewColors';
import {
  DraftProjection,
  draftPixels,
  type Placement,
} from './draftProjection';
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
  onAttach,
  onDetach,
  onWithdraw,
  pendingSegment,
} from '../stateManagement/records';
import type { Entry } from '../stateManagement/records';
import {
  closeIfEmpty,
  leavePending,
  openProposal,
  proposalOf,
  proposalsOf,
  renewProposal,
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
  /** What a planned prediction takes from segments on other layers. */
  displaced?: readonly DisplacedVoxels[];
  /** A finished result that nobody has corrected. A newer one replaces it. */
  prediction?: boolean;
  /** Stays below the strokes of the user, also when it is newer. */
  beneathStrokes?: boolean;
};

let repaint = (segmentationId: string) =>
  displayChanged(undefined, { segmentationId });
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
 */
export function refreshDrafts(segmentationId?: string) {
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
  for (const { entry } of stale) displayChanged(undefined, entry.target);
  if (stale.length) utilities.HistoryMemo.DefaultHistoryMemo.notify();
}

followEdits(() => refreshDrafts());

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
  readonly view: Pixels;
  readonly options: Omit<DraftOptions, 'displaced' | 'entry'>;
  readonly memo: ReturnType<typeof createDraftMemo>;
  readonly group?: number;
  readonly reference: Types.ViewReference;
  /** The markers that this result was calculated from. */
  prompt?: Prompt;
  /** A lock kept some voxels of this prediction out of the proposal. */
  locked = false;
  /** An eraser clears every segment that the policy lets it take, and not the
   * selected one alone. */
  everySegment = false;
  /** The marks by voxel. A stroke has its own label for paint and any other
   * value for erase. */
  changes: Changes;
  private home: DraftHome;
  private origins: Origins = new Map();
  private layout: string;
  private overwrite?: OverwritePolicy;
  private rules?: EditRules;
  private frame?: LabelmapFrame;
  private shown = false;
  /** The gesture is complete, so history and a decision can own it. */
  private sealed = false;
  /** Closed for the moment. A step can open it again unless it is gone. */
  private closed = false;
  private gone = false;
  private updateQueued = false;
  /** Voxels that Accept could not store. */
  private readonly omitted = new Set<number>();
  private readonly projection: DraftProjection;
  private readonly displaced = new Map<
    Pixels,
    {
      part: DraftProjection;
      changes: Changes;
      on: Placement;
      store: SliceStore;
    }
  >();
  /** Every voxel that the marks ever took on another layer, by the buffer of
   * its slice. A later edit can have cleared one for now, and its Undo brings
   * it back. */
  private readonly taken = new WeakMap<object, Set<number>>();
  private swatch?: ReturnType<typeof addPreviewColor>;

  constructor(
    options: DraftOptions,
    changes: Changes | ReadonlyMap<number, number> = new Map()
  ) {
    const { displaced, entry, ...rest } = options;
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
    for (const { store, changes: lost, shift } of displaced ?? [])
      this.takeFrom(store, shift, lost);
    this.memo = createDraftMemo(this.view, (index) => this.replaced(index));
  }

  private takeFrom(
    store: SliceStore,
    shift: number,
    changes: Changes = new StrokeMarks(frameSizeOf(store.pixels))
  ) {
    const { pixels, volume, imageId, single } = store;
    const on = { pixels, volume, imageId: single ? imageId : undefined };
    const part = new DraftProjection(
      on,
      changes,
      this.group,
      () => this.invalidate(),
      this.options.beneathStrokes
    );
    this.projection.displace(part, shift);
    const taken = { part, changes, on, store };
    this.displaced.set(pixels, taken);
    return taken;
  }

  /** What a strategy reads: the stroke over the older pending ones, or over
   * the stored voxels when it is direct. */
  private read(index: number) {
    if (!this.options.direct) return draftPixels(this.pixels).getAtIndex(index);
    return this.changes.get(index) ?? this.pixels.getAtIndex(index);
  }

  private readAll() {
    if (!this.options.direct) return draftPixels(this.pixels).getScalarData();
    const values = this.pixels.getScalarData().slice();
    this.changes.forEach((value, index) => {
      values[index] = value;
    });
    return values as ArrayLike<number>;
  }

  /** The value that a mark replaced. */
  private replaced(index: number) {
    if (!this.changes.has(index)) return;
    return this.options.direct
      ? this.pixels.getAtIndex(index)
      : this.projection.beneath(index);
  }

  /** The label of the segment paints, 0 erases and null puts the voxel back.
   * A stroke never paints another label. The result tells whether the voxel
   * belongs to the region of the stroke, also when nothing had to change. */
  private write(index: number, value: number | null) {
    if (
      this.changes instanceof MaskDelta ||
      this.closed ||
      this.sealed ||
      released(this.options.viewport) ||
      !isCurrent(this.entry) ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index >= this.pixels.getScalarDataLength()
    )
      return false;
    if (value === this.home.label) return this.paint(index, this.changes);
    if (value === 0) return this.erase(index, this.changes);
    return (
      (value == null || value === this.replaced(index)) && this.putBack(index)
    );
  }

  private paint(index: number, changes: StrokeMarks) {
    const { label } = this.home;
    if (changes.get(index) === label) return true;
    if (this.blocked(index)) return false;
    this.putBack(index);
    // Holding the voxel already is no reason to mark it, unless the mark takes
    // it from a segment on another layer.
    const held = this.below(index).every((value) => value === label);
    if (!this.displace(index) && held) return true;
    changes.set(index, label);
    this.reveal(index);
    return true;
  }

  private erase(index: number, changes: StrokeMarks) {
    const marked = changes.get(index);
    if (marked !== undefined && marked !== this.home.label) return true;
    if (this.everySegment && this.blocked(index)) return false;
    this.putBack(index);
    const found = this.below(index).some((value) => this.erases(value));
    const displaced = this.everySegment && this.displace(index);
    if (!found && !displaced) return true;
    // Any value but the own label erases.
    changes.set(index, this.uncovered(index));
    this.reveal(index);
    return true;
  }

  /** The values that a mark decides about. A direct stroke is newer than the
   * proposal and writes the stored voxel under it. */
  private below(index: number) {
    const shown = this.projection.beneath(index);
    return this.options.direct
      ? [shown, this.pixels.getAtIndex(index)]
      : [shown];
  }

  private erases(value: number) {
    if (!this.everySegment) return value === this.home.label;
    const { appliedRules: rules } = this;
    const role = rules.rolesOn(rules.labelmapId)[value];
    return !!value && role !== Role.Kept && role !== Role.Locked;
  }

  /** What an erase shows. An older pending stroke can lie on a segment that
   * keeps its voxels under this policy. */
  private uncovered(index: number) {
    const { labelmapId } = this.appliedRules;
    const stored = this.pixels.getAtIndex(index);
    return this.appliedRules.rolesOn(labelmapId)[stored] === Role.Kept
      ? stored
      : 0;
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
    } else this.projection.changed(index);
    this.invalidate();
  }

  /** Nothing of the stroke stays at this voxel: it shows, and Accept stores,
   * what was there before, on every layer. */
  putBack(index: number) {
    if (this.changes instanceof MaskDelta || !this.changes.delete(index))
      return false;
    for (const { part, changes: lost } of this.displaced.values()) {
      const at = index + part.shift;
      if (lost.has(at)) {
        lost.delete(at);
        part.dropped(at);
      }
    }
    this.projection.dropped(index);
    this.invalidate();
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

  /** The other layers under a voxel, with the rules that Accept applies. */
  private besides(
    index: number,
    visit: (store: SliceStore, at: number, roles: Uint8Array) => void
  ) {
    const { appliedRules: rules } = this;
    this.visitLayers(index, rules.others, (store, at) =>
      visit(store, at, rules.rolesOn(store.labelmapId))
    );
  }

  private blocked(index: number) {
    let locked = false;
    this.besides(index, ({ pixels }, at, roles) => {
      if (roles[pixels.getAtIndex(at)] === Role.Locked) locked = true;
    });
    const { appliedRules: rules } = this;
    const occupant = this.pixels.getAtIndex(index);
    return locked || rules.rolesOn(rules.labelmapId)[occupant] === Role.Locked;
  }

  private get appliedRules() {
    return (this.rules ??= new EditRules(this.entry, this.policy));
  }

  private lose(store: SliceStore, at: number, index: number) {
    const { changes, part } =
      this.displaced.get(store.pixels) ?? this.takeFrom(store, at - index);
    (changes as StrokeMarks).set(at, 0);
    if (this.shown) part.changed(at);
  }

  private displace(index: number) {
    let displaced = false;
    this.besides(index, (store, at, roles) => {
      const held = draftPixels(store.pixels).getAtIndex(at);
      if (roles[held] !== Role.Replaced) return;
      this.lose(store, at, index);
      displaced = true;
    });
    return displaced;
  }

  /** The same for every mark at once, one slice at a time. */
  private displaceAll() {
    const { appliedRules: rules } = this;
    if (!rules.others.length || !this.changes.size) return;
    const frame = this.frameHere;
    const { size } = frame;
    let slice = -1;
    let besides: {
      store: SliceStore;
      roles: Uint8Array;
      held: (offset: number) => number;
      taken?: ReadonlySet<number>;
    }[] = [];
    try {
      // A newer edit can cover a mark for now. Undo of it shows the mark again.
      this.changes.forEach((mark, index) => {
        if (mark !== this.home.label && !this.everySegment) return;
        const k = Math.floor(index / size);
        if (k !== slice) {
          slice = k;
          besides = rules.others.flatMap((id) =>
            frame.at(k, id).map((store) => {
              const pixels = draftPixels(store.pixels);
              const stored =
                pixels === store.pixels ? storedSlice(store, size) : undefined;
              return {
                store,
                taken: this.taken.get(this.sliceBehind(store, size)),
                roles: rules.rolesOn(id),
                held: stored
                  ? (offset) => stored[offset]
                  : (offset) => pixels.getAtIndex(store.offset + offset),
              };
            })
          );
        }
        const offset = index - k * size;
        for (const { store, roles, held, taken } of besides) {
          const value = held(offset);
          if (roles[value] === Role.Replaced || (!value && taken?.has(offset)))
            this.lose(store, store.offset + offset, index);
        }
      });
    } catch (error) {
      if (!(error instanceof GridMismatch)) throw error;
    }
  }

  private sliceBehind({ pixels, volume, offset, single }: SliceStore, size) {
    return single
      ? frameOf({ pixels }, 0)
      : frameOf({ pixels, volume }, offset / size, this.group);
  }

  private rememberTaken() {
    const [width, height] = this.pixels.dimensions;
    const size = width * height;
    for (const { changes, on } of this.displaced.values()) {
      const slices = new Map<number, Set<number>>();
      changes.forEach((_value, at) => {
        const slice = Math.floor(at / size);
        let taken = slices.get(slice);
        if (!taken) {
          const frame = frameOf(on, slice, this.group);
          taken = this.taken.get(frame) ?? new Set();
          this.taken.set(frame, taken);
          slices.set(slice, taken);
        }
        taken.add(at - slice * size);
      });
    }
  }

  private invalidate() {
    if (this.updateQueued) return;
    this.updateQueued = true;
    queueMicrotask(() => {
      this.updateQueued = false;
      this.projection.flush();
      if (!this.shown) return;
      const { target } = this.entry;
      // The pointer only adds marks, so draw them and tell nobody.
      if (this.sealed) displayChanged(undefined, target);
      else repaint(target.segmentationId);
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
      (home.imageId &&
        labelmapFrameGroup(
          home.layer,
          viewport.getViewReference?.()?.referencedImageId
        ) === group)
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

  /** Whether a mark is left, apart from the given voxels and those that an
   * earlier Accept left out. A mark under a newer edit counts, because Undo of
   * that edit shows it again. */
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

  /** Leave out voxels that Accept could not store. A reopened preview then
   * shows what Redo will store. */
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
    if (next !== home || layout !== this.layout || !this.displacedAreDrawn)
      this.settle(next, layout);
    return true;
  }

  /** What the stroke takes from another layer has to show on the volume that
   * draws that layer now. */
  private get displacedAreDrawn() {
    const mask = this.entry.parent.data() as Segmentation;
    return [...this.displaced.values()].every(({ store, on }) => {
      const drawn = volumeShowing(mask, store, this.group);
      return !drawn || drawn === on.volume;
    });
  }

  /** Show the same marks on the current layers. */
  private settle(next: DraftHome, layout: string) {
    const { home, shown } = this;
    if (shown) this.undraw();
    if (writing.get(home.pixels) === this) {
      writing.delete(home.pixels);
      writing.set(next.pixels, this);
    }
    this.home = next;
    this.placed = undefined;
    this.layout = layout;
    this.rules = undefined;
    this.frame = undefined;
    const { changes } = this;
    if (!(changes instanceof MaskDelta))
      changes.forEach((value, index) =>
        changes.set(
          index,
          value === home.label ? next.label : this.uncovered(index)
        )
      );
    else if (next.label !== home.label)
      this.changes = changes.relabel(next.label);
    this.rememberTaken();
    this.displaced.clear();
    this.projection.place(next, this.changes);
    this.displaceAll();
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
    this.projection.open();
    this.projection.flush();
  }

  private undraw() {
    this.projection.close();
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

  /** The step that made this stroke runs again. A later Accept had left out
   * voxels, and Undo has taken that Accept back. */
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
    let storage: StorageChange[] = [];
    // The segment and those that keep their voxels under it are both visible
    // only on two layers.
    if (this.needsLayer) {
      try {
        storage = separateLayers([this.entry], this.frameHere.sources());
      } catch (error) {
        // The paint covers the other segment until Accept, as during the drag.
        if (!(error instanceof GridMismatch)) throw error;
      }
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

  /** A stroke in progress on a layer with a segment that keeps its voxels. */
  get needsLayer(): boolean {
    return (
      !this.sealed && this.changes.size > 0 && this.appliedRules.sharesLayer
    );
  }

  /** Drop the marks for good, without a step and without an event. */
  discard() {
    this.gone = true;
    this.conceal();
    this.changes = new StrokeMarks(frameSizeOf(this.pixels));
    this.displaced.clear();
    this.projection.place(this.home, this.changes);
  }

  cancel() {
    if (this.gone) return;
    const { shown, entry } = this;
    this.discard();
    if (shown) displayChanged(undefined, entry.target);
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
    let locked = false;
    const marks = sparseMarks(frame.size, (visit) => {
      for (const index of indices)
        if (Number.isSafeInteger(index) && index >= 0 && index < length)
          visit(index, true);
    });
    const onBlocked = () => {
      locked = true;
    };
    const plan = () => {
      const { frameHere: frame } = this;
      const edits = [{ target: entry, policy, marks, onBlocked }];
      return planLabelmapWrite([{ frame, edits }], true);
    };
    let planned = plan();
    let storage: StorageChange[] = [];
    if (planned.splits.size && !planned.empty) {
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
        displaced: record?.displaced,
        prediction: automatic,
        beneathStrokes: true,
      },
      record?.changes
    );
    result.locked = locked;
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
  let changed = false;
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
  const pending: LabelmapDraft[] = [];
  for (const draft of drafts) {
    if (draft.entry !== entry) continue;
    if (remember && draft.proposed) {
      draft.conceal();
      pending.push(draft);
    } else draft.cancel();
  }
  if (pending.length) removed.set(entry, pending);
});
function bringBack(entry: Entry) {
  const pending = removed.get(entry);
  if (!pending) return;
  removed.delete(entry);
  for (const draft of pending) draft.open();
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
