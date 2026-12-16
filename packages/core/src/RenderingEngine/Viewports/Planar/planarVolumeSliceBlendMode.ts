import { SlabTypes } from '@kitware/vtk.js/Rendering/Core/ImageResliceMapper/Constants';
import BlendModes from '../../../enums/BlendModes';

export function mapBlendModeToSlabType(
  blendMode?: BlendModes
): SlabTypes | undefined {
  switch (blendMode) {
    case BlendModes.MAXIMUM_INTENSITY_BLEND:
      return SlabTypes.MAX;
    case BlendModes.MINIMUM_INTENSITY_BLEND:
      return SlabTypes.MIN;
    case BlendModes.ADDITIVE_INTENSITY_BLEND:
      return SlabTypes.SUM;
    case BlendModes.AVERAGE_INTENSITY_BLEND:
    case BlendModes.COMPOSITE:
      return SlabTypes.MEAN;
    case BlendModes.LABELMAP_EDGE_PROJECTION_BLEND:
      return SlabTypes.MAX;
    default:
      return;
  }
}

export function resolveSlabThickness(slabThickness?: number): number {
  if (slabThickness === undefined) return 0;
  if (!Number.isFinite(slabThickness) || slabThickness < 0) {
    throw new RangeError(
      'slabThickness must be a finite non-negative distance in mm'
    );
  }
  return slabThickness;
}
