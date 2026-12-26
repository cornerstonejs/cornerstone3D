import { describe, expect, it, jest } from '@jest/globals';

import RequestType from '../src/enums/RequestType';
import { RequestPoolManager } from '../src/requestPool/requestPoolManager';

const { Interaction, Thumbnail, Prefetch } = RequestType;

/** Lets the pool send what waits. It takes a timer for each request that ends. */
async function settle() {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve));
  }
}

/**
 * The pool leaves a failed request to the one who asked for it. Here nobody
 * did, and an unhandled rejection would fail the test.
 */
class LeftAlone extends Promise {
  finally(callback) {
    const ended = super.finally(callback);

    ended.catch(() => undefined);
    return ended;
  }
}

/**
 * A pool with a limit for each type, whose requests run until the test ends
 * them. `sent` has their names in the order in which they started.
 */
function createPool({ interaction = 2, thumbnail = 2, prefetch = 2 } = {}) {
  const pool = new RequestPoolManager();
  const sent = [];
  const running = new Map();

  pool.grabDelay = 0;
  pool.setMaxSimultaneousRequests(Interaction, interaction);
  pool.setMaxSimultaneousRequests(Thumbnail, thumbnail);
  pool.setMaxSimultaneousRequests(Prefetch, prefetch);

  return {
    pool,
    sent,
    running,
    add(
      name,
      { type = Prefetch, priority, details, onRemoved, whenSent } = {}
    ) {
      pool.addRequest(
        () => {
          sent.push(name);
          whenSent?.();
          return new LeftAlone((resolve, reject) =>
            running.set(name, { resolve, reject })
          );
        },
        type,
        { imageId: name, ...details },
        priority,
        onRemoved
      );
    },
    async end(name, how = 'resolve') {
      running.get(name)[how]();
      running.delete(name);
      await settle();
    },
    waiting: () =>
      Object.values(pool.getRequestPool())
        .flatMap((requestsByPriority) => Object.values(requestsByPriority))
        .flat()
        .map(({ additionalDetails }) => additionalDetails.imageId),
  };
}

