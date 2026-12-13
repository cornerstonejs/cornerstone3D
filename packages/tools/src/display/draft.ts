import { cache, utilities, Enums } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import type { Segmentation } from '../types/SegmentationStateTypes';
import { commitDrafts } from './commitDrafts';
import { PreviewStep } from './previewSteps';
import type { PromptSteps } from './maskPreview';
import { inputHeld, afterRelease } from '../eventListeners/pointerState';
import { modeFor } from './settings';
import {
  getLabelmapForSegment,
  bindingForEdit,
} from '../stateManagement/segmentation/labelmapModel';
import { DraftProjection } from './draftProjection';
import {
  getDynamicLabelmapDimensionGroup,
  getVoxelManagerDimensionGroup,
} from '../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';
import { released, trackInteraction } from './interactions';
import {
  allowed,
  checkWrite,
  displayChanged,
  editEntry,
  isCurrent,
  onAttach,
  onDetach,
  refused,
} from './targets';
import type { Entry } from './targets';
import type { SegmentTarget } from './types';

type Pixels = Types.IVoxelManager<number>;
type Viewport = Types.IViewport;
type DraftOptions = {
  target: SegmentTarget;
  viewport: Viewport;
  pixels: Pixels;
  imageId?: string;
  volumeId?: string;
  color?: Types.Color;
  hover?: boolean;
};
const drafts = new Set<LabelmapDraft>();
const writing = new WeakMap<Pixels, LabelmapDraft>();
const history = utilities.HistoryMemo.DefaultHistoryMemo;

/**
 * An edit stores only differences. The read side overlays them on the live
 * buffer. A zero is a real erase and a missing entry reads the committed data.
 * No preview value is allocated in the label space or in a shared color table.
 */
export class LabelmapDraft {
  readonly entry: Entry;
  readonly pixels: Pixels;
  readonly view: Pixels;
  readonly changes = new Map<number, number>();
  readonly memo: ReturnType<typeof createDraftMemo>;
  readonly group?: number;
  readonly reference: Types.ViewReference;
  private unsubscribe?: () => void;
  private updateQueued = false;
  private reopened?: Types.Memo;
  private step?: PreviewStep;
  private prediction = false;
  prompts?: PromptSteps;
  private closed = false;
  private readonly binding?: string;
  private readonly labelValue?: number;
  private readonly projection: DraftProjection;
  private readonly storage?: Types.IImage | Types.IImageVolume;

  constructor(readonly options: DraftOptions) {
    const { target, pixels, viewport, imageId, volumeId } = options;
    this.entry = editEntry(target);
    if (!this.entry) throw new Error('Cannot preview an unknown segment');
    this.pixels = pixels;
    const mask = this.entry.parent.data() as Segmentation;
    const layer = getLabelmapForSegment(mask, target.segmentIndex);
    const id = volumeId ?? layer?.volumeId ?? layer?.geometryVolumeId;
    const volume = id && cache.getVolume(id);
    this.group =
      getVoxelManagerDimensionGroup(pixels) ??
      getDynamicLabelmapDimensionGroup(volume, viewport)?.dimensionGroupNumber;
    this.reference = viewport.getViewReference?.();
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
    this.view = new utilities.VoxelManager<number>(pixels.dimensions, {
      _get: (i) => renderPixels(pixels).getAtIndex(i),
      _set: (i, value) => this.write(i, value),
      _getConstructor: () => pixels.getConstructor(),
      _getScalarData: () => renderPixels(pixels).getScalarData(),
      _id: 'draft-' + utilities.uuidv4(),
    });
    this.projection = new DraftProjection(
      pixels,
      this.changes,
      volume,
      imageId,
      this.group
    );
    this.memo = createDraftMemo(this.view);
  }

  private write(index: number, value: number) {
    if (
      this.closed ||
      this.step ||
      released(this.options.viewport) ||
      !isCurrent(this.entry) ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index >= this.pixels.getScalarDataLength()
    )
      return false;
    if (value == null) value = this.pixels.getAtIndex(index);
    if (this.view.getAtIndex(index) === value) return false;
    if (
      value !== 0 &&
      value !== this.labelValue &&
      value !== this.pixels.getAtIndex(index)
    )
      return false;
    // Painting over a previous stroke can mean putting back the committed
    // value. It still belongs to this stroke and must be undoable.
    this.changes.set(index, value);
    if (!this.unsubscribe) {
      if (!this.options.hover) clearHover(this.options.viewport);
      this.open();
    } else this.projection.changed(index);
    this.invalidate();
    return true;
  }

