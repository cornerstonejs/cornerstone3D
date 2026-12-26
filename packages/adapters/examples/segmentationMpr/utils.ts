import * as cornerstone from '@cornerstonejs/core';
import * as cornerstoneTools from '@cornerstonejs/tools';
import * as cornerstoneDicomImageLoader from '@cornerstonejs/dicom-image-loader';
import * as cornerstoneAdapters from '@cornerstonejs/adapters';
import dcmjs from '@dcmjs-org/dcmjs';

const { cache, imageLoader, metaData } = cornerstone;
const { segmentation: csToolsSegmentation } = cornerstoneTools;
const { wadouri } = cornerstoneDicomImageLoader;
const { downloadDICOMData } = cornerstoneAdapters.helpers;
const { Cornerstone3D } = cornerstoneAdapters.adaptersSEG;

export async function readDicom(files: FileList, state) {
  for (const file of files) {
    const imageId = wadouri.fileManager.add(file);
    await imageLoader.loadAndCacheImage(imageId);
    state.referenceImageIds.push(imageId);
  }
}

export async function createEmptySegmentation(state) {
  const { referenceImageIds, segmentationId } = state;

  const derivedSegmentationImages =
    await imageLoader.createAndCacheDerivedLabelmapImages(referenceImageIds);

  const derivedSegmentationImageIds = derivedSegmentationImages.map(
    (image) => image.imageId
  );

  // All three views match the scope. With 'source', they use the Labelmap supplied here.
  csToolsSegmentation.addSegmentations([
    {
      segmentationId,
      representation: {
        type: cornerstoneTools.Enums.SegmentationRepresentations.Labelmap,
        data: {
          imageIds: derivedSegmentationImageIds,
        },
      },
    },
  ]);
  for (const viewport of state.renderingEngine.getViewports()) {
    cornerstoneTools.context
      .forViewport(viewport)
      .configure({ activeSegmentationId: segmentationId });
  }
}

export async function createSegmentation({ state, labelMapImages, segments }) {
  const { segmentationId } = state;

  const imageIds = labelMapImages?.flat().map((image) => image.imageId);

  // All three views match the scope. With 'source', they use the Labelmap supplied here.
  csToolsSegmentation.addSegmentations([
    {
      segmentationId,
      segments,
      representation: {
        type: cornerstoneTools.Enums.SegmentationRepresentations.Labelmap,
        data: {
          imageIds,
        },
      },
    },
  ]);
  for (const viewport of state.renderingEngine.getViewports()) {
    cornerstoneTools.context
      .forViewport(viewport)
      .configure({ activeSegmentationId: segmentationId });
  }
}

export async function readSegmentation(file: File, state) {
  const imageId = wadouri.fileManager.add(file);
  const image = await imageLoader.loadAndCacheImage(imageId);

  if (!image) {
    return;
  }

  const instance = metaData.get('instance', imageId);

  if (instance.Modality !== 'SEG') {
    console.error('This is not segmentation: ' + file.name);
    return;
  }

  await loadSegmentationFromImageId(imageId, state);
}

export async function loadSegmentation(arrayBuffer: ArrayBuffer, state) {
  // The new adapter API pulls SEG pixels through the image loader (per-frame
  // imageIds) instead of decoding the whole Part-10 buffer up front, so register
  // the fetched buffer as a wadouri imageId before loading it.
  const segImageId = wadouri.fileManager.add(new Blob([arrayBuffer]));

  await loadSegmentationFromImageId(segImageId, state);
}

/** Appends a 1-based wadouri frame qualifier (?frame= / &frame=) to an imageId. */
function appendFrameToImageId(imageId: string, frame: number): string {
  const separator = imageId.includes('?') ? '&' : '?';
  return `${imageId}${separator}frame=${frame}`;
}

export async function loadSegmentationFromImageId(segImageId: string, state) {
  const { referenceImageIds } = state;

  // Make sure the SEG instance metadata is registered for this imageId.
  await imageLoader.loadAndCacheImage(segImageId);

  const instance = metaData.get('instance', segImageId) || {};
  const numberOfFrames =
    Number(instance.NumberOfFrames) ||
    instance.PerFrameFunctionalGroupsSequence?.length ||
    1;

  // Per-frame loadable SEG imageIds (wadouri frame numbers are 1-based).
  const frameImageIds =
    numberOfFrames > 1
      ? Array.from({ length: numberOfFrames }, (_, index) =>
          appendFrameToImageId(segImageId, index + 1)
        )
      : [segImageId];

  const { labelMapImages, segMetadata } =
    await Cornerstone3D.Segmentation.createFromDicomSegImageId(
      referenceImageIds,
      segImageId,
      {
        metadataProvider: metaData,
        frameImageIds,
      }
    );

  // Keep the SEG's own segments: their labels and colors.
  const segments = {};
  for (const segment of segMetadata.data) {
    if (!(segment?.SegmentNumber > 0)) {
      continue;
    }
    const lab = segment.RecommendedDisplayCIELabValue;
    segments[segment.SegmentNumber] = {
      label: segment.SegmentLabel,
      ...(lab && { color: dcmjs.data.Colors.dicomlab2RGB8(lab) }),
    };
  }

  await createSegmentation({ state, labelMapImages, segments });
}

