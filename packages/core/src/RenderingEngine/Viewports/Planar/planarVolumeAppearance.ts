import { SlabTypes } from '@kitware/vtk.js/Rendering/Core/ImageResliceMapper/Constants';
import type { CPUFallbackLUT } from '../../../types';
import type vtkImageMapper from '@kitware/vtk.js/Rendering/Core/ImageMapper';
import type vtkImageResliceMapper from '@kitware/vtk.js/Rendering/Core/ImageResliceMapper';
import type vtkImageSlice from '@kitware/vtk.js/Rendering/Core/ImageSlice';
import type { InterpolationType } from '../../../enums';
import type { VOIRange } from '../../../types';
import {
  applyPlanarOpacityRamp,
  createPlanarRGBTransferFunction,
} from '../../helpers/planarImageRendering';
import type { PlanarDisplaySetAppearance } from './PlanarViewportTypes';
import {
  mapBlendModeToSlabType,
  resolveSlabThickness,
} from './planarVolumeSliceBlendMode';

/**
 * Applies the appearance of a volume slice to its actor. With a
 * vtkImageMapper, which draws a slice that was already cut, the slab and the
 * blend mode are left out: the sampler applies them.
 *
 * The alpha of a pixel is `opacity * ramp(value)`, 0 below the threshold of
 * the colormap, as on every render path: the opacity of the appearance goes
 * on the property and the ramp of the colormap in the opacity function
 * (`applyPlanarOpacityRamp`), which the vtk.js mappers multiply for a volume
 * of one component. A volume of three or four components has no value per
 * pixel for a ramp: its alpha is the opacity.
 *
 * Without an interpolation in the appearance the actor gets the default one.
 * A mask has no default here: the style of its segmentation sets it.
 */
export function applyPlanarVolumeAppearance(args: {
  actor: vtkImageSlice;
  mapper: vtkImageResliceMapper | vtkImageMapper;
  defaultVOIRange?: VOIRange;
  defaultInterpolationType?: InterpolationType;
  props?: PlanarDisplaySetAppearance & { voiLUT?: CPUFallbackLUT };
}): void {
  const { actor, defaultVOIRange, mapper, props } = args;
  const interpolationType =
    props?.interpolationType ?? args.defaultInterpolationType;
  const property = actor.getProperty();
  const voiRange = props?.voiRange ?? defaultVOIRange;

  actor.setVisibility(props?.visible === false ? false : true);

  if (interpolationType !== undefined) {
    property.setInterpolationType(
      interpolationType as Parameters<typeof property.setInterpolationType>[0]
    );
  }

  if (isResliceMapper(mapper)) {
    // A cleared mode must reset an already mounted mapper too.
    mapper.setSlabType(
      mapBlendModeToSlabType(props?.blendMode) ?? SlabTypes.MEAN
    );
    mapper.setSlabThickness(resolveSlabThickness(props?.slabThickness));
  }

  property.setOpacity(props?.opacity ?? 1);

  if (!voiRange) {
    return;
  }

  const transferFunction = createPlanarRGBTransferFunction({
    actor,
    colormap: props?.colormap,
    invert: props?.invert,
    voiRange,
    voiLUTFunction: props?.voiLUTFunction,
    voiLUT: props?.voiLUT,
  });

  property.setUseLookupTableScalarRange(true);
  property.setRGBTransferFunction(0, transferFunction);
  applyPlanarOpacityRamp(actor, props?.colormap);
}

function isResliceMapper(
  mapper: vtkImageResliceMapper | vtkImageMapper
): mapper is vtkImageResliceMapper {
  return (
    typeof (mapper as vtkImageResliceMapper).setSlabThickness === 'function'
  );
}
