import { cache, utilities, type Types } from '@cornerstonejs/core';
import { trackInteraction } from '../../display/interactions';
import { rejectChange } from '../../stateManagement/records';
import { getLabelmaps } from '../../stateManagement/segmentation/labelmapModel';
import type { Segmentation } from '../../types/SegmentationStateTypes';
import { storedSlice } from '../../stateManagement/segmentation/labelmapModel/layerSlices';
import type { EditRegion } from './editGrid';
import { wordsOf } from './editRegions';
import type { OpenLabelmapEdit } from './labelmapWrite';

type Pixels = Types.IVoxelManager<number>;
/** A binary copy of one segment, filled while its stored voxels are read. */
type Copy = { mask: Uint8Array; label: number };

// Only background jobs pay for this check. Code outside the library can
// write to cached pixels without publishing a data event. Compare each
// backing buffer, including siblings that live on a private layer.
function fingerprint(pixels: Pixels, copies: readonly Copy[] = []) {
  const data = pixels.getWritableScalarData?.();
  // A group can ask for several segments of the same layer.
  for (const { mask, label } of copies)
    for (let i = 0; i < data.length; i++) mask[i] = data[i] === label ? 1 : 0;
  // Bytes are hashed four at a time. A mask of several layers has millions.
  const values = (data && wordsOf(data)) ?? data;
  const length = values?.length ?? pixels.getScalarDataLength();
  let a = 0x811c9dc5,
    b = 0;
  for (let i = 0; i < length; i++) {
    const value = values ? values[i] : (pixels.getAtIndex(i) ?? 0);
    a = Math.imul(a ^ value, 16777619);
    // A change in the last byte of a word has to reach the lower bits too.
    a ^= a >>> 15;
    b = (Math.imul(b, 31) + value) | 0;
  }
  return `${length}:${a}:${b}`;
}

function isEmpty(pixels: Pixels) {
  const data = pixels.getWritableScalarData?.();
  const length = data?.length ?? pixels.getScalarDataLength();
  for (let i = 0; i < length; i++)
    if (data ? data[i] : pixels.getAtIndex(i)) return false;
  return true;
}

// The images or the volume that a target is stored in, when it has exactly one
// place for each slice of the input.
function planesOf(
  { slices }: EditRegion,
  labelmapId: string,
  mask: Uint8Array
) {
  const size = mask.length / slices.length;
  const stores = slices.map(({ frame, slice }) => frame.at(slice, labelmapId));
  if (stores.some(({ length }) => length !== 1)) return;
  const [[first]] = stores;
  if (
    stores.every(
      ([{ pixels, offset }], k) =>
        pixels === first.pixels && offset === k * size
    )
  )
    return maskPlanes(first.pixels, mask);
  const planes = new Map<ArrayLike<number>, Uint8Array>();
  for (const [k, [{ pixels, offset }]] of stores.entries()) {
    const data = pixels.getWritableScalarData?.();
    if (offset || data?.length !== size || planes.has(data)) return;
    planes.set(data, mask.subarray(k * size, (k + 1) * size));
  }
  return planes;
}

// Use storage identity, not the order of a layer's source IDs. A volume
// may sort its frames or display just one phase. Only direct views of the
// actual buffers being fingerprinted can supply the worker input.
function maskPlanes(pixels: Pixels, mask: Uint8Array) {
  const planes = new Map<ArrayLike<number>, Uint8Array>();
  const data = pixels.getWritableScalarData?.();
  if (data && data.length === mask.length) {
    planes.set(data, mask);
    return planes;
  }
  const [width, height, depth] = pixels.dimensions;
  const size = width * height;
  if (pixels._getWritableSlice && size * depth === mask.length) {
    for (let k = 0; k < depth; k++) {
      const raw = pixels._getWritableSlice(k);
      if (raw?.length !== size || planes.has(raw)) return;
      planes.set(raw, mask.subarray(k * size, (k + 1) * size));
    }
    return planes;
  }
}

function occupiedBits(words: Uint32Array) {
  let used = 0;
  for (let i = 0; i < words.length; i++) used |= words[i];
  return used;
}

// A preview keeps its original binary input private. If those bytes already
// are the labels we can compare them exactly, four at a time, without hashing.
// Multilabel frames and masks transferred to a worker still use fingerprint.
function captureBinary(
  pixels: Pixels,
  binary: Uint8Array | undefined,
  label: number
) {
  const data = pixels.getWritableScalarData?.();
  const words = wordsOf(data);
  if (!words) return;
  const length = data.length;
  // Custom managers may return a fresh subarray of the same backing store.
  const sameStorage = () => {
    const view = pixels.getWritableScalarData();
    return (
      view?.length === length &&
      (view === data ||
        (view instanceof Uint8Array &&
          view.buffer === data.buffer &&
          view.byteOffset === data.byteOffset))
    );
  };
  const used = occupiedBits(words);
  if (!binary) {
    // Empty slices in other layers have no snapshot. Checking all their
    // bits twice detects even a single external write without a copy.
    if (used) return;
    return () => sameStorage() && occupiedBits(words) === 0;
  }
  if (length !== binary.length || binary.byteOffset & 3) return;
  if (label === 1 ? used & 0xfefefefe : used) return;
  binary.set(data);
  const snapshot = new Uint32Array(
    binary.buffer,
    binary.byteOffset,
    words.length
  );
  return () => {
    if (!sameStorage() || length !== binary.length) return false;
    for (let i = 0; i < snapshot.length; i++)
      if (words[i] !== snapshot[i]) return false;
    return true;
  };
}