describe('the limit of a request pool', () => {
  it('holds for each type, and every waiting request goes in its turn', async () => {
    const { add, end, running, sent } = createPool({ thumbnail: 1 });

    ['a', 'b', 'c', 'd'].forEach((name) => add(name));
    ['x', 'y'].forEach((name) => add(name, { type: Thumbnail }));
    expect(sent).toEqual(['a', 'b', 'x']);

    await end('b');
    expect(sent).toEqual(['a', 'b', 'x', 'c']);
    await end('x');
    await end('a');
    expect(sent).toEqual(['a', 'b', 'x', 'c', 'y', 'd']);
    expect([...running.keys()]).toEqual(['c', 'y', 'd']);
  });

  // A place that is lost stops the pool, and one that is given back twice lets
  // it run over its limit. Each request takes the only place in its turn.
  it('is the same after requests that failed, threw or gave no promise', async () => {
    const { add, end, pool, sent } = createPool({ prefetch: 1 });

    add('fails');
    pool.addRequest(() => {
      throw new Error('threw');
    }, Prefetch);
    pool.addRequest(() => undefined, Prefetch);
    ['a', 'b', 'c'].forEach((name) => add(name));

    await end('fails', 'reject');
    expect(sent).toEqual(['fails', 'a']);
    await end('a');
    expect(sent).toEqual(['fails', 'a', 'b']);
  });

  // The running requests ended without a look at the queue, and what waited
  // stayed there until the next request was added.
  it('can become lower than the number of requests that run', async () => {
    const { add, end, pool, sent } = createPool({ prefetch: 4 });

    ['a', 'b', 'c'].forEach((name) => add(name));
    pool.setMaxSimultaneousRequests(Prefetch, 1);
    ['d', 'e'].forEach((name) => add(name));

    await end('a');
    await end('b');
    expect(sent).toEqual(['a', 'b', 'c']);
    await end('c');
    expect(sent).toEqual(['a', 'b', 'c', 'd']);
    await end('d');
    expect(sent).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  // An application can ask for the next images in a hook of a request.
  it('holds when a request asks for others while it is sent', async () => {
    const { add, end, running, sent } = createPool({ prefetch: 2 });

    add('a', { whenSent: () => ['x', 'y'].forEach((name) => add(name)) });
    ['b', 'c'].forEach((name) => add(name));
    expect(running.size).toBe(2);
    expect(sent).toEqual(['a', 'x']);

    for (const name of ['a', 'x', 'y', 'b', 'c']) {
      expect(running.size).toBeLessThanOrEqual(2);
      await end(name);
    }
    expect(sent).toEqual(['a', 'x', 'y', 'b', 'c']);
  });

  // The pool went to sleep after the background request, which was the last of
  // its type, and the second image of the user never came.
  it('goes on when a request asks for others of another type', async () => {
    const { add, end, sent } = createPool({ interaction: 1 });

    add('background', {
      whenSent: () =>
        ['next', 'after'].forEach((name) => add(name, { type: Interaction })),
    });
    expect(sent).toEqual(['background', 'next']);

    await end('next');
    expect(sent).toEqual(['background', 'next', 'after']);
  });
});

describe('a request that is taken out of the pool', () => {
  const remove = {
    filterRequests: (pool, name) =>
      pool.filterRequests(
        ({ additionalDetails }) => additionalDetails.imageId !== name
      ),
    clearRequestStack: (pool) => pool.clearRequestStack(Prefetch),
  };

  it.each(Object.keys(remove))(
    'tells the one who asked for it, once: %s',
    async (how) => {
      const { add, end, pool, sent } = createPool({ prefetch: 1 });
      const onRemoved = { a: jest.fn(), b: jest.fn(), other: jest.fn() };

      add('a', { onRemoved: onRemoved.a });
      add('b', { onRemoved: onRemoved.b, priority: 5 });
      add('other', { type: Thumbnail, onRemoved: onRemoved.other });

      remove[how](pool, 'b');
      remove[how](pool, 'b');
      await end('a');

      // The ones that were sent stay, and so do other types.
      expect(sent).toEqual(['a', 'other']);
      expect(onRemoved.a).not.toHaveBeenCalled();
      expect(onRemoved.b).toHaveBeenCalledTimes(1);
      expect(onRemoved.other).not.toHaveBeenCalled();
    }
  );

  it.each(Object.keys(remove))(
    'can be asked for again at once: %s',
    async (how) => {
      const { add, end, pool, sent } = createPool({ prefetch: 1 });

      add('a');
      add('b', { onRemoved: () => add('b') });
      remove[how](pool, 'b');
      await end('a');

      expect(sent).toEqual(['a', 'b']);
    }
  );
});

describe('an image that the user waits for', () => {
  it('passes the waiting requests, with a place of its own', async () => {
    const { add, end, pool, sent } = createPool();

    ['a', 'b', 'c', 'd', 'e'].forEach((name) => add(name));
    expect(sent).toEqual(['a', 'b']);

    pool.moveToInteraction('d');
    expect(sent).toEqual(['a', 'b', 'd']);

    // The place of a background request stays with the background requests.
    await end('d');
    expect(sent).toEqual(['a', 'b', 'd']);
    await end('a');
    await end('b');
    expect(sent).toEqual(['a', 'b', 'd', 'c', 'e']);
  });

  it('waits like a new request of the user when their places are taken', async () => {
    const { add, end, pool, sent, waiting } = createPool({ interaction: 1 });

    ['a', 'b', 'c'].forEach((name) => add(name));
    add('shown', { type: Interaction, priority: 5 });
    add('next', { type: Interaction, priority: 5 });
    add('less urgent', { type: Interaction, priority: 6 });
    pool.moveToInteraction('c', undefined, 5);

    expect(sent).toEqual(['a', 'b', 'shown']);
    expect(waiting()).toEqual(['next', 'c', 'less urgent']);

    for (const name of ['shown', 'next', 'c']) {
      await end(name);
    }
    expect(sent.slice(3)).toEqual(['next', 'c', 'less urgent']);
  });

  it.each([
    ['at a better priority', 1, ['c', 'b', 'd']],
    ['at the same priority, before others', 5, ['b', 'c', 'd']],
    ['at a priority that is not given', undefined, ['b', 'c', 'd']],
    ['at a worse priority', 7, ['b', 'c', 'd']],
  ])(
    'never goes back when it waits as one of the user: asked for %s',
    async (_, priority, order) => {
      const { add, pool, waiting } = createPool({ interaction: 1 });

      ['a', 'b', 'c', 'd'].forEach((name) =>
        add(name, { type: Interaction, priority: 5 })
      );
      pool.moveToInteraction('c', undefined, priority);

      expect(waiting()).toEqual(order);
    }
  );

  it('keeps the priority of its request when the user gives none', () => {
    const { add, pool, waiting } = createPool({ interaction: 0, prefetch: 0 });

    add('soon', { type: Interaction, priority: 6 });
    add('later', { type: Interaction, priority: 8 });
    add('c', { priority: 7 });
    pool.moveToInteraction('c');

    expect(waiting()).toEqual(['soon', 'c', 'later']);
  });

  // After it left the cache, the first request of an image still waits when
  // another one is made. The user gets the image of the second.
  it('comes with each of its requests, whatever their type and priority', () => {
    const { add, pool, sent } = createPool({ interaction: 9, prefetch: 1 });
    const again = (type, priority) =>
      add(`${type} ${priority}`, {
        type,
        priority,
        details: { imageId: 'twice' },
      });

    ['a', 'b'].forEach((name) => add(name));
    add('thumbnail', { type: Thumbnail });
    add('thumbnail', { type: Thumbnail });
    again(Prefetch, 0);
    again(Prefetch, 5);
    again(Thumbnail, 0);
    expect(sent).toEqual(['a', 'thumbnail', 'thumbnail']);

    pool.moveToInteraction('twice');

    expect(sent.slice(3)).toEqual(['thumbnail 0', 'prefetch 0', 'prefetch 5']);
  });

  it('is not sent again when its request runs, or when it has none', () => {
    const { add, pool, sent } = createPool();

    ['a', 'b', 'c'].forEach((name) => add(name));
    // An application can leave out the details.
    pool.addRequest(() => undefined, Prefetch);
    pool.moveToInteraction('a');
    pool.moveToInteraction('unknown');

    expect(sent).toEqual(['a', 'b']);
    expect(pool.getRequestPool()[Interaction][0]).toEqual([]);
    expect(pool.getRequestPool()[Prefetch][0]).toHaveLength(2);
  });

  // The volume that asked first closes, and the user still waits.
  it('stays when the requests of the background load are removed', () => {
    const { add, pool, waiting } = createPool({ interaction: 0, prefetch: 0 });
    const onRemoved = jest.fn();
    const details = { volumeId: 'volume' };

    ['a', 'b', 'c'].forEach((name) => add(name, { details, onRemoved }));
    pool.moveToInteraction('b', { imageIdIndex: 1 }, 5);
    pool.filterRequests(
      ({ additionalDetails }) => additionalDetails.volumeId !== 'volume'
    );

    expect(waiting()).toEqual(['b']);
    expect(onRemoved).toHaveBeenCalledTimes(2);
    expect(pool.getRequestPool()[Interaction][5]).toEqual([
      expect.objectContaining({
        type: Interaction,
        additionalDetails: { imageId: 'b', imageIdIndex: 1 },
      }),
    ]);

    // The removal of the image itself still finds it.
    pool.filterRequests(
      ({ additionalDetails }) => additionalDetails.imageId !== 'b'
    );
    expect(waiting()).toEqual([]);
    expect(onRemoved).toHaveBeenCalledTimes(3);
  });
});
