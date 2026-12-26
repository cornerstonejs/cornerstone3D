import { fitsLabel } from '../../stateManagement/segmentation/labelmapModel/normalizeLabelmapSegmentationData';
import type { Entry } from '../../stateManagement/records';
import { captureSegments, EditRules, Role } from './editRules';
import { wordsOf, type Marks, type Pen } from './editRegions';
import { drawnSlice, type LabelmapFrame } from './labelmapFrame';
import {
  storedSlice,
  type SliceStore,
  type SliceValues,
} from '../../stateManagement/segmentation/labelmapModel/layerSlices';
import { MaskCode, MaskDelta } from './maskDelta';
import type { OverwritePolicy } from './overwritePolicy';
import { VoxelRuns } from './voxelRuns';

/** What one action does to one segment. */
export type LabelmapEdit = {
  target: Entry;
  policy: OverwritePolicy;
  marks: Marks;
  /** `background` paints only voxels without a label on the target's layer.
   * `everySegment` makes an erase mark take the voxel from the target and from
   * every segment that the policy replaces, as a paint mark does. */
  scope?: 'background' | 'everySegment';
  /** A locked segment holds this voxel of the frame. */
  onBlocked?(index: number): void;
  /** This phase has no image for the slice of a voxel to paint. */
  onMissing?(index: number): void;
  /** Every mark that no lock blocks, whether or not it changes a voxel. */
  onMark?(index: number, inside: boolean): void;
};

/** Edits of one time point or one image. The later edit wins a shared voxel
 * under the same overwrite policy as two separate actions. */
export type FrameEdits = { frame: LabelmapFrame; edits: LabelmapEdit[] };

/** Changed voxels of one layer. `split` marks the future layer of a segment
 * that has to leave a shared one. Its indices refer to the frame. */
export type LayerWrite = {
  frame: LabelmapFrame;
  labelmapId: string;
  runs: VoxelRuns;
  stores: SliceStore[];
  /** The changed slices of the frame. */
  slices: number[];
  split?: Entry;
};

/** What a preview shows for one edit in one volume or image of the target. The
 * claimed voxels are also what Accept plans again. What they take from segments
 * on other layers follows from the rules, at the moment of each read. */
export type EditRecord = {
  /** The place of the edit in the list. */
  edit: number;
  store: SliceStore;
  changes: MaskDelta;
};

export type LabelmapPlan = {
  writes: LayerWrite[];
  /** Segments that need a layer of their own: they now overlap a label that
   * stays on the shared layer, or that layer has no image for a slice, or
   * several. */
  splits: ReadonlySet<Entry>;
  /** The source images that such a layer has to have. */
  covers: readonly string[];
  /** Every segment that gains or loses a voxel. */
  affected: ReadonlySet<Entry>;
  /** Changed slices of the volumes that draw the layers. Undefined when they
   * differ from layer to layer, so all of them need a full refresh. */
  slices?: number[];
  /** No segment gains or loses a voxel. */
  empty: boolean;
  /** A lock holds marks of a preview back. */
  held: boolean;
  /** The result of a plan for a preview. Such a plan has no writes. It has no
   * records either while a segment needs another layer, because the marks are
   * drawn where the segment is stored. A mark that a lock blocks now is part of
   * the result, and shows when the lock is gone. */
  records: EditRecord[];
  /** False when a lock or a binding changed after planning. */
  valid(): boolean;
};

/** Raised inside a pass: the target has no single place for a voxel. The next
 * pass gives the segment its own layer. */
class Overlap {
  constructor(readonly target: Entry) {}
}

/** One slice of one layer while the edits run. The stored voxels stay as
 * they are. The first change copies the slice. */
class Slot {
  values: SliceValues;
  constructor(
    readonly before: SliceValues,
    readonly labelmapId: string,
    /** Missing for a slice that only the future layer has. */
    readonly store?: SliceStore,
    readonly split?: Entry
  ) {
    this.values = before;
  }

  /** The copy that takes the changes. */
  edited(): SliceValues {
    if (this.values === this.before) this.values = this.before.slice();
    return this.values;
  }

  set(offset: number, value: number) {
    this.edited()[offset] = value;
  }
}

class SliceSlots {
  private readonly slots = new Map<string | Entry, Slot[]>();
  private readonly moving = new Map<string, EditRules[]>();

  constructor(
    private readonly frame: LabelmapFrame,
    private readonly slice: number,
    private readonly splits: readonly EditRules[]
  ) {
    for (const rules of splits) {
      const list = this.moving.get(rules.labelmapId) ?? [];
      list.push(rules);
      this.moving.set(rules.labelmapId, list);
    }
  }

