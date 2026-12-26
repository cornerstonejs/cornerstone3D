import fileManager from '../imageLoader/wadouri/fileManager';
import loadFileRequest from '../imageLoader/wadouri/loadFileRequest';

// The metadata, the calibration, the cached image and the annotations of a file
// are kept by its image id, so the id has to name one file for good.

const file = (text: string) => new Blob([text]);
const indexOf = (imageId: string) => Number(imageId.split(':')[1]);
const read = async (imageId: string) =>
  new TextDecoder().decode(await loadFileRequest(imageId));

afterEach(() => fileManager.purge());

it('gives every file an id of its own', async () => {
  const [a, b] = ['a', 'b'].map((text) => fileManager.add(file(text)));

  expect(a).toMatch(/^dicomfile:\d+$/);
  expect(b).not.toBe(a);
  expect(await read(a)).toBe('a');
  expect(await read(b)).toBe('b');
});

it.each([
  ['purge', () => fileManager.purge()],
  ['remove', (imageId: string) => fileManager.remove(indexOf(imageId))],
])('never gives an id again after %s', async (_name, forget) => {
  const earlier = fileManager.add(file('earlier'));
  forget(earlier);
  const later = fileManager.add(file('later'));

  expect(later).not.toBe(earlier);
  expect(fileManager.get(indexOf(earlier))).toBeUndefined();
  await expect(loadFileRequest(earlier)).rejects.toThrow(earlier);
  expect(await read(later)).toBe('later');
});

it('keeps the other files when one is removed', async () => {
  const [a, b] = ['a', 'b'].map((text) => fileManager.add(file(text)));
  fileManager.remove(indexOf(a));

  expect(await read(b)).toBe('b');
});
