import { getWebWorkerManager, utilities } from '@cornerstonejs/core';

let registered = false;

export type PolySegInitOptions = {
  maxWorkerInstances?: number;
  overwrite?: boolean;
  autoTerminateOnIdle?: {
    enabled?: boolean;
    idleTimeThreshold?: number;
  };
};

/**
 * Start with one PolySeg worker. Each instance loads its own WASM module
 * on the first native conversion and retains its own growing linear memory.
 * Increase maxWorkerInstances to process independent segments in parallel
 * when the application has room for additional meshes and working sets.
 */
export function registerPolySegWorker(userOptions?: PolySegInitOptions) {
  if (registered) {
    return;
  }

  registered = true;

  const workerFn = () => {
    // @ts-ignore
    return new Worker(
      // @ts-ignore
      new URL('./workers/polySegConverters.js', import.meta.url),
      {
        name: 'polySeg',
        type: 'module',
      }
    );
  };

  const workerManager = getWebWorkerManager();

  const defaultOptions = {
    maxWorkerInstances: 1,
    autoTerminateOnIdle: {
      enabled: true,
      idleTimeThreshold: 2000,
    },
  };

  const options = utilities.deepMerge(defaultOptions, userOptions);

  workerManager.registerWorker('polySeg', workerFn, options);
}