function captureBuffers(
  edit: OpenLabelmapEdit,
  masks: readonly (Uint8Array | undefined)[] = [],
  retainsMasks = false
) {
  const segmentation = edit.entry.parent.data() as Segmentation;
  // Each backing buffer supplies the matching part of every requested mask.
  const parts = new Map<ArrayLike<number>, (Copy & { of: Uint8Array })[]>();
  const missing = new Map<Uint8Array, number>();
  masks.forEach((mask, n) => {
    if (!mask) return;
    const { labelmapId, labelValue: label } = edit.bindings[n];
    const planes = planesOf(edit.regions[n], labelmapId, mask);
    missing.set(mask, planes?.size ?? 1);
    planes?.forEach((part, data) => {
      const copies = parts.get(data) ?? [];
      copies.push({ mask: part, label, of: mask });
      parts.set(data, copies);
    });
  });
  const checks: Array<() => boolean> = [];
  const seen = new Set<Pixels>();
  function capture(read: () => Pixels) {
    const pixels = read();
    if (!pixels) return;
    // Two images can share their voxels, and each of them can get others.
    checks.push(() => read() === pixels);
    if (seen.has(pixels)) return;
    seen.add(pixels);
    const data = pixels.getWritableScalarData?.();
    const copies = (data && parts.get(data)) || [];
    parts.delete(data);
    for (const { of } of copies) missing.set(of, missing.get(of) - 1);
    if (retainsMasks && copies.length < 2) {
      const [copy] = copies;
      const compare = captureBinary(pixels, copy?.mask, copy?.label);
      if (compare) {
        checks.push(compare);
        return;
      }
    }
    const hash = fingerprint(pixels, copies);
    checks.push(() => fingerprint(pixels) === hash);
  }
  for (const layer of getLabelmaps(segmentation)) {
    const volume = layer.volumeId && cache.getVolume(layer.volumeId);
    const ids = layer.imageIds ?? volume?.imageIds ?? [];
    let complete = ids.length > 0;
    for (const id of ids) {
      const read = () => cache.getImage(id)?.voxelManager as Pixels;
      if (read()) {
        capture(read);
        continue;
      }
      complete = false;
      // The calculation takes a missing image as empty.
      checks.push(() => !read() || isEmpty(read()));
    }
    // A volume can store voxels that no image has.
    if (!complete)
      capture(() =>
        volume
          ? (cache.getVolume(layer.volumeId)?.voxelManager as Pixels)
          : edit.pixels
      );
  }
  // RLE, scaled frames and externally supplied managers need the logical
  // voxel accessor, and so does a slice with several images or none. A
  // partially matched fast path also comes through here.
  masks.forEach((mask, n) => {
    if (!mask || !missing.get(mask)) return;
    const { labelmapId, labelValue } = edit.bindings[n];
    const { slices } = edit.regions[n];
    const size = mask.length / slices.length;
    mask.fill(0);
    slices.forEach(({ frame, slice }, k) => {
      for (const store of frame.at(slice, labelmapId)) {
        const values = storedSlice(store, size);
        for (let i = 0; i < size; i++)
          if (values[i] === labelValue) mask[k * size + i] = 1;
      }
    });
  });
  return () => checks.every((check) => check());
}

/** A job finishes in its own undo step. If an unrelated edit is still
 * open, defer the final checks and write together until that group ends. */
export async function runLabelmapJob<T>(
  edit: OpenLabelmapEdit,
  compute: (signal: AbortSignal) => T | Promise<T>,
  apply: (result: T) => boolean,
  {
    controller = new AbortController(),
    masks,
    retainsMasks,
  }: {
    controller?: AbortController;
    /** Filled with a binary copy of each target before `compute` starts. */
    masks?: readonly (Uint8Array | undefined)[];
    /** The caller keeps the copies unchanged until the job ends. */
    retainsMasks?: boolean;
  } = {}
): Promise<boolean> {
  const { entry, viewport } = edit;
  const { signal } = controller;
  if (signal.aborted) return false;
  const history = utilities.HistoryMemo.DefaultHistoryMemo;
  // A group can be cleared while a worker is still computing, before the
  // result even reaches the commit queue. Cancel that job in either case.
  history.afterGroup(
    () => {},
    () => controller.abort()
  );
  const unchanged = captureBuffers(edit, masks, retainsMasks);
  const done = trackInteraction({
    entry,
    viewport,
    dimensionGroupNumber: edit.dimensionGroupNumber,
    cancel: () => controller.abort(),
  });
  try {
    const output = await compute(signal);
    if (signal.aborted) return false;
    return await new Promise<boolean>((resolve, reject) => {
      const cancel = () => resolve(false);
      signal.addEventListener('abort', cancel, { once: true });
      const clear = () => {
        signal.removeEventListener('abort', cancel);
        cancel();
      };
      history.afterGroup(() => {
        signal.removeEventListener('abort', cancel);
        if (signal.aborted) return cancel();
        try {
          if (!edit.current() || !unchanged()) {
            return resolve(
              rejectChange('changedWhileRunning', entry.target, viewport)
            );
          }
          resolve(apply(output));
        } catch (error) {
          reject(error);
        }
      }, clear);
    });
  } catch (error) {
    if (signal.aborted) return false;
    throw error;
  } finally {
    done();
  }
}