  all() {
    return [...this.slots.values()].flat();
  }

  changed() {
    return this.all().some(
      ({ before, values }) =>
        before !== values && values.some((value, i) => value !== before[i])
    );
  }

  /** Every image that stores the target on this slice, or its place after a
   * move. */
  places({ target, labelmapId }: EditRules): readonly Slot[] {
    const stored = this.on(labelmapId);
    return this.slots.get(target) ?? stored;
  }

  /** Every other layer that a mark of this target has to look at. */
  besides(rules: EditRules): { slot: Slot; roles: Uint8Array }[] {
    const { labelmapId, target } = rules;
    const moves = this.splits.some((other) => other.target === target);
    // Once the target has moved, its former neighbors are on another layer.
    const layers = moves ? [...rules.others, labelmapId] : rules.others;
    const siblings = layers.flatMap((id) =>
      this.on(id).map((slot) => ({ slot, roles: rules.rolesOn(id) }))
    );
    for (const other of this.splits) {
      if (other.target === target) continue;
      this.on(other.labelmapId);
      const [slot] = this.slots.get(other.target) ?? [];
      const role = rules.rolesOn(other.labelmapId)[other.label];
      if (slot) siblings.push({ slot, roles: Uint8Array.of(0, role) });
    }
    return siblings;
  }

  on(labelmapId: string): Slot[] {
    let slots = this.slots.get(labelmapId);
    if (slots) return slots;
    const { frame, slice } = this;
    const moving = this.moving.get(labelmapId);
    for (const { target } of moving ?? [])
      this.slots.set(target, [
        new Slot(new Uint8Array(frame.size), labelmapId, undefined, target),
      ]);
    slots = frame.at(slice, labelmapId).map((store) => {
      const stored = storedSlice(store, frame.size);
      if (!moving) return new Slot(stored, labelmapId, store);
      // Plan on the state after the move. A segment that leaves takes its
      // stored voxels along, so they are no part of the difference.
      const rest = stored.slice() as SliceValues;
      for (const { target, label } of moving) {
        // The voxels of several images for a slice come together.
        const [{ before: alone }] = this.slots.get(target);
        for (let i = 0; i < alone.length; i++) {
          if (stored[i] !== label) continue;
          alone[i] = SPLIT_LABEL;
          rest[i] = 0;
        }
      }
      return new Slot(rest, labelmapId, store);
    });
    this.slots.set(labelmapId, slots);
    return slots;
  }
}

/** A segment that is alone on a layer is stored as 1. */
const SPLIT_LABEL = 1;
const NO_ROLES = new Uint8Array(1);
/** Four marked voxels of a binary image. */
const FULL = 0x01010101;

/** A native fill costs more than it saves on the short runs of a noisy mask. */
function fillRun(values: SliceValues, value: number, from: number, to: number) {
  if (to - from > 16) values.fill(value, from, to);
  else for (let i = from; i < to; i++) values[i] = value;
}

/** What one edit does within one slice, for its preview. */
class Recorder {
  codes?: Uint8Array;
  /** At least one mark has an effect now. */
  shows = false;
  /** At least one waits for a lock to go. */
  holds = false;
  constructor(private readonly size: number) {}

  mark(offset: number, code: MaskCode) {
    this.shows = true;
    (this.codes ??= new Uint8Array(this.size))[offset] = code;
  }

  fill(from: number, to: number, code: MaskCode) {
    this.shows = true;
    fillRun((this.codes ??= new Uint8Array(this.size)), code, from, to);
  }

  /** A lock blocks this mark for the moment. */
  hold(offset: number) {
    this.holds = true;
    (this.codes ??= new Uint8Array(this.size))[offset] = MaskCode.Paint;
  }
}

/** The voxels of a slice as they are now, and four of them at a time when that
 * is the same. */
const wordsNow = ({ values }: Slot) => ({
  values,
  words: wordsOf(values),
});

