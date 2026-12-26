import {
  cache,
  Enums,
  imageLoader,
  utilities,
  volumeLoader,
} from '@cornerstonejs/core';
import { segmentation, utilities as toolUtilities } from '../src';
import { history, openShownMaskScene, paintLabel } from './shownMaskScene';

/**
 * For a pane and a segmentation there is one answer to which mask image shows,
 * or none. What the picture shows, what the pointer finds and what a stroke
 * changes are compared with each other and with what the places of the images
 * say, over the ways to show a mask. Every voxel of every mask image is compared
 * before and after a stroke, after an undo and after a redo.
 *
 * `SHOWN_MASK=all` runs every case of the table, in about two minutes.
 */
const RUNS_ALL = process.env.SHOWN_MASK === 'all';
const { AXIAL, SAGITTAL } = Enums.OrientationAxis;
let scene;

beforeEach(() => {
  jest
    .spyOn(utilities.logger.toolsLog.getLogger('shownLabelmap'), 'warn')
    .mockImplementation(() => {});
});

afterEach(() => {
  scene?.close();
  scene = undefined;
  jest.restoreAllMocks();
});

const open = async (options) => (scene = await openShownMaskScene(options));

/** What is wrong on the slice and the time point of the pane, in words. */
async function findErrors(want = scene.truth()) {
  const { nameOf } = scene;
  const at = scene.at();
  const errors = [];
  const say = (text) =>
    errors.push(`${at.z.toFixed(2)} mm, time ${at.time}: ${text}`);
  const shown = scene.shown();
  const picked = scene.picked();

  if (shown !== want) say(`shows ${nameOf(shown)} for ${nameOf(want)}`);
  if (picked !== want) say(`picks ${nameOf(picked)} for ${nameOf(want)}`);

  const before = scene.read();
  const { written, refused } = scene.stroke();
  const after = scene.read();

  await scene.settle();

  if (want === null) {
    if (written.length) say(`writes to ${written.map(nameOf)}, unseen`);
    // On a time point without any mask, the segmentation is out of scope.
    const reason = scene.hasMaskAt(at.time) ? 'representation' : 'noTarget';

    if (refused.join() !== reason) say(`refuses with "${refused}"`);
  } else if (written.length !== 1 || written[0] !== want) {
    say(`writes to ${written.map(nameOf)} for ${nameOf(want)}`);
  }
  if (scene.showsStroke() !== written.length > 0)
    say('the stroke is not on the screen');
  if (written.length) {
    history.undo();
    if (scene.differing(before, scene.read()).length) say('undo');
    history.redo();
    if (scene.differing(after, scene.read()).length) say('redo');
    history.undo();
    if (scene.differing(before, scene.read()).length) say('second undo');
    await scene.settle();
  }

  return errors;
}

const TIMES = { 1: [1], 3: RUNS_ALL ? [1, 2, 3, 1] : [1, 3] };
const COVERS_3D = [
  'all',
  'every second slice',
  'two slices',
  'one slice',
  'a run of slices',
];
const COVERS_4D = [
  'all',
  'time point 2',
  'time points 2 and 3',
  'time point 1 and one slice',
  'every second slice',
];

const table = [];

for (const kind of ['even', 'gap', 'irregular', 'drift'])
  for (const times of kind === 'drift' ? [1] : [1, 3])
    for (const cover of times === 1 ? COVERS_3D : COVERS_4D)
      for (const over of ['own', 'ct+pt', 'ct'])
        for (const [pane, tilt] of [
          ['images', 0],
          ['volume', 0],
          ['volume', 0.2],
        ])
          for (const isShared of times > 1 &&
          pane === 'volume' &&
          over === 'own'
            ? [false, true]
            : [false])
            table.push({ kind, times, cover, over, pane, tilt, isShared });

