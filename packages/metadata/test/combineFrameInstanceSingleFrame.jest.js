/**
 * Enhanced (functional groups) instances with a single frame keep their
 * plane, rescale and window values in the functional group sequences, the
 * same as multi-frame instances. The default providers must read them from
 * there for NumberOfFrames = 1 as well.
 */

import { describe, it, expect, beforeEach } from '@jest/globals';
import { DicomDict, DicomMetaDictionary } from '@dcmjs-org/legacy';
import { getMetaData, removeAllProviders } from '../src/metaData';
import { registerDefaultProviders } from '../src/registerDefaultProviders';
import {
  setCacheData,
  clearCacheData,
} from '../src/utilities/metadataProvider/cacheData';
import { addDicomPart10Instance } from '../src/utilities/metadataProvider/addDicomPart10Instance';
import { MetadataModules } from '../src/enums';

const BASE_IMAGE_ID =
  'wadors:https://example.com/studies/1/series/2/instances/3';
const IMAGE_ID = `${BASE_IMAGE_ID}/frames/1`;

const ENHANCED_CT_SOP_CLASS_UID = '1.2.840.10008.5.1.4.1.1.2.1';

// Oblique plane, non-zero origin, non-unit spacing
const ORIENTATION = [0.866025, 0.5, 0, -0.5, 0.866025, 0];
const POSITION = [-120.5, 87.25, -310.75];

function perFrameGroup(position, rescaleIntercept, windowCenter) {
  return {
    PlanePositionSequence: [{ ImagePositionPatient: position }],
    PixelValueTransformationSequence: [
      {
        RescaleIntercept: rescaleIntercept,
        RescaleSlope: 1.5,
        RescaleType: 'HU',
      },
    ],
    FrameVOILUTSequence: [{ WindowCenter: windowCenter, WindowWidth: 400 }],
  };
}

function enhancedCt(numberOfFrames) {
  const perFrame = [];
  for (let i = 0; i < numberOfFrames; i++) {
    perFrame.push(
      perFrameGroup(
        [POSITION[0], POSITION[1], POSITION[2] + 2.5 * i],
        -1024 + i,
        40 + i
      )
    );
  }
  return {
    SOPClassUID: ENHANCED_CT_SOP_CLASS_UID,
    Modality: 'CT',
    NumberOfFrames: numberOfFrames,
    Rows: 512,
    Columns: 384,
    FrameOfReferenceUID: '1.2.3.4',
    SharedFunctionalGroupsSequence: [
      {
        PixelMeasuresSequence: [
          { PixelSpacing: [0.7, 0.8], SliceThickness: 2.5 },
        ],
        PlaneOrientationSequence: [{ ImageOrientationPatient: ORIENTATION }],
      },
    ],
    PerFrameFunctionalGroupsSequence: perFrame,
  };
}

