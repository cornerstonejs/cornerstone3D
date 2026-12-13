import { cache, utilities, type Types } from '@cornerstonejs/core';
import { trackInteraction } from '../../display/interactions';
import { rejectChange } from '../../display/targets';
import { getLabelmaps } from '../../stateManagement/segmentation/labelmapModel';
import type { Segmentation } from '../../types/SegmentationStateTypes';
import type { volumeEdit } from './labelmapWrite';

type Pixels = Types.IVoxelManager<number>;
type Edit = NonNullable<ReturnType<typeof volumeEdit>>;

// Only background jobs pay for this check. Code outside the library can
// write to cached pixels without publishing a data event. Compare each
// backing buffer, including siblings that live on a private layer.
function fingerprint(pixels: Pixels) {
  const data = pixels.getWritableScalarData?.();
  const length = data?.length ?? pixels.getScalarDataLength();
  let a = 0x811c9dc5,
    b = 0;
  for (let i = 0; i < length; i++) {
    const value = data ? data[i] : (pixels.getAtIndex(i) ?? 0);
    a = Math.imul(a ^ value, 16777619);
    b = (Math.imul(b, 31) + value) | 0;
  }
  return `${length}:${a}:${b}`;
}

function captureBuffers(edit: Edit) {
  const mask = edit.entry.parent.data() as Segmentation;
  const checks: Array<() => boolean> = [];
  const seen = new Set<Pixels>();
  function capture(read: () => Pixels) {
    const pixels = read();
    if (!pixels || seen.has(pixels)) return;
    seen.add(pixels);
    const hash = fingerprint(pixels);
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
  return () => checks.every((check) => check());
}

/** A job finishes in its own undo step. If an unrelated edit is still
 * open, defer the final checks and write together until that group ends. */
export async function runLabelmapJob<T>(
  edit: Edit,
  compute: (signal: AbortSignal) => T | Promise<T>,
  apply: (result: T) => boolean,
  controller = new AbortController()
): Promise<boolean> {
  const { entry, viewport } = edit;
  const { signal } = controller;
  if (signal.aborted) return false;
  const unchanged = captureBuffers(edit);
  const done = trackInteraction({
    entry,
    viewport,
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
      utilities.HistoryMemo.DefaultHistoryMemo.afterGroup(() => {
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
