import vtkImageSlice from '@kitware/vtk.js/Rendering/Core/ImageSlice';
import vtkImageMapper from '@kitware/vtk.js/Rendering/Core/ImageMapper';
import { windowLevel } from '../src/utilities';
import {
  getPlanarVolumeDefaults,
  withPlanarVolumeDefaults,
} from '../src/RenderingEngine/Viewports/Planar/planarVolumeDefaultAppearance';
import { applyPlanarVolumeAppearance } from '../src/RenderingEngine/Viewports/Planar/planarVolumeAppearance';

describe('generic planar viewport VOI LUT Function', () => {
  it.each(['SIGMOID', 'LINEAR_EXACT', 'LINEAR'])(
    'round-trips the %s window and renders the matching curve',
    (voiLUTFunction) => {
      const imageVolume = {
        imageIds: [],
        metadata: {
          voiLut: [{ windowWidth: 400, windowCenter: 40, voiLUTFunction }],
        },
      };
      const defaults = getPlanarVolumeDefaults(imageVolume, false);
      const { defaultVOIRange, defaultVOILUTFunction } = defaults;
      expect(defaultVOILUTFunction).toBe(voiLUTFunction);
      expect(
        windowLevel.toWindowLevel(
          defaultVOIRange.lower,
          defaultVOIRange.upper,
          defaultVOILUTFunction
        )
      ).toEqual({ windowWidth: 400, windowCenter: 40 });
      const actor = vtkImageSlice.newInstance();
      applyPlanarVolumeAppearance({
        actor,
        mapper: vtkImageMapper.newInstance(),
        defaultVOIRange,
        props: withPlanarVolumeDefaults(defaults),
      });
      const size = actor.getProperty().getRGBTransferFunction(0).getSize();
      expect(size > 2).toBe(voiLUTFunction === 'SIGMOID');
    }
  );

  it('changes the applied curve without mutating the defaults of a second viewport', () => {
    const defaults = {
      defaultVOILUTFunction: 'LINEAR',
      defaultVOILUT: {
        firstValueMapped: 0,
        numBitsPerEntry: 8,
        lut: [0, 64, 255],
      },
    };
    const actor = vtkImageSlice.newInstance();
    const mapper = vtkImageMapper.newInstance();
    const colorAtMiddle = (appearance) => {
      const props = withPlanarVolumeDefaults({ ...defaults, appearance });
      applyPlanarVolumeAppearance({
        actor,
        mapper,
        defaultVOIRange: { lower: 0, upper: 2 },
        props,
      });
      return actor.getProperty().getRGBTransferFunction(0).getRedValue(1);
    };
    expect(colorAtMiddle()).toBeCloseTo(64 / 255);
    expect(colorAtMiddle({ useVOILUTSequence: false })).toBeCloseTo(0.5);
    expect(colorAtMiddle({ invert: true })).toBeCloseTo(1 - 64 / 255);
    expect(colorAtMiddle()).toBeCloseTo(64 / 255);
  });
});