/** The cases that were wrong once, each in its own way. */
const isKnownError = ({ kind, times, cover, over, pane, tilt, isShared }) =>
  (kind === 'drift' && cover === 'all' && over !== 'ct' && !tilt) ||
  (kind === 'even' && over === 'own' && cover === 'two slices' && !tilt) ||
  (kind === 'even' && over === 'ct' && cover === 'one slice' && !tilt) ||
  (kind !== 'irregular' &&
    over === 'ct' &&
    cover === 'time points 2 and 3' &&
    !tilt) ||
  (kind === 'gap' && over === 'own' && cover === 'all' && tilt && isShared) ||
  (kind === 'even' &&
    times === 1 &&
    pane === 'images' &&
    cover === 'every second slice');

const cases = table.filter(
  (row, index) => RUNS_ALL || index % 11 === 0 || isKnownError(row)
);

const PANES = {
  own: 'the PET',
  ct: 'the CT without the PET',
  'ct+pt': 'the PET over the CT',
};

describe('What a pane shows, what the pointer finds and what a stroke changes', () => {
  it.each(
    cases.map((row) => [
      `${row.kind} PET with ${row.times} time point(s), a mask of ${row.cover}, on ${row.pane === 'images' ? 'images' : 'a reconstruction'} of ${PANES[row.over]}${row.tilt ? ', turned a little' : ''}${row.isShared ? ', in shared playback' : ''}`,
      row,
    ])
  )('is the same mask image: %s', async (_name, row) => {
    await open(row);

    const last = scene.places().length - 1;
    const slices =
      row.kind === 'drift'
        ? [1, 7, 8, 13]
        : RUNS_ALL
          ? [1, 2, 3, last]
          : [1, 2, last];
    const errors = [];

    for (const slice of slices)
      for (const time of TIMES[row.times]) {
        await scene.goTo(slice, time, { isShared: row.isShared });
        errors.push(...(await findErrors()));
      }

    expect(errors).toEqual([]);
  });
});

describe('A mask that is stored as a volume', () => {
  it.each(
    ['even', 'gap', 'drift'].flatMap((kind) =>
      ['own', 'ct+pt', 'ct'].flatMap((over) =>
        ['images', 'volume'].map((pane) => [kind, pane, PANES[over], over])
      )
    )
  )(
    'of the %s PET shows, is found and is changed on its images, on %s of %s',
    async (kind, pane, _name, over) => {
      await open({ kind, over, pane, storage: 'volume' });

      const errors = [];

      for (const slice of kind === 'drift' ? [1, 7, 8, 13] : [1, 2, 3]) {
        await scene.goTo(slice);
        errors.push(...(await findErrors()));
      }
      expect(errors).toEqual([]);
    }
  );
});

describe('Several mask images for one image', () => {
  it.each(
    ['even', 'gap'].flatMap((kind) =>
      [
        ['own', 'images'],
        ['own', 'volume'],
        ['ct', 'images'],
        ['ct', 'volume'],
      ].map((where) => [kind, ...where])
    )
  )(
    'show together, and each is found: %s PET, over %s, on %s',
    async (kind, over, pane) => {
      await open({ kind, over, pane });

      const slice = 1;
      const [layer] = Object.values(
        segmentation.state.getSegmentation(scene.key).representationData
          .Labelmap.labelmaps
      );
      const [second] = imageLoader.createAndCacheDerivedLabelmapImages([
        scene.imageIds[slice],
      ]);

      paintLabel(second, 4, scene.BLANK);
      layer.imageIds.push(second.imageId);
      layer.referencedImageIds.push(scene.imageIds[slice]);
      segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(
        scene.key
      );
      await scene.goTo(slice);
      await scene.settle(6);

      const { z } = scene.at();
      const shownAt = (point) =>
        scene.nameOfColor(scene.pixelAt([...point, z]));

      expect([shownAt(scene.LABEL), shownAt(scene.BLANK)]).toEqual([slice, 4]);
      expect([scene.pickAt(scene.LABEL), scene.pickAt(scene.BLANK)]).toEqual([
        slice + 1,
        5,
      ]);
      await scene.goTo(2);
      expect([shownAt(scene.LABEL), scene.pickAt(scene.BLANK)]).toEqual([
        2,
        undefined,
      ]);
    }
  );
});

