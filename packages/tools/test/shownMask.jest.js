import { volumeLoader } from '@cornerstonejs/core';
import { history, openShownMaskScene } from './shownMaskScene';

/**
 * What the picture shows of a mask, what the pointer finds and what a stroke
 * changes are compared with each other and with what the places of the images
 * say. Every voxel of every mask image is compared before and after a stroke.
 */
let scene;

afterEach(() => {
  scene?.close();
  scene = undefined;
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

describe('The answer stays right', () => {
  it('over the CT alone, as the playback of the PET passes a time point without a mask', async () => {
    await open({
      kind: 'even',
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
  });

  it.each([
    ['even', 'ct', 'images'],
    ['gap', 'ct', 'volume'],
    ['gap', 'ct+pt', 'images'],
  ])(
    'as the view goes to a time point without a mask and back: %s PET, %s, %s',
    async (kind, over, pane) => {
      await open({ kind, times: 3, cover: 'time points 2 and 3', over, pane });

      const errors = [];

      for (const time of [1, 2, 3, 1, 2]) {
        await scene.goTo(1, time);
        errors.push(...(await findErrors()));
      }
      expect(errors).toEqual([]);
    }
  );
});