export async function exportSegmentation(state) {
  const { segmentationId } = state;
  const segmentationIds = getSegmentationIds();
  if (!segmentationIds.length) {
    return;
  }

  const segmentation =
    csToolsSegmentation.state.getSegmentation(segmentationId);

  const { imageIds } = segmentation.representationData.Labelmap;

  const segImages = imageIds.map((imageId) => cache.getImage(imageId));
  const referencedImages = segImages.map((image) =>
    cache.getImage(image.referencedImageId)
  );

  const labelmaps2D = [];

  let z = 0;

  for (const segImage of segImages) {
    const segmentsOnLabelmap = new Set();
    const pixelData = segImage.getPixelData();
    const { rows, columns } = segImage;

    for (let i = 0; i < pixelData.length; i++) {
      const segment = pixelData[i];
      if (segment !== 0) {
        segmentsOnLabelmap.add(segment);
      }
    }

    labelmaps2D[z++] = {
      segmentsOnLabelmap: Array.from(segmentsOnLabelmap),
      pixelData,
      rows,
      columns,
    };
  }

  const allSegmentsOnLabelmap = labelmaps2D.map(
    (labelmap) => labelmap.segmentsOnLabelmap
  );

  const labelmap3D = {
    segmentsOnLabelmap: Array.from(new Set(allSegmentsOnLabelmap.flat())),
    metadata: [],
    labelmaps2D,
  };

  // The color is the one each segment is drawn with: its display color if
  // one was set, else its own color, else the default palette color.
  const mask = csToolsSegmentation.get(segmentationId);
  labelmap3D.segmentsOnLabelmap.forEach((segmentIndex) => {
    const segment = mask.segment(segmentIndex);
    const color = segment.display.getColor();
    const RecommendedDisplayCIELabValue = dcmjs.data.Colors.rgb2DICOMLAB(
      color.slice(0, 3).map((value) => value / 255)
    ).map((value) => Math.round(value));

    const segmentMetadata = {
      SegmentNumber: segmentIndex.toString(),
      SegmentLabel: `Segment ${segmentIndex}`,
      SegmentAlgorithmType: 'MANUAL',
      SegmentAlgorithmName: 'OHIF Brush',
      RecommendedDisplayCIELabValue,
      SegmentedPropertyCategoryCodeSequence: {
        CodeValue: 'T-D0050',
        CodingSchemeDesignator: 'SRT',
        CodeMeaning: 'Tissue',
      },
      SegmentedPropertyTypeCodeSequence: {
        CodeValue: 'T-D0050',
        CodingSchemeDesignator: 'SRT',
        CodeMeaning: 'Tissue',
      },
    };
    labelmap3D.metadata[segmentIndex] = segmentMetadata;
  });

  const generatedSegmentation = Cornerstone3D.Segmentation.generateSegmentation(
    referencedImages,
    labelmap3D,
    metaData
  );

  downloadDICOMData(generatedSegmentation.dataset, 'mySEG.dcm');
}

export function restart(state) {
  const { volumeId } = state;

  if (!volumeId) {
    return;
  }

  cache.removeVolumeLoadObject(volumeId);

  const segmentationIds = getSegmentationIds();
  csToolsSegmentation.removeAllSegmentations();
  segmentationIds.forEach((segmentationId) => {
    cache.removeVolumeLoadObject(segmentationId);
  });
}

export function getSegmentationIds() {
  return csToolsSegmentation.state
    .getSegmentations()
    .map((x) => x.segmentationId);
}

export function handleFileSelect(evt, state) {
  evt.stopPropagation();
  evt.preventDefault();

  const files = evt.dataTransfer.files;
  readDicom(files, state);
}

export function handleDragOver(evt) {
  evt.stopPropagation();
  evt.preventDefault();
  evt.dataTransfer.dropEffect = 'copy';
}