describe('A mask on an image that lies beside the others', () => {
  // The volume of the series draws the image in line with the others.
  it.each([
    ['all'],
    ['every second slice'],
    ['one slice'],
    ['a run of slices'],
  ])(
    'lies where the reconstruction draws that image, for a mask of %s',
    async (cover) => {
      await open({ cover, over: 'own', pane: 'volume', shift: 16 });

      const errors = [];

      for (const slice of [1, 2, 3]) {
        await scene.goTo(slice);
        errors.push(...(await findErrors()));
      }
      expect(errors).toEqual([]);
    }
  );
});

describe('A mask whose layer names an image that is not there', () => {
  // The mask image itself still knows the image that it is made on.
  it.each([
    [{ over: 'own', pane: 'images' }],
    [{ over: 'own', pane: 'volume' }],
    [{ over: 'own', pane: 'volume', shift: 16 }],
    [{ over: 'ct', pane: 'volume' }],
    [{ over: 'ct+pt', pane: 'images' }],
    [{ kind: 'gap', over: 'ct', pane: 'images' }],
    [{ over: 'ct', pane: 'volume', isListed: false }],
  ])('shows each mask image on its image: %j', async (options) => {
    await open({ ...options, isFirstLost: true });

    const errors = [];

    for (const slice of [0, 1, 2, 3]) {
      await scene.goTo(slice);
      errors.push(...(await findErrors()));
    }
    expect(errors).toEqual([]);
  });
});

describe('On a plane in the middle between two slices of the mask', () => {
  // The rounding of a file turns the plane by less than a part of a pixel. The
  // pane shows one slice all the same.
  it.each([
    ['even', 1, 'ct', 0],
    ['even', 1, 'own', 0.0006],
    ['even', 3, 'ct', -0.0006],
    ['even', 3, 'ct+pt', 0.0006],
    ['gap', 1, 'ct', 0.0006],
  ])(
    'the whole pane has one slice: %s, %i time points, over %s, turned by %d degrees',
    async (kind, times, over, turn) => {
      await open({ kind, times, over, pane: 'volume' });

      const errors = [];
      const rows = [20, 76, 104];
      const angle = (turn * Math.PI) / 180;
      const tools = ['circle', 'RectangleScissor'];
      const orientation = {
        viewPlaneNormal: [0, -Math.sin(angle), -Math.cos(angle)],
        viewUp: [0, -Math.cos(angle), Math.sin(angle)],
      };

      // The CT alone has no intensities for a mask of several time points.
      if (times === 1) tools.push('threshold');
      scene.masks.forEach((mask, m) =>
        rows.forEach((y) => paintLabel(mask, m, [34, y]))
      );

      for (const z of [7.5, 27.5 - 1e-6, 32.5]) {
        await scene.goToPlane(z, { time: times, orientation });

        const shown = rows.map((y) =>
          scene.nameOfColor(scene.pixelAt([34, y, z]))
        );
        const picked = rows.map((y) => scene.pickAt([34, y]) - 1);

        for (const tool of tools) {
          const written = rows.map((y) => {
            const change = scene.stroke(tool, [90, y]).written;

            history.undo();

            return change.join();
          });

          if (new Set([...shown, ...picked, ...written].map(String)).size !== 1)
            errors.push(
              `${z} mm, ${tool}: shows ${shown}, picks ${picked}, writes ${written}`
            );
        }
      }
      expect(errors).toEqual([]);
    }
  );
});

describe('A mask that shows nothing at first', () => {
  const turnedBy = (degrees) => {
    const angle = (degrees * Math.PI) / 180;

    return {
      viewPlaneNormal: [0, -Math.sin(angle), -Math.cos(angle)],
      viewUp: [0, -Math.cos(angle), Math.sin(angle)],
    };
  };

  // The pane goes to the time point of the mask on a plane across its images,
  // and turns back.
  it.each([
    ['gap', 'own'],
    ['irregular', 'ct+pt'],
    ['irregular', 'ct'],
  ])(
    'shows as soon as the plane is along its images: %s PET, %s',
    async (kind, over) => {
      await open({
        kind,
        times: 3,
        cover: 'time points 2 and 3',
        over,
        pane: 'volume',
      });

      const errors = [];

      await scene.goToPlane(5, { time: 2, orientation: turnedBy(5) });
      expect(scene.shown()).toBeNull();
      expect(scene.picked()).toBeNull();
      for (const z of [scene.places()[0], 5]) {
        await scene.goToPlane(z, { time: 2, orientation: turnedBy(0) });
        errors.push(...(await findErrors()));
      }
      expect(errors).toEqual([]);
    }
  );
});

