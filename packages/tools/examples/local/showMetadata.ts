import type { PlanarViewport } from '@cornerstonejs/core';
import { metaData } from '@cornerstonejs/core';
import uids from './uids';

/** Show the selected instance, including the number of frames in this viewer. */
export default function showMetadata(viewport: PlanarViewport) {
  const imageId = viewport.getCurrentImageId();
  const imageData = viewport.getImageData();
  if (!imageId || !imageData) return;

  const pixels = metaData.get('imagePixelModule', imageId);
  const voi = metaData.get('voiLutModule', imageId);
  const sop = metaData.get('sopCommonModule', imageId);
  const syntax = metaData.get('transferSyntax', imageId);
  const round = (x: number) => Math.round(x * 100) / 100;

  const fields = {
    numberofimages: viewport.getImageIds().length,
    transfersyntax: syntax?.transferSyntaxUID,
    sopclassuid:
      sop?.sopClassUID &&
      [sop.sopClassUID, uids[sop.sopClassUID] && `[${uids[sop.sopClassUID]}]`]
        .filter(Boolean)
        .join(' '),
    sopinstanceuid: sop?.sopInstanceUID,
    rows: imageData.dimensions[1],
    columns: imageData.dimensions[0],
    spacing: imageData.spacing.join('\\'),
    direction: Array.from(imageData.direction, round).join(','),
    origin: Array.from(imageData.origin, round).join(','),
    modality: imageData.metadata?.Modality,
    pixelrepresentation: pixels?.pixelRepresentation,
    bitsallocated: pixels?.bitsAllocated,
    bitsstored: pixels?.bitsStored,
    highbit: pixels?.highBit,
    photometricinterpretation: pixels?.photometricInterpretation,
    windowcenter: voi?.windowCenter,
    windowwidth: voi?.windowWidth,
  };
  for (const [id, value] of Object.entries(fields)) {
    document.getElementById(id).textContent = String(value ?? '');
  }
}
