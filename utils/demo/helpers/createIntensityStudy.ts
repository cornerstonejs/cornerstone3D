import {
  displaySetRegistry,
  imageLoader,
  metaData,
  volumeLoader,
  type PlanarViewport,
  type RenderingEngine,
  Enums,
} from '@cornerstonejs/core';
import {
  context,
  segmentation,
  Enums as ToolEnums,
} from '@cornerstonejs/tools';

/** Six equal spheres in two rows. Adjacent intensities differ by one. */
export function createIntensityStudy() {
  const values = [99, 100, 101, 299, 300, 301];
  const displaySetId = 'intensities';
  const segmentationId = 'selected';
  const width = 96;
  const imageIds = Array.from({ length: 25 }, (_, z) => `local:spheres-${z}`);
  const provider = (type: string, imageId: string) => {
    if (!imageIds.includes(imageId)) return;
    if (type === 'generalSeriesModule')
      return { modality: 'CT', seriesInstanceUID: displaySetId };
    if (type === 'voiLutModule')
      return { windowCenter: 160, windowWidth: 320, voiLUTFunction: 'LINEAR' };
  };
  metaData.addProvider(provider, 10000);
  window.addEventListener('pagehide', () => metaData.removeProvider(provider), {
    once: true,
  });

  imageIds.forEach((imageId, z) => {
    const scalarData = new Uint16Array(width * width);
    for (const [i, value] of values.entries()) {
      const cx = 16 + 32 * (i % 3);
      const cy = i < 3 ? 32 : 64;
      for (let y = cy - 10; y <= cy + 10; y++) {
        for (let x = cx - 10; x <= cx + 10; x++) {
          if ((x - cx) ** 2 + (y - cy) ** 2 + (z - 12) ** 2 <= 100)
            scalarData[y * width + x] = value;
        }
      }
    }
    imageLoader.createAndCacheLocalImage(imageId, {
      scalarData,
      dimensions: [width, width],
      spacing: [1, 1],
      origin: [0, 0, z],
      frameOfReferenceUID: 'sphere-frame',
    });
  });
  const source = volumeLoader.createAndCacheVolumeFromImagesSync(
    'spheres',
    imageIds
  );
  displaySetRegistry.add(displaySetId, { imageIds, volumeId: source.volumeId });
  const mask = volumeLoader.createAndCacheDerivedLabelmapVolume(
    source.volumeId,
    { volumeId: segmentationId }
  );
  segmentation.addSegmentations([
    {
      segmentationId,
      segments: { 1: { label: 'In range', color: [0, 204, 155] } },
      representation: {
        type: ToolEnums.SegmentationRepresentations.Labelmap,
        data: { volumeId: mask.volumeId },
      },
    },
  ]);
  return { source, mask, values, displaySetId, segmentationId };
}

/** A regular example viewport with a caption above it. */
export function makePane(row: HTMLElement) {
  const column = document.createElement('div');
  const caption = document.createElement('p');
  const element = document.createElement('div');
  element.style.cssText = 'width:min(44vw,480px);aspect-ratio:1';
  column.append(caption, element);
  row.append(column);
  return { element, caption };
}

export async function showSpheres(
  engine: RenderingEngine,
  row: HTMLElement,
  viewportId: string,
  { displaySetId, segmentationId }: ReturnType<typeof createIntensityStudy>
) {
  const { element, caption } = makePane(row);
  engine.enableElement({
    viewportId,
    element,
    type: Enums.ViewportType.PLANAR,
  });
  const viewport = engine.getViewport<PlanarViewport>(viewportId);
  await viewport.setDisplaySets({
    displaySetId,
    options: { orientation: Enums.OrientationAxis.AXIAL },
  });
  viewport.setDisplaySetAppearance(displaySetId, {
    voiRange: { lower: 0, upper: 320 },
  });
  await viewport.setImageIdIndex(12);
  const view = context.forViewport(viewport);
  view.configure({ activeSegmentationId: segmentationId });
  viewport.render();
  return { viewport, view, caption };
}