describe('Every tool that edits', () => {
  it.each([
    [{ cover: 'every second slice', over: 'own', pane: 'images' }],
    [{ cover: 'every second slice', over: 'ct', pane: 'volume' }],
    [{ kind: 'drift', over: 'own', pane: 'images' }],
    [{ kind: 'gap', times: 3, over: 'ct+pt', pane: 'volume' }],
  ])(
    'changes the mask image that shows, and else none: %j',
    async (options) => {
      await open(options);

      for (const slice of [1, 2]) {
        await scene.goTo(slice, 1);

        const want = scene.truth();

        for (const tool of [
          'circle',
          'erase',
          'threshold',
          'PaintFill',
          'RectangleScissor',
        ]) {
          const { written, refused } = scene.stroke(
            tool,
            tool === 'erase' ? scene.LABEL : scene.BLANK
          );

          expect([tool, slice, written, refused]).toEqual([
            tool,
            slice,
            want === null ? [] : [want],
            want === null ? ['representation'] : [],
          ]);
          await scene.settle(1);
          while (history.canUndo) history.undo();
        }
      }
    }
  );

  it.each([
    [{ cover: 'every second slice', over: 'own', pane: 'images' }],
    [{ cover: 'every second slice', over: 'own', pane: 'volume' }],
    [{ kind: 'drift', over: 'own', pane: 'images' }],
  ])(
    'by regions starts on the mask image of the image on display: %j',
    async (options) => {
      await open(options);

      for (const slice of [1, 2]) {
        await scene.goTo(slice);

        const want = scene.truth();
        const isOnImage = options.pane === 'images' && want !== null;
        const tool = scene.toolOf('RegionSegment');

        scene.refused.length = 0;
        expect(await scene.press('RegionSegment').isDown).toBe(isOnImage);
        expect(scene.refused).toEqual(isOnImage ? [] : ['noTarget']);
        if (isOnImage)
          expect(tool.growCutData.segmentation).toMatchObject({
            imageId: scene.masks[want].imageId,
            referencedImageId: scene.imageIds[slice],
          });
        tool.growCutData = null;
      }
    }
  );

  it.each([
    // A radius of 9 mm reaches into the voxels of two slices on each side.
    [{ over: 'own', pane: 'images' }, 2, [0, 1, 2, 3, 4]],
    // Images that are placed one by one have no depth, and none lies in the gap.
    [{ over: 'own', pane: 'images', kind: 'gap' }, 2, [1, 2]],
    [{ over: 'ct', pane: 'volume', kind: 'gap', times: 3 }, 2, [7, 8]],
    [{ over: 'own', pane: 'volume', cover: 'every second slice' }, 2, [1]],
    [{ over: 'own', pane: 'volume', cover: 'every second slice' }, 1, []],
  ])(
    'in 3D stays on the slices that its shape covers: %j on slice %i',
    async (options, slice, covered) => {
      await open(options);
      await scene.goTo(slice, options.times ? 2 : 1);
      expect(scene.stroke('sphere').written).toEqual(covered);
    }
  );
});

