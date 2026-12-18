import {
  displaySetRegistry,
  Enums,
  RenderingEngine,
  cache,
  type PlanarViewport,
  type StreamingDynamicImageVolume,
} from '@cornerstonejs/core';
import { adaptersSEG } from '@cornerstonejs/adapters';
import { metaData } from '@cornerstonejs/metadata';
import {
  batch,
  Enums as ToolEnums,
  segmentation,
  ToolGroupManager,
} from '@cornerstonejs/tools';
import dcmjs from '@dcmjs-org/dcmjs';
import { api } from 'dicomweb-client';
import {
  addButtonToToolbar,
  addDropdownToToolbar,
  addSliderToToolbar,
  demoDicomWebRoot,
  initDemo,
  loadDemoSeries,
  setTitleAndDescription,
} from '../../../../utils/demo/helpers';

const displaySetId = 'short-axis-cine';
const volumeId = 'cornerstoneStreamingDynamicImageVolume:' + displaySetId;
const studyInstanceUID =
  '1.2.826.0.1.3680043.8.498.50591665122861534129686598074299583367';
const wadoRsRoot =
  document.querySelector<HTMLMetaElement>('meta[name="dicomweb-root"]')
    ?.content ?? demoDicomWebRoot;
const { ACQUISITION, SAGITTAL_REFORMAT, CORONAL_REFORMAT } =
  Enums.OrientationAxis;
// In this oblique series both reformats follow the in-plane image axes.
const initialPlanes = [ACQUISITION, SAGITTAL_REFORMAT];
const content = document.getElementById('content');
const initialGroups = [10, 30];

setTitleAndDescription(
  '4D Cine Comparison',
  'Compare cardiac MR phases and their masks in the original short axis and a perpendicular reconstruction. Scroll a column to change its slice in both rows.'
);

async function registerCine() {
  const imageIds = await loadDemoSeries({
    StudyInstanceUID: studyInstanceUID,
    SeriesInstanceUID: '2.25.39064897388109234498359872213285997187',
    wadoRsRoot,
  });

  // Expose the MR time tag by keyword for both the cine and its labelmap.
  // WADO-RS stores this tag on the naturalized instance.
  const sourceIds = new Set(imageIds);
  metaData.addTypedProvider(
    'TemporalPositionIdentifier',
    (next, id) =>
      next(id) ??
      (sourceIds.has(id)
        ? metaData.get('naturalized', id)?.TemporalPositionIdentifier
        : undefined)
  );
  displaySetRegistry.add(displaySetId, { imageIds, volumeId });
}

// Mounting the views starts streaming. Wait for the entire cycle only for
// gap-free playback and for the SEG references, never to select a phase.
async function waitForCycle() {
  const volume = cache.getVolume(volumeId) as StreamingDynamicImageVolume;
  const { imageIds } = volume;

  if (volume.numDimensionGroups !== 30 || volume.dimensions[2] !== 11) {
    throw new Error('Expected 30 dimension groups of 11 slices each.');
  }

  await new Promise<void>((resolve, reject) => {
    volume.load((result) => {
      const { framesLoaded } = result as { framesLoaded: number };
      if (framesLoaded === imageIds.length) {
        resolve();
      } else {
        reject(
          new Error(`Loaded ${framesLoaded} of ${imageIds.length} images.`)
        );
      }
    });
  });
  return volume;
}

async function loadSegmentation(imageIds: string[]) {
  const client = new api.DICOMwebClient({ url: wadoRsRoot, singlepart: false });
  const buffer = await client.retrieveInstance({
    studyInstanceUID,
    seriesInstanceUID: '2.25.295879587878250139335885373088198294879',
    sopInstanceUID: '2.25.27874337466643932657675153064309515575',
    mediaTypes: undefined,
    request: undefined,
  });

  // Pass all phases. The SEG references a specific MR instance for each
  // binary frame, including slices at the same position in different phases.
  const { labelMapImages, segMetadata, overlappingSegments } =
    await adaptersSEG.Cornerstone3D.Segmentation.createLabelmapsFromDICOMBuffer(
      imageIds,
      buffer,
      metaData
    );
  if (
    overlappingSegments ||
    labelMapImages.length !== 1 ||
    labelMapImages[0].length !== imageIds.length
  ) {
    throw new Error('Expected one labelmap image per source MR image.');
  }

  const segmentationId = 'cardiac-cine-seg';
  const labels = segMetadata.data.filter(Boolean);
  const segments = Object.fromEntries(
    labels.map((segment) => [
      segment.SegmentNumber,
      {
        label: segment.SegmentLabel,
        color: dcmjs.data.Colors.dicomlab2RGB8(
          segment.RecommendedDisplayCIELabValue
        ),
      },
    ])
  );
  // All four views match the scope. With 'auto', they use the Labelmap supplied here.
  segmentation.addSegmentations([
    {
      segmentationId,
      label: 'Cardiac cine',
      segments,
      representation: {
        type: ToolEnums.SegmentationRepresentations.Labelmap,
        data: { imageIds: labelMapImages[0].map((image) => image.imageId) },
      },
    },
  ]);

  // The same segmentation follows each viewport's dimension group.
  const mask = segmentation.get(segmentationId);
  mask.display.setStyle(
    {
      fillAlpha: 0.35,
      fillAlphaInactive: 0.35,
      renderOutline: false,
      renderOutlineInactive: false,
    },
    'Labelmap'
  );
  addDropdownToToolbar({
    id: 'overlay',
    labelText: ' Segmentation ',
    options: {
      values: ['all', 'off', ...labels.map((s) => String(s.SegmentNumber))],
      labels: [
        'All segments',
        'Off',
        ...labels.map((s) => s.SegmentLabel.replaceAll('_', ' ')),
      ],
      defaultValue: 'all',
    },
    onSelectedValueChange: (value) =>
      batch(() => {
        mask.display.setVisible(value !== 'off');
        if (value === 'off') return;
        for (const { SegmentNumber } of labels) {
          mask
            .segment(Number(SegmentNumber))
            .display.setVisible(
              value === 'all' || value === String(SegmentNumber)
            );
        }
      }),
  });
}

