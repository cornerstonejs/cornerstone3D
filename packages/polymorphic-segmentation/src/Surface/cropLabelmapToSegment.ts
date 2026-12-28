import type { Types, utilities } from '@cornerstonejs/core';

/**
 * The voxels of one frame (one `k`) of a labelmap: either the runs of an RLE
 * map, read as `map.getRun(j, 0)` with a default of 0, or a dense array with `i`
 * fastest, then `j`.
 */
export type LabelmapFrame =
  | { map: utilities.RLEVoxelMap<number> }
  | { data: ArrayLike<number> };

/** The smallest and the largest index of the voxels of one segment. */
export type SegmentBounds = { min: Types.Point3; max: Types.Point3 };

/** A block of a labelmap: the index of its first voxel and its size. */
export type LabelmapBlock = { start: Types.Point3; dimensions: Types.Point3 };

/**
 * Gives the main thread a chance to render. A `MessageChannel` message is not
 * clamped to 4 ms like a nested `setTimeout`, which matters over 1000 frames.
 */
function yieldToMain(): Promise<void> {
  if (typeof MessageChannel === 'undefined') {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}

// Yield at frame boundaries when this pass has used its main-thread budget.
// Most small segment crops then finish without posting one message per slice.
const SLICE_BUDGET_MS = 4;

function skipEmptyWords(words: Uint32Array, first: number) {
  const end = words.length;
  let i = first;
  // Skip empty regions one cache line at a time. The caller scans the
  // first nonempty block for the exact end of the zero run.
  for (; i + 16 <= end; i += 16) {
    if (
      words[i] |
      words[i + 1] |
      words[i + 2] |
      words[i + 3] |
      words[i + 4] |
      words[i + 5] |
      words[i + 6] |
      words[i + 7] |
      words[i + 8] |
      words[i + 9] |
      words[i + 10] |
      words[i + 11] |
      words[i + 12] |
      words[i + 13] |
      words[i + 14] |
      words[i + 15]
    ) {
      break;
    }
  }
  return i;
}

/**
 * Finds the bounds of several segments in one scan of a labelmap.
 *
 * The labelmap is read one frame at a time, and the function yields to the main
 * thread between frames on long scans. An
 * RLE frame is read as runs, so its cost follows the number of runs, not the
 * number of voxels.
 *
 * @param dimensions - The labelmap dimensions
 * @param getFrame - Gives the voxels of frame `k`
 * @param segmentIndices - The segments to find
 * @returns The bounds of each segment that has at least one voxel
 */
export async function findSegmentBounds(
  dimensions: Types.Point3,
  getFrame: (k: number) => LabelmapFrame,
  segmentIndices: number[]
): Promise<Map<number, SegmentBounds>> {
  const [width, height, depth] = dimensions;
  const found = new Map<number, SegmentBounds>();
  const wanted = new Set(segmentIndices);
  const extend = (
    value: number,
    iMin: number,
    iMax: number,
    j: number,
    k: number,
    lastRow = j
  ) => {
    if (!wanted.has(value)) {
      return;
    }
    const bounds = found.get(value);
    if (!bounds) {
      found.set(value, { min: [iMin, j, k], max: [iMax, lastRow, k] });
      return;
    }
    const { min, max } = bounds;
    if (iMin < min[0]) min[0] = iMin;
    if (iMax > max[0]) max[0] = iMax;
    if (j < min[1]) min[1] = j;
    if (lastRow > max[1]) max[1] = lastRow;
    max[2] = k;
  };

  let deadline = performance.now() + SLICE_BUDGET_MS;
  for (let k = 0; k < depth; k++) {
    const frame = getFrame(k);
    if ('map' in frame) {
      for (let j = 0; j < height; j++) {
        for (const { start, end, value } of frame.map.getRun(j, 0) ?? []) {
          extend(value, start, end - 1, j, k);
        }
      }
    } else {
      const { data } = frame;
      // Scan the frame as a single run stream, including across row
      // boundaries. A word is safe to compare only for aligned integer
      // data. Other arrays and incomplete trailing words use scalar reads.
      const length = width * height;
      let words: Uint32Array | undefined;
      let size = 1;
      if (
        (data instanceof Uint8Array || data instanceof Uint16Array) &&
        data.byteOffset % 4 === 0 &&
        data.length >= length
      ) {
        size = 4 / data.BYTES_PER_ELEMENT;
        words = new Uint32Array(
          data.buffer,
          data.byteOffset,
          Math.floor(length / size)
        );
      }
      const repeat = size === 4 ? 0x01010101 : 0x00010001;
      for (let i = 0; i < length; ) {
        const first = i;
        const value = data[i++];
        if (words && i + size <= length && data[i] === value) {
          // Finish the leading partial word before looking at whole ones.
          while (i & (size - 1) && data[i] === value) i++;
          if (!(i & (size - 1))) {
            const pattern = value * repeat;
            let word = size === 4 ? i >>> 2 : i >>> 1;
            if (!value) word = skipEmptyWords(words, word);
            while (word < words.length && words[word] === pattern) word++;
            i = word * size;
          }
        }
        while (i < length && data[i] === value) i++;
        if (!value) continue;

        // A run crossing a row boundary contains both x extremes.
        const firstRow = Math.floor(first / width);
        const lastRow = Math.floor((i - 1) / width);
        if (firstRow === lastRow) {
          extend(
            value,
            first - firstRow * width,
            i - 1 - firstRow * width,
            firstRow,
            k
          );
        } else {
          extend(value, 0, width - 1, firstRow, k, lastRow);
        }
      }
    }
    if (performance.now() >= deadline) {
      await yieldToMain();
      deadline = performance.now() + SLICE_BUDGET_MS;
    }
  }

  return found;
}

/**
 * Gives the block that a segment's surface needs: its bounds with one voxel of
 * margin on every side, so the surface still closes where the segment touches
 * the block, clamped to the volume.
 */
export function getSegmentBlock(
  { min, max }: SegmentBounds,
  dimensions: Types.Point3
): LabelmapBlock {
  const start = min.map((value) => Math.max(0, value - 1)) as Types.Point3;
  const end = max.map((value, axis) =>
    Math.min(dimensions[axis] - 1, value + 1)
  );
  return {
    start,
    dimensions: start.map(
      (value, axis) => end[axis] - value + 1
    ) as Types.Point3,
  };
}

/**
 * Copy one block, yielding between frames on long copies. Each worker task
 * receives the segment with its one-voxel halo. This keeps transport and the
 * WebAssembly working set proportional to the requested segment.
 *
 * @param dimensions - The labelmap dimensions
 * @param getFrame - Gives the voxels of frame `k`
 * @param ArrayType - The voxel type of the block
 * @param block - The block to copy
 * @returns The voxels of the block, `i` fastest, then `j`, then `k`
 */
export async function cropLabelmapToBlock(
  dimensions: Types.Point3,
  getFrame: (k: number) => LabelmapFrame,
  ArrayType: new (length: number) => Types.PixelDataTypedArray,
  { start, dimensions: blockDimensions }: LabelmapBlock
): Promise<Types.PixelDataTypedArray> {
  const width = dimensions[0];
  const [blockWidth, blockHeight, blockDepth] = blockDimensions;
  const end = start.map((value, axis) => value + blockDimensions[axis] - 1);
  const blockData = new ArrayType(blockWidth * blockHeight * blockDepth);

  let deadline = performance.now() + SLICE_BUDGET_MS;
  for (let k = start[2]; k <= end[2]; k++) {
    const frame = getFrame(k);
    const base = (k - start[2]) * blockHeight * blockWidth;
    if ('map' in frame) {
      for (let j = start[1]; j <= end[1]; j++) {
        const target = base + (j - start[1]) * blockWidth - start[0];
        // The block starts as zeros, so only the runs need a write.
        for (const { start: runStart, end: runEnd, value } of frame.map.getRun(
          j,
          0
        ) ?? []) {
          const left = Math.max(runStart, start[0]);
          const right = Math.min(runEnd, end[0] + 1);
          if (right > left) {
            blockData.fill(value, target + left, target + right);
          }
        }
      }
    } else {
      const { data } = frame;
      const first = start[1] * width + start[0];
      if (
        ArrayBuffer.isView(data) &&
        'subarray' in data &&
        (blockWidth === width || blockWidth >= 32)
      ) {
        const typed = data as Types.PixelDataTypedArray;
        // A full-width block is contiguous within this frame.
        const step = blockWidth === width ? blockHeight : 1;
        for (let j = 0; j < blockHeight; j += step) {
          const row = first + j * width;
          blockData.set(
            typed.subarray(row, row + step * blockWidth),
            base + j * blockWidth
          );
        }
      } else {
        // Tiny segment crops cost less to copy than to create a view per row.
        for (let j = 0; j < blockHeight; j++) {
          const row = first + j * width;
          const target = base + j * blockWidth;
          for (let i = 0; i < blockWidth; i++) {
            blockData[target + i] = data[row + i];
          }
        }
      }
    }
    if (performance.now() >= deadline) {
      await yieldToMain();
      deadline = performance.now() + SLICE_BUDGET_MS;
    }
  }

  return blockData;
}