describe('The answer stays right', () => {
  it.each([
    [{ cover: 'two slices', over: 'own', pane: 'images' }, 4],
    [{ cover: 'two slices', over: 'own', pane: 'volume' }, 4],
    [{ cover: 'two slices', over: 'ct', pane: 'volume' }, 4],
    [{ cover: 'a run of slices', over: 'ct+pt', pane: 'images' }, 5],
  ])('as a mask image is added and removed: %j', async (options, slice) => {
    await open(options);
    await scene.goTo(slice);
    expect(await findErrors(null)).toEqual([]);

    const { labelmaps } = segmentation.state.getSegmentation(scene.key)
      .representationData.Labelmap;
    const [layer] = Object.values(labelmaps);
    const { masks } = scene;
    const [added] = imageLoader.createAndCacheDerivedLabelmapImages([
      scene.imageIds[slice],
    ]);
    const tell = async () => {
      segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(
        scene.key
      );
      await scene.settle(5);
    };

    paintLabel(added, masks.length);
    masks.push(added);
    scene.covered.push(slice);
    layer.imageIds.push(added.imageId);
    layer.referencedImageIds.push(scene.imageIds[slice]);
    await tell();
    expect(await findErrors(masks.length - 1)).toEqual([]);

    layer.imageIds.pop();
    layer.referencedImageIds.pop();
    await tell();
    expect(await findErrors(null)).toEqual([]);
  });

  it.each([
    [{ over: 'own', pane: 'images' }, 'slice'],
    [{ over: 'own', pane: 'volume', times: 3 }, 'time'],
    [{ over: 'ct', pane: 'volume', kind: 'gap' }, 'slice'],
    [{ over: 'ct+pt', pane: 'images', kind: 'gap', times: 3 }, 'time'],
  ])(
    'during a stroke, which shows, and as the pane goes to another %s: %j',
    async (options, change) => {
      await open(options);
      await scene.goTo(1);

      const from = scene.truth();
      const before = scene.read();
      const drag = scene.press('circle');

      drag.move(0, 0);
      await scene.settle();
      expect(scene.showsStroke()).toBe(true);
      expect(scene.differing(before, scene.read())).toEqual([]);

      await (change === 'slice' ? scene.goTo(2, 1) : scene.goTo(1, 2));

      const to = scene.truth();

      drag.move(20, 0);
      drag.release(20, 0);
      await scene.settle();

      const written = scene.differing(before, scene.read());

      expect(written).toContain(from);
      expect(written.filter((m) => m !== from && m !== to)).toEqual([]);
      expect(scene.shown()).toBe(to);
      expect(history.undo()).toBe(true);
      expect(history.canUndo).toBe(false);
      expect(scene.differing(before, scene.read())).toEqual([]);
    }
  );

  it.each([['even'], ['gap']])(
    'over the CT alone, as the playback of the %s PET passes a time point without a mask',
    async (kind) => {
      await open({
        kind,
        times: 3,
        cover: 'time points 2 and 3',
        over: 'ct',
        pane: 'images',
      });
      // Another pane plays the PET.
      await volumeLoader.createAndCacheVolume(scene.volumeId, {
        imageIds: scene.imageIds,
      });

      const errors = [];

      for (const time of [1, 2, 3, 1, 2]) {
        await scene.goTo(1, time, { isShared: true });
        errors.push(...(await findErrors()));
      }
      expect(errors).toEqual([]);
    }
  );
});

