import { getWebWorkerManager } from '@cornerstonejs/core';
let registered = false;

const createWorker = () =>
  new Worker(new URL('./workers/interpolationWorker.js', import.meta.url), {
    name: 'interpolation',
    type: 'module',
  });

export function registerInterpolationWorker() {
  if (registered) {
    return;
  }

  const workerManager = getWebWorkerManager();

  const options = {
    maxWorkerInstances: 1,
    autoTerminateOnIdle: {
      enabled: true,
      idleTimeThreshold: 2000,
    },
  };

  workerManager.registerWorker('interpolation', createWorker, options);
  registered = true;
}

/**
 * Whether the next task goes to the worker of this package. An application can
 * register a worker of its own under the same name, before or after this one.
 */
export function isOwnWorkerRegistered(): boolean {
  const { interpolation } = getWebWorkerManager().workerRegistry;

  return interpolation?.workerFn === createWorker;
}