/** The rules for one voxel. Each mark sees the marks before it. */
function penFor(
  edit: LabelmapEdit,
  rules: EditRules,
  slots: SliceSlots,
  frame: LabelmapFrame,
  slice: number,
  recorder?: Recorder
): Pen {
  const base = slice * frame.size;
  const exists = frame.has(slice);
  const places = slots.places(rules);
  const [own] = places;
  const label = own?.split ? SPLIT_LABEL : rules.label;
  const ownRoles = own?.split ? NO_ROLES : rules.rolesOn(rules.labelmapId);
  const siblings = slots.besides(rules);
  const guarded = [ownRoles, ...siblings.map(({ roles }) => roles)].some(
    (roles) => roles.includes(Role.Locked)
  );
  // Nobody can tell which of several images should take a new voxel.
  const single =
    exists &&
    places.length === 1 &&
    (own.split || fitsLabel(own.store.pixels, label));

  /** Whether a label on the target's own layer is in the way and stays there. */
  const stays = (held: number) => held !== label && rules.keeps(held);

  function blocked(offset: number) {
    let locked = false;
    for (let n = 0; !locked && n < places.length; n++)
      locked = ownRoles[places[n].values[offset]] === Role.Locked;
    for (let n = 0; !locked && n < siblings.length; n++)
      locked =
        siblings[n].roles[siblings[n].slot.values[offset]] === Role.Locked;
    if (locked) edit.onBlocked?.(base + offset);
    return locked;
  }

  /** Take painted voxels from the segments on the other layers. The preview has
   * the voxels that the target gains already, and not those that it had. */
  function displace(from: number, to: number, gained: boolean) {
    for (const { slot, roles } of siblings) {
      let { values } = slot;
      for (let i = from; i < to; i++) {
        if (roles[values[i]] !== Role.Replaced) continue;
        values = slot.edited();
        values[i] = 0;
        if (!gained) recorder?.mark(i, MaskCode.Paint);
      }
    }
  }

  const pen: Pen = {
    paint(offset) {
      if (!exists) return edit.onMissing?.(base + offset);
      if (blocked(offset)) {
        if (!recorder) return;
        // The mark needs a place for the time without the lock.
        if (!single) throw new Overlap(rules.target);
        return recorder.hold(offset);
      }
      edit.onMark?.(base + offset, true);
      if (edit.scope === 'background') {
        const taken =
          places.some(({ values }) => values[offset]) ||
          // The segments that the target shared a layer with.
          siblings.some(
            ({ slot }) =>
              slot.labelmapId === rules.labelmapId && slot.values[offset]
          );
        if (taken) return;
      }
      let claimed = !places.some(({ values }) => values[offset] === label);
      if (claimed) {
        if (!single || stays(own.values[offset]))
          throw new Overlap(rules.target);
        own.set(offset, label);
      } else if (places.length > 1) {
        // Another image of the slice can show a segment over the target.
        for (const place of places) {
          if (ownRoles[place.values[offset]] !== Role.Replaced) continue;
          place.set(offset, 0);
          claimed = true;
        }
      }
      // The target can hold the voxel already and still displace others.
      for (const { slot, roles } of siblings) {
        if (roles[slot.values[offset]] !== Role.Replaced) continue;
        slot.set(offset, 0);
        claimed = true;
      }
      if (claimed) recorder?.mark(offset, MaskCode.Paint);
    },
    erase(offset) {
      const every = edit.scope === 'everySegment';
      if (every && blocked(offset)) return;
      edit.onMark?.(base + offset, false);
      for (const place of places) {
        const held = place.values[offset];
        if (!held || (every ? stays(held) : held !== label)) continue;
        place.set(offset, 0);
        if (!every) recorder?.mark(offset, MaskCode.Erase);
      }
      if (!every) return;
      for (const { slot, roles } of siblings)
        if (roles[slot.values[offset]] === Role.Replaced) slot.set(offset, 0);
    },
    clear() {
      const layers = [...places, ...siblings.map(({ slot }) => slot)].map(
        (slot) => ({ slot, ...wordsNow(slot) })
      );
      // An empty voxel has nothing to erase, and no lock can hold it. A word is
      // read when it is its turn, because code of an application can run between
      // two voxels, and the first change replaces the array.
      const isEmpty = (word: number) => {
        for (const layer of layers) {
          if (layer.values !== layer.slot.values)
            Object.assign(layer, wordsNow(layer.slot));
          if (!layer.words || layer.words[word]) return false;
        }
        return true;
      };
      for (let i = 0; i < frame.size; i++) {
        if (!edit.onMark && !(i & 3) && isEmpty(i >> 2)) i += 3;
        else pen.erase(i);
      }
    },
    stamp(image, operation) {
      const { length } = image;
      const removes = operation === 'remove';
      const whole = operation === 'set';
      if (!single || guarded || edit.scope || edit.onMark) {
        for (let i = 0; i < length; i++) {
          if (image[i]) (removes ? pen.erase : pen.paint)(i);
          else if (whole) pen.erase(i);
        }
        return;
      }
      // Without a lock, every voxel of a run with one mark over one label has
      // the same result. A paint run also takes what the other layers have.
      let values = own.values;
      const marks = wordsOf(image);
      const stored = marks && wordsOf(values);
      for (let i = 0; i < length; ) {
        if (stored && !(i & 3) && !marks[i >> 2] && !stored[i >> 2]) {
          i += 4;
          continue;
        }
        const from = i++;
        const inside = image[from];
        const held = values[from];
        const paints = !!inside && !removes;
        const holds = held === label;
        if (paints ? holds && !siblings.length : !holds || !(inside || whole))
          continue;
        if (paints && stays(held)) throw new Overlap(rules.target);
        while (i < length && image[i] === inside && values[i] === held) {
          const full = paints && stored && !(i & 3);
          i += full && marks[i >> 2] === FULL && !stored[i >> 2] ? 4 : 1;
        }
        if (!paints || !holds) {
          values = own.edited();
          fillRun(values, paints ? label : 0, from, i);
          recorder?.fill(from, i, paints ? MaskCode.Paint : MaskCode.Erase);
        }
        if (paints) displace(from, i, !holds);
      }
    },
  };
  return pen;
}

