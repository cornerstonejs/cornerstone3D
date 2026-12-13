import type { Types } from '@cornerstonejs/core';
import shaderCode from './growCutShader';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';

const cs3dLogger = cornerstoneUtilities.logger.toolsLog.getLogger(
  'utilities.segmentation.growCut.runGrowCut'
);

const DEFAULT_GROWCUT_OPTIONS = {
  windowSize: 3,
  maxProcessingTime: 30000,
  inspection: {
    numCyclesInterval: 5,
    numCyclesBelowThreshold: 3,
    threshold: 1e-4,
  },
};

/**
 * Grow cut options
 */
type GrowCutOptions = {
  viewport?: Types.IViewport;
  /**
   * Maximum amount of time the grow cut will be running in the GPU. This value
   * also depends on `numCyclesInterval` because N (numCyclesInterval) steps are
   * pushed to the GPU asynchronously and only after getting the response back
   * for running those N steps it would check if the amount of time spent is
   * greater than `maxProcessingTime`.
   *
   * As an example, let say `numCyclesInterval` is set to 30 and `maxProcessingTime`
   * is set to 1 second. If it takes 45ms to run each batch of 30 cycles in the
   * GPU that means it should stop after running 23 batches and that would take
   * 1.035 second which is greater than 1 second.
   */
  maxProcessingTime?: number;
  /**
   * Window used to compare each voxel to all its NxNxN neighbors. Large window
   * size may result in a better segmentation but it would also take more time
   * to compute
   */
  windowSize?: number;
  /**
   * Configuration used to monitor and stop processing the volume before
   * reaching the number of steps expected to segment the volume.
   */

  positiveSeedValue?: number;
  negativeSeedValue?: number;
  positiveSeedVariance?: number;
  negativeSeedVariance?: number;

  inspection?: {
    /**
     * Number of grow cut steps (FOR loop) that shall be run in the GPU before
     * checking its current state. This is useful because if the expected number
     * of cycles is 100 it may get the segmentation done after 27 cycles. That
     * means if `numCyclesInterval` is set to 10 it would stop after 30 cycles
     * (3 batches * 10 cycles) saving 70 cycles.
     *
     * It changes automaticaly to 1 once it detects that its running below the
     * `threshold` and get back to `numCyclesInterval` if it gets above the
     * `threshold` again.
     *
     * Small values are not good because taking data out of the gpu to compare
     * is very expesive. Higher values may let the algorithm run for a few more
     * cycles even when it is already done.
     *
     * PS: 1 cycle is equal to 1 grow cut iteration (FOR loop running in the GPU)
     */
    numCyclesInterval?: number;
    /**
     * It stops running grow cut once it keeps below the threshold (see `threshold`)
     * for a few cycles (`numCyclesBelowThreashold`).
     */
    numCyclesBelowThreashold?: number;
    /**
     * Threshold used to decide if it should or not stop running grow cut. It
     * stops only after staying N cycles (`numCyclesBelowThreashold`) below this
     * threshold. In some cases the number of voxels updated may decrease
     * but increase again after a few cycles.
     *
     *   threshold = number of voxels updated / total number of voxels
     */
    threshold?: number;
  };
};

/** Run WebGPU inference on a snapshot of the seed labels. No stored labelmap
 * is modified. Applications can use the raw labels or call growCut.run to
 * have the library apply the result to a registered segmentation. */