function addControls(
  views: PlanarViewport[],
  volume: StreamingDynamicImageVolume
) {
  const groupCount = volume.numDimensionGroups;
  // A point inside the heart in this study, shared by all three planes.
  const [x, y, z] = volume.imageData.indexToWorld([111, 98, 6]);
  const playing = [false, false];
  const groups = [...initialGroups];
  const slices: number[] = [];
  let timer: number;

  // Set time on the two viewports in a row. Setting volume.dimensionGroupNumber
  // would move every viewport following the shared volume.
  function showGroup(row: number, group: number) {
    groups[row] = group;
    const { slider, output } = rows[row];
    slider.valueAsNumber = group;
    output.value = ` ${group} / ${groupCount}`;
    for (const viewport of [views[2 * row], views[2 * row + 1]]) {
      viewport.setViewState({ dimensionGroupNumber: group });
      viewport.render();
    }
  }

  function showSlice(column: number, slice: number) {
    const sliceCount = views[column].getNumberOfSlices();
    slices[column] = Math.max(1, Math.min(sliceCount, slice));
    sliceLabels[column].value = ` Slice ${slices[column]} / ${sliceCount}`;
    for (const viewport of [views[column], views[column + 2]]) {
      void viewport.setImageIdIndex(slices[column] - 1);
      viewport.render();
    }
  }

  // A single timer preserves the offset between the two rows during cine.
  function updatePlayback() {
    window.clearInterval(timer);
    playBoth.textContent = playing.every(Boolean) ? 'Pause both' : 'Play both';
    rows.forEach(({ button, name }, i) => {
      button.textContent = `${playing[i] ? 'Pause' : 'Play'} ${name} row`;
    });
    if (playing.some(Boolean)) {
      timer = window.setInterval(
        () => {
          playing.forEach((active, row) => {
            if (active) showGroup(row, (groups[row] % groupCount) + 1);
          });
        },
        1000 / Number(speed.value)
      );
    }
  }

  const playBoth = addButtonToToolbar({
    id: 'both',
    title: 'Play both',
    onClick: () => {
      playing.fill(!playing.every(Boolean));
      updatePlayback();
    },
  });
  const speed = addDropdownToToolbar({
    id: 'speed',
    labelText: ' Frames per second ',
    options: { values: [1, 5, 10, 15, 20, 25, 30], defaultValue: 10 },
    onSelectedValueChange: updatePlayback,
  });
  function reset() {
    playing.fill(false);
    speed.value = '10';
    updatePlayback();
    initialGroups.forEach((group, row) => showGroup(row, group));
    reformat.value = SAGITTAL_REFORMAT;
    initialPlanes.forEach((plane, column) => showPlane(column, plane));
  }
  addButtonToToolbar({ id: 'reset', title: 'Reset views', onClick: reset });

  function showPlane(column: number, orientation: Enums.OrientationAxis) {
    for (const viewport of [views[column], views[column + 2]]) {
      viewport.setViewState({
        orientation,
        slice: { kind: 'volumePoint', sliceWorldPoint: [x, y, z] },
      });
    }
    showSlice(column, views[column].getSliceIndex() + 1);
  }

  const sliceLabels = initialPlanes.map(() => document.createElement('output'));
  const left = document.createElement('div');
  left.append('Acquisition (short axis)', sliceLabels[0]);
  const right = document.createElement('div');
  const reformat = addDropdownToToolbar({
    container: right,
    id: 'reformat',
    labelText: 'Orthogonal view ',
    options: {
      values: [SAGITTAL_REFORMAT, CORONAL_REFORMAT],
      labels: ['Vertical cut', 'Horizontal cut'],
      defaultValue: SAGITTAL_REFORMAT,
    },
    onSelectedValueChange: (value) =>
      showPlane(
        1,
        value === SAGITTAL_REFORMAT ? SAGITTAL_REFORMAT : CORONAL_REFORMAT
      ),
  });
  right.append(sliceLabels[1]);
  content.prepend(left, right);

  const rows = ['top', 'bottom'].map((name, row) => {
    const container = document.createElement('div');
    container.style.gridColumn = '1 / -1';
    views[row * 2].element.before(container);
    const id = 'group-' + name;
    addSliderToToolbar({
      container,
      id,
      title: row === 0 ? 'Top dimension group' : 'Bottom dimension group',
      range: [1, groupCount],
      defaultValue: initialGroups[row],
      onSelectedValueChange: (value) => {
        if (playing[row]) {
          playing[row] = false;
          updatePlayback();
        }
        showGroup(row, Number(value));
      },
    });
    const slider = document.getElementById(id) as HTMLInputElement;
    const button = addButtonToToolbar({
      container,
      id: 'play-' + name,
      title: 'Play',
      onClick: () => {
        playing[row] = !playing[row];
        updatePlayback();
      },
    });
    const output = document.createElement('output');
    container.append(output);
    return { slider, button, output, name };
  });
  // Keep the same slice in each column as the cardiac phases change.
  views.forEach((view, i) => {
    const column = i % 2;
    view.element.onwheel = (event) => {
      event.preventDefault();
      showSlice(column, slices[column] + Math.sign(event.deltaY));
    };
  });
  window.addEventListener('pagehide', () => window.clearInterval(timer));
  reset();
}

