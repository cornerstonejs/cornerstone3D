import { getWebWorkerManager } from '@cornerstonejs/core';
import decodeImageFrame from '../imageLoader/decodeImageFrame';

// The options of an image go to the decode worker, and a function in them
// cannot: postMessage throws a DataCloneError, and no image arrives.
describe('the options of a decode task', () => {
  const executeTask = jest.spyOn(getWebWorkerManager(), 'executeTask');

  beforeEach(() => {
    executeTask.mockImplementation(async (_worker, _method, args) =>
      structuredClone(args)
    );
  });

  afterAll(() => executeTask.mockRestore());

  it.each(['chunkSize', 'initialChunkSize', 'minChunkSize'])(
    'leave a %s callback on the page',
    async (name) => {
      const options = {
        retrieveOptions: { streaming: true, [name]: () => 65536 },
        targetBuffer: { type: 'Uint16Array' },
      };

      const task = await decodeImageFrame(
        { rows: 1, columns: 2 },
        '1.2.840.10008.1.2.1',
        new Uint8Array(4),
        undefined,
        options,
        {}
      );

      expect(task).toMatchObject({
        options: { targetBuffer: options.targetBuffer },
      });
      // The next chunk of the same request still reads the callback.
      expect(options.retrieveOptions[name]).toEqual(expect.any(Function));
    }
  );
});
