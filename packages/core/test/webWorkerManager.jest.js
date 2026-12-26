import CentralizedWorkerManager from '../src/webWorkerManager/webWorkerManager';

jest.mock('comlink', () => ({
  wrap: (worker) => worker.api,
  proxy: (callback) => callback,
  releaseProxy: 'releaseProxy',
}));

/**
 * A stand-in worker whose `run` method answers after `delay` ms, and which
 * says whether it was terminated.
 */
function createWorker(created) {
  const worker = Object.assign(new EventTarget(), {
    terminated: false,
    terminate: jest.fn(() => {
      worker.terminated = true;
    }),
    api: {
      releaseProxy: jest.fn(),
      run: ({ delay }) =>
        new Promise((resolve) => setTimeout(() => resolve(delay), delay)),
    },
  });

  created.push(worker);

  return worker;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('Worker failures', () => {
  it.each(['messageerror', 'error'])(
    'rejects all pending calls on %s once and frees the slot for the next task',
    async (type) => {
      const manager = new CentralizedWorkerManager();
      const workers = [];
      manager.registerWorker('compute', () => createWorker(workers));
      const results = Promise.allSettled([
        manager.executeTask('compute', 'run', { delay: 300 }),
        manager.executeTask('compute', 'run', { delay: 300 }),
      ]);
      await sleep(2);
      expect(manager.workerRegistry.compute.loadCounters).toEqual([2]);
      const failed = workers[0];
      failed.dispatchEvent(new Event(type));
      const next = manager.executeTask('compute', 'run', { delay: 10 });
      failed.dispatchEvent(new Event('error'));
      const errors = await results;
      expect(errors.map((x) => x.status)).toEqual(['rejected', 'rejected']);
      expect(failed.terminate).toHaveBeenCalledTimes(1);
      expect(failed.api.releaseProxy).toHaveBeenCalledTimes(1);
      await expect(next).resolves.toBe(10);
      expect(workers).toHaveLength(2);
      expect(manager.workerRegistry.compute.loadCounters).toEqual([0]);
      expect(manager.workerRegistry.compute.processing).toBe(false);
    }
  );
  it('rejects startup failures and an unknown registration without stranding a request', async () => {
    const manager = new CentralizedWorkerManager();
    await expect(manager.executeTask('missing', 'run')).rejects.toThrow(
      'missing'
    );
    const workers = [];
    let starts = 0;
    manager.registerWorker('compute', () => {
      if (++starts === 1) throw new Error('failed to start');
      return createWorker(workers);
    });
    await expect(manager.executeTask('compute', 'run')).rejects.toThrow(
      'failed to start'
    );
    await expect(
      manager.executeTask('compute', 'run', { delay: 1 })
    ).resolves.toBe(1);
  });
  it('settles a running task on explicit replacement without touching the new worker', async () => {
    const manager = new CentralizedWorkerManager();
    const workers = [];
    manager.registerWorker('compute', () => createWorker(workers));
    const first = manager.executeTask('compute', 'run', { delay: 50 });
    await sleep(1);
    manager.registerWorker('compute', () => createWorker(workers), {
      overwrite: true,
    });
    const next = manager.executeTask('compute', 'run', { delay: 4 });
    await expect(first).rejects.toThrow(/terminated/i);
    await expect(next).resolves.toBe(4);
    expect(manager.workerRegistry.compute.loadCounters).toEqual([0]);
  });
});

describe('The web worker manager with several instances of a worker', () => {
  it('does not terminate an instance on idle while its first task runs', async () => {
    const manager = new CentralizedWorkerManager();
    const created = [];

    manager.registerWorker('pair', () => createWorker(created), {
      maxWorkerInstances: 2,
      autoTerminateOnIdle: { enabled: true, idleTimeThreshold: 20 },
    });

    const short = manager.executeTask('pair', 'run', { delay: 10 });
    const long = manager.executeTask('pair', 'run', { delay: 200 });

    await short;
    await sleep(100);

    expect(created[1].terminated).toBe(false);
    await expect(long).resolves.toBe(200);

    await sleep(100);
    expect(created.every((worker) => worker.terminated)).toBe(true);
    clearInterval(manager.workerRegistry.pair.idleCheckIntervalId);
  });

  it('does not terminate an instance on idle while it runs a task, when another instance finished one', async () => {
    const manager = new CentralizedWorkerManager();
    const created = [];

    manager.registerWorker('pair', () => createWorker(created), {
      maxWorkerInstances: 2,
      autoTerminateOnIdle: { enabled: true, idleTimeThreshold: 20 },
    });

    await Promise.all([
      manager.executeTask('pair', 'run', { delay: 5 }),
      manager.executeTask('pair', 'run', { delay: 5 }),
    ]);

    const long = manager.executeTask('pair', 'run', { delay: 200 });
    const short = manager.executeTask('pair', 'run', { delay: 10 });

    await short;
    await sleep(100);

    expect(created[0].terminated).toBe(false);
    await expect(long).resolves.toBe(200);
    clearInterval(manager.workerRegistry.pair.idleCheckIntervalId);
  });
});

/**
 * Registers a worker of three instances whose factory counts the instances
 * that it makes.
 */
function registerCountingWorker(manager, created, options = {}) {
  manager.registerWorker('three', () => createWorker(created), {
    maxWorkerInstances: 3,
    ...options,
  });
}

/** The index of the instance that a stand-in worker is, in creation order. */
function instanceIndexOf(manager, worker) {
  return manager.workerRegistry.three.nativeWorkers.indexOf(worker);
}

describe('The web worker manager makes and chooses instances', () => {
  it('makes no instance at registration and one for each task that runs at the same time', async () => {
    const manager = new CentralizedWorkerManager();
    const created = [];

    registerCountingWorker(manager, created);

    expect(created.length).toBe(0);

    await manager.executeTask('three', 'run', { delay: 5 });
    expect(created.length).toBe(1);

    await manager.executeTask('three', 'run', { delay: 5 });
    expect(created.length).toBe(1);

    await Promise.all([
      manager.executeTask('three', 'run', { delay: 20 }),
      manager.executeTask('three', 'run', { delay: 20 }),
    ]);
    expect(created.length).toBe(2);

    await Promise.all([
      manager.executeTask('three', 'run', { delay: 20 }),
      manager.executeTask('three', 'run', { delay: 20 }),
      manager.executeTask('three', 'run', { delay: 20 }),
    ]);
    expect(created.length).toBe(3);
    expect(manager.workerRegistry.three.instances.length).toBe(3);
  });

  it('reads the load of each instance by its own index after an instance before it was terminated', async () => {
    const manager = new CentralizedWorkerManager();
    const created = [];

    registerCountingWorker(manager, created);

    await Promise.all([
      manager.executeTask('three', 'run', { delay: 5 }),
      manager.executeTask('three', 'run', { delay: 5 }),
      manager.executeTask('three', 'run', { delay: 5 }),
    ]);
    expect(created.length).toBe(3);

    const [first, second, third] = created;

    manager.terminateWorkerInstance('three', instanceIndexOf(manager, first));

    const long = manager.executeTask('three', 'run', { delay: 200 });

    await sleep(10);

    const busyIndex = manager.workerRegistry.three.loadCounters.findIndex(
      (load) => load > 0
    );

    expect(manager.workerRegistry.three.nativeWorkers[busyIndex]).not.toBe(
      first
    );

    const next = manager.getNextWorkerAPI('three');

    expect(created.length).toBe(3);
    expect(next.index).not.toBe(busyIndex);
    expect([second, third]).toContain(
      manager.workerRegistry.three.nativeWorkers[next.index]
    );
    manager.workerRegistry.three.loadCounters[next.index]--;
    await long;
  });

  it('gives a task to an idle instance that exists before it makes another one', async () => {
    const manager = new CentralizedWorkerManager();
    const created = [];

    registerCountingWorker(manager, created);

    await Promise.all([
      manager.executeTask('three', 'run', { delay: 5 }),
      manager.executeTask('three', 'run', { delay: 5 }),
    ]);
    expect(created.length).toBe(2);

    manager.terminateWorkerInstance('three', 0);

    const next = manager.getNextWorkerAPI('three');

    expect(created.length).toBe(2);
    expect(next.index).toBe(1);
    expect(next.api).toBe(created[1].api);
    manager.workerRegistry.three.loadCounters[next.index]--;
  });

  it('gives a task to an idle instance and not to the first one while that one runs a task', async () => {
    const manager = new CentralizedWorkerManager();
    const created = [];

    registerCountingWorker(manager, created);

    await Promise.all([
      manager.executeTask('three', 'run', { delay: 5 }),
      manager.executeTask('three', 'run', { delay: 5 }),
    ]);

    const long = manager.executeTask('three', 'run', { delay: 200 });

    await sleep(10);
    expect(manager.workerRegistry.three.loadCounters[0]).toBe(1);

    const short = manager.executeTask('three', 'run', { delay: 5 });

    await sleep(1);
    expect(manager.workerRegistry.three.loadCounters).toEqual([1, 1, 0]);
    await expect(short).resolves.toBe(5);
    expect(created.length).toBe(2);
    await long;
  });

  it('makes every instance at registration when asked, and gives the first tasks to them', async () => {
    const manager = new CentralizedWorkerManager();
    const created = [];

    registerCountingWorker(manager, created, {
      createInstances: 'atRegistration',
    });

    expect(created.length).toBe(3);
    expect(
      manager.workerRegistry.three.instances.every(
        (instance) => instance !== null
      )
    ).toBe(true);

    await Promise.all([
      manager.executeTask('three', 'run', { delay: 20 }),
      manager.executeTask('three', 'run', { delay: 20 }),
      manager.executeTask('three', 'run', { delay: 20 }),
    ]);
    expect(created.length).toBe(3);
  });

  it('makes every instance of a warm pool in the first idle period, before the first task', async () => {
    const manager = new CentralizedWorkerManager();
    const created = [];

    registerCountingWorker(manager, created, { createInstances: 'whenIdle' });

    expect(created.length).toBe(0);

    await sleep(5);

    expect(created.length).toBe(3);

    await Promise.all([
      manager.executeTask('three', 'run', { delay: 20 }),
      manager.executeTask('three', 'run', { delay: 20 }),
      manager.executeTask('three', 'run', { delay: 20 }),
    ]);
    expect(created.length).toBe(3);
  });

  it('makes no instance of a lazy pool in an idle period', async () => {
    const manager = new CentralizedWorkerManager();
    const created = [];

    registerCountingWorker(manager, created);
    await sleep(5);

    expect(created.length).toBe(0);
    expect(manager.workerRegistry.three.instances).toEqual([null, null, null]);
  });

  it('gives a task that comes before the idle period an instance at once, and the idle period makes only the others', async () => {
    const manager = new CentralizedWorkerManager();
    const created = [];

    registerCountingWorker(manager, created, { createInstances: 'whenIdle' });

    const first = manager.executeTask('three', 'run', { delay: 1 });

    await Promise.resolve();
    expect(created.length).toBe(1);

    await expect(first).resolves.toBe(1);
    await sleep(5);

    expect(created.length).toBe(3);
    expect(new Set(manager.workerRegistry.three.nativeWorkers).size).toBe(3);
  });

  describe('ended before the first idle period', () => {
    let enterIdlePeriod;

    beforeEach(() => {
      const callbacks = [];

      globalThis.requestIdleCallback = (callback) => callbacks.push(callback);
      enterIdlePeriod = () => callbacks.splice(0).forEach((run) => run());
    });

    afterEach(() => {
      delete globalThis.requestIdleCallback;
    });

    const alive = (created) => created.filter((worker) => !worker.terminated);

    it('makes no instance after terminate()', () => {
      const manager = new CentralizedWorkerManager();
      const created = [];

      registerCountingWorker(manager, created, { createInstances: 'whenIdle' });
      manager.terminate('three');
      enterIdlePeriod();

      expect(created.length).toBe(0);
      expect(manager.workerRegistry.three.instances).toEqual([
        null,
        null,
        null,
      ]);
    });

    it('ends the instance of an early task and makes none of the others', async () => {
      const manager = new CentralizedWorkerManager();
      const created = [];

      registerCountingWorker(manager, created, { createInstances: 'whenIdle' });

      const early = manager.executeTask('three', 'run', { delay: 50 });

      await sleep(1);
      manager.terminate('three');
      enterIdlePeriod();

      await expect(early).rejects.toThrow(/terminated/i);
      expect(created.length).toBe(1);
      expect(alive(created)).toEqual([]);
    });

    it('still makes the one instance that a task after terminate() needs', async () => {
      const manager = new CentralizedWorkerManager();
      const created = [];

      registerCountingWorker(manager, created, { createInstances: 'whenIdle' });
      manager.terminate('three');

      await expect(
        manager.executeTask('three', 'run', { delay: 1 })
      ).resolves.toBe(1);
      enterIdlePeriod();

      expect(created.length).toBe(1);
      expect(alive(created).length).toBe(1);
    });

    it('makes only the instances that were not terminated one by one', () => {
      const manager = new CentralizedWorkerManager();
      const created = [];

      registerCountingWorker(manager, created, { createInstances: 'whenIdle' });
      manager.terminateWorkerInstance('three', 1);
      enterIdlePeriod();

      const { instances } = manager.workerRegistry.three;

      expect(created.length).toBe(2);
      expect(instances.map((instance) => instance !== null)).toEqual([
        true,
        false,
        true,
      ]);
    });

    it('makes only the instances of the registration that replaced another one', () => {
      const manager = new CentralizedWorkerManager();
      const replaced = [];
      const created = [];

      registerCountingWorker(manager, replaced, {
        createInstances: 'whenIdle',
      });
      registerCountingWorker(manager, created, {
        createInstances: 'whenIdle',
        overwrite: true,
      });
      enterIdlePeriod();

      expect(replaced.length).toBe(0);
      expect(created.length).toBe(3);
    });
  });

  it('terminates an idle instance and makes it again for the next task', async () => {
    const manager = new CentralizedWorkerManager();
    const created = [];

    registerCountingWorker(manager, created, {
      maxWorkerInstances: 1,
      autoTerminateOnIdle: { enabled: true, idleTimeThreshold: 20 },
    });

    await expect(
      manager.executeTask('three', 'run', { delay: 5 })
    ).resolves.toBe(5);
    expect(created.length).toBe(1);

    await sleep(80);
    expect(created[0].terminated).toBe(true);
    expect(manager.workerRegistry.three.instances).toEqual([null]);

    await expect(
      manager.executeTask('three', 'run', { delay: 5 })
    ).resolves.toBe(5);
    expect(created.length).toBe(2);
    expect(created[1].terminated).toBe(false);

    await sleep(80);
    expect(created[1].terminated).toBe(true);
    expect(manager.workerRegistry.three.idleCheckIntervalId).toBeNull();
  });

  // The timer of the first task used to keep its arguments: the voxels of a CT.
  it('lets go of the arguments of a task while its timer waits for the worker to be idle', async () => {
    require('v8').setFlagsFromString('--expose_gc');
    const collect = require('vm').runInNewContext('gc');
    const manager = new CentralizedWorkerManager();
    const created = [];

    registerCountingWorker(manager, created, {
      autoTerminateOnIdle: { enabled: true, idleTimeThreshold: 60000 },
    });

    const runWith = async (pixels) => {
      await manager.executeTask('three', 'run', { delay: 1, pixels });
      return new WeakRef(pixels);
    };
    const pixels = [
      await runWith(new Uint8Array(1000)),
      await runWith(new Uint8Array(1000)),
    ];

    for (let n = 0; n < 20 && pixels.some((ref) => ref.deref()); n++) {
      await sleep(0);
      collect();
    }

    expect(manager.workerRegistry.three.idleCheckIntervalId).not.toBeNull();
    expect(created.map(({ terminated }) => terminated)).toEqual([false]);
    expect(pixels.map((ref) => ref.deref())).toEqual([undefined, undefined]);
    manager.terminate('three');
  });
});