async function compute(
  reference: Types.IImageVolume,
  seeds: ArrayLike<number>,
  options: GrowCutOptions = DEFAULT_GROWCUT_OPTIONS
) {
  const workGroupSize = [8, 8, 4];
  const { windowSize, maxProcessingTime } = Object.assign(
    {},
    DEFAULT_GROWCUT_OPTIONS,
    options
  );

  const inspection = Object.assign(
    {},
    DEFAULT_GROWCUT_OPTIONS.inspection,
    options.inspection
  );

  const volume = cornerstoneUtilities.getViewportVolume(
    options.viewport,
    reference
  );
  const [columns, rows, numSlices] = volume.dimensions;
  if (columns * rows * numSlices !== seeds.length)
    throw new Error('Volume and seeds must have the same size');
  const labelmapData = new Uint32Array(seeds);
  const numIterations = Math.max(
    2,
    Math.min(500, Math.floor(Math.hypot(rows, columns, numSlices) / 2))
  );

  let volumePixelData =
    volume.voxelManager.getCompleteScalarDataArray() as Types.PixelDataTypedArray;
  if (!(volumePixelData instanceof Float32Array)) {
    volumePixelData = new Float32Array(volumePixelData);
  }

  const BUFFER_SIZE = volumePixelData.byteLength;
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) throw new Error('GrowCut requires a WebGPU adapter');
  // Ask for the size we actually need. Requesting a 2 GB binding prevents
  // devices with smaller limits from running even a small region.
  const device = await adapter.requestDevice({
    requiredLimits: {
      maxStorageBufferBindingSize: BUFFER_SIZE,
      maxBufferSize: BUFFER_SIZE,
    },
  });
  try {
    // Stores the number of voxels updated per iteration. If it expects to run 100
    // steps to segment the volume it then allocate 100 x 4 bytes and in the end
    // we know how many voxels got updated per iteration.
    const UPDATED_VOXELS_COUNTER_BUFFER_SIZE =
      numIterations * Uint32Array.BYTES_PER_ELEMENT;

    // Buffer to track the bounds of modified voxels 6 int32 values for min/max x,y,z
    const BOUNDS_BUFFER_SIZE = 6 * Int32Array.BYTES_PER_ELEMENT;

    const shaderModule = device.createShaderModule({
      code: shaderCode,
    });

    // `numIteration` index in the `paramsArrayValues` array
    const numIterationIndex = 3;

    const paramsArrayValues = new Uint32Array([
      columns,
      rows,
      numSlices,
      0, // reserved for `numIteration`
    ]);

    const gpuParamsBuffer = device.createBuffer({
      size: paramsArrayValues.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const gpuVolumePixelDataBuffer = device.createBuffer({
      size: BUFFER_SIZE,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });

    device.queue.writeBuffer(gpuVolumePixelDataBuffer, 0, volumePixelData);

    const gpuLabelmapBuffers = [0, 1].map(() =>
      device.createBuffer({
        size: BUFFER_SIZE,
        usage:
          GPUBufferUsage.STORAGE |
          GPUBufferUsage.COPY_SRC |
          GPUBufferUsage.COPY_DST,
      })
    );

    device.queue.writeBuffer(gpuLabelmapBuffers[0], 0, labelmapData);

    const gpuStrengthBuffers = [0, 1].map(() => {
      const strengthBuffer = device.createBuffer({
        size: BUFFER_SIZE,
        usage:
          GPUBufferUsage.STORAGE |
          GPUBufferUsage.COPY_SRC |
          GPUBufferUsage.COPY_DST,
      });

      return strengthBuffer;
    });

    // This buffer stores the number of voxels updated on each iteration making it
    // more performant when calculating the threshold instead of having to move the
    // entire labelmap which may be huge from the gpu to the cpu.
    const gpuCounterBuffer = device.createBuffer({
      size: UPDATED_VOXELS_COUNTER_BUFFER_SIZE,
      usage:
        GPUBufferUsage.STORAGE |
        GPUBufferUsage.COPY_SRC |
        GPUBufferUsage.COPY_DST,
    });

    const gpuBoundsBuffer = device.createBuffer({
      size: BOUNDS_BUFFER_SIZE,
      usage:
        GPUBufferUsage.STORAGE |
        GPUBufferUsage.COPY_SRC |
        GPUBufferUsage.COPY_DST,
    });

    // Initialize bounds buffer with extreme values
    const initialBounds = new Int32Array([
      columns, // minX (initialized to max value)
      rows, // minY (initialized to max value)
      numSlices, // minZ (initialized to max value)
      -1, // maxX (initialized to min value)
      -1, // maxY (initialized to min value)
      -1, // maxZ (initialized to min value)
    ]);

    device.queue.writeBuffer(gpuBoundsBuffer, 0, initialBounds);

    const bindGroupLayout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.COMPUTE,
          buffer: {
            type: 'uniform',
          },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.COMPUTE,
          buffer: {
            type: 'read-only-storage',
          },
        },
        {
          binding: 2,
          visibility: GPUShaderStage.COMPUTE,
          buffer: {
            type: 'storage',
          },
        },
        {
          binding: 3,
          visibility: GPUShaderStage.COMPUTE,
          buffer: {
            type: 'storage',
          },
        },
        {
          binding: 4,
          visibility: GPUShaderStage.COMPUTE,
          buffer: {
            type: 'read-only-storage',
          },
        },
        {
          binding: 5,
          visibility: GPUShaderStage.COMPUTE,
          buffer: {
            type: 'read-only-storage',
          },
        },
        {
          binding: 6,
          visibility: GPUShaderStage.COMPUTE,
          buffer: {
            type: 'storage',
          },
        },
        {
          binding: 7,
          visibility: GPUShaderStage.COMPUTE,
          buffer: {
            type: 'storage',
          },
        },
      ],
    });

    const bindGroups = [0, 1].map((i) => {
      const outputLabelmapBuffer = gpuLabelmapBuffers[i];
      const outputStrengthBuffer = gpuStrengthBuffers[i];
      const previouLabelmapBuffer = gpuLabelmapBuffers[(i + 1) % 2];
      const previousStrengthBuffer = gpuStrengthBuffers[(i + 1) % 2];

      return device.createBindGroup({
        layout: bindGroupLayout,
        entries: [
          {
            binding: 0,
            resource: {
              buffer: gpuParamsBuffer,
            },
          },
          {
            binding: 1,
            resource: {
              buffer: gpuVolumePixelDataBuffer,
            },
          },
          {
            binding: 2,
            resource: {
              buffer: outputLabelmapBuffer,
            },
          },
          {
            binding: 3,
            resource: {
              buffer: outputStrengthBuffer,
            },
          },
          {
            binding: 4,
            resource: {
              buffer: previouLabelmapBuffer,
            },
          },
          {
            binding: 5,
            resource: {
              buffer: previousStrengthBuffer,
            },
          },
          {
            binding: 6,
            resource: {
              buffer: gpuCounterBuffer,
            },
          },
          {
            binding: 7,
            resource: {
              buffer: gpuBoundsBuffer,
            },
          },
        ],
      });
    });

    const pipeline = device.createComputePipeline({
      layout: device.createPipelineLayout({
        bindGroupLayouts: [bindGroupLayout],
      }),
      compute: {
        module: shaderModule,
        entryPoint: 'main',
        constants: {
          workGroupSizeX: workGroupSize[0],
          workGroupSizeY: workGroupSize[1],
          workGroupSizeZ: workGroupSize[2],
          windowSize,
        },
      },
    });

    const numWorkGroups = [
      Math.ceil(columns / workGroupSize[0]),
      Math.ceil(rows / workGroupSize[1]),
      Math.ceil(numSlices / workGroupSize[2]),
    ];

    const gpuUpdatedVoxelsCounterStagingBuffer = device.createBuffer({
      size: UPDATED_VOXELS_COUNTER_BUFFER_SIZE,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });

    const limitProcessingTime = maxProcessingTime
      ? performance.now() + maxProcessingTime
      : 0;
    let currentInspectionNumCyclesInterval = inspection.numCyclesInterval;
    let belowThresholdCounter = 0;

    // Create each iteration step and submit them to the GPU
    for (let i = 0; i < numIterations; i++) {
      paramsArrayValues[numIterationIndex] = i;
      device.queue.writeBuffer(gpuParamsBuffer, 0, paramsArrayValues);

      const commandEncoder = device.createCommandEncoder();
      const passEncoder = commandEncoder.beginComputePass();
      passEncoder.setPipeline(pipeline);

      passEncoder.setBindGroup(0, bindGroups[i % 2]);
      passEncoder.dispatchWorkgroups(
        numWorkGroups[0],
        numWorkGroups[1],
        numWorkGroups[2]
      );

      passEncoder.end();

      // Get the number of updated voxels for the current iteration only
      commandEncoder.copyBufferToBuffer(
        gpuCounterBuffer,
        i * Uint32Array.BYTES_PER_ELEMENT, // Source offset
        gpuUpdatedVoxelsCounterStagingBuffer,
        i * Uint32Array.BYTES_PER_ELEMENT, // Destination offset
        Uint32Array.BYTES_PER_ELEMENT
      );

      device.queue.submit([commandEncoder.finish()]);

      // Read some data out of the gpu on every N steps to see if it is already done
      const inspect = i > 0 && !(i % currentInspectionNumCyclesInterval);

      if (inspect) {
        // map staging buffer to read results back to JS
        await gpuUpdatedVoxelsCounterStagingBuffer.mapAsync(
          GPUMapMode.READ,
          0, // Offset
          UPDATED_VOXELS_COUNTER_BUFFER_SIZE // Length
        );

        const updatedVoxelsCounterResultBuffer =
          gpuUpdatedVoxelsCounterStagingBuffer.getMappedRange(
            0,
            UPDATED_VOXELS_COUNTER_BUFFER_SIZE
          );

        const updatedVoxelsCounterBufferData = new Uint32Array(
          updatedVoxelsCounterResultBuffer.slice(0)
        );

        const updatedVoxelsRatio =
          updatedVoxelsCounterBufferData[i] / volumePixelData.length;

        gpuUpdatedVoxelsCounterStagingBuffer.unmap();

        // Skip i=0 because the labelmap is not updated on the first iteration
        if (i >= 1 && updatedVoxelsRatio < inspection.threshold) {
          // Once if gets below the threshold it needs to check one by one otherwise
          // it may skip the stop point.
          currentInspectionNumCyclesInterval = 1;
          belowThresholdCounter++;

          if (belowThresholdCounter === inspection.numCyclesBelowThreshold) {
            break;
          }
        } else {
          // Reset it back to its original value
          currentInspectionNumCyclesInterval = inspection.numCyclesInterval;
        }
      }

      if (limitProcessingTime && performance.now() > limitProcessingTime) {
        cs3dLogger.warn(
          `Exceeded processing time limit (${maxProcessingTime})ms`
        );
        break;
      }
    }

    const commandEncoder = device.createCommandEncoder();
    const outputLabelmapBufferIndex = (numIterations + 1) % 2;
    const labelmapStagingBuffer = device.createBuffer({
      size: BUFFER_SIZE,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });

    // Create a staging buffer for reading the bounds
    const boundsStagingBuffer = device.createBuffer({
      size: BOUNDS_BUFFER_SIZE,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });

    // Copy output buffer to staging buffer
    commandEncoder.copyBufferToBuffer(
      gpuLabelmapBuffers[outputLabelmapBufferIndex],
      0, // Source offset
      labelmapStagingBuffer,
      0, // Destination offset
      BUFFER_SIZE
    );

    // Copy bounds buffer to staging buffer
    commandEncoder.copyBufferToBuffer(
      gpuBoundsBuffer,
      0, // Source offset
      boundsStagingBuffer,
      0, // Destination offset
      BOUNDS_BUFFER_SIZE
    );

    device.queue.submit([commandEncoder.finish()]);

    // map staging buffer to read results back to JS
    await labelmapStagingBuffer.mapAsync(
      GPUMapMode.READ,
      0, // Offset
      BUFFER_SIZE // Length
    );

    const labelmapResultBuffer = labelmapStagingBuffer.getMappedRange(
      0,
      BUFFER_SIZE
    );

    const labels = new Uint32Array(labelmapResultBuffer.slice(0));

    // Release the gpu staging buffer used to copy the data from the gpu
    labelmapStagingBuffer.unmap();

    // Read the bounds information from the GPU
    await boundsStagingBuffer.mapAsync(
      GPUMapMode.READ,
      0, // Offset
      BOUNDS_BUFFER_SIZE // Length
    );

    const boundsResultBuffer = boundsStagingBuffer.getMappedRange(
      0,
      BOUNDS_BUFFER_SIZE
    );

    const boundsResult = new Int32Array(boundsResultBuffer.slice(0));
    boundsStagingBuffer.unmap();

    // Extract bounds values
    const minX = boundsResult[0];
    const minY = boundsResult[1];
    const minZ = boundsResult[2];
    const maxX = boundsResult[3];
    const maxY = boundsResult[4];
    const maxZ = boundsResult[5];

    const bounds: Types.BoundsIJK = [
      [minX, maxX],
      [minY, maxY],
      [minZ, maxZ],
    ];
    return { labels, bounds };
  } finally {
    device.destroy();
  }
}

/** Only for the private seed volumes allocated by the region tools. */
export async function computeSeedVolume(
  reference: Types.IImageVolume,
  labelmap: Types.IImageVolume,
  options?: GrowCutOptions
) {
  const pixels =
    labelmap.voxelManager.getCompleteScalarDataArray() as Types.PixelDataTypedArray;
  const { labels, bounds } = await compute(reference, pixels, options);
  pixels.set(labels);
  labelmap.voxelManager.setCompleteScalarDataArray(pixels);
  labelmap.voxelManager.clearBounds();
  labelmap.voxelManager.setBounds(bounds);
}

export { compute };
export type { GrowCutOptions };
