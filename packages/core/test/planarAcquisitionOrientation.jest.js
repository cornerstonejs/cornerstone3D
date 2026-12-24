import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import * as metaData from '../src/metaData';
import cache from '../src/cache/cache';
import { OrientationAxis } from '../src/enums';
import { PlanarRenderModeId } from '../src/RenderingEngine/Viewports/Planar/planarRenderModeIds';
import {
  PlanarRenderPathDecisionService,
  getPlanarAcquisitionOrientation,
  normalizePlanarOrientation,
} from '../src/RenderingEngine/Viewports/Planar/planarRenderPathSelector';

const tilt = (13 * Math.PI) / 180;

/**
 * The tilt that moves the plane of a 256 x 256 frame of 1 mm pixels by half
 * of its 3 mm slice across its half diagonal: sin(t) * 181.02 = 1.5, about
 * 0.4748 degrees.
 */
const halfSliceTilt = Math.asin(1.5 / (Math.hypot(256, 256) / 2));

function tiltedSagittal(angle) {
  return [Math.sin(angle), Math.cos(angle), 0, 0, 0, -1];
}

function tiltedAxial(angle) {
  return [1, 0, 0, 0, Math.cos(angle), Math.sin(angle)];
}

const IOP = {
  sagittal: [0, 1, 0, 0, 0, -1],
  obliqueSagittal: [Math.sin(tilt), Math.cos(tilt), 0, 0, 0, -1],
  obliqueSagittalNext: [Math.sin(tilt), Math.cos(tilt), 0, 0, 0, -1],
  justUnderHalfSlice: tiltedSagittal(halfSliceTilt * 0.95),
  justOverHalfSlice: tiltedSagittal(halfSliceTilt * 1.05),
  axialUnderHalfSlice: tiltedAxial(halfSliceTilt * 0.95),
};

/** The next slice lies 3 mm along the normal of the one before. */
const IPP = {
  obliqueSagittalNext: [-3 * Math.cos(tilt), 3 * Math.sin(tilt), 0],
};