describe('Where the answer is none', () => {
  /** What shows, and what is found, along the slices of a sagittal pane. */
  async function readAcross() {
    scene.viewport.setViewState({
      orientation: SAGITTAL,
      slice: { kind: 'volumePoint', sliceWorldPoint: [34, 34, 17] },
    });
    await scene.settle(6);

    return scene.images.map(({ place }) => {
      const world = [scene.LABEL[0], scene.LABEL[1], place];
      const segment = toolUtilities.segmentation.getSegmentIndexAtWorldPoint(
        scene.key,
        world,
        { viewport: scene.viewport }
      );

      return [
        scene.nameOfColor(scene.pixelAt(world)),
        segment ? segment - 1 : null,
      ];
    });
  }

  it.each([
    ['all', (slice) => slice],
    [
      'a run of slices',
      (slice) => (slice >= 2 && slice <= 4 ? slice - 2 : null),
    ],
    // No volume has these images as its slices, so they show on their own only.
    ['every second slice', () => null],
  ])(
    'a plane across the images shows the mask of each slice, for a mask of %s',
    async (cover, maskOf) => {
      await open({ cover, over: 'own', pane: 'volume' });

      const rows = await readAcross();

      // The first and the last slice lie on the edge of the picture.
      expect(rows.slice(1, -1)).toEqual(
        scene.images.slice(1, -1).map(({ slice }) => {
          const m = maskOf(slice);

          return [m, m];
        })
      );
    }
  );

  it.each([
    ['every second slice', 'even'],
    ['all', 'gap'],
    ['all', 'even'],
  ])(
    'a slab finds and changes only what it draws, for a mask of %s of the %s PET over a CT',
    async (cover, kind) => {
      await open({ cover, kind, over: 'ct', pane: 'volume' });
      scene.viewport.setDisplaySetAppearance({
        slabThickness: 6,
        blendMode: Enums.BlendModes.MAXIMUM_INTENSITY_BLEND,
      });
      await scene.goTo(2);
      await scene.settle(6);

      const { written } = scene.stroke();

      expect([scene.shown() !== null, scene.picked() !== null]).toEqual(
        written.length ? [true, true] : [false, false]
      );
      expect(written).toEqual(cover === 'all' && kind === 'even' ? [2] : []);
    }
  );

  it.each([
    ['all', 1, 1],
    // The slices are 5 mm thick and 10 mm apart. One can lie in between.
    ['every second slice', 1, null],
    ['every second slice', 2, 1],
  ])(
    'a series that nothing names shows a mask of %s within its slices, on slice %i',
    async (cover, slice, want) => {
      await open({ cover, over: 'ct', pane: 'images', isListed: false });
      await scene.goTo(slice);
      expect(await findErrors(want)).toEqual([]);
    }
  );
});

describe('On any plane', () => {
  it('the pointer finds what shows, and a stroke changes no other image', async () => {
    let seed = Number(process.env.SHOWN_MASK_SEED ?? 1) * 7919 + 13;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const pick = (list) => list[Math.floor(random() * list.length)];
    const errors = [];

    for (let round = 0; round < (RUNS_ALL ? 120 : 12); round++) {
      const times = pick([1, 3]);
      const options = {
        kind: pick([
          'even',
          'gap',
          'irregular',
          ...(times === 1 ? ['drift'] : []),
        ]),
        times,
        cover: pick(times === 1 ? COVERS_3D : COVERS_4D),
        over: pick(['own', 'ct+pt', 'ct']),
        pane: 'volume',
        beside: pick([0, 1.5, 2.5]),
      };

      await open(options);

      for (let step = 0; step < 4; step++) {
        const angle = (pick([0, 0.0006, 0.2, 1]) * Math.PI) / 180;
        const [sin, cos] = [Math.sin(angle), Math.cos(angle)];
        const z = pick([2.5 * Math.floor(random() * 14), 36 * random()]);

        await scene.goToPlane(z, {
          time: 1 + Math.floor(random() * times),
          orientation: angle
            ? { viewPlaneNormal: [0, -sin, -cos], viewUp: [0, -cos, sin] }
            : AXIAL,
        });

        const { focalPoint, viewPlaneNormal: n } = scene.viewport
          .getResolvedView()
          .toICamera();
        const onPlane = ([x, y]) => [
          x,
          y,
          focalPoint[2] -
            ((x - focalPoint[0]) * n[0] + (y - focalPoint[1]) * n[1]) / n[2],
        ];
        const world = onPlane(scene.LABEL);
        const shown = scene.nameOfColor(scene.pixelAt(world));
        const segment = toolUtilities.segmentation.getSegmentIndexAtWorldPoint(
          scene.key,
          world,
          { viewport: scene.viewport }
        );
        const { written } = scene.stroke();

        await scene.settle(1);

        const isWrong =
          shown !== (segment ? segment - 1 : null) ||
          (angle < 1e-4 && written.join() !== (shown ?? '').toString());

        if (isWrong)
          errors.push(
            `${JSON.stringify(options)} at ${z.toFixed(2)} mm: shows ${shown}, finds ${segment - 1}, writes ${written}`
          );
        while (history.canUndo) history.undo();
        await scene.settle(1);
      }
      scene.close();
      scene = undefined;
      cache.purgeCache();
    }

    expect(errors).toEqual([]);
  }, 200000);
});
