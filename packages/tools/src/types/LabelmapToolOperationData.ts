import type { Types } from '@cornerstonejs/core';

import type {
  LabelmapSegmentationDataStack,
  LabelmapSegmentationDataVolume,
} from './LabelmapTypes';
import type vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';

type LabelmapToolOperationData = {
  segmentationId: string;
  segmentIndex: number;
  labelValue?: number;
  labelmapId?: string;
  /**
   * The colours to use for previewing
   */
  previewColor?: [number, number, number, number];
  previewEnabled?: boolean;
  previewOnHover?: boolean;
  /**
   * The tool ends the stroke itself: several fills belong to one gesture.
   * Without it a fill is stored at once, as one step in history.
   */
  keepsStrokeOpen?: boolean;
  viewPlaneNormal: number[];
  viewUp: number[];
  activeStrategy: string;
  points: Types.Point3[];
  /**
   * Optional pair of world points describing the last stroke segment so the
   * strategy can cover the full path instead of a single sample location.
   */
  strokePointsWorld?: Types.Point3[];
  voxelManager;
  override: {
    voxelManager: Types.IVoxelManager<number>;
    imageData: vtkImageData;
  };
  toolGroupId: string;
};

type LabelmapToolOperationDataStack = LabelmapToolOperationData &
  LabelmapSegmentationDataStack;

type LabelmapToolOperationDataVolume = LabelmapToolOperationData &
  LabelmapSegmentationDataVolume;

type LabelmapToolOperationDataAny =
  | LabelmapToolOperationDataVolume
  | LabelmapToolOperationDataStack;

export type {
  LabelmapToolOperationData,
  LabelmapToolOperationDataAny,
  LabelmapToolOperationDataStack,
  LabelmapToolOperationDataVolume,
};
