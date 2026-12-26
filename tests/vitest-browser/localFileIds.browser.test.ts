import { afterEach, describe, expect, test, vi } from 'vitest';
import { cdp, server } from 'vitest/browser';
import {
  Enums as MetadataEnums,
  utilities as metadataUtilities,
} from '@cornerstonejs/metadata';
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
const { NATURALIZED } = MetadataEnums.MetadataModules;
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

describe('an application that closes its files', () => {
  /** What the guide says to do with the image ids of a study that was closed. */
  function closeFiles(imageIds: string[]) {
    for (const imageId of imageIds) {
      if (cache.getImageLoadObject(imageId)) {
        cache.removeImageLoadObject(imageId);
      }
      metadataUtilities.clearTypedCacheData(NATURALIZED, imageId);
      wadouri.fileManager.remove(Number(wadouri.parseImageId(imageId).url));
    }
  }

  const framesOf = (file: string, count: number) =>
    Array.from({ length: count }, (_, i) => `${file}?frame=${i + 1}`);
  const addFrames = (greys: number[]) =>
    framesOf(addPart10File({ PixelSpacing: [1, 1] }, greys), greys.length);

  // Only Chromium can be asked to collect what nobody refers to.
  test.runIf(server.browser === 'chromium').each([
    ['a file for each image', () => [addFile(EARLIER), addFile(LATER)]],
    ['one file with frames', () => addFrames([EARLIER.grey, LATER.grey])],
  ])('gets the memory of %s back, each time', async (_name, addStudy) => {
    const pane = await start();
    const other = addPeer();

    await open('later', addFile(LATER), other);

    const closed: WeakRef<object>[] = [];

    for (let time = 0; time < 3; time++) {
      const imageIds = addStudy();

      displaySetRegistry.add('earlier', { imageIds });
      await pane.setDisplaySets({ displaySetId: 'earlier' });

      for (const [index, grey] of [EARLIER.grey, LATER.grey].entries()) {
        await pane.setImageIdIndex(index);
        await renderAndWait(pane.element, pane);
        expect(cache.getImage(imageIds[index]).getPixelData()[0]).toBe(grey);
        closed.push(new WeakRef(metaData.get(NATURALIZED, imageIds[index])));
      }

      pane.removeDisplaySet('earlier');
      displaySetRegistry.remove('earlier');
      closeFiles(imageIds);
    }

    await expect
      .poll(async () => {
        await (
          cdp() as unknown as { send(method: string): Promise<void> }
        ).send('HeapProfiler.collectGarbage');

        return closed.filter((file) => file.deref()).length;
      })
      .toBe(0);
    expect(await measure(other)).toBe('5 mm, 50');
  });

  test('keeps nothing of a file that it closes while it loads', async () => {
    await start();

    const [first, second] = addFrames([EARLIER.grey, LATER.grey]);
    const requests = [first, second].map((id) =>
      expect(imageLoader.loadAndCacheImage(id)).rejects.toThrow(id)
    );

    closeFiles([first, second]);
    await Promise.all(requests);

    expect(metaData.get(NATURALIZED, first)).toBeUndefined();
    await expect(imageLoader.loadAndCacheImage(first)).rejects.toThrow(
      'It was removed from the file manager'
    );
  });

  test('can load a file again whose metadata it cleared', async () => {
    await start();

    const imageId = addFile(LATER);

    await imageLoader.loadAndCacheImage(imageId);
    cache.removeImageLoadObject(imageId);
    metadataUtilities.clearTypedCacheData(NATURALIZED, imageId);

    const image = await imageLoader.loadAndCacheImage(imageId);

    expect(image.getPixelData()[0]).toBe(LATER.grey);
    expect(metaData.get('imagePlaneModule', imageId).rowPixelSpacing).toBe(
      LATER.spacing
    );
  });

  test('reads a file once for the frames that it asks for together', async () => {
    await start();

    const read = vi.spyOn(FileReader.prototype, 'readAsArrayBuffer');
    const greys = [10, 20, 30];
    const images = await Promise.all(
      addFrames(greys).map((id) => imageLoader.loadAndCacheImage(id))
    );

    expect(images.map((image) => image.getPixelData()[0])).toEqual(greys);
    expect(read).toHaveBeenCalledTimes(1);
    read.mockRestore();
  });
});
