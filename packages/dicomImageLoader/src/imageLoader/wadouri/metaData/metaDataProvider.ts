import { Enums, metaData } from '@cornerstonejs/core';
import * as dicomParser from 'dicom-parser';
import getNumberValues from './getNumberValues';
import parseImageId from '../parseImageId';
import dataSetCacheManager from '../dataSetCacheManager';
import getImagePixelModule from './getImagePixelModule';
import getOverlayPlaneModule from './getOverlayPlaneModule';
import getLUTs from './getLUTs';
import getModalityLUTOutputPixelRepresentation from './getModalityLUTOutputPixelRepresentation';
import { getDirectFrameInformation } from '../combineFrameInstanceDataset';
import multiframeDataset from '../retrieveMultiframeDataset';
import {
  getImageTypeSubItemFromDataset,
  extractOrientationFromDataset,
  extractPositionFromDataset,
  extractSpacingFromDataset,
  extractSliceThicknessFromDataset,
  extractSpacingBetweenSlicesFromDataset,
} from './extractPositioningFromDataset';
import isNMReconstructable from '../../isNMReconstructable';
import { instanceModuleNames } from '../../getInstanceModule';
import { getUSEnhancedRegions } from './USHelpers';

/**
 * @deprecated Use addDicomPart10Instance from @cornerstonejs/metadata instead.
 */
function metaDataProvider(type, imageId) {
  const { MetadataModules } = Enums;

  // Several providers use array queries
  if (Array.isArray(imageId)) {
    return;
  }

  const parsedImageId = parseImageId(imageId);

  if (type === MetadataModules.MULTIFRAME) {
    const multiframeData = multiframeDataset.retrieveMultiframeDataset(
      parsedImageId.url
    );

    if (!multiframeData.dataSet) {
      return;
    }

    const multiframeInfo = getDirectFrameInformation(
      multiframeData.dataSet,
      multiframeData.frame
    );

    return multiframeInfo;
  }

  let url = parsedImageId.url;

  if (parsedImageId.frame) {
    url = `${url}&frame=${parsedImageId.frame}`;
  }

  const dataSet = dataSetCacheManager.get(url);

  if (!dataSet) {
    return;
  }

  return metadataForDataset(type, imageId, dataSet);
}

/**
 * The datasets a VOI attribute may live in, in precedence order: the dataset
 * itself, then the Frame VOI LUT Sequence (0028,9132) item. Root tags win, so a
 * legacy window on an enhanced object still takes precedence over the macro.
 */
function getVOIDataSets(dataSet: dicomParser.DataSet): dicomParser.DataSet[] {
  const frameVOIDataSet = dataSet.elements.x00289132?.items?.[0]?.dataSet;

  return frameVOIDataSet ? [dataSet, frameVOIDataSet] : [dataSet];
}

/**
 * The first value `read` yields from any of `dataSets`.
 *
 * Each VOI attribute is resolved on its own rather than picking one dataset for
 * all of them: an enhanced object may carry the window in the Frame VOI LUT
 * macro and the VOI LUT Sequence at the root, or the reverse, and choosing a
 * single dataset from the window tags alone silently dropped whichever
 * attributes lived in the other one.
 *
 * Presence is decided by reading the attribute the same way the caller
 * extracts it, so an attribute that is present but empty - DICOM allows a type
 * 2 window to be sent zero length, and `getNumberValues` yields nothing for one
 * - falls through to the next dataset instead of ending the search.
 */
function findVOIValue<T>(
  dataSets: dicomParser.DataSet[],
  read: (dataSet: dicomParser.DataSet) => T | undefined
): T | undefined {
  for (const dataSet of dataSets) {
    const value = read(dataSet);

    if (value !== undefined) {
      return value;
    }
  }

  return undefined;
}

