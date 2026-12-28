import * as Comlink from 'comlink';
import { RequestType } from '../enums';
import { RequestPoolManager } from '../requestPool/requestPoolManager';
import { coreLog } from '../utilities/logger';
import whenIdle from '../utilities/whenIdle';

const registrationLog = coreLog.getLogger(
  'webWorkerManager',
  'webWorkerManager'
);

export type WebWorkerManagerOptions = {
  /**
   * The maximum number of worker instances that can be created for a specific worker type.
   * @default 1
   */
  maxWorkerInstances?: number;

  /**
   * Whether to overwrite the worker if it's already registered.
   * @default false
   */
  overwrite?: boolean;

  /**
   * When the instances are made:
   * - `'onFirstTask'`: an instance is made when a task needs it (no instance
   *   is idle), so a worker that is registered and never used costs nothing;
   * - `'atRegistration'`: every instance is made at registration;
   * - `'whenIdle'`: every instance is made at the first idle period of the
   *   main thread after registration (`requestIdleCallback`), so each loads
   *   its script before the first task without adding to the start-up work;
   *   a task that comes first makes the instance it needs at once, as with
   *   `'onFirstTask'`. An instance that is terminated before that period is
   *   made only when a task needs it.
   * The decode workers of the DICOM image loader are made when idle: their
   * first task is the first image of a load, which would otherwise wait for
   * a worker to start.
   * @default 'onFirstTask'
   */
  createInstances?: 'onFirstTask' | 'atRegistration' | 'whenIdle';

  /**
   * Configuration for automatically terminating idle workers.
   */
  autoTerminateOnIdle?: {
    enabled?: boolean;
    idleTimeThreshold?: number; // in milliseconds
  };
};

type WebWorkerProperties = {
  workerFn: () => Worker;
  instances: Comlink.Remote<unknown>[];
  loadCounters: number[];
  lastActiveTime: (number | null)[];
  nativeWorkers: Worker[];
  /** The instances that the first idle period makes. A termination takes them out. */
  awaitingIdle: Set<number>;
  autoTerminateOnIdle: boolean;
  idleCheckIntervalId: ReturnType<typeof setInterval> | null;
  idleTimeThreshold: number;
  readonly processing: boolean;
};

class CentralizedWorkerManager {
  workerRegistry: Record<string, WebWorkerProperties> = Object.create(null);
  // A dead worker never answers a Comlink request. Settle only its own pending calls.
  private readonly pending = new WeakMap<
    Worker,
    {
      rejectors: Set<(reason: Error) => void>;
      onFailure: (event: Event) => void;
    }
  >();
  workerPoolManager = new RequestPoolManager('webworker');

  /**
   * Registers a new worker, it doesn't mean that the function will get executed.
   *
   * @param workerName - The name of the worker.
   * @param workerFn - The function that creates a new instance of the worker.
   * @param {object} options - Optional parameters.
   * @param {number} [options.maxWorkerInstances=1] - The maximum number of instances of this worker that can be created.
   * For instance if you create a worker with maxWorkerInstances = 2, then at most 2 instances of this worker will be created
   * and in case there are 10 tasks that need to be executed, each will get assigned 5 tasks. An instance is created when
   * a task needs it (no instance is idle), not at registration, and again after it was terminated.
   * @param {boolean} [options.overwrite=false] - Whether to overwrite the worker if it's already registered.
   * @param {string} [options.createInstances='onFirstTask'] - When the instances are made: 'onFirstTask', 'atRegistration' or 'whenIdle'.
   * @param {object} [options.autoTerminateOnIdle] - Configuration for automatically terminating idle workers.
   * @param {boolean} [options.autoTerminateOnIdle.enabled=false] - Whether to enable auto-termination.
   * @param {number} [options.autoTerminateOnIdle.idleTimeThreshold=3000] - Idle time threshold in milliseconds.
   */
  registerWorker(
    workerName: string,
    workerFn: () => Worker,
    options: WebWorkerManagerOptions = {}
  ) {
    const {
      maxWorkerInstances = 1,
      overwrite = false,
      createInstances = 'onFirstTask',
      autoTerminateOnIdle = {
        enabled: false,
        idleTimeThreshold: 3000, // 3 seconds
      },
    } = options;

    if (this.workerRegistry[workerName] && !overwrite) {
      registrationLog.warn(
        `Worker type '${workerName}' is already registered...`
      );
      return;
    }

    if (!Number.isSafeInteger(maxWorkerInstances) || maxWorkerInstances < 1) {
      throw new RangeError('maxWorkerInstances must be a positive integer');
    }
    if (overwrite && this.workerRegistry[workerName]) {
      this.terminate(workerName);
    }

    const workerProperties: WebWorkerProperties = {
      workerFn,
      get processing() {
        return this.loadCounters.some((count: number) => count > 0);
      },
      instances: [],
      loadCounters: [],
      lastActiveTime: [],
      // used for termination
      nativeWorkers: [],
      awaitingIdle: new Set(),
      // auto termination
      autoTerminateOnIdle: autoTerminateOnIdle.enabled,
      idleCheckIntervalId: null,
      idleTimeThreshold: autoTerminateOnIdle.idleTimeThreshold,
    };

    workerProperties.loadCounters = Array(maxWorkerInstances).fill(0);
    workerProperties.lastActiveTime = Array(maxWorkerInstances).fill(null);
    workerProperties.instances = Array(maxWorkerInstances).fill(null);
    workerProperties.nativeWorkers = Array(maxWorkerInstances).fill(null);

    this.workerRegistry[workerName] = workerProperties;

    const { instances, awaitingIdle } = workerProperties;

    if (createInstances === 'atRegistration') {
      this.createMissingInstances(workerProperties, instances.keys());
    } else if (createInstances === 'whenIdle') {
      instances.forEach((_, index) => awaitingIdle.add(index));
      whenIdle(() => {
        try {
          this.createMissingInstances(workerProperties, awaitingIdle);
        } catch (error) {
          // This is speculative startup. A real request can retry the factory.
          registrationLog.warn('Could not prewarm worker', error);
        }
      });
    }
  }