  private invalidate() {
    if (this.updateQueued) return;
    this.updateQueued = true;
    queueMicrotask(() => {
      this.updateQueued = false;
      this.projection.flush();
      if (this.unsubscribe) displayChanged(undefined, this.entry.target);
    });
  }

  get active() {
    return !!this.unsubscribe;
  }
  get finished() {
    return !!this.step || !!this.prompts;
  }
  get automatic() {
    return this.prediction || !!this.prompts?.carried;
  }
  get untouched() {
    return this.prediction && !this.reopened;
  }
  get order() {
    return this.projection.order;
  }

  owns(index: number) {
    return (
      this.projection.owns(index) &&
      (!this.projection.backgroundOnly || !this.pixels.getAtIndex(index))
    );
  }

  /** The model supplies only foreground indices. Paint underneath an input
   * stays visible, including voxels a later edit fills after inference. */
  showMask(indices: ReadonlySet<number>, automatic = false) {
    if (released(this.options.viewport) || !this.sameStorage()) return false;
    this.prediction = automatic;
    this.projection.backgroundOnly = true;
    this.projection.close();
    this.changes.clear();
    for (const index of indices) {
      if (
        Number.isSafeInteger(index) &&
        index >= 0 &&
        index < this.pixels.getScalarDataLength()
      )
        this.changes.set(index, this.labelValue);
    }
    if (!this.active) this.open();
    else {
      for (const index of this.changes.keys()) this.projection.changed(index);
      this.invalidate();
    }
    if (automatic) this.finishStroke();
    return true;
  }

  hideMask() {
    this.hide();
  }

  private open() {
    const { viewport } = this.options;
    if (released(viewport) || this.active) return;
    this.closed = false;
    drafts.add(this);
    watch(viewport);
    if (!this.finished) writing.set(this.pixels, this);
    for (const index of this.changes.keys()) this.projection.changed(index);
    this.projection.flush();
    this.unsubscribe = trackInteraction({
      viewport,
      entry: this.entry,
      draft: this,
      cancel: () => this.cancel(),
    });
  }

  private hide() {
    if (writing.get(this.pixels) === this) writing.delete(this.pixels);
    this.projection.close();
    const dispose = this.unsubscribe;
    this.unsubscribe = undefined;
    dispose?.();
  }

  /** The tool calls this once on release, regardless of the number of
   * pointer moves. A hover never owns a step or ends a redo. */
  finishStroke() {
    if (!this.active || this.step || this.options.hover) return;
    if (writing.get(this.pixels) === this) writing.delete(this.pixels);
    const { viewport, target } = this.options;
    this.step = new PreviewStep({
      viewport,
      target,
      check: (undo) =>
        !this.sameStorage()
          ? refused('changedWhileRunning')
          : undo
            ? allowed
            : checkWrite(this.entry),
      move: (undo) => {
        if (undo) this.hide();
        else this.showAgain();
      },
      cancel: () => this.cancel(),
    });
    this.step.record(!this.prediction);
  }

  private showAgain() {
    const { viewport } = this.options;
    if (released(viewport) || (!this.changes.size && !this.prompts)) return;
    if (
      this.reference &&
      viewport.isReferenceViewable?.(this.reference, { withNavigation: true })
    ) {
      viewport.setViewReference(this.reference);
    }
    this.open();
  }

  private dropRedo() {
    const memo = this.reopened;
    this.reopened = undefined;
    if (memo) history.discard(memo);
  }

  /** Suspend a step as part of an accept or segment delete. Its new owner
   * keeps its sparse data until replay or retirement of the committed edit. */
  suspend() {
    this.closed = true;
    drafts.delete(this);
    this.step?.forget();
    this.prompts?.suspend();
    this.hide();
    unwatchIfIdle(this.options.viewport);
  }

  resume(memo?: Types.Memo) {
    this.reopened = memo;
    if (
      (!this.changes.size && !this.prompts) ||
      released(this.options.viewport)
    )
      return;
    this.showAgain();
    this.step?.record(false);
    this.prompts?.resume();
  }

  wouldLeaveDraft() {
    return wouldLeaveDraft(this.options.viewport, this.reference);
  }

  canRedo(memo: Types.Memo) {
    return this.reopened === memo;
  }

  cancel() {
    this.dropRedo();
    this.suspend();
    this.changes.clear();
  }

  rejectFrom(viewport: Viewport) {
    for (const draft of [...drafts]) {
      if (modeFor(viewport, draft.entry.collectionId) === 'edit')
        draft.cancel();
    }
    return true;
  }

