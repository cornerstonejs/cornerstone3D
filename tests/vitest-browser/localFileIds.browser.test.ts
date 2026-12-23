import { afterEach, describe, expect, test } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums as Core,
  imageLoader,
  metaData,
  utilities as coreUtilities,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import {
  annotation,
  LengthTool,
  RectangleROITool,
  utilities,
} from '@cornerstonejs/tools';
import { wadouri } from '../../packages/dicomImageLoader/src';
import { renderAndWait, setupTools, type ToolsContext } from './harness';
import { addPart10File, initPart10 } from './harness/part10Series';

// An application closes a study of local files and opens another one. The image
// ids name the files, and the metadata, the calibration and the cached images
// are kept by them. No file may get the picture or the size of an earlier one.

const { calibratedPixelSpacingMetadataProvider: calibrations } = coreUtilities;
const { CalibrationTypes, ViewportType } = Core;
const EARLIER = { grey: 100, spacing: 2 };
const LATER = { grey: 50, spacing: 0.5 };

let ctx: ToolsContext | undefined;
let forgetFiles: (() => void) | undefined;
let peer: HTMLElement | undefined;

afterEach(() => {
  annotation.state.removeAllAnnotations();
  ctx?.cleanup();
  ctx = undefined;
  peer?.remove();
  peer = undefined;
  ['earlier', 'later'].forEach((id) => displaySetRegistry.remove(id));
  forgetFiles?.();
});

const addFile = ({ grey, spacing }: typeof EARLIER) =>
  addPart10File(
    {
      ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
      ImagePositionPatient: [0, 0, 0],
      PixelSpacing: [spacing, spacing],
    },
    [grey]
  );

async function start() {
  ctx = await setupTools({
    tools: [LengthTool, RectangleROITool],
    viewport: { skipDisplaySets: true, width: 256, height: 256 },
  });
  [LengthTool, RectangleROITool].forEach(({ toolName }) =>
    ctx.toolGroup.setToolEnabled(toolName)
  );
  forgetFiles = initPart10();

  return ctx.viewport as PlanarViewport;
}

async function open(
  displaySetId: string,
  imageId: string,
  pane = ctx.viewport as PlanarViewport
) {
  displaySetRegistry.add(displaySetId, { imageIds: [imageId] });
  await pane.setDisplaySets({ displaySetId });
  await renderAndWait(pane.element, pane);
}

function addPeer() {
  peer = document.createElement('div');
  peer.style.cssText = 'width:256px;height:256px';
  document.body.append(peer);
  ctx.renderingEngine.enableElement({
    element: peer as HTMLDivElement,
    viewportId: 'peer',
    type: ViewportType.PLANAR,
  });
  ctx.toolGroup.addViewport('peer', ctx.renderingEngine.id);

  return ctx.renderingEngine.getViewport('peer') as PlanarViewport;
}

/** The length of 10 pixels, and the mean of a square, as the tools say them. */
async function measure(pane: PlanarViewport) {
  const { indexToWorld } = pane.getImageData()
    .imageData as unknown as Types.CPUImageData;
  const at = (i: number, j: number) => indexToWorld([i, j, 0]) as Types.Point3;
  const records = [
    LengthTool.hydrate(pane, [at(5, 5), at(15, 5)]),
    RectangleROITool.hydrate(pane, [at(5, 8), at(9, 8), at(5, 12), at(9, 12)]),
  ];
  const results = () =>
    records.map(
      ({ annotationUID }) =>
        Object.values(
          annotation.state.getAnnotation(annotationUID).data.cachedStats
        )[0] as { length?: number; unit?: string; mean?: number }
    );

  pane.render();
  await expect
    .poll(() => {
      const [line, square] = results();

      return line?.length !== undefined && square?.mean !== undefined;
    })
    .toBe(true);

  const [line, square] = results();

  records.forEach(({ annotationUID }) =>
    annotation.state.removeAnnotation(annotationUID)
  );

  return `${line.length} ${line.unit}, ${square.mean}`;
}

describe.each([
  ['the default metadata', false],
  ['the legacy metadata', true],
])('with %s', (_name, isLegacy) => {
  /** Uses the loader and the provider of applications from before 5.0. */
  function useLegacyLoader() {
    const { metaDataProvider } = wadouri.metaData;

    wadouri.register({ useLegacyMetadataProvider: true });

    const forget = forgetFiles;

    forgetFiles = () => {
      metaData.removeProvider(metaDataProvider);
      wadouri.register();
      forget();
    };
  }

  test.each([
    ['that is still on display', () => {}],
    ['whose image left the cache', () => cache.purgeCache()],
  ])('a new file is no earlier one %s', async (_case, close) => {
    const pane = await start();

    if (isLegacy) useLegacyLoader();

    const earlier = addFile(EARLIER);

    await open('earlier', earlier);
    expect(await measure(pane)).toBe('20 mm, 100');

    wadouri.fileManager.purge();
    close();

    const later = addFile(LATER);

    await open('later', later);
    expect(await measure(pane)).toBe('5 mm, 50');
    expect(cache.getImage(later).getPixelData()[0]).toBe(LATER.grey);
  });
});

test('closing the files leaves the open image and every calibration', async () => {
  const pane = await start();
  const remote = 'wadouri:https://pacs.invalid/remote';
  const user = { type: CalibrationTypes.USER, scale: 4 };

  calibrations.add(remote, user);

  const earlier = addFile(EARLIER);

  await open('earlier', earlier);
  // A pixel is 1 mm, and not 2.
  utilities.calibrateImageSpacing(earlier, ctx.renderingEngine, 2);
  await expect.poll(() => measure(pane)).toBe('10 mm User, 100');

  wadouri.fileManager.purge();
  wadouri.dataSetCacheManager.purge();

  const other = addPeer();

  await open('later', addFile(LATER), other);
  expect(await measure(other)).toBe('5 mm, 50');
  // The earlier image is still open, with the size that the user gave it.
  expect(await measure(pane)).toBe('10 mm User, 100');
  expect(calibrations.get('calibratedPixelSpacing', remote)).toBe(user);
  calibrations.clear();
});

test('the id of a removed file loads no other file', async () => {
  await start();

  const removed = addFile(EARLIER);

  wadouri.fileManager.purge();
  addFile(LATER);

  await expect(imageLoader.loadAndCacheImage(removed)).rejects.toThrow(removed);
});