  /** Makes those of the given instances of a worker that do not exist. */
  private createMissingInstances(
    workerProperties: WebWorkerProperties,
    indices: Iterable<number>
  ) {
    for (const index of indices) {
      if (workerProperties.instances[index] === null) {
        this.createInstance(workerProperties, index);
      }
    }
  }

  /** Makes the instance of a worker at an index. */
  private createInstance(workerProperties: WebWorkerProperties, index: number) {
    const worker = workerProperties.workerFn();

    const onFailure = (event: Event) => {
      if (workerProperties.nativeWorkers[index] !== worker) return;
      const message =
        (event as ErrorEvent).message || `Worker failed (${event.type})`;
      event.preventDefault();
      if (!workerProperties.loadCounters[index]) registrationLog.error(message);
      this.dispose(workerProperties, index, new Error(message));
    };
    try {
      workerProperties.instances[index] = Comlink.wrap(worker);
      workerProperties.nativeWorkers[index] = worker;
      this.pending.set(worker, { rejectors: new Set(), onFailure });
      worker.addEventListener('error', onFailure);
      worker.addEventListener('messageerror', onFailure);
    } catch (error) {
      if (workerProperties.nativeWorkers[index])
        this.dispose(workerProperties, index);
      else worker.terminate();
      throw error;
    }
  }

  /**
   * Gives the instance of a worker that takes the next task, and makes it
   * when it does not exist yet or was terminated. Every instance is weighed by
   * its own index, whatever instances before it were terminated: the one with
   * the fewest tasks in flight wins, so an idle instance goes before one that
   * runs a task, and among instances with no task one that exists goes before
   * one that must be made. An instance is made when a task needs it, so
   * registering several instances costs nothing until as many tasks run at
   * once.
   */
  getNextWorkerAPI(workerName: string) {
    const workerProperties = this.workerRegistry[workerName];

    if (!workerProperties) {
      registrationLog.error(`Worker type '${workerName}' is not registered.`);
      return null;
    }

    const { instances, loadCounters } = workerProperties;
    let minLoadIndex = 0;

    for (let index = 1; index < instances.length; index++) {
      const load = loadCounters[index] || 0;
      const minLoad = loadCounters[minLoadIndex] || 0;

      if (
        load < minLoad ||
        (load === minLoad &&
          instances[minLoadIndex] === null &&
          instances[index] !== null)
      ) {
        minLoadIndex = index;
      }
    }

    if (instances[minLoadIndex] === null) {
      this.createInstance(workerProperties, minLoadIndex);
    }

    loadCounters[minLoadIndex] += 1;

    return {
      api: instances[minLoadIndex],
      index: minLoadIndex,
    };
  }

  /**
   * Executes a task on a worker.
   *
   * @param {string} workerName - The name of the worker to execute the task on.
   * @param {string} methodName - The name of the method to execute on the worker.
   * @param {object} [args={}] - The arguments to pass to the method.
   * @param {object} [options] - An object containing options for the request.
   * @param {RequestType} [options.requestType=RequestType.Compute] - The type of the request.
   * @param {number} [options.priority=0] - The priority of the request.
   * @param {object} [options.options] - Additional options for the request.
   * @param {Function[]} [options.callbacks=[]] - Callback functions.
   * @returns {Promise} A promise that resolves with the result of the task.
   */