  sameStorage(moved = false) {
    if (!isCurrent(this.entry)) return false;
    const { volumeId, imageId, target } = this.options;
    const layer = bindingForEdit(
      this.entry.parent.data() as Segmentation,
      target.segmentIndex
    );
    if (
      !moved &&
      this.binding &&
      (layer?.labelmapId !== this.binding ||
        layer.labelValue !== this.labelValue)
    )
      return false;
    if (!this.storage) return true;
    return (
      this.storage ===
      (volumeId ? cache.getVolume(volumeId) : cache.getImage(imageId))
    );
  }

  /** Publish an already validated mask in one render pass. */
  static show(options: DraftOptions, changes: ReadonlyMap<number, number>) {
    const { viewport } = options;
    if (!changes.size || inputHeld() || released(viewport)) return false;
    const current = visibleIn(viewport);
    if (current.some((d) => d.prompts || (!d.options.hover && !d.automatic)))
      return false;
    for (const draft of current) draft.cancel();
    const draft = new LabelmapDraft(options);
    draft.prediction = true;
    changes.forEach((value, index) => draft.changes.set(index, value));
    draft.open();
    draft.finishStroke();
    return true;
  }

  /** Paint fill and flood fill commit directly, without showing a preview. */
  static commit(options: DraftOptions, changes: ReadonlyMap<number, number>) {
    if (!changes.size) return false;
    const edit = new LabelmapDraft(options);
    changes.forEach((value, index) => edit.changes.set(index, value));
    return commitDrafts([edit], false);
  }

  accept(group: LabelmapDraft[] = [this]) {
    if (!this.active) return false;
    return commitDrafts(group, true);
  }
}

export function visibleIn(viewport: Viewport) {
  return [...drafts].filter((d) => d.active && d.options.viewport === viewport);
}

export function clearHover(viewport?: Viewport) {
  for (const d of drafts) {
    if (d.options.hover && (!viewport || d.options.viewport === viewport))
      d.cancel();
  }
}

export function dropUntouchedPredictions() {
  for (const d of drafts) {
    if (
      d.active &&
      d.untouched &&
      !visibleIn(d.options.viewport).some((item) => !item.automatic)
    )
      d.cancel();
  }
}

/** A replay must not silently accept and lose an unrelated pending edit. */
export function wouldLeaveDraft(
  viewport: Viewport,
  reference: Types.ViewReference
) {
  return !!(
    viewport &&
    reference &&
    !released(viewport) &&
    visibleIn(viewport).some((d) => d.finished && !d.automatic) &&
    viewport.isReferenceViewable?.(reference, {
      withNavigation: true,
      withOrientation: true,
    }) &&
    !viewport.isReferenceViewable(reference)
  );
}

export function hasDraft(viewport: Viewport) {
  return visibleIn(viewport).some((d) => !d.options.hover);
}

/** A regular brush accepts a preview only where the user is painting. */
export function beforeBrush(viewport: Viewport, previewEnabled: boolean) {
  clearHover(viewport);
  const work = visibleIn(viewport);
  return previewEnabled || !work.length || commitDrafts(work, true);
}

const watchers = new Map<Viewport, () => void>();
function watch(viewport: Viewport) {
  const element = viewport.element;
  if (!element || watchers.has(viewport)) return;
  const events = [
    Enums.Events.NEW_IMAGE,
    Enums.Events.CAMERA_MODIFIED,
    Enums.Events.VIEWPORT_DIMENSION_GROUP_CHANGED,
    Enums.Events.DISPLAY_SETS_CHANGED,
  ];
  const moved = () => {
    if (inputHeld()) {
      afterRelease(moved);
      return;
    }
    for (const draft of drafts) {
      if (draft.options.viewport !== viewport || !draft.reference) continue;
      if (!viewport.isReferenceViewable(draft.reference)) {
        leaveDrafts(viewport);
        break;
      }
    }
  };
  for (const event of events) element.addEventListener(event, moved);
  watchers.set(viewport, () => {
    for (const event of events) element.removeEventListener(event, moved);
  });
}
function unwatchIfIdle(viewport: Viewport) {
  for (const draft of drafts) if (draft.options.viewport === viewport) return;
  watchers.get(viewport)?.();
  watchers.delete(viewport);
}

/** Settle the place the user left. An untouched prediction is disposable.
 * Explicit unload or teardown always cancels work instead. */
export function leaveDrafts(viewport: Viewport, discard = false) {
  const here = [...drafts].filter((d) => d.options.viewport === viewport);
  const edited = here.filter((d) => d.active && d.finished);
  if (!discard && edited.some((d) => !d.automatic)) {
    commitDrafts(edited, true, true);
  }
  for (const draft of here) if (drafts.has(draft)) draft.cancel();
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
