import { DicomMetaDictionary } from '@dcmjs-org/core';
import { DicomDict } from '@dcmjs-org/legacy';
import {
  init as initDicomImageLoader,
  wadouri,
} from '../../../packages/dicomImageLoader/src';

// Real DICOM Part 10 files, which the loader for local files parses. Nothing is
// known of a file before it is loaded.

const EXPLICIT_LITTLE_ENDIAN = '1.2.840.10008.1.2.1';
const ROOT = '1.2.826.0.1.3680043.8.498.77';
export const PART10_SIZE = 32;

/**
 * Writes one file and gives its image id.
 *
 * @param attributes - its attributes by keyword, over those of a small image.
 * One that is undefined is left out of the file. `PixelData` replaces the pixels
 * that `frameGreys` gives, for images in colour.
 * @param frameGreys - the grey of each frame
 */
export function addPart10File(
  attributes: Record<string, unknown>,
  frameGreys: number[]
): string {
  const uid = `${ROOT}.${Math.floor(Math.random() * 1e9)}`;
  const sopClass = attributes.SOPClassUID ?? '1.2.840.10008.5.1.4.1.1.2';
  const frameLength = PART10_SIZE * PART10_SIZE;
  const pixels = new Uint16Array(frameLength * frameGreys.length);

  frameGreys.forEach((grey, frame) =>
    pixels.fill(grey, frame * frameLength, (frame + 1) * frameLength)
  );

  const file = new DicomDict(
    DicomMetaDictionary.denaturalizeDataset({
      FileMetaInformationVersion: new Uint8Array([0, 1]).buffer,
      MediaStorageSOPClassUID: sopClass,
      MediaStorageSOPInstanceUID: uid,
      TransferSyntaxUID: EXPLICIT_LITTLE_ENDIAN,
      ImplementationClassUID: `${ROOT}.1`,
    })
  );

  const dataset = {
    SOPClassUID: sopClass,
    SOPInstanceUID: uid,
    StudyInstanceUID: `${ROOT}.2`,
    SeriesInstanceUID: `${ROOT}.3`,
    FrameOfReferenceUID: `${ROOT}.4`,
    Modality: 'CT',
    Rows: PART10_SIZE,
    Columns: PART10_SIZE,
    PixelSpacing: [1, 1],
    SliceThickness: 4,
    SamplesPerPixel: 1,
    PhotometricInterpretation: 'MONOCHROME2',
    BitsAllocated: 16,
    BitsStored: 16,
    HighBit: 15,
    PixelRepresentation: 0,
    RescaleSlope: 1,
    RescaleIntercept: 0,
    WindowCenter: 128,
    WindowWidth: 256,
    ...(frameGreys.length > 1 && { NumberOfFrames: frameGreys.length }),
    ...attributes,
    PixelData: [attributes.PixelData ?? pixels.buffer],
    _vrMap: { PixelData: 'OW', ...(attributes._vrMap as object) },
  };

  file.dict = DicomMetaDictionary.denaturalizeDataset(
    Object.fromEntries(
      Object.entries(dataset).filter(([, value]) => value !== undefined)
    )
  );

  return wadouri.fileManager.add(new Blob([file.write()]));
}

/** Registers the loader, and gives the function that forgets the files. */
export function initPart10(): () => void {
  initDicomImageLoader({ maxWebWorkers: 2 });
  wadouri.register();

  return () => {
    wadouri.dataSetCacheManager.purge();
    wadouri.fileManager.purge();
  };
}