function record(
  records: EditRecord[],
  n: number,
  frame: LabelmapFrame,
  rules: EditRules,
  slots: SliceSlots,
  codes: Uint8Array
) {
  const { width, size } = frame;
  const height = size / width;
  const [{ store }] = slots.on(rules.labelmapId);
  let entry = records.find(
    (known) => known.edit === n && known.store.pixels === store.pixels
  );
  if (!entry)
    records.push(
      (entry = {
        edit: n,
        store,
        changes: new MaskDelta(width, height, rules.label),
      })
    );
  entry.changes.appendSlice(store.offset, codes);
}

/** Add the difference of one slice to the writes of each layer.
 *
 * @returns the images that change */
function collect(
  slots: Slot[],
  frame: LabelmapFrame,
  slice: number,
  writes: Map<object, LayerWrite>,
  touched: (slot: Slot, labels: ReadonlySet<number>) => void
): SliceStore[] {
  const changed: SliceStore[] = [];
  for (const slot of slots) {
    const { before, values, store, labelmapId, split } = slot;
    if (before === values) continue;
    const key = split ?? store.pixels;
    const base = split ? slice * frame.size : store.offset;
    const labels = new Set<number>();
    let write: LayerWrite;
    let lastFrom: number, lastTo: number;
    // Most of a changed slice stays as it was.
    const old = wordsOf(before);
    const now = old && wordsOf(values);
    for (let i = 0; i < values.length; i++) {
      if (now && !(i & 3) && old[i >> 2] === now[i >> 2]) {
        i += 3;
        continue;
      }
      const from = before[i],
        to = values[i];
      if (from === to) continue;
      if (!write) {
        write = writes.get(key);
        if (!write)
          writes.set(
            key,
            (write = {
              frame,
              labelmapId,
              split,
              runs: new VoxelRuns(split ? undefined : store.pixels),
              stores: [],
              slices: [],
            })
          );
        if (store) write.stores.push(store);
        write.slices.push(slice);
      }
      if (from !== lastFrom || to !== lastTo) {
        labels.add((lastFrom = from)).add((lastTo = to));
      }
      write.runs.add(base + i, from, to);
    }
    if (!write) continue;
    if (store) changed.push(store);
    touched(slot, labels);
  }
  return changed;
}