export function metadataForDataset(
  type,
  imageId,
  dataSet: dicomParser.DataSet
) {
  const { MetadataModules } = Enums;

  if (type === MetadataModules.GENERAL_STUDY) {
    return {
      studyDescription: dataSet.string('x00081030'),
      studyDate: dicomParser.parseDA(dataSet.string('x00080020')),
      studyTime: dicomParser.parseTM(dataSet.string('x00080030') || ''),
      accessionNumber: dataSet.string('x00080050'),
    };
  }

  if (type === MetadataModules.GENERAL_SERIES) {
    return {
      modality: dataSet.string('x00080060'),
      seriesInstanceUID: dataSet.string('x0020000e'),
      seriesDescription: dataSet.string('x0008103e'),
      seriesNumber: dataSet.intString('x00200011'),
      studyInstanceUID: dataSet.string('x0020000d'),
      seriesDate: dicomParser.parseDA(dataSet.string('x00080021')),
      seriesTime: dicomParser.parseTM(dataSet.string('x00080031') || ''),
      acquisitionDate: dicomParser.parseDA(dataSet.string('x00080022')),
      acquisitionTime: dicomParser.parseTM(dataSet.string('x00080032') || ''),
    };
  }

  if (type === MetadataModules.GENERAL_IMAGE) {
    return {
      sopInstanceUID: dataSet.string('x00080018'),
      instanceNumber: dataSet.intString('x00200013'),
      lossyImageCompression: dataSet.string('x00282110'),
      lossyImageCompressionRatio: dataSet.floatString('x00282112'),
      lossyImageCompressionMethod: dataSet.string('x00282114'),
    };
  }

  if (type === MetadataModules.PATIENT) {
    return {
      patientID: dataSet.string('x00100020'),
      patientName: dataSet.string('x00100010'),
    };
  }

  if (type === MetadataModules.PATIENT_STUDY) {
    return {
      patientAge: dataSet.intString('x00101010'),
      patientSize: dataSet.floatString('x00101020'),
      patientSex: dataSet.string('x00100040'),
      patientWeight: dataSet.floatString('x00101030'),
    };
  }

  if (type === MetadataModules.NM_MULTIFRAME_GEOMETRY) {
    const modality = dataSet.string('x00080060');
    const imageSubType = getImageTypeSubItemFromDataset(dataSet, 2);

    return {
      modality,
      imageType: dataSet.string('x00080008'),
      imageSubType,
      imageOrientationPatient: extractOrientationFromDataset(dataSet),
      imagePositionPatient: extractPositionFromDataset(dataSet),
      sliceThickness: extractSliceThicknessFromDataset(dataSet),
      pixelSpacing: extractSpacingFromDataset(dataSet),
      // NumberOfFrames is IS (a decimal string), not a binary integer
      numberOfFrames: dataSet.intString('x00280008'),
      isNMReconstructable:
        isNMReconstructable(imageSubType) &&
        (modality?.includes('NM') ?? false),
    };
  }

  if (type === MetadataModules.IMAGE_PLANE) {
    const imageOrientationPatient = extractOrientationFromDataset(dataSet);
    const imagePositionPatient = extractPositionFromDataset(dataSet);
    const pixelSpacing = extractSpacingFromDataset(dataSet);
    const sliceThickness = extractSliceThicknessFromDataset(dataSet);

    let columnPixelSpacing = null;

    let rowPixelSpacing = null;

    let usingDefaultValues = false;
    // An empty or a zero value states no spacing.
    const hasPixelSpacing = pixelSpacing?.[0] > 0 && pixelSpacing[1] > 0;
    if (hasPixelSpacing) {
      rowPixelSpacing = pixelSpacing[0];
      columnPixelSpacing = pixelSpacing[1];
    } else {
      usingDefaultValues = true;
      rowPixelSpacing = 1;
      columnPixelSpacing = 1;
    }

    let rowCosines = null;

    let columnCosines = null;

    if (imageOrientationPatient) {
      rowCosines = [
        // @ts-expect-error
        parseFloat(imageOrientationPatient[0]),
        // @ts-expect-error
        parseFloat(imageOrientationPatient[1]),
        // @ts-expect-error
        parseFloat(imageOrientationPatient[2]),
      ];
      columnCosines = [
        // @ts-expect-error
        parseFloat(imageOrientationPatient[3]),
        // @ts-expect-error
        parseFloat(imageOrientationPatient[4]),
        // @ts-expect-error
        parseFloat(imageOrientationPatient[5]),
      ];
    }

    return {
      frameOfReferenceUID: dataSet.string('x00200052'),
      rows: dataSet.uint16('x00280010'),
      columns: dataSet.uint16('x00280011'),
      imageOrientationPatient,
      rowCosines,
      columnCosines,
      imagePositionPatient,
      sliceThickness,
      spacingBetweenSlices: extractSpacingBetweenSlicesFromDataset(dataSet),
      sliceLocation: dataSet.floatString('x00201041'),
      pixelSpacing,
      rowPixelSpacing,
      columnPixelSpacing,
      hasPixelSpacing,
      usingDefaultValues,
    };
  }

  if (type === MetadataModules.CINE) {
    // Same fields as the wadors provider's getCineModule, plus frameTime
    return {
      cineRate: dataSet.intString('x00180040'),
      numberOfFrames: dataSet.intString('x00280008'),
      frameTime: dataSet.floatString('x00181063'),
    };
  }

  if (type === MetadataModules.IMAGE_PIXEL) {
    return getImagePixelModule(dataSet);
  }

  if (type === MetadataModules.VOI_LUT) {
    const modalityLUTOutputPixelRepresentation =
      getModalityLUTOutputPixelRepresentation(dataSet);
    // Enhanced multi frame SOPs (Enhanced CT/MR/PT/US/XA) put the VOI in the
    // Frame VOI LUT macro inside the shared or per frame functional groups
    // rather than at the dataset root. The frame combiner copies the macro
    // itself to the root but not its contents, so the window stays one level
    // deeper than the tags read below and the viewport fell back to the image
    // min/max (cornerstone3D#2745). wadors reads the same file correctly, hence
    // the same image looking different through the two loaders.
    const voiDataSets = getVOIDataSets(dataSet);
    // Center and width are resolved as a pair - a window is only meaningful as
    // both - while the sequence and the function are looked up on their own.
    const windowDataSet =
      voiDataSets.find(
        (candidate) =>
          getNumberValues(candidate, 'x00281050', 1) !== undefined &&
          getNumberValues(candidate, 'x00281051', 1) !== undefined
      ) ?? dataSet;

    return {
      windowCenter: getNumberValues(windowDataSet, 'x00281050', 1),
      windowWidth: getNumberValues(windowDataSet, 'x00281051', 1),
      voiLUTSequence: findVOIValue(voiDataSets, (candidate) =>
        getLUTs(
          modalityLUTOutputPixelRepresentation,
          candidate.elements.x00283010
        )
      ),
      voiLUTFunction: findVOIValue(voiDataSets, (candidate) =>
        candidate.string('x00281056')
      ),
    };
  }

  if (type === MetadataModules.MODALITY_LUT) {
    return {
      rescaleIntercept: dataSet.floatString('x00281052'),
      rescaleSlope: dataSet.floatString('x00281053'),
      rescaleType: dataSet.string('x00281054'),
      modalityLUTSequence: getLUTs(
        dataSet.uint16('x00280103'),
        dataSet.elements.x00283000
      ),
    };
  }

  if (type === MetadataModules.SOP_COMMON) {
    return {
      sopClassUID: dataSet.string('x00080016'),
      sopInstanceUID: dataSet.string('x00080018'),
    };
  }

  if (type === MetadataModules.PET_ISOTOPE) {
    const firstRadiopharmaceuticalInfoDataSet =
      dataSet.elements.x00540016?.items?.[0]?.dataSet;

    if (!firstRadiopharmaceuticalInfoDataSet) {
      return;
    }

    return {
      radiopharmaceuticalInfo: {
        radiopharmaceuticalStartTime: dicomParser.parseTM(
          firstRadiopharmaceuticalInfoDataSet.string('x00181072') || ''
        ),
        radionuclideTotalDose:
          firstRadiopharmaceuticalInfoDataSet.floatString('x00181074'),
        radionuclideHalfLife:
          firstRadiopharmaceuticalInfoDataSet.floatString('x00181075'),
      },
    };
  }

  if (type === MetadataModules.OVERLAY_PLANE) {
    return getOverlayPlaneModule(dataSet);
  }

  // Note: this is not a DICOM module, but a useful metadata that can be
  // retrieved from the image
  if (type === 'transferSyntax') {
    let transferSyntaxUID;

    try {
      transferSyntaxUID = dataSet.string('x00020010');
    } catch (error) {
      // Do nothing
    }

    return {
      transferSyntaxUID,
    };
  }

  if (type === MetadataModules.PET_SERIES) {
    return {
      correctedImage: dataSet.string('x00280051'),
      units: dataSet.string('x00541001'),
      decayCorrection: dataSet.string('x00541102'),
    };
  }

  if (type === MetadataModules.PET_IMAGE) {
    return {
      frameReferenceTime: dataSet.floatString('x00541300'),
      actualFrameDuration: dataSet.intString('x00181242'),
    };
  }

  if (type === MetadataModules.ULTRASOUND_ENHANCED_REGION) {
    return getUSEnhancedRegions(dataSet);
  }

  if (type === MetadataModules.CALIBRATION) {
    const modality = dataSet.string('x00080060');
    if (modality === 'US') {
      const enhancedRegion = getUSEnhancedRegions(dataSet);
      return {
        sequenceOfUltrasoundRegions: enhancedRegion,
      };
    }
  }

  // Note: this is not a DICOM module, but rather an aggregation on all others
  if (type === 'instance') {
    return metaData.getNormalized(imageId, instanceModuleNames);
  }
}

export default metaDataProvider;
