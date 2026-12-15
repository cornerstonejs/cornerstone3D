import { cache, utilities, type Types } from '@cornerstonejs/core';
import { trackInteraction } from '../../display/interactions';
import { rejectChange } from '../../stateManagement/records';
import { getLabelmaps } from '../../stateManagement/segmentation/labelmapModel';
import type { Segmentation } from '../../types/SegmentationStateTypes';
import type { volumeEdit } from './labelmapWrite';

type Pixels = Types.IVoxelManager<number>;
type Edit = NonNullable<ReturnType<typeof volumeEdit>>;

// Only background jobs pay for this check. Code outside the library can
// write to cached pixels without publishing a data event. Compare each
// backing buffer, including siblings that live on a private layer.
function fingerprint(
  pixels: Pixels,
  input?: Map<ArrayLike<number>, Uint8Array>,
  label?: number
) {
  const data = pixels.getWritableScalarData?.();
  const binary = data && input?.get(data);
  if (binary) input.delete(data);
  const length = data?.length ?? pixels.getScalarDataLength();
  let a = 0x811c9dc5,
    b = 0;
  for (let i = 0; i < length; i++) {
    const value = data ? data[i] : (pixels.getAtIndex(i) ?? 0);
    if (binary) binary[i] = value === label ? 1 : 0;
    a = Math.imul(a ^ value, 16777619);
    b = (Math.imul(b, 31) + value) | 0;
  }
  return `${length}:${a}:${b}`;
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
  if (!(data instanceof Uint8Array) || (data.byteOffset | data.length) & 3)
    return;
  const length = data.length;
  const words = new Uint32Array(data.buffer, data.byteOffset, length / 4);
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
  edit: Edit,
  binary?: Uint8Array,
  retainsBinaryInput = false
) {
  const planes = binary && maskPlanes(edit.pixels, binary);
  const mask = edit.entry.parent.data() as Segmentation;
  const checks: Array<() => boolean> = [];
  const seen = new Set<Pixels>();
  function capture(read: () => Pixels) {
    const pixels = read();
    if (!pixels || seen.has(pixels)) return;
    seen.add(pixels);
    if (retainsBinaryInput && planes) {
      const data = pixels.getWritableScalarData?.();
      const compare = captureBinary(pixels, planes.get(data), edit.label);
      if (compare) {
        planes.delete(data);
        checks.push(() => read() === pixels && compare());
        return;
      }
    }
    const hash = fingerprint(pixels, planes, edit.label);
    checks.push(() => read() === pixels && fingerprint(pixels) === hash);
  }
  for (const layer of getLabelmaps(mask)) {
    const volume = layer.volumeId && cache.getVolume(layer.volumeId);
    const ids = layer.imageIds ?? volume?.imageIds;
    if (ids?.length && ids.every((id) => cache.getImage(id)?.voxelManager)) {
      for (const id of ids)
        capture(() => cache.getImage(id)?.voxelManager as Pixels);
    } else if (volume) {
      capture(() => cache.getVolume(layer.volumeId)?.voxelManager as Pixels);
    } else {
      capture(() => edit.pixels);
    }
  }
  // RLE, scaled frames and externally supplied managers need the logical
  // voxel accessor. A partially matched fast path also comes through here.
  if (binary && (!planes || planes.size)) {
    for (let i = 0; i < binary.length; i++)
      binary[i] = edit.pixels.getAtIndex(i) === edit.label ? 1 : 0;
  }
  return () => checks.every((check) => check());
}

/** A job finishes in its own undo step. If an unrelated edit is still
 * open, defer the final checks and write together until that group ends. */
export async function runLabelmapJob<T>(
  edit: Edit,
  compute: (signal: AbortSignal) => T | Promise<T>,
  apply: (result: T) => boolean,
  {
    controller = new AbortController(),
    binary,
    retainsBinaryInput,
  }: {
    controller?: AbortController;
    binary?: Uint8Array;
    retainsBinaryInput?: boolean;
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
  const unchanged = captureBuffers(edit, binary, retainsBinaryInput);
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
