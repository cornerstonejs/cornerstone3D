import type { PlanarViewport, Types } from '@cornerstonejs/core';
import {
  RenderingEngine,
  StreamingImageVolume,
  Enums,
  volumeLoader,
  imageLoadPoolManager,
  displaySetRegistry,
} from '@cornerstonejs/core';
import {
  initDemo,
  createImageIdsAndCacheMetaData,
  setTitleAndDescription,
} from '../../../../utils/demo/helpers';
import {
  ctPresentation,
  petColorMapPresentation,
} from '../../../../utils/demo/helpers/volumePresentationRecipes';

// This is for debugging purposes
console.warn(
  'Click on index.ts to open source code for this example --------->'
);

const { ViewportType } = Enums;

// Define unique ids for the volumes
const volumeLoaderScheme = 'cornerstoneStreamingImageVolume'; // Loader id which defines which volume loader to use
const ctVolumeName = 'CT_VOLUME_ID'; // Id of the volume less loader prefix
const ctVolumeId = `${volumeLoaderScheme}:${ctVolumeName}`; // VolumeId with loader id + volume id

// Define a unique id for the volume
const ptVolumeName = 'PT_VOLUME_ID';
const ptVolumeId = `${volumeLoaderScheme}:${ptVolumeName}`;
const ctDisplaySetId = 'volumePriorityLoading:ct';
const ptDisplaySetId = 'volumePriorityLoading:pt';

// ======== Set up page ======== //
setTitleAndDescription(
  'Custom Priority Loading Order',
  'Loads a CT and a PET side by side, from the middle of the body outwards, instead of one volume after the other.'
);

const content = document.getElementById('content');
const element = document.createElement('div');
element.id = 'cornerstone-element';
element.style.width = '512px';
element.style.height = '512px';

content.appendChild(element);
// ============================= //

type LoadRequest = ReturnType<
  StreamingImageVolume['getImageLoadRequests']
>[number];

/** The requests from the middle of a volume outwards. */
function fromTheMiddle(requests: LoadRequest[]) {
  const middle = (requests.length - 1) / 2;
  return requests
    .slice()
    .sort(
      (a, b) =>
        Math.abs(a.imageIdIndex - middle) - Math.abs(b.imageIdIndex - middle)
    );
}

/**
 * Take one request of each volume in turn. You could also start with the slices
 * that have a finding, for example.
 */
function interleave(...volumes: LoadRequest[][]) {
  const longest = Math.max(...volumes.map((requests) => requests.length));
  const order: LoadRequest[] = [];
  for (let i = 0; i < longest; i++) {
    for (const requests of volumes) if (requests[i]) order.push(requests[i]);
  }
  return order;
}

/**
 * Runs the demo
 */
async function run() {
  // Init Cornerstone and related libraries
  await initDemo();

  const wadoRsRoot = 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb';
  const StudyInstanceUID =
    '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463';

  // Get Cornerstone imageIds and fetch metadata into RAM
  const ctImageIds = await createImageIdsAndCacheMetaData({
    StudyInstanceUID,
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561',
    wadoRsRoot,
  });

  const ptImageIds = await createImageIdsAndCacheMetaData({
    StudyInstanceUID,
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.879445243400782656317561081015',
    wadoRsRoot,
  });

  // Instantiate a rendering engine
  const renderingEngineId = 'myRenderingEngine';
  const renderingEngine = new RenderingEngine(renderingEngineId);

  // Create a stack viewport
  const viewportId = 'CT_SAGITTAL';
  const viewportInput = {
    viewportId,
    type: ViewportType.PLANAR,
    element,
    defaultOptions: {
      orientation: Enums.OrientationAxis.SAGITTAL,
      background: [0.2, 0, 0.2] as Types.Point3,
    },
  };

  renderingEngine.enableElement(viewportInput);

  // Get the stack viewport that was created
  const viewport = renderingEngine.getViewport<PlanarViewport>(viewportId);

  // Define a volume in memory
  const ctVolume = await volumeLoader.createAndCacheVolume(ctVolumeId, {
    imageIds: ctImageIds,
  });

  // Define a volume in memory
  const ptVolume = await volumeLoader.createAndCacheVolume(ptVolumeId, {
    imageIds: ptImageIds,
  });

  // Set the volume on the viewport
  displaySetRegistry.add(ctDisplaySetId, {
    imageIds: ctImageIds,
    volumeId: ctVolumeId,
  });
  displaySetRegistry.add(ptDisplaySetId, {
    imageIds: ptImageIds,
    volumeId: ptVolumeId,
  });

  if (
    !(ctVolume instanceof StreamingImageVolume) ||
    !(ptVolume instanceof StreamingImageVolume)
  ) {
    throw new Error('Priority loading needs two streaming image volumes.');
  }

  // Asking for the requests starts nothing. Queue them before a viewport mounts
  // the volumes: the mount then joins this load. A mount that comes first starts
  // a load in the default order.
  const priority = 5;
  const requests = interleave(
    fromTheMiddle(ctVolume.getImageLoadRequests(priority)),
    fromTheMiddle(ptVolume.getImageLoadRequests(priority))
  );
  for (const request of requests) {
    const { callLoadImage, imageId, imageIdIndex, options } = request;
    imageLoadPoolManager.addRequest(
      callLoadImage.bind(null, imageId, imageIdIndex, options),
      request.requestType,
      // The volume finds its queued requests by these details.
      request.additionalDetails,
      request.priority
    );
  }

  await viewport.setDisplaySets(
    { displaySetId: ctDisplaySetId },
    { displaySetId: ptDisplaySetId }
  );
  viewport.setDisplaySetAppearance(ctDisplaySetId, ctPresentation());
  viewport.setDisplaySetAppearance(ptDisplaySetId, petColorMapPresentation());

  // Render the image
  viewport.render();
}

run();