async function run() {
  await initDemo({
    dicomImageLoader: { maxWebWorkers: 4 },
    // These are the built-in defaults. An app can omit them or set them once at startup.
    // Cornerstone also checks the frame of reference automatically.
    tools: {
      display: {
        scope: {
          annotation: { displaySet: 'same', dimensionGroup: 'same' },
          segmentation: { dimensionGroup: 'same' },
        },
        defaultRepresentation: 'auto',
      },
    },
  });
  await registerCine();
  const engine = new RenderingEngine('cine-comparison');
  content.textContent = '';
  content.style.display = 'grid';
  content.style.gridTemplateColumns = 'repeat(2, minmax(0, 1fr))';
  content.style.maxWidth = '1024px';
  content.style.gap = '4px';

  // The views join a tool group, although it has no tools: contours, such as
  // those of defaultRepresentation: 'Contour', draw only in a tool group.
  const toolGroup = ToolGroupManager.createToolGroup('cine-comparison');
  const views = ['top-left', 'top-right', 'bottom-left', 'bottom-right'].map(
    (viewportId, i) => {
      const element = document.createElement('div');
      element.id = viewportId;
      element.style.height = 'clamp(180px, calc(50vh - 134px), 432px)';
      content.appendChild(element);
      engine.enableElement({
        viewportId,
        element,
        type: Enums.ViewportType.PLANAR,
        defaultOptions: { orientation: initialPlanes[i % 2] },
      });
      toolGroup.addViewport(viewportId, engine.id);
      return engine.getViewport<PlanarViewport>(viewportId);
    }
  );

  await Promise.all(
    views.map(async (viewport, i) => {
      const orientation = initialPlanes[i % 2];
      await viewport.setDisplaySets({ displaySetId, options: { orientation } });
      viewport.setViewState({
        dimensionGroupNumber: initialGroups[Math.floor(i / 2)],
      });
      // Use the same window across all slices and cardiac phases.
      viewport.setDisplaySetAppearance(displaySetId, {
        voiRange: { lower: -50, upper: 534 },
      });
    })
  );
  window.addEventListener('resize', () => engine.resize(true, true));
  const volume = await waitForCycle();
  addControls(views, volume);
  const credit = document.createElement('p');
  credit.innerHTML =
    'Contains data from <a href="https://doi.org/10.25740/xt223hz2438">Human MRI Data to Quantify Cardiac Performance</a> (Cardiac Magnetic Research Group). Modified data and automatic TotalSegmentator masks under <a href="https://opendatacommons.org/licenses/odbl/1-0/">ODbL 1.0</a>. Unreviewed masks for demonstration only.';
  content.after(credit);
  const status = document.createElement('span');
  status.textContent = ' Loading DICOM SEG…';
  document.getElementById('demo-toolbar').append(status);
  try {
    await loadSegmentation(volume.imageIds);
    status.remove();
  } catch (error) {
    status.textContent = ' Could not load DICOM SEG.';
    console.error(error);
  }
}

run().catch((error) => {
  content.textContent = error.message;
  console.error(error);
});
