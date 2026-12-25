import { describe, expect, it } from '@jest/globals';
import ProgressiveIterator from '../src/utilities/ProgressiveIterator';

const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Reads an iterator as a decoder does, which is busy with each value for a
 * while, and gives what it got and how the iteration ended.
 */
async function read(iterator, busy = 20) {
  const values = [];
  const ended = (async () => {
    try {
      for await (const value of iterator) {
        values.push(value);
        await wait(busy);
      }
      return 'complete';
    } catch (error) {
      return error.message;
    }
  })();

  return {
    values,
    // Long enough for a busy machine that stands still for a moment.
    end: await Promise.race([ended, wait(3000).then(() => 'still waiting')]),
  };
}

const lost = new Error('connection lost');

describe('A ProgressiveIterator whose source fails', () => {
  // The consumer got the last partial value once more, as the final one.
  it('fails a consumer that is busy with a partial value', async () => {
    const iterator = new ProgressiveIterator();
    iterator.generate(async (it, reject) => {
      it.add('part');
      await wait(5);
      reject(lost);
    });
    const done = expect(iterator.getDonePromise()).rejects.toBe(lost);

    expect(await read(iterator)).toEqual({
      values: ['part'],
      end: 'connection lost',
    });
    await done;
  });

  it('fails a busy consumer when the source throws', async () => {
    const iterator = new ProgressiveIterator();
    iterator.generate(async (it) => {
      it.add('part');
      await wait(5);
      throw lost;
    });

    expect(await read(iterator)).toEqual({
      values: ['part'],
      end: 'connection lost',
    });
  });

  it('fails a consumer that waits for the next value', async () => {
    const iterator = new ProgressiveIterator();
    iterator.generate(async (it, reject) => {
      it.add('part');
      await wait(40);
      reject(lost);
    });

    expect(await read(iterator, 0)).toEqual({
      values: ['part'],
      end: 'connection lost',
    });
  });

  it('fails a consumer that comes after the failure', async () => {
    const iterator = new ProgressiveIterator();
    await iterator.generate(async (it, reject) => {
      it.add('part');
      reject(lost);
    });

    expect(await read(iterator)).toEqual({
      values: [],
      end: 'connection lost',
    });
    await expect(iterator.getDonePromise()).rejects.toBe(lost);
    await expect(iterator.getNextPromise()).rejects.toBe(lost);
  });
});

describe('A ProgressiveIterator whose source ends', () => {
  it('gives the final value to a busy consumer', async () => {
    const iterator = new ProgressiveIterator();
    iterator.generate(async (it) => {
      it.add('part');
      await wait(5);
      it.add('whole', true);
    });

    expect(await read(iterator)).toEqual({
      values: ['part', 'whole'],
      end: 'complete',
    });
  });

  it('keeps the final value when the source fails after it', async () => {
    const iterator = new ProgressiveIterator();
    iterator.generate(async (it, reject) => {
      it.add('part');
      await wait(5);
      it.add('whole', true);
      reject(lost);
    });

    expect(await read(iterator)).toEqual({
      values: ['part', 'whole'],
      end: 'complete',
    });
    await expect(iterator.getDonePromise()).resolves.toBe('whole');
  });

  it('ends with the last value of a source that marks none as final', async () => {
    const iterator = new ProgressiveIterator();
    iterator.generate(async (it) => {
      it.add('part');
      await wait(5);
    });

    expect((await read(iterator)).end).toBe('complete');
    await expect(iterator.getDonePromise()).resolves.toBe('part');
  });
});