/** One pass over the marks with a known set of segments that move. */
function* simulate(
  groups: readonly FrameEdits[],
  splits: ReadonlySet<Entry>,
  recording: boolean
): Generator<void, Omit<LabelmapPlan, 'valid' | 'splits'>> {
  const writes: LayerWrite[] = [];
  const affected = new Set<Entry>();
  const records: EditRecord[] = [];
  const drawn = new Set<number>();
  let samePlaces = !splits.size;
  let shows = false;
  let held = false;
  let first = 0;
  for (const { frame, edits } of groups) {
    const rules = edits.map(({ target, policy }) => {
      const rule = new EditRules(target, policy);
      // The marks of a preview are drawn over one image for each slice, and a
      // segment that keeps its voxels under them stays visible.
      if (
        recording &&
        !splits.has(target) &&
        (rule.sharesLayer || frame.merges(rule.labelmapId))
      )
        throw new Overlap(target);
      return rule;
    });
    // A segment leaves its layer in every frame, also where it is only a
    // neighbor.
    const moving = Array.from(
      splits,
      (target) =>
        rules.find((rule) => rule.target === target) ??
        new EditRules(target, 'all')
    );
    const layers = new Map<object, LayerWrite>();
    const touched = (slot: Slot, labels: ReadonlySet<number>) => {
      if (slot.split) affected.add(slot.split);
      else
        for (const { segments } of rules)
          segments.get(slot.labelmapId)?.forEach((segment, label) => {
            if (labels.has(label)) affected.add(segment);
          });
    };
    const every = edits.some(({ marks }) => !marks.slices);
    const slices = every
      ? Array.from({ length: frame.depth }, (_, k) => k)
      : [...new Set(edits.flatMap(({ marks }) => [...marks.slices]))].sort(
          (a, b) => a - b
        );
    for (const slice of slices) {
      if (slice >= frame.depth)
        throw new RangeError('Voxel outside the labelmap');
      const slots = new SliceSlots(frame, slice, moving);
      let marked = false;
      for (const [n, edit] of edits.entries()) {
        if (edit.marks.slices && !edit.marks.slices.has(slice)) continue;
        const recorder = recording ? new Recorder(frame.size) : undefined;
        edit.marks.visit(
          slice,
          penFor(edit, rules[n], slots, frame, slice, recorder)
        );
        if (!recorder?.codes) continue;
        marked ||= recorder.shows;
        held ||= recorder.holds;
        if (!splits.size)
          record(records, first + n, frame, rules[n], slots, recorder.codes);
      }
      // One edit of a group can take back what another one did.
      shows ||= marked && (edits.length === 1 || slots.changed());
      if (!recording) {
        const stores = collect(slots.all(), frame, slice, layers, touched);
        const places = new Set(stores.map((store) => drawnSlice(store, frame)));
        places.delete(undefined);
        if (places.size > 1) samePlaces = false;
        for (const place of places) drawn.add(place);
      }
      yield;
    }
    writes.push(...layers.values());
    first += edits.length;
  }
  return {
    writes,
    affected,
    empty: !writes.length && !shows,
    held,
    covers: splits.size ? sourcesOf(groups) : [],
    // A later edit lies above an earlier one, whichever has the first slice.
    records: records.sort((a, b) => a.edit - b.edit),
    slices:
      samePlaces && drawn.size ? [...drawn].sort((a, b) => a - b) : undefined,
  };
}

/** The source images of the layers of all frames. A copy has a frame for each
 * image of a mask, and all of these frames go through the same list. So only a
 * source that did not stand at this place of the last list can be a new one. */
function sourcesOf(groups: readonly FrameEdits[]): string[] {
  const sources = new Set<string>();
  const last: string[] = [];
  for (const { frame } of groups) {
    let place = 0;
    frame.eachSource((source) => {
      if (last[place] !== source) sources.add((last[place] = source));
      place++;
    });
  }
  return [...sources];
}

/**
 * Resolve every membership before anything is written. The plan holds the
 * storage values of all layers that change, including the layer that an
 * overlapping segment will get. Nothing visible changes here.
 */
export function* planning(
  groups: readonly FrameEdits[],
  recording = false
): Generator<void, LabelmapPlan> {
  const splits = new Set<Entry>();
  const valid = groups.length
    ? captureSegments(groups[0].edits[0].target.parent)
    : () => true;
  for (;;) {
    try {
      const plan = yield* simulate(groups, splits, recording);
      return { ...plan, splits, valid };
    } catch (error) {
      if (!(error instanceof Overlap) || splits.has(error.target)) throw error;
      splits.add(error.target);
    }
  }
}

export function planLabelmapWrite(
  groups: readonly FrameEdits[],
  recording = false
): LabelmapPlan {
  const steps = planning(groups, recording);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value as LabelmapPlan;
  }
}

/** Yield between slices, so the user can scroll, revoke access or cancel a
 * large result. The caller compares the stored voxels again afterwards. */
export async function planInTurns(
  groups: readonly FrameEdits[],
  recording: boolean,
  signal: AbortSignal
): Promise<LabelmapPlan | undefined> {
  const scheduler = (globalThis as { scheduler?: { yield(): Promise<void> } })
    .scheduler;
  const steps = planning(groups, recording);
  let deadline = performance.now() + 10;
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value as LabelmapPlan;
    if (performance.now() < deadline) continue;
    if (scheduler?.yield) await scheduler.yield();
    else await new Promise((resolve) => setTimeout(resolve, 0));
    if (signal.aborted) return;
    deadline = performance.now() + 10;
  }
}
