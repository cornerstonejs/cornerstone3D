import { expose } from 'comlink';
import VoxelManager from '@cornerstonejs/core/utilities/VoxelManager';
import { createPositionCallback } from '@cornerstonejs/core/utilities/createPositionCallback';
import SegmentStatsCalculator from '../utilities/segmentation/SegmentStatsCalculator';
import vtkImageMarchingSquares from '@kitware/vtk.js/Filters/General/ImageMarchingSquares';
import vtkDataArray from '@kitware/vtk.js/Common/Core/DataArray';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import { getDeduplicatedVTKPolyDataPoints } from '../utilities/contours/getDeduplicatedVTKPolyDataPoints';
import { findContoursFromReducedSet } from '../utilities/contours/contourFinder';
import { processContourHoles } from '../utilities/contours/detectContourHoles';
import { volumePlanes } from '../utilities/contours/volumePlanes';
import { createBidirectionalForSlice } from '../utilities/segmentation/findLargestBidirectional';
import { findSegmentBounds } from '@cornerstonejs/core/utilities/findSegmentBounds';
import { createIsInSegmentMetadata } from '../utilities/segmentation/isLineInSegment';

const computeWorker = {
  createVoxelManager: (dimensions, scalarData) => {
    return VoxelManager.createScalarVolumeVoxelManager({
      dimensions,
      scalarData,
    });
  },
  // Reads some slices of a volume by the indices of the whole volume.
  createSliceVoxelManager: (dimensions, slices) => {
    const size = dimensions[0] * dimensions[1];
    const pixelsOfSlice = [];
    slices.forEach((pixels, k) => {
      pixelsOfSlice[k] = pixels;
    });
    return new VoxelManager(dimensions, {
      _get: (index) => {
        const k = Math.floor(index / size);
        return pixelsOfSlice[k]?.[index - k * size];
      },
    });
  },
  // A volume comes with all its voxels (scalarData), or with some of its slices
  // by their number (slices).
  createDataStructure: (info) => {
    const { scalarData, slices, dimensions } = info;

    const voxelManager = slices
      ? computeWorker.createSliceVoxelManager(dimensions, slices)
      : computeWorker.createVoxelManager(dimensions, scalarData);

    return { ...info, voxelManager };
  },
  createVTKImageData: (dimensions, origin, direction, spacing, scalarData) => {
    const imageData = vtkImageData.newInstance();
    imageData.setDimensions(dimensions);
    imageData.setOrigin(origin);
    imageData.setDirection(direction);
    imageData.setSpacing(spacing);

    if (!scalarData) {
      return imageData;
    }

    const scalarArray = vtkDataArray.newInstance({
      name: 'Scalars',
      numberOfComponents: 1,
      values: scalarData,
    });

    imageData.getPointData().setScalars(scalarArray);

    return imageData;
  },
  processSegmentStatistics: ({
    segVoxelManager,
    imageVoxelManager,
    indices,
    bounds,
    imageData,
    voxelVolume,
    sliceIndex,
  }) => {
    segVoxelManager.forEach(
      ({ value, pointIJK, pointLPS, index }) => {
        if (indices.indexOf(value) === -1) {
          return;
        }
        // get the value from the image voxel manager
        const imageValue = imageVoxelManager.getAtIndex(index);

        // Process the voxel for the specific segment index
        SegmentStatsCalculator.statsCallback({
          segmentIndex: value,
          value: imageValue,
          pointIJK,
          pointLPS,
          voxelVolume,
          sliceIndex,
        });
      },
      {
        boundsIJK: bounds || imageVoxelManager.getDefaultBounds(),
        imageData,
      }
    );
  },
  // Trace the boundary halfway between foreground and background voxels.
  performMarchingSquares: (imageData) => {
    const mSquares = vtkImageMarchingSquares.newInstance({
      slice: 0,
      slicingMode: 2,
    });
    mSquares.setInputData(imageData);
    mSquares.setContourValues([0.5]);
    mSquares.setMergePoints(false);
    return mSquares.getOutputData();
  },
  createContoursFromPolyData: (msOutput, sliceIndex = null) => {
    // Clean up output from marching squares
    const reducedSet = getDeduplicatedVTKPolyDataPoints(msOutput);
    if (reducedSet.points?.length) {
      const { points, lines } = reducedSet;
      return {
        // A ring inside another one bounds a cavity, or an island in it.
        contours: processContourHoles(
          findContoursFromReducedSet(lines),
          points
        ),
        sliceIndex,
        polyData: reducedSet,
      };
    }
    return null;
  },
  getArgsFromInfo: (args) => {
    const { segmentationInfo, imageInfo } = args;

    // Create segmentation data
    const getSegmentationData = () => {
      return computeWorker.createDataStructure(segmentationInfo);
    };

    // Create image data
    const getImageData = () => {
      return computeWorker.createDataStructure(imageInfo);
    };

    return {
      segmentation: segmentationInfo && getSegmentationData(),
      image: imageInfo && getImageData(),
    };
  },
  calculateSegmentsStatisticsVolume: (args) => {
    const { mode, indices, unit, hasPixelSpacing, voxelVolume } = args;
    const { segmentation, image } = computeWorker.getArgsFromInfo(args);

    const imageData = computeWorker.createVTKImageData(
      segmentation.dimensions,
      segmentation.origin,
      segmentation.direction,
      segmentation.spacing
    );

    SegmentStatsCalculator.statsInit({ storePointData: false, indices, mode });

    // Every voxel of the segments, in the order of the volume. The slices share
    // one loop: a `forEach` of a voxel manager for each of them took longer than
    // the whole volume does, for a segment that fills the slices.
    const [columns] = segmentation.dimensions;
    const selected = new Set(indices);
    const indexToWorld = createPositionCallback(imageData);

    for (const [k, mask] of segmentation.slices) {
      for (let n = 0; n < mask.length; n++) {
        // Most of a slice is background
        while (n < mask.length && !mask[n]) {
          n++;
        }

        if (n === mask.length || !selected.has(mask[n])) {
          continue;
        }

        const pointIJK = [n % columns, Math.floor(n / columns), k];

        SegmentStatsCalculator.statsCallback({
          segmentIndex: mask[n],
          value: image.voxelManager.getAtIndex(k * mask.length + n),
          pointIJK,
          pointLPS: indexToWorld(pointIJK),
          voxelVolume,
        });
      }
    }

    // Get statistics based on the mode
    const stats = SegmentStatsCalculator.getStatistics({
      spacing: segmentation.spacing,
      mode,
      unit,
      hasPixelSpacing,
    });

    return stats;
  },
  // Each part has slices, with a mask and the values under it, and the volume of
  // a voxel in mm³
  computeMetabolicStats({ parts }) {
    let tmtv = 0;
    let tlg = 0;

    for (const { slices, voxelVolume } of parts) {
      let count = 0;
      let sum = 0;

      for (const { mask, values } of slices) {
        for (let i = 0; i < mask.length; i++) {
          if (mask[i]) {
            count++;
            sum += values[i];
          }
        }
      }

      // mL
      tmtv += 1e-3 * voxelVolume * count;
      // SUV * mL
      tlg += 1e-3 * voxelVolume * sum;
    }

    return { tmtv, tlg };
  },

  calculateSegmentsStatisticsStack: (args) => {
    const { segmentationInfo, imageInfo, indices, mode } = args;

    // Initialize the SegmentStatsCalculator with the segment indices
    SegmentStatsCalculator.statsInit({ storePointData: true, indices, mode });

    // Create voxel managers for each pair of segmentation and image info
    for (let i = 0; i < segmentationInfo.length; i++) {
      const segInfo = segmentationInfo[i];
      const imgInfo = imageInfo[i];

      const segDimensions = [
        segInfo.dimensions[0],
        segInfo.dimensions[1],
        1, // For a single slice
      ];

      const segVoxelManager = computeWorker.createVoxelManager(
        segDimensions,
        segInfo.scalarData
      );
      const imageVoxelManager = computeWorker.createVoxelManager(
        segDimensions,
        imgInfo.scalarData
      );

      const imageData = computeWorker.createVTKImageData(
        segDimensions,
        segInfo.origin,
        segInfo.direction,
        segInfo.spacing
      );

      // Process segment statistics
      computeWorker.processSegmentStatistics({
        segVoxelManager,
        imageVoxelManager,
        indices,
        imageData,
        // Each image has its own depth, or none
        voxelVolume: segInfo.voxelVolume ?? null,
        sliceIndex: i,
      });
    }

    // Get statistics based on the mode
    const stats = SegmentStatsCalculator.getStatistics({
      mode,
      // The unit of a segment without voxels
      hasPixelSpacing: segmentationInfo.some((info) => info.voxelVolume > 0),
    });

    return stats;
  },
  getSegmentLargestBidirectionalInternal: (args) => {
    if (args.isStack) return computeWorker.calculateBidirectionalStack(args);
    const { segmentation } = computeWorker.getArgsFromInfo(args);
    return computeWorker.calculateVolumetricBidirectional({
      segmentation,
      indices: args.indices,
    });
  },
  findLargestBidirectionalFromContours: (
    contours,
    isInSegment,
    segmentIndex
  ) => {
    let maxBidirectional;

    for (const sliceContour of contours) {
      const bidirectional = createBidirectionalForSlice(
        sliceContour,
        isInSegment,
        maxBidirectional
      );

      if (!bidirectional) {
        continue;
      }

      maxBidirectional = bidirectional;
    }

    if (maxBidirectional) {
      return {
        segmentIndex,
        majorAxis: maxBidirectional.majorAxis,
        minorAxis: maxBidirectional.minorAxis,
        maxMajor: maxBidirectional.maxMajor,
        maxMinor: maxBidirectional.maxMinor,
      };
    }

    return null;
  },
  calculateBidirectionalStack: ({ segmentationInfo, indices }) => {
    const best = new Map();

    // Process each slice in the stack
    for (const segInfo of segmentationInfo) {
      const { dimensions, scalarData, origin, direction } = segInfo;
      const spacing = [segInfo.spacing[0], segInfo.spacing[1], 1];
      const voxelManager = computeWorker.createVoxelManager(
        dimensions,
        scalarData
      );
      const imageData = computeWorker.createVTKImageData(
        dimensions,
        origin,
        direction,
        spacing
      );
      const contourSets = computeWorker.generateContourSetsFromLabelmapImages({
        planes: [{ dimensions, scalarData, origin, direction, spacing }],
        indices,
      });

      for (const { segment, sliceContours } of contourSets) {
        const { segmentIndex } = segment;
        // Create isInSegment helper
        const isInSegment = createIsInSegmentMetadata({
          dimensions,
          imageData,
          voxelManager,
          segmentIndex,
        });

        // Find largest bidirectional using shared function
        const bidirectionalResult =
          computeWorker.findLargestBidirectionalFromContours(
            sliceContours,
            isInSegment,
            segmentIndex
          );

        const previous = best.get(segmentIndex);
        if (
          bidirectionalResult &&
          (!previous ||
            bidirectionalResult.maxMajor > previous.maxMajor ||
            (bidirectionalResult.maxMajor === previous.maxMajor &&
              bidirectionalResult.maxMinor > previous.maxMinor))
        ) {
          best.set(segmentIndex, bidirectionalResult);
        }
      }
    }

    return Array.from(best.values());
  },
  calculateVolumetricBidirectional: ({ segmentation, indices }) => {
    const { voxelManager, dimensions, origin, direction, spacing } =
      segmentation;
    const imageData = computeWorker.createVTKImageData(
      dimensions,
      origin,
      direction,
      spacing
    );

    // Generate contour sets from the slices of the 3D volume
    const contourSets = computeWorker.generateContourSetsFromLabelmapImages({
      planes: volumePlanes(segmentation),
      indices,
    });

    const bidirectionalResults = [];

    // Process each contour set
    for (let i = 0; i < contourSets.length; i++) {
      const contourSet = contourSets[i];
      const { segmentIndex } = contourSet.segment;
      const contours = contourSet.sliceContours;

      // Create isInSegment helper
      const isInSegment = createIsInSegmentMetadata({
        dimensions,
        imageData,
        voxelManager,
        segmentIndex,
      });

      // Find largest bidirectional using shared function
      const bidirectionalResult =
        computeWorker.findLargestBidirectionalFromContours(
          contours,
          isInSegment,
          segmentIndex
        );

      if (bidirectionalResult) {
        bidirectionalResults.push(bidirectionalResult);
      }
    }

    return bidirectionalResults;
  },
  // The outline of a segment on a slice. The filter visits every pixel of its
  // image, so it gets only the bounds of the segment, with an empty border that
  // closes the outline. The points are in pixels of the padded slice.
  traceSegment: (
    scalarData,
    columns,
    segmentIndex,
    [[left, right], [top, bottom]]
  ) => {
    const width = right - left + 3;
    const height = bottom - top + 3;
    const mask = new Uint8Array(width * height);
    for (let y = top; y <= bottom; y++) {
      const row = (y - top + 1) * width + 1;
      for (let x = left; x <= right; x++) {
        mask[row + x - left] = Number(
          scalarData[y * columns + x] === segmentIndex
        );
      }
    }
    const image = computeWorker.createVTKImageData(
      [width, height, 1],
      [left, top, 0],
      [1, 0, 0, 0, 1, 0, 0, 0, 1],
      [1, 1, 1],
      mask
    );
    // The half-value boundary preserves even an isolated foreground pixel.
    return computeWorker.performMarchingSquares(image);
  },
  // A point of an outline lies halfway between the centers of two pixels. Take
  // both from the whole slice: a grid that starts at the bounds of the segment
  // would change the last digits of some points.
  moveOutlineToWorld: (outline, slice) => {
    const points = outline.getPoints().getData();
    for (let i = 0; i < points.length; i += 3) {
      const [x, y] = [points[i], points[i + 1]];
      const from = slice.indexToWorld([Math.floor(x), Math.floor(y), 0]);
      const to = slice.indexToWorld([Math.ceil(x), Math.ceil(y), 0]);
      for (let axis = 0; axis < 3; axis++) {
        points[i + axis] = from[axis] + 0.5 * (to[axis] - from[axis]);
      }
    }
  },
  // Trace the actual acquisition planes without building or sampling a 3D grid.
  generateContourSetsFromLabelmapImages: ({ planes, indices }) => {
    const sets = indices.map((segmentIndex) => ({
      segment: { segmentIndex },
      sliceContours: [],
    }));
    planes.forEach(
      ({ dimensions, scalarData, origin, spacing, direction }, sliceIndex) => {
        const [width, height] = dimensions;
        const bounds = findSegmentBounds(scalarData, [width, height], indices);
        if (!bounds.size) return;
        // Pad outside the image. Clearing the border would lose edge voxels.
        const paddedOrigin = origin.map(
          (value, axis) =>
            value -
            spacing[0] * direction[axis] -
            spacing[1] * direction[axis + 3]
        );
        const paddedSlice = computeWorker.createVTKImageData(
          [width + 2, height + 2, 1],
          paddedOrigin,
          direction,
          spacing
        );
        for (const { segment, sliceContours } of sets) {
          const { segmentIndex } = segment;
          if (!bounds.has(segmentIndex)) continue;
          const outline = computeWorker.traceSegment(
            scalarData,
            width,
            segmentIndex,
            bounds.get(segmentIndex)
          );
          computeWorker.moveOutlineToWorld(outline, paddedSlice);
          const contour = computeWorker.createContoursFromPolyData(
            outline,
            sliceIndex
          );
          if (contour) sliceContours.push(contour);
        }
      }
    );
    return sets;
  },
};

expose(computeWorker);
