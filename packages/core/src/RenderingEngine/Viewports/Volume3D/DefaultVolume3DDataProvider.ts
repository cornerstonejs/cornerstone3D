import cache from '../../../cache/cache';
import { loadAndCacheGeometry } from '../../../loaders/geometryLoader';
import { createAndCacheVolume } from '../../../loaders/volumeLoader';
import resolveDisplaySetVolumeId from '../../helpers/resolveDisplaySetVolumeId';
import type { LoadedData } from '../ViewportArchitectureTypes';
import {
  displaySetShapeError,
  getDisplaySetDescriptor,
} from '../displaySetAccess';
import { getVolume3DDisplaySet } from './volume3DDisplaySet';
import type {
  Volume3DDataProvider,
  Volume3DGeometryPayload,
  Volume3DDisplaySetDescriptor,
  Volume3DVolumePayload,
} from './VolumeViewport3DTypes';

export class DefaultVolume3DDataProvider implements Volume3DDataProvider {
  async load(
    displaySetId: string,
    options?: {
      renderMode: 'vtkVolume3d' | 'vtkGeometry3d';
      volumeId?: string;
      descriptor?: Volume3DDisplaySetDescriptor;
    }
  ): Promise<LoadedData<Volume3DVolumePayload | Volume3DGeometryPayload>> {
    if (!options) {
      throw new Error(
        `[VolumeViewport3D] No load options were provided for ${displaySetId}`
      );
    }

    const dataSet = options.descriptor ?? getVolume3DDisplaySet(displaySetId);

    if (options.renderMode === 'vtkVolume3d') {
      const imageIds = dataSet?.imageIds;

      if (!imageIds?.length) {
        throw displaySetShapeError(
          'VolumeViewport3D',
          displaySetId,
          'imageIds or volumeId of a cached volume'
        );
      }

      const volumeId = resolveDisplaySetVolumeId(
        { volumeId: dataSet.volumeId, imageIds },
        options.volumeId
      );
      const imageVolume = await createAndCacheVolume(volumeId, { imageIds });
      imageVolume.load();

      return {
        id: displaySetId,
        type: 'image',
        imageIds: imageVolume.imageIds || imageIds,
        imageVolume,
        renderMode: 'vtkVolume3d',
        volumeId,
        ...(dataSet.reference ? { reference: dataSet.reference } : {}),
      };
    }

    if (!dataSet && getDisplaySetDescriptor(displaySetId)) {
      throw displaySetShapeError(
        'VolumeViewport3D',
        displaySetId,
        'imageIds or geometryId'
      );
    }

    const geometryId = dataSet?.geometryId || displaySetId;
    const geometry =
      cache.getGeometry(geometryId) ||
      (await loadAndCacheGeometry(geometryId, dataSet?.geometryLoadOptions));

    return {
      id: displaySetId,
      type: 'geometry',
      geometry,
      geometryId,
      renderMode: 'vtkGeometry3d',
      ...(dataSet?.reference ? { reference: dataSet.reference } : {}),
    };
  }
}
