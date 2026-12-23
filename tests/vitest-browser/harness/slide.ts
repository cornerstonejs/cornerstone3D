// A slide in the real dicom-microscopy-viewer, with tiles made here.

import { displaySetRegistry } from '@cornerstonejs/core';

const VIEWER = 'node_modules/dicom-microscopy-viewer/dist/dynamic-import/';
const FILE = 'dicomMicroscopyViewer.min.js';

let viewerModule: Promise<unknown> | undefined;

/** The `peerImport` of `init`, which gives the real microscopy viewer. */
export function importMicroscopyViewer(moduleId: string): Promise<unknown> {
  if (moduleId !== 'dicom-microscopy-viewer') {
    return Promise.resolve(undefined);
  }

  viewerModule ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const globals = window as unknown as Record<string, unknown>;

    globals.PUBLIC_LIB_URL = `/${VIEWER}`;
    script.src = `/${VIEWER}${FILE}`;
    script.onload = () => resolve(globals.dicomMicroscopyViewer);
    script.onerror = () => reject(new Error(`${script.src} did not load`));
    document.head.appendChild(script);
  });

  return viewerModule;
}

/**
 * Loads the viewer, for a `beforeAll` with a time limit of its own. A cold run
 * takes about 9 s to serve its 10 MB, which no test should have to fit in.
 */
export const loadMicroscopyViewer = () =>
  importMicroscopyViewer('dicom-microscopy-viewer');

const sequence = (item: Record<string, unknown>) => ({
  vr: 'SQ',
  Value: [item],
});
const code = (value: string, meaning: string) =>
  sequence({
    '00080100': { vr: 'SH', Value: [value] },
    '00080102': { vr: 'SH', Value: ['DCM'] },
    '00080104': { vr: 'LO', Value: [meaning] },
  });

/** The DICOM JSON of one level of the slide, in tiles of 256 by 256 pixels. */
function levelMetadata(instance: number, size: number, orientation: number[]) {
  const values: Record<string, [string, unknown[]]> = {
    '00080008': ['CS', ['ORIGINAL', 'PRIMARY', 'VOLUME', 'NONE']],
    '00080016': ['UI', ['1.2.840.10008.5.1.4.1.1.77.1.6']],
    '00080018': ['UI', [`1.2.3.3.${instance}`]],
    '00080060': ['CS', ['SM']],
    '0020000D': ['UI', ['1.2.3.1']],
    '0020000E': ['UI', ['1.2.3.2']],
    '00200013': ['IS', [instance]],
    '00200052': ['UI', ['1.2.3.4']],
    '00209311': ['CS', ['TILED_FULL']],
    '00280002': ['US', [3]],
    '00280004': ['CS', ['RGB']],
    '00280006': ['US', [0]],
    '00280008': ['IS', [(size / 256) ** 2]],
    '00280010': ['US', [256]],
    '00280011': ['US', [256]],
    '00280100': ['US', [8]],
    '00280101': ['US', [8]],
    '00280102': ['US', [7]],
    '00280103': ['US', [0]],
    '00480001': ['FL', [1]],
    '00480002': ['FL', [1]],
    '00480003': ['FL', [1]],
    '00480006': ['UL', [size]],
    '00480007': ['UL', [size]],
    '00480102': ['DS', orientation],
    '00480302': ['UL', [1]],
    '00480303': ['UL', [1]],
  };

  return {
    ...Object.fromEntries(
      Object.entries(values).map(([tag, [vr, Value]]) => [tag, { vr, Value }])
    ),
    '00480008': sequence({
      '0040072A': { vr: 'DS', Value: [0] },
      '0040073A': { vr: 'DS', Value: [0] },
    }),
    '00480105': sequence({
      '00480106': { vr: 'SH', Value: ['1'] },
      '00480107': { vr: 'ST', Value: ['brightfield'] },
      '00220016': code('111744', 'Brightfield illumination'),
    }),
    '52009229': sequence({
      '00289110': sequence({
        '00180050': { vr: 'DS', Value: [1] },
        '00280030': { vr: 'DS', Value: [1 / size, 1 / size] },
      }),
    }),
  };
}

/**
 * Registers a slide of 1 by 1 mm in two levels, of 2048 and of 512 pixels a
 * side. Each tile has four vertical bands of the given greys.
 *
 * @param orientation - The row and the column direction on the slide.
 */
export function registerSlide(
  displaySetId: string,
  greys: [number, number, number, number],
  orientation: number[] = [1, 0, 0, 0, 1, 0]
): void {
  const root =
    'wadors:https://slide.test/studies/1.2.3.1/series/1.2.3.2/instances/';
  const instances: Record<string, unknown> = {
    [`${root}1.2.3.3.1/frames/1`]: levelMetadata(1, 2048, orientation),
    [`${root}1.2.3.3.2/frames/1`]: levelMetadata(2, 512, orientation),
  };
  const tile = Uint8Array.from(
    { length: 256 * 256 * 3 },
    (_, index) => greys[Math.floor(index / 3) % 256 >> 6]
  );

  displaySetRegistry.add(displaySetId, {
    imageIds: Object.keys(instances),
    options: {
      webClient: {
        wadoURL: 'https://slide.test',
        getDICOMwebMetadata: (imageId: string) => instances[imageId],
        retrieveInstanceFrames: async () => [tile.slice().buffer],
        retrieveBulkData: async () => {
          throw new Error('The slide has no bulk data');
        },
      },
    },
  } as unknown as Parameters<typeof displaySetRegistry.add>[1]);
}