  // Defaults to returning any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  executeTask<WorkerFnReturnType = any>(
    workerName: string,
    methodName: string,
    args = {},
    {
      requestType = RequestType.Compute,
      priority = 0,
      options = {},
      callbacks = [],
    } = {}
  ) {
    return new Promise<WorkerFnReturnType>((resolve, reject) => {
      const pool = this.workerRegistry[workerName];
      const requestFn = async () => {
        try {
          if (!pool || this.workerRegistry[workerName] !== pool) {
            throw new Error(
              `Worker '${workerName}' is not registered or was replaced`
            );
          }
          const { api, index } = this.getNextWorkerAPI(workerName);
          const worker = pool.nativeWorkers[index];
          const { rejectors } = this.pending.get(worker);
          let fail: (reason: Error) => void;
          try {
            const result = await new Promise<WorkerFnReturnType>(
              (done, failed) => {
                fail = failed;
                rejectors.add(failed);
                const argsForCallbacks = callbacks.map((cb) =>
                  Comlink.proxy(cb)
                );
                // Forward completion explicitly. Resolving with the RPC promise
                // itself would prevent a later worker error from rejecting it.
                Promise.resolve(
                  api[methodName](args, ...argsForCallbacks)
                ).then(done, failed);
              }
            );
            resolve(result);
          } finally {
            rejectors.delete(fail);
            // A crash can already have replaced this instance at the same index.
            if (pool.nativeWorkers[index] === worker) {
              pool.loadCounters[index]--;
              pool.lastActiveTime[index] = Date.now();
              this.startIdleCheck(workerName, pool);
            }
          }
        } catch (error) {
          registrationLog.error(
            `Error executing '${methodName}' on '${workerName}'`,
            error
          );
          reject(error);
        }
      };

      this.workerPoolManager.addRequest(
        requestFn,
        requestType,
        options,
        priority
      );
    });
  }

  /**
   * Ends the instances of a worker that stay idle. The timer runs until all of
   * them ended, and keeps alive what its function can reach. A function made
   * within `executeTask` would keep the arguments of that task.
   */
  private startIdleCheck(workerName: string, pool: WebWorkerProperties) {
    if (
      pool.autoTerminateOnIdle &&
      !pool.idleCheckIntervalId &&
      pool.idleTimeThreshold
    ) {
      pool.idleCheckIntervalId = setInterval(() => {
        this.terminateIdleWorkers(workerName, pool.idleTimeThreshold);
      }, pool.idleTimeThreshold);
    }
  }

  terminateIdleWorkers(workerName: string, idleTimeThreshold: number) {
    const workerProperties = this.workerRegistry[workerName];

    if (!workerProperties) {
      return;
    }

    const now = Date.now();

    workerProperties.instances.forEach((_, index) => {
      const lastActiveTime = workerProperties.lastActiveTime[index];
      const isWorkerActive = workerProperties.loadCounters[index] > 0;
      const idleTime = now - lastActiveTime;

      if (!isWorkerActive && idleTime > idleTimeThreshold) {
        this.terminateWorkerInstance(workerName, index);
      }
    });
  }

  /**
   * Ends every instance of a worker, and the ones that wait for the first idle
   * period are not made. The worker stays registered, so a later task makes
   * the instance that it needs.
   */
  terminate(workerName: string) {
    const workerProperties = this.workerRegistry[workerName];
    if (!workerProperties) {
      registrationLog.error(`Worker type '${workerName}' is not registered.`);
      return;
    }

    workerProperties.instances.forEach((_, index) => {
      this.terminateWorkerInstance(workerName, index);
    });
  }

  terminateWorkerInstance(workerName: string, index: number) {
    const pool = this.workerRegistry[workerName];
    if (!pool) return;
    pool.awaitingIdle.delete(index);
    this.dispose(pool, index);
  }

  private dispose(
    pool: WebWorkerProperties,
    index: number,
    error = new Error('Worker terminated')
  ) {
    const worker = pool.nativeWorkers[index];
    if (!worker) return;
    const api = pool.instances[index];
    pool.instances[index] = pool.nativeWorkers[index] = null;
    pool.lastActiveTime[index] = null;
    pool.loadCounters[index] = 0;
    if (pool.idleCheckIntervalId && !pool.instances.some(Boolean)) {
      clearInterval(pool.idleCheckIntervalId);
      pool.idleCheckIntervalId = null;
    }
    const { rejectors, onFailure } = this.pending.get(worker);
    this.pending.delete(worker);
    worker.removeEventListener('error', onFailure);
    worker.removeEventListener('messageerror', onFailure);
    for (const reject of rejectors) reject(error);
    try {
      api[Comlink.releaseProxy]();
    } finally {
      worker.terminate();
    }
  }
}

export default CentralizedWorkerManager;
