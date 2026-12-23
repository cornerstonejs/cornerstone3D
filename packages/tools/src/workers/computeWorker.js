import { expose } from 'comlink';
import { utilities } from '@cornerstonejs/core';
import SegmentStatsCalculator from '../utilities/segmentation/SegmentStatsCalculator';
import vtkImageMarchingSquares from '@kitware/vtk.js/Filters/General/ImageMarchingSquares';
import vtkDataArray from '@kitware/vtk.js/Common/Core/DataArray';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import { getDeduplicatedVTKPolyDataPoints } from '../utilities/contours/getDeduplicatedVTKPolyDataPoints';
import { findContoursFromReducedSet } from '../utilities/contours/contourFinder';
import { processContourHoles } from '../utilities/contours/detectContourHoles';
import { volumePlanes } from '../utilities/contours/volumePlanes';
import { createBidirectionalForSlice } from '../utilities/segmentation/findLargestBidirectional';
import { createIsInSegmentMetadata } from '../utilities/segmentation/isLineInSegment';

const { VoxelManager } = utilities;

const computeWorker = {
  createVoxelManager: (dimensions, scalarData) => {
    return VoxelManager.createScalarVolumeVoxelManager({
      dimensions,
      scalarData,
    });
  },
  createDataStructure: (info) => {
    const { scalarData, dimensions, spacing, origin, direction } = info;

    const voxelManager = computeWorker.createVoxelManager(
      dimensions,
      scalarData
    );

    return {
      voxelManager,
      dimensions,
      spacing,
      origin,
      direction,
      scalarData,
    };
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

    const { voxelManager: segVoxelManager, spacing: segmentationSpacing } =
      segmentation;
    const { voxelManager: imageVoxelManager } = image;

    const imageData = computeWorker.createVTKImageData(
      segmentation.dimensions,
      segmentation.origin,
      segmentation.direction,
      segmentation.spacing
    );

    SegmentStatsCalculator.statsInit({ storePointData: false, indices, mode });

    // Process segment statistics
    computeWorker.processSegmentStatistics({
      segVoxelManager,
      imageVoxelManager,
      indices,
      imageData,
      voxelVolume,
    });

    // Get statistics based on the mode
    const stats = SegmentStatsCalculator.getStatistics({
      spacing: segmentationSpacing,
      mode,
      unit,
      hasPixelSpacing,
    });

    return stats;
  },
  computeMetabolicStats({ segmentationInfo, imageInfo }) {
    const { scalarData, dimensions, spacing, origin, direction } =
      segmentationInfo;

    const {
      spacing: imageSpacing,
      dimensions: imageDimensions,
      direction: imageDirection,
      origin: imageOrigin,
      scalarData: imageScalarData,
    } = imageInfo;

    const segVoxelManager = computeWorker.createVoxelManager(
      segmentationInfo.dimensions,
      segmentationInfo.scalarData
    );

    const refVoxelManager = computeWorker.createVoxelManager(
      imageDimensions,
      imageScalarData
    );

    let suv = 0;
    let numVoxels = 0;
    const scalarDataLength = segVoxelManager.getScalarDataLength();

    // Single pass through the data
    for (let i = 0; i < scalarDataLength; i++) {
      // if not background
      if (segVoxelManager.getAtIndex(i) !== 0) {
        suv += refVoxelManager.getAtIndex(i);
        numVoxels++;
      }
    }

    // Calculate TMTV (total metabolic tumor volume)
    const tmtv = 1e-3 * numVoxels * spacing[0] * spacing[1] * spacing[2];

    // Average SUV for the merged labelmap
    const averageSuv = numVoxels > 0 ? suv / numVoxels : 0;

    // total Lesion Glycolysis [suv * ml]
    const tlg =
      averageSuv *
      numVoxels *
      imageSpacing[0] *
      imageSpacing[1] *
      imageSpacing[2] *
      1e-3;

    return {
      tmtv,
      tlg,
    };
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
  // Trace the actual acquisition planes without building or sampling a 3D grid.
  generateContourSetsFromLabelmapImages: ({ planes, indices }) => {
    const sets = indices.map((segmentIndex) => ({
      segment: { segmentIndex },
      sliceContours: [],
    }));
    planes.forEach(
      ({ dimensions, scalarData, origin, spacing, direction }, sliceIndex) => {
        const [width, height] = dimensions;
        // Pad outside the image. Clearing the border would lose edge voxels.
        const stride = width + 2;
        const paddedOrigin = origin.map(
          (value, axis) =>
            value -
            spacing[0] * direction[axis] -
            spacing[1] * direction[axis + 3]
        );
        for (const { segment, sliceContours } of sets) {
          const id = segment.segmentIndex;
          if (!scalarData.includes(id)) continue;
          const mask = new Uint8Array(stride * (height + 2));
          for (let y = 0; y < height; y++) {
            const row = (y + 1) * stride + 1;
            for (let x = 0; x < width; x++) {
              mask[row + x] = Number(scalarData[y * width + x] === id);
            }
          }
          const image = computeWorker.createVTKImageData(
            [stride, height + 2, 1],
            paddedOrigin,
            direction,
            spacing,
            mask
          );
          // The half-value boundary preserves even an isolated foreground pixel.
          const lines = computeWorker.performMarchingSquares(image);
          const contour = computeWorker.createContoursFromPolyData(
            lines,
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
