import { cache, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import type { Segmentation } from '../types/SegmentationStateTypes';
import { acceptDrafts } from './commitDrafts';
import { PreviewStep } from './previewSteps';
import type { PromptSteps } from './maskPreview';
import { inputHeld } from '../eventListeners/pointerState';
import { activeSegmentationEntry } from './evaluation';
import { scopeContext } from './scope';
import {
  getLabelmapForSegment,
  getLabelmap,
  bindingForEdit,
} from '../stateManagement/segmentation/labelmapModel';
import { MaskDelta } from '../utilities/segmentation/maskDelta';
import { EditRules, Role } from '../utilities/segmentation/editRules';
import {
  GridMismatch,
  LabelmapFrame,
  type SliceStore,
} from '../utilities/segmentation/labelmapFrame';
import type { DisplacedVoxels } from '../utilities/segmentation/planLabelmapWrite';
import {
  replaces,
  resolveOverwritePolicy,
  type OverwritePolicy,
} from '../utilities/segmentation/overwritePolicy';
import { labelmapFrameGroup } from '../stateManagement/segmentation/labelmapModel/labelmapFrames';
import { getReferencedImageIdForImageIndex } from '../stateManagement/segmentation/labelmapModel/labelmapImageIdMapping';
import { addPreviewColor, removePreviewColor } from './previewColors';
import { DraftProjection, draftPixels } from './draftProjection';
import {
  getDynamicLabelmapDimensionGroup,
  getLabelmapPixels,
  getVoxelManagerDimensionGroup,
} from '../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';
import { released } from './lifetime';
import {
  allowed,
  checkWrite,
  displayChanged,
  editEntry,
  isCurrent,
  onAttach,
  onDetach,
  refused,
} from '../stateManagement/records';
import type { Entry } from '../stateManagement/records';
import type { SegmentTarget } from './types';

type Pixels = Types.IVoxelManager<number>;
type Viewport = Types.IViewport;
type DraftOptions = {
  target: SegmentTarget;
  /** Missing for a prediction that an application adds without a pane. */
  viewport?: Viewport;
  pixels: Pixels;
  imageId?: string;
  volumeId?: string;
  color?: Types.Color;
  hover?: boolean;
  /** The policy of a planned edit. A stroke resolves it with its first mark. */
  policy?: OverwritePolicy;
  /** What a planned prediction takes from segments on other layers. */
  displaced?: readonly DisplacedVoxels[];
  /** The storage that a planned prediction was calculated for. */
  stores?: readonly SliceStore[];
};
const drafts = new Set<LabelmapDraft>();
const writing = new WeakMap<Pixels, LabelmapDraft>();
// A pending preview is the set of strokes for one live segmentation and
// dimension group. The set itself is the handle's lifetime token. Removing
// the last stroke retires it even if Undo later restores the same pixels.
type Session = Set<LabelmapDraft>;
const sessions = new WeakMap<Entry, Map<number | undefined, Session>>();

/** A buffer replacement or a move between layers retires just the work
 * tied to that storage. Invalidate outstanding handles before notifying
 * observers, even when other segments keep the session open. */
export function discardStaleDrafts(segmentationId?: string) {
  if (!drafts.size) return;
  const stale = new Set<LabelmapDraft>();
  for (const draft of drafts) {
    if (
      segmentationId &&
      draft.options.target.segmentationId !== segmentationId
    )
      continue;
    if (!draft.sameStorage()) stale.add(draft);
  }
  for (const draft of stale) {
    const session = draft.session;
    if (session?.has(draft)) {
      const groups = sessions.get(draft.entry.parent);
      const remaining = new Set(
        [...session].filter((stroke) => !stale.has(stroke))
      );
      if (remaining.size) groups.set(draft.group, remaining);
      else groups.delete(draft.group);
    }
    draft.cancel();
  }
}

function ensureSession(owner: Entry, group?: number): Session {
  let groups = sessions.get(owner);
  if (!groups) sessions.set(owner, (groups = new Map()));
  let session = groups.get(group);
  if (!session) groups.set(group, (session = new Set()));
  return session;
}

/** Even an empty starting state needs an identity. A newer result can
 * arrive and be rejected while the worker runs. In that case there is
 * no visible preview at either end, but the old result is stale. */
export function capturePreviewSession(owner: Entry, group?: number) {
  discardStaleDrafts(owner.target.segmentationId);
  const session = ensureSession(owner, group);
  const empty = session.size === 0;
  return () =>
    sessions.get(owner)?.get(group) === session && (!empty || !session.size);
}

/**
 * An edit stores only its marks: paint and erase of one segment. The read side
 * overlays them on the live buffer. A zero is a real erase and a missing entry
 * reads the committed data. A voxel that is put back leaves the marks again.
 * No preview value is allocated in the label space or in a shared color table.
 */
export class LabelmapDraft {
  readonly entry: Entry;
  readonly pixels: Pixels;
  readonly view: Pixels;
  readonly options: DraftOptions;
  readonly memo: ReturnType<typeof createDraftMemo>;
  readonly group?: number;
  readonly reference: Types.ViewReference;
  private overwrite?: OverwritePolicy;
  private shown = false;
  private readonly volume?: Types.IImageVolume;
  private updateQueued = false;
  private reopened = false;
  private step?: PreviewStep;
  private stroke?: Set<LabelmapDraft>;
  private corrections?: Set<PreviewStep>;
  private generation = 0;
  private prediction = false;
  prompts?: PromptSteps;
  private closed = false;
  private readonly binding?: string;
  private readonly labelValue?: number;
  private readonly projection: DraftProjection;
  private readonly displaced = new Map<
    Pixels,
    { part: DraftProjection; changes: Map<number, number>; shift: number }
  >();
  private rules?: EditRules;
  /** A lock kept some voxels of this prediction out of the proposal. */
  locked = false;
  private frame?: LabelmapFrame;
  private readonly layer: ReturnType<typeof getLabelmap>;
  private swatch?: ReturnType<typeof addPreviewColor>;
  private readonly storage?: Types.IImage | Types.IImageVolume;

  constructor(
    options: DraftOptions,
    readonly changes: Map<number, number> | MaskDelta = new Map()
  ) {
    // An accepted edit may outlive every pane that showed it.
    const origin = options.viewport && new WeakRef(options.viewport);
    this.options = {
      ...options,
      get viewport() {
        return origin?.deref();
      },
    };
    const { target, pixels, viewport, imageId, volumeId } = options;
    this.entry = editEntry(target);
    if (!this.entry) throw new Error('Cannot preview an unknown segment');
    this.pixels = pixels;
    const mask = this.entry.parent.data() as Segmentation;
    const layer = getLabelmapForSegment(mask, target.segmentIndex);
    const id = volumeId ?? layer?.volumeId ?? layer?.geometryVolumeId;
    const volume = id && cache.getVolume(id);
    this.volume = volume;
    this.group =
      getVoxelManagerDimensionGroup(pixels) ??
      getDynamicLabelmapDimensionGroup(volume, viewport)
        ?.dimensionGroupNumber ??
      (imageId &&
        layer?.imageIds &&
        labelmapFrameGroup(
          layer,
          getReferencedImageIdForImageIndex(
            layer,
            layer.imageIds.indexOf(imageId)
          )
        ));
    this.reference = viewport?.getViewReference?.();
    this.overwrite = options.policy;
    this.storage = volumeId
      ? cache.getVolume(volumeId)
      : imageId
        ? cache.getImage(imageId)
        : undefined;
    const binding = bindingForEdit(
      this.entry.parent.data() as Segmentation,
      target.segmentIndex
    );
    this.binding = binding?.labelmapId;
    this.labelValue = binding?.labelValue ?? target.segmentIndex;
    this.layer = layer ?? (binding && getLabelmap(mask, binding.labelmapId));
    this.view = new utilities.VoxelManager<number>(pixels.dimensions, {
      _get: (i) => draftPixels(pixels).getAtIndex(i),
      _set: (i, value) => this.write(i, value),
      _getConstructor: () => pixels.getConstructor(),
      _getScalarData: () => draftPixels(pixels).getScalarData(),
      _id: 'draft-' + utilities.uuidv4(),
    });
    this.projection = new DraftProjection(
      pixels,
      this.changes,
      volume,
      imageId,
      this.group,
      () => this.invalidate(),
      (undo, redo) => this.recordCorrection(undo, redo)
    );
    for (const { store, changes: lost, shift } of options.displaced ?? [])
      this.projection.displace(this.projectionOn(store, lost), shift);
    this.memo = createDraftMemo(this.view);
  }

  private projectionOn(
    { pixels, volume, imageId, single }: SliceStore,
    changes: Map<number, number> | MaskDelta
  ) {
    return new DraftProjection(
      pixels,
      changes,
      volume,
      single ? imageId : undefined,
      this.group,
      () => this.invalidate()
    );
  }

  private write(index: number, value: number) {
    if (
      this.changes instanceof MaskDelta ||
      this.closed ||
      this.step ||
      released(this.options.viewport) ||
      !isCurrent(this.entry) ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index >= this.pixels.getScalarDataLength()
    )
      return false;
    const { labelValue: label } = this;
    if (value === this.view.getAtIndex(index))
      return value === label && this.claim(index);
    // A stroke holds only what it changes. Restoring the value below it,
    // stored or still pending in an older stroke, takes the voxel out again.
    const beneath = this.projection.beneath(index);
    if (
      value == null ||
      value === beneath ||
      (value === 0 && beneath !== label)
    )
      return this.putBack(index);
    if (value !== 0 && (value !== label || this.blocked(index))) return false;
    this.changes.set(index, value || this.uncovered(index));
    if (value) this.displace(index);
    this.reveal(index);
    return true;
  }

  /** What an erase shows. An older pending stroke can lie on a segment that
   * keeps its voxels under this policy. Any value but the own label erases. */
  private uncovered(index: number) {
    const { labelmapId } = this.appliedRules;
    const stored = this.pixels.getAtIndex(index);
    return this.appliedRules.rolesOn(labelmapId)[stored] === Role.Kept
      ? stored
      : 0;
  }

  /** The target already holds this voxel. The mark still counts when it takes
   * the voxel from a segment on another layer. */
  claim(index: number) {
    if (
      this.changes instanceof MaskDelta ||
      this.closed ||
      this.step ||
      this.changes.has(index) ||
      this.blocked(index) ||
      !this.displace(index)
    )
      return false;
    this.changes.set(index, this.labelValue);
    this.reveal(index);
    return true;
  }

  private reveal(index: number) {
    if (!this.shown) {
      if (!this.options.hover) clearHover(this.options.viewport);
      this.open();
    } else this.projection.changed(index);
    this.invalidate();
  }

  private putBack(index: number) {
    const changes = this.changes as Map<number, number>;
    if (!changes.delete(index)) return false;
    for (const { part, changes: lost, shift } of this.displaced.values()) {
      if (lost.delete(index + shift)) part.dropped(index + shift);
    }
    this.projection.dropped(index);
    this.invalidate();
    return true;
  }

  /** The other layers under a voxel, with the rules that Accept applies. */
  private besides(
    index: number,
    visit: (store: SliceStore, at: number, roles: Uint8Array) => void
  ) {
    const { appliedRules: rules, volume, pixels, options, group } = this;
    if (!rules.others.length) return;
    const { imageId, viewport } = options;
    this.frame ??= new LabelmapFrame(
      this.entry.parent.data() as Segmentation,
      rules.labelmapId,
      pixels,
      { volume, imageId, viewport },
      group
    );
    const slice = Math.floor(index / this.frame.size);
    const offset = index - slice * this.frame.size;
    try {
      for (const id of rules.others)
        for (const store of this.frame.at(slice, id))
          visit(store, store.offset + offset, rules.rolesOn(id));
    } catch (error) {
      // Accept refuses this storage and names the reason.
      if (!(error instanceof GridMismatch)) throw error;
    }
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

  private displace(index: number) {
    let displaced = false;
    this.besides(index, (store, at, roles) => {
      const held = draftPixels(store.pixels).getAtIndex(at);
      if (roles[held] !== Role.Replaced) return;
      let entry = this.displaced.get(store.pixels);
      if (!entry) {
        const changes = new Map<number, number>();
        const part = this.projectionOn(store, changes);
        entry = { part, changes, shift: at - index };
        this.displaced.set(store.pixels, entry);
        this.projection.displace(part, entry.shift);
      }
      entry.changes.set(at, 0);
      if (this.shown) entry.part.changed(at);
      displaced = true;
    });
    return displaced;
  }

  private invalidate() {
    if (this.updateQueued) return;
    this.updateQueued = true;
    queueMicrotask(() => {
      this.updateQueued = false;
      this.projection.flush();
      if (this.shown) displayChanged(undefined, this.entry.target);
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
    return !!this.shown;
  }
  get finished() {
    return !!this.step || !!this.prompts || this.reopened;
  }
  get published() {
    return !!this.step || !!this.prompts?.published || this.reopened;
  }
  get session() {
    return sessions.get(this.entry.parent)?.get(this.group);
  }
  get suspended() {
    return this.closed;
  }
  /** Closing and reopening the same draft never revives an old decoder. */
  captureRequest() {
    const generation = this.generation;
    const sameSession = capturePreviewSession(this.entry.parent, this.group);
    return () =>
      generation === this.generation && !this.closed && sameSession();
  }
  get automatic() {
    return this.prediction || !!this.prompts?.carried;
  }
  matches(viewport: Viewport) {
    return (
      this.group === undefined ||
      getDynamicLabelmapDimensionGroup(this.volume, viewport)
        ?.dimensionGroupNumber === this.group ||
      (this.options.imageId &&
        labelmapFrameGroup(
          this.layer,
          viewport.getViewReference?.()?.referencedImageId
        ) === this.group)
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
    return this.binding;
  }
  /** Where the marks are stored, to find them in a frame. */
  get place() {
    const { binding: labelmapId, pixels, group } = this;
    return { labelmapId, pixels, group, imageId: this.options.imageId };
  }
  get cachedVolume() {
    return this.volume;
  }

  /** The marks that are still part of the proposal, paint or erase. */
  forEachMark(
    visit: (index: number, paints: boolean) => void,
    from?: number,
    to?: number
  ) {
    const mark = (value: number, index: number) => {
      if (!this.covered(index)) visit(index, value === this.labelValue);
    };
    if (this.changes instanceof MaskDelta) this.changes.forEach(mark, from, to);
    else this.changes.forEach(mark);
  }

  /** Whether a newer stored stroke won this voxel. */
  covered(index: number) {
    return this.projection.covered(index);
  }

  /** The marks that a newer stored edit wins. */
  claimsOf(
    { target, policy }: { target: Entry; policy: OverwritePolicy },
    marks: ReadonlyMap<number, boolean>,
    shift: number
  ) {
    const own = this.entry === target;
    const lost: number[] = [];
    if (own || replaces(policy, this.entry))
      marks.forEach((inside, index) => {
        const i = index - shift;
        if ((own || inside) && this.changes.has(i) && !this.covered(i))
          lost.push(i);
      });
    return lost;
  }

  cover(indices: number[], cover: boolean) {
    this.projection.cover(indices, cover);
  }

  /** Leave out a voxel that Accept could not store. A reopened preview then
   * shows what Redo will store. */
  omit(index: number) {
    if (!(this.changes instanceof MaskDelta)) {
      this.putBack(index);
      return;
    }
    this.changes.delete(index);
    for (const { changes, shift } of this.options.displaced ?? [])
      changes.delete(index + shift);
  }

  /** The model supplies only foreground indices. They are paint marks of the
   * target like those of a brush, under the same overwrite policy. */
  showMask(indices: ReadonlySet<number>, automatic = false) {
    if (this.changes instanceof MaskDelta || !this.sameStorage()) return false;
    this.prediction = automatic;
    this.projection.beneathStrokes = true;
    this.projection.close();
    this.changes.clear();
    for (const { changes } of this.displaced.values()) changes.clear();
    // A lock can have changed since an earlier result of this prompt.
    this.rules = undefined;
    this.locked = false;
    for (const index of indices) {
      if (
        !Number.isSafeInteger(index) ||
        index < 0 ||
        index >= this.pixels.getScalarDataLength()
      )
        continue;
      if (this.blocked(index)) {
        this.locked = true;
        continue;
      }
      this.changes.set(index, this.labelValue);
      this.displace(index);
    }
    if (!this.active) this.open();
    else {
      this.projection.open();
      this.invalidate();
    }
    if (automatic) this.finishStroke();
    return true;
  }

  hideMask() {
    this.hide();
  }

  private open(notify = true) {
    if (this.active) return;
    this.closed = false;
    this.shown = true;
    drafts.add(this);
    if (!this.options.hover) {
      ensureSession(this.entry.parent, this.group).add(this);
    }
    if (!this.finished) writing.set(this.pixels, this);
    const { color, target } = this.options;
    this.swatch = addPreviewColor(
      this.layer,
      target.segmentIndex,
      this.labelValue,
      color
    );
    this.projection.color = this.swatch;
    this.projection.open(
      this.changes instanceof MaskDelta ? this.changes.slices : undefined
    );
    this.projection.flush();
    if (notify) displayChanged(undefined, this.entry.target);
  }

  private hide(notify = true) {
    if (!this.shown) return;
    this.shown = false;
    if (writing.get(this.pixels) === this) writing.delete(this.pixels);
    const groups = sessions.get(this.entry.parent);
    const session = groups?.get(this.group);
    if (session?.delete(this) && !session.size) groups.delete(this.group);
    this.projection.close();
    removePreviewColor(this.layer, this.swatch);
    this.swatch = undefined;
    this.projection.color = undefined;
    if (notify) displayChanged(undefined, this.entry.target);
  }

  /** The frames of a single brush gesture share its place in history. So do
   * the segments of a grouped edit. */
  joinStroke(frame: LabelmapDraft) {
    const stroke = (this.stroke ??= new Set([this]));
    stroke.add(frame);
    frame.stroke = stroke;
  }

  /** The tool calls this once on release, regardless of the number of
   * pointer moves. A hover never owns a step or ends a redo. */
  finishStroke() {
    if (!this.active || this.step || this.options.hover) return;
    const frames = this.stroke ?? new Set<LabelmapDraft>([this]);
    // Every mark was put back, so there is nothing to undo or to accept.
    if (![...frames].some((frame) => frame.changes.size || frame.locked)) {
      for (const frame of frames) frame.cancel();
      return;
    }
    const { target } = this.options;
    const step = new PreviewStep({
      viewport: () => this.options.viewport,
      target,
      check: (undo) => {
        if ([...frames].some((frame) => !frame.sameStorage()))
          return refused('changedWhileRunning');
        for (const frame of undo ? [] : frames) {
          const decision = checkWrite(frame.entry);
          if (!decision.allowed) return decision;
        }
        return allowed;
      },
      move: (undo) => {
        for (const frame of frames) {
          if (undo) frame.hide(false);
          else frame.showAgain(false);
        }
        displayChanged(undefined, this.entry.target);
      },
      cancel: () => {
        for (const frame of frames) frame.cancel();
      },
    });
    for (const frame of frames) {
      if (writing.get(frame.pixels) === frame) writing.delete(frame.pixels);
      frame.step = step;
    }
    step.record(!this.prediction);
  }

  private showAgain(notify = true) {
    if (this.changes.size || this.prompts) this.open(notify);
  }

  correct(replay: (undo: boolean) => void) {
    this.recordCorrection(
      () => replay(true),
      () => replay(false)
    );
  }

  private recordCorrection(undo: () => void, redo: () => void) {
    const step = new PreviewStep({
      viewport: () => this.options.viewport,
      target: this.options.target,
      check: () =>
        this.sameStorage()
          ? checkWrite(this.entry)
          : refused('changedWhileRunning'),
      move: (reverse) => (reverse ? undo : redo)(),
      cancel: () => this.corrections.delete(step),
    });
    (this.corrections ??= new Set()).add(step);
    step.record();
  }

  /** A decision or a segment deletion takes ownership of the sparse result.
   * No viewport, rendering overlay or outstanding request stays attached. */
  suspend(decision = false) {
    this.closed = true;
    this.generation++;
    drafts.delete(this);
    this.step?.suspend();
    this.corrections?.forEach((step) => {
      step.suspend();
      if (!step.applied) this.corrections.delete(step);
    });
    this.prompts?.suspend(decision);
    this.hide(!decision);
  }

  resume(decision = false) {
    this.reopened ||= decision;
    if (!this.changes.size && !this.prompts) return;
    this.showAgain(!decision);
    this.step?.resume();
    this.corrections?.forEach((step) => step.resume());
    this.prompts?.resume();
  }

  cancel() {
    if (this.closed) return;
    this.suspend();
    this.stroke?.delete(this);
    if (this.stroke?.size && this.step?.applied) this.step.resume();
    this.changes.clear();
    utilities.HistoryMemo.DefaultHistoryMemo.notify();
  }

  sameStorage(moved = false) {
    if (!isCurrent(this.entry)) return false;
    const { volumeId, imageId, target } = this.options;
    const mask = this.entry.parent.data() as Segmentation;
    const layer = bindingForEdit(mask, target.segmentIndex);
    if (
      !moved &&
      this.binding &&
      (layer?.labelmapId !== this.binding ||
        layer.labelValue !== this.labelValue ||
        getLabelmap(mask, this.binding) !== this.layer)
    )
      return false;
    // The volume object can stay while an application replaces an image in it.
    if (this.options.stores?.some((store) => !store.current())) return false;
    if (!this.storage) return true;
    if (volumeId) {
      return (
        cache.getVolume(volumeId) === this.storage &&
        getLabelmapPixels(this.volume, this.group) === this.pixels
      );
    }
    return (
      cache.getImage(imageId) === this.storage &&
      this.storage.voxelManager === this.pixels
    );
  }

  /** Publish the planned result of one action in one render pass. Several
   * segments share the step and the later decision. */
  static show(
    parts: readonly {
      options: DraftOptions;
      changes: MaskDelta | Map<number, number>;
    }[],
    viewport?: Viewport
  ) {
    if (!parts.length || inputHeld() || (viewport && released(viewport)))
      return false;
    const next = parts.map(
      ({ options, changes }) => new LabelmapDraft(options, changes)
    );
    const [first] = next;
    discardStaleDrafts(first.entry.target.segmentationId);
    const current = [...(first.session ?? [])];
    if (current.some((d) => d.prompts || (!d.options.hover && !d.automatic)))
      return false;
    for (const prior of current) prior.cancel();
    clearHover(viewport);
    for (const draft of next) {
      draft.prediction = true;
      draft.open(false);
      if (draft !== first) first.joinStroke(draft);
    }
    displayChanged(undefined, first.entry.target);
    first.finishStroke();
    return true;
  }

  accept() {
    if (!this.active) return false;
    return acceptDrafts(
      this.stroke ? [...this.stroke] : [this],
      this.options.viewport
    );
  }
}

/** Marks of a direct edit, by voxel of its frame. The last one counts. */
export type DirectMarks = {
  target: Entry;
  policy: OverwritePolicy;
  marks: Map<number, boolean>;
};

export function hasSession(owner: Entry, group?: number) {
  return !!sessions.get(owner)?.get(group)?.size;
}

/**
 * A direct edit is newer than an open proposal, so it wins every voxel that
 * both change. Accept leaves those voxels out, and Undo of the edit gives them
 * back. Without a stored change the edit is a correction of the proposal and
 * gets its step there. Otherwise the caller keeps the returned replay.
 */
export function coverProposal(
  owner: Entry,
  frame: LabelmapFrame,
  edits: readonly DirectMarks[],
  stored: boolean
): ((undo: boolean) => void) | boolean {
  const covered: { draft: WeakRef<LabelmapDraft>; indices: number[] }[] = [];
  let newest: LabelmapDraft;
  for (const draft of sessions.get(owner)?.get(frame.group) ?? []) {
    const shift = frame.shiftOf(draft.place);
    if (shift === undefined) continue;
    const indices = [
      ...new Set(
        edits.flatMap((edit) => draft.claimsOf(edit, edit.marks, shift))
      ),
    ];
    if (!indices.length) continue;
    covered.push({ draft: new WeakRef(draft), indices });
    newest = draft;
  }
  if (!newest) return false;
  const replay = (undo: boolean) => {
    for (const { draft, indices } of covered)
      draft.deref()?.cover(indices, !undo);
  };
  replay(false);
  if (stored) return replay;
  newest.correct(replay);
  return true;
}

export function sessionFor(viewport: Viewport): Session | undefined {
  if (released(viewport)) return;
  const owner = activeSegmentationEntry(scopeContext(viewport));
  if (!owner) return;
  // A cache entry can be replaced without a segmentation event.
  discardStaleDrafts(owner.target.segmentationId);
  const groups = sessions.get(owner);
  if (!groups) return;
  for (const session of groups.values()) {
    const draft = session.values().next().value;
    if (draft?.matches(viewport)) return session;
  }
}

export function visibleIn(viewport: Viewport) {
  return [...(sessionFor(viewport) ?? [])];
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

/** Only transient feedback and a stroke still in progress belong to a pane.
 * Navigation and tool changes never decide what to do with finished work. */
export function leaveDrafts(viewport?: Viewport) {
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

const removed = new WeakMap<Entry, LabelmapDraft[]>();
onDetach((entry, remember) => {
  const pending: LabelmapDraft[] = [];
  for (const draft of drafts) {
    if (draft.entry !== entry) continue;
    if (remember && draft.active && !draft.options.hover) {
      draft.suspend();
      pending.push(draft);
    } else draft.cancel();
  }
  if (pending.length) removed.set(entry, pending);
});
onAttach((entry) => {
  const pending = removed.get(entry);
  if (!pending) return;
  removed.delete(entry);
  for (const draft of pending) draft.resume();
});

// A strategy can use its normal history writer, but the only buffer it
// can mutate is the sparse view. Accept owns the sole committed history entry.
function createDraftMemo(view: Pixels) {
  return {
    id: utilities.uuidv4(),
    operationType: 'preview',
    segmentationVoxelManager: view,
    voxelManager: utilities.VoxelManager.createRLEHistoryVoxelManager(view),
    commitMemo: () => false,
    restoreMemo: () => {},
  };
}

export function draftFor(options: DraftOptions) {
  discardStaleDrafts(options.target.segmentationId);
  const current = writing.get(options.pixels);
  if (
    current?.entry === editEntry(options.target) &&
    current?.options.viewport === options.viewport &&
    !!current.options.hover === !!options.hover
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
