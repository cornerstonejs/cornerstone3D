import * as metaData from '../src/metaData';
import { OrientationAxis } from '../src/enums';
import { ActorRenderMode } from '../src/types';
import { PlanarRenderPathDecisionService } from '../src/RenderingEngine/GenericViewport/Planar/PlanarRenderPathDecisionService';
import {
  getPlanarAcquisitionOrientation,
  normalizePlanarOrientation,
} from '../src/RenderingEngine/GenericViewport/Planar/planarRenderPathSelector';

const tilt = (13 * Math.PI) / 180;
const IOP = {
  sagittal: [0, 1, 0, 0, 0, -1],
  obliqueSagittal: [Math.sin(tilt), Math.cos(tilt), 0, 0, 0, -1],
  // The normal stays [-1, 0, 0]; the in-plane axes turn by 13 degrees.
  rotatedSagittal: [
    0,
    Math.cos(tilt),
    -Math.sin(tilt),
    0,
    -Math.sin(tilt),
    -Math.cos(tilt),
  ],
  mirroredSagittal: [0, -1, 0, 0, 0, -1],
};

describe('getPlanarAcquisitionOrientation', () => {
  const provider = (type, imageId) =>
    type === 'imagePlaneModule'
      ? {
          imageOrientationPatient: IOP[imageId],
          rows: 256,
          columns: 256,
          rowPixelSpacing: 1,
          columnPixelSpacing: 1,
          sliceThickness: 3,
        }
      : undefined;

  beforeAll(() => metaData.addProvider(provider, 10000));
  afterAll(() => metaData.removeProvider(provider));

  it('reports the standard orientation of an axis-aligned series', () => {
    const acquisition = getPlanarAcquisitionOrientation(['sagittal']);

    expect(acquisition).toBe(OrientationAxis.SAGITTAL);
    expect(
      normalizePlanarOrientation(OrientationAxis.SAGITTAL, acquisition)
    ).toBe(OrientationAxis.ACQUISITION);
  });

  it('does not equate a 13 degree oblique series with the standard orientation', () => {
    const acquisition = getPlanarAcquisitionOrientation(['obliqueSagittal']);

    expect(acquisition).toBeUndefined();
    expect(
      normalizePlanarOrientation(OrientationAxis.SAGITTAL, acquisition)
    ).toBe(OrientationAxis.SAGITTAL);
  });

  it('does not equate a series with a 13 degree in-plane rotation or a mirror', () => {
    expect(
      getPlanarAcquisitionOrientation(['rotatedSagittal'])
    ).toBeUndefined();
    expect(
      getPlanarAcquisitionOrientation(['mirroredSagittal'])
    ).toBeUndefined();
  });

  describe('a data set that cannot reformat', () => {
    const service = new PlanarRenderPathDecisionService();
    const sagittal = { orientation: OrientationAxis.SAGITTAL };

    it('shows the acquired image of a non-reconstructable oblique display set', () => {
      const dataSet = {
        imageIds: ['obliqueSagittal'],
        volumeId: 'displaySetUID',
        isReconstructable: false,
      };

      const { acquisitionOrientation, renderMode } = service.select(
        dataSet,
        sagittal
      );

      expect(acquisitionOrientation).toBe(OrientationAxis.SAGITTAL);
      expect(renderMode).toBe(ActorRenderMode.VTK_IMAGE);
    });

    it('uses the acquired image for a single oblique image with no flag', () => {
      const { acquisitionOrientation, renderMode } = service.select(
        { imageIds: ['obliqueSagittal'] },
        sagittal
      );

      expect(acquisitionOrientation).toBe(OrientationAxis.SAGITTAL);
      expect(renderMode).toBe(ActorRenderMode.VTK_IMAGE);
    });

    it('lets isReconstructable: true ask for the reformat', () => {
      expect(
        service.canRender(
          { imageIds: ['obliqueSagittal'], isReconstructable: true },
          sagittal
        )
      ).toBe(false);
    });
  });
});