describe('combineFrameProvider with functional groups', () => {
  beforeEach(() => {
    removeAllProviders();
    clearCacheData();
    registerDefaultProviders();
  });

  describe('single-frame enhanced instance (NumberOfFrames = 1)', () => {
    beforeEach(() => {
      setCacheData(MetadataModules.NATURALIZED, BASE_IMAGE_ID, enhancedCt(1));
    });

    it('returns the plane from the functional groups in imagePlaneModule', () => {
      const plane = getMetaData(MetadataModules.IMAGE_PLANE, IMAGE_ID);

      expect(plane.imagePositionPatient).toEqual(POSITION);
      expect(plane.imageOrientationPatient).toEqual(ORIENTATION);
      expect(plane.rowCosines).toEqual(ORIENTATION.slice(0, 3));
      expect(plane.columnCosines).toEqual(ORIENTATION.slice(3, 6));
      expect(plane.pixelSpacing).toEqual([0.7, 0.8]);
      expect(plane.rowPixelSpacing).toBe(0.7);
      expect(plane.columnPixelSpacing).toBe(0.8);
      expect(plane.sliceThickness).toBe(2.5);
      expect(plane.usingDefaultValues).toBe(false);
    });

    it('returns the rescale values from the functional groups in modalityLutModule', () => {
      expect(getMetaData(MetadataModules.MODALITY_LUT, IMAGE_ID)).toEqual({
        rescaleIntercept: -1024,
        rescaleSlope: 1.5,
        rescaleType: 'HU',
      });
    });

    it('returns the window from the functional groups in voiLutModule', () => {
      expect(getMetaData(MetadataModules.VOI_LUT, IMAGE_ID)).toEqual({
        windowCenter: 40,
        windowWidth: 400,
      });
    });
  });

  // A WADO-URI image ID of a file with one frame can leave the frame out.
  it.each(['wadouri:https://example.com/ct.dcm', 'dicomfile:0'])(
    'returns the plane and the rescale values of the only frame of a file as %s',
    async (fileImageId) => {
      const { denaturalizeDataset } = DicomMetaDictionary;
      const file = new DicomDict(
        denaturalizeDataset({
          MediaStorageSOPClassUID: ENHANCED_CT_SOP_CLASS_UID,
          MediaStorageSOPInstanceUID: '1.2.3',
          TransferSyntaxUID: '1.2.840.10008.1.2.1',
        })
      );
      file.dict = denaturalizeDataset(enhancedCt(1));
      await addDicomPart10Instance(fileImageId, file.write());

      for (const imageId of [fileImageId, `${fileImageId}?frame=1`]) {
        expect(getMetaData(MetadataModules.IMAGE_PLANE, imageId)).toMatchObject(
          {
            imagePositionPatient: POSITION,
            imageOrientationPatient: ORIENTATION,
            pixelSpacing: [0.7, 0.8],
            sliceThickness: 2.5,
          }
        );
        expect(
          getMetaData(MetadataModules.MODALITY_LUT, imageId)
        ).toMatchObject({ rescaleIntercept: -1024, rescaleSlope: 1.5 });
      }
    }
  );

  it('gives no made-up position to the only frame of an instance without one', () => {
    const instance = enhancedCt(1);
    delete instance.PerFrameFunctionalGroupsSequence[0].PlanePositionSequence;
    setCacheData(MetadataModules.NATURALIZED, BASE_IMAGE_ID, instance);

    const plane = getMetaData(MetadataModules.IMAGE_PLANE, IMAGE_ID);
    expect(plane.imagePositionPatient).toEqual([0, 0, 0]);
    expect(plane.usingDefaultValues).toBe(true);
    expect(plane.pixelSpacing).toEqual([0.7, 0.8]);
  });

  describe('guards', () => {
    it('still combines the second frame of a two-frame enhanced instance', () => {
      setCacheData(MetadataModules.NATURALIZED, BASE_IMAGE_ID, enhancedCt(2));
      const imageId = `${BASE_IMAGE_ID}/frames/2`;

      const plane = getMetaData(MetadataModules.IMAGE_PLANE, imageId);
      expect(plane.imagePositionPatient).toEqual([
        POSITION[0],
        POSITION[1],
        POSITION[2] + 2.5,
      ]);
      expect(plane.pixelSpacing).toEqual([0.7, 0.8]);
      expect(
        getMetaData(MetadataModules.MODALITY_LUT, imageId).rescaleIntercept
      ).toBe(-1023);
    });

    it('returns root attributes for a classic single-frame instance', () => {
      setCacheData(MetadataModules.NATURALIZED, BASE_IMAGE_ID, {
        SOPClassUID: '1.2.840.10008.5.1.4.1.1.2',
        Modality: 'CT',
        NumberOfFrames: 1,
        Rows: 512,
        Columns: 512,
        ImagePositionPatient: POSITION,
        ImageOrientationPatient: ORIENTATION,
        PixelSpacing: [0.6, 0.65],
        RescaleIntercept: -1000,
        RescaleSlope: 2,
      });

      const plane = getMetaData(MetadataModules.IMAGE_PLANE, IMAGE_ID);
      expect(plane.imagePositionPatient).toEqual(POSITION);
      expect(plane.pixelSpacing).toEqual([0.6, 0.65]);
      expect(getMetaData(MetadataModules.MODALITY_LUT, IMAGE_ID)).toEqual({
        rescaleIntercept: -1000,
        rescaleSlope: 2,
      });
    });

    it('keeps the root position of a single-frame NM instance with a detector sequence', () => {
      setCacheData(MetadataModules.NATURALIZED, BASE_IMAGE_ID, {
        SOPClassUID: '1.2.840.10008.5.1.4.1.1.20',
        Modality: 'NM',
        NumberOfFrames: 1,
        Rows: 128,
        Columns: 128,
        PixelSpacing: [4.4, 4.4],
        ImagePositionPatient: POSITION,
        ImageOrientationPatient: ORIENTATION,
        DetectorInformationSequence: [
          {
            ImagePositionPatient: [1, 2, 3],
            ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
          },
        ],
      });

      const plane = getMetaData(MetadataModules.IMAGE_PLANE, IMAGE_ID);
      expect(plane.imagePositionPatient).toEqual(POSITION);
      expect(plane.imageOrientationPatient).toEqual(ORIENTATION);
    });
  });
});
