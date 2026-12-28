import type { PlanarViewport } from '@cornerstonejs/core';
import {
  RenderingEngine,
  Enums,
  imageLoader,
  displaySetRegistry,
  utilities,
} from '@cornerstonejs/core';
import {
  cornerstoneNiftiImageLoader,
  createNiftiImageIdsAndCacheMetadata,
} from '@cornerstonejs/nifti-volume-loader';
import {
  addDropdownToToolbar,
  addSliderToToolbar,
  initDemo,
  setTitleAndDescription,
} from '../../../../utils/demo/helpers';

// This is for debugging purposes
console.warn(
  'Click on index.ts to open source code for this example --------->'
);

setTitleAndDescription(
  'Load a NIfTI file',
  'Open a 3D or a 4D file. Each volume of a 4D file is one dimension group.'
);

const files = {
  'CT, 3D':
    'https://ohif-assets-new.s3.us-east-1.amazonaws.com/nifti/CTACardio.nii.gz',
  // 2 volumes of 128 x 96 x 24 voxels, from the test data of nibabel.
  'Brain MR, 4D':
    'https://raw.githubusercontent.com/nipy/nibabel/5.3.2/nibabel/tests/data/example4d.nii.gz',
};

const content = document.getElementById('content');
const element = document.createElement('div');
element.style.width = '512px';
element.style.height = '512px';
const status = document.createElement('p');
status.id = 'status';
status.setAttribute('role', 'status');
content.append(element, status);

let viewport: PlanarViewport;
let removeSlider: (() => void) | undefined;
let request = 0;

/** The images of a file, split into its volumes. */
async function readFile(url: string) {
  // This rejects for a file that is missing or that has a format or a fifth
  // dimension that is not supported.
  const imageIds = await createNiftiImageIdsAndCacheMetadata({ url });
  const { imageIdGroups } = utilities.splitImageIdsBy4DTags(imageIds);
  return { imageIds, numVolumes: imageIdGroups.length };
}

async function showFile(name: string) {
  const current = ++request;
  removeSlider?.();
  removeSlider = undefined;
  status.textContent = `Loading ${name} …`;
  try {
    const { imageIds, numVolumes } = await readFile(files[name]);
    // Another file was chosen meanwhile.
    if (current !== request) return;

    // A 3D volume refuses the images of several volumes, so a 4D file needs the
    // dynamic scheme. To show only the first volume, register imageIdGroups[0].
    displaySetRegistry.add(name, {
      imageIds,
      volumeId:
        numVolumes > 1
          ? `cornerstoneStreamingDynamicImageVolume:${name}`
          : `cornerstoneStreamingImageVolume:${name}`,
    });
    await viewport.setDisplaySets({
      displaySetId: name,
      options: { orientation: Enums.OrientationAxis.AXIAL },
    });
    viewport.render();
    if (current !== request) return;

    status.textContent = `${name}: ${numVolumes} x ${imageIds.length / numVolumes} slices`;
    if (numVolumes > 1) {
      removeSlider = addSliderToToolbar({
        id: 'volume',
        title: 'Volume',
        range: [1, numVolumes],
        step: 1,
        defaultValue: 1,
        onSelectedValueChange: (value) => {
          viewport.setViewState({ dimensionGroupNumber: Number(value) });
          viewport.render();
        },
      });
    }
  } catch (error) {
    if (current === request)
      status.textContent = `${name}: ${(error as Error).message}`;
  }
}

async function setup() {
  await initDemo();
  imageLoader.registerImageLoader('nifti', cornerstoneNiftiImageLoader);

  const renderingEngine = new RenderingEngine('myRenderingEngine');
  const viewportId = 'NIFTI';
  renderingEngine.enableElement({
    viewportId,
    type: Enums.ViewportType.PLANAR,
    element,
  });
  viewport = renderingEngine.getViewport<PlanarViewport>(viewportId);

  const names = Object.keys(files);
  addDropdownToToolbar({
    id: 'file',
    labelText: 'File',
    options: { values: names, defaultValue: names[0] },
    onSelectedValueChange: showFile,
  });
  await showFile(names[0]);
}

setup();