describe('getPlanarAcquisitionOrientation', () => {
  const provider = (type, imageId) => {
    if (type === 'generalSeriesModule' && IOP[imageId]) {
      return { modality: 'MR', seriesInstanceUID: '1.2' };
    }

    return type === 'imagePlaneModule' && IOP[imageId]
      ? {
          imageOrientationPatient: IOP[imageId],
          rowCosines: IOP[imageId].slice(0, 3),
          columnCosines: IOP[imageId].slice(3),
          imagePositionPatient: IPP[imageId] ?? [0, 0, 0],
          pixelSpacing: [1, 1],
          rows: 256,
          columns: 256,
          rowPixelSpacing: 1,
          columnPixelSpacing: 1,
          sliceThickness: 3,
        }
      : undefined;
  };

  beforeAll(() => metaData.addProvider(provider, 10000));
  afterAll(() => metaData.removeProvider(provider));

  it('reports the standard orientation of an axis-aligned series', () => {
    const acquisition = getPlanarAcquisitionOrientation(['sagittal'], true);

    expect(acquisition).toBe(OrientationAxis.SAGITTAL);
    expect(
      normalizePlanarOrientation(OrientationAxis.SAGITTAL, acquisition)
    ).toBe(OrientationAxis.ACQUISITION);
  });

  it('does not equate a 13 degree oblique series with the standard orientation', () => {
    const acquisition = getPlanarAcquisitionOrientation(
      ['obliqueSagittal'],
      true
    );

    expect(acquisition).toBeUndefined();
    expect(
      normalizePlanarOrientation(OrientationAxis.SAGITTAL, acquisition)
    ).toBe(OrientationAxis.SAGITTAL);
  });

  it('reports the standard orientation of a series tilted by just under half a slice', () => {
    expect(getPlanarAcquisitionOrientation(['justUnderHalfSlice'], true)).toBe(
      OrientationAxis.SAGITTAL
    );
  });

  it('does not report the standard orientation of a series tilted by just over half a slice', () => {
    expect(
      getPlanarAcquisitionOrientation(['justOverHalfSlice'], true)
    ).toBeUndefined();
  });

  it('keeps the nearest orientation for an oblique stack that cannot be a volume', () => {
    const acquisition = getPlanarAcquisitionOrientation(['obliqueSagittal']);

    expect(acquisition).toBe(OrientationAxis.SAGITTAL);
    expect(
      normalizePlanarOrientation(OrientationAxis.SAGITTAL, acquisition)
    ).toBe(OrientationAxis.ACQUISITION);
  });

  describe('of one tilted image', () => {
    const service = new PlanarRenderPathDecisionService();
    const image = { imageIds: ['obliqueSagittal'] };
    const series = { imageIds: ['obliqueSagittal', 'obliqueSagittalNext'] };
    const sagittal = { orientation: OrientationAxis.SAGITTAL };

    afterEach(() => jest.restoreAllMocks());

    it('shows the image for the name of the plane nearest to it', () => {
      const { acquisitionOrientation, renderMode } = service.select(
        image,
        sagittal
      );

      expect(acquisitionOrientation).toBe(OrientationAxis.SAGITTAL);
      expect([
        PlanarRenderModeId.VTK_FRAME,
        PlanarRenderModeId.CANVAS_FRAME,
      ]).toContain(renderMode);
      expect(
        normalizePlanarOrientation(
          OrientationAxis.SAGITTAL,
          acquisitionOrientation
        )
      ).toBe(OrientationAxis.ACQUISITION);
      expect(service.canRender(image, sagittal)).toBe(true);
      expect(service.showsPlaneOfImages(image, OrientationAxis.SAGITTAL)).toBe(
        true
      );
      expect(service.selectFramePath(image).acquisitionOrientation).toBe(
        OrientationAxis.SAGITTAL
      );
    });

    it('does not show it for the name of another plane', () => {
      expect(service.showsPlaneOfImages(image, OrientationAxis.AXIAL)).toBe(
        false
      );
    });

    it('cuts the true plane from a volume that the application made of it', () => {
      const volumeId = 'volume-of-one-image';

      jest
        .spyOn(cache, 'getVolume')
        .mockImplementation((id) =>
          id === volumeId
            ? { volumeId, isDynamicVolume: () => false }
            : undefined
        );

      expect(
        service.showsPlaneOfImages(
          { ...image, volumeId },
          OrientationAxis.SAGITTAL
        )
      ).toBe(false);
    });

    it('still cuts the true plane from a series of such images', () => {
      expect(service.showsPlaneOfImages(series, OrientationAxis.SAGITTAL)).toBe(
        false
      );
      expect(
        service.select(series, sagittal).acquisitionOrientation
      ).toBeUndefined();
    });
  });

  describe('on the volume path', () => {
    function createTiltedAxialVolume(angle) {
      const [rx, ry, rz, cx, cy, cz] = tiltedAxial(angle);
      const direction = [
        rx,
        ry,
        rz,
        cx,
        cy,
        cz,
        ry * cz - rz * cy,
        rz * cx - rx * cz,
        rx * cy - ry * cx,
      ];
      const dimensions = [256, 256, 40];
      const spacing = [1, 1, 3];
      const imageData = vtkImageData.newInstance({
        spacing,
        origin: [0, 0, 0],
        direction,
      });

      imageData.setDimensions(dimensions);

      return { dimensions, spacing, direction, imageData };
    }

    it('shows the acquired plane for an axial request on a series tilted by less than half a slice', () => {
      const acquisition = getPlanarAcquisitionOrientation(
        ['axialUnderHalfSlice'],
        true
      );

      expect(acquisition).toBe(OrientationAxis.AXIAL);
      expect(
        normalizePlanarOrientation(
          OrientationAxis.AXIAL,
          acquisition,
          createTiltedAxialVolume(halfSliceTilt * 0.95)
        )
      ).toBe(OrientationAxis.ACQUISITION);
    });

    it('reformats an axial request on a volume tilted by more than half a slice', () => {
      expect(
        normalizePlanarOrientation(
          OrientationAxis.AXIAL,
          OrientationAxis.AXIAL,
          createTiltedAxialVolume(halfSliceTilt * 1.05)
        )
      ).toBe(OrientationAxis.AXIAL);
    });
  });
});
