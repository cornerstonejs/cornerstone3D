import { getWebWorkerManager } from '@cornerstonejs/core';
import { getConfig } from '../config';

function createComputeWorker() {
  return new Worker(new URL('../workers/computeWorker.js', import.meta.url), {
    name: 'compute',
    type: 'module',
  });
}

export function registerComputeWorker() {
  const manager = getWebWorkerManager();
  // Also respect a worker already registered directly by an application.
  if (manager.workerRegistry.compute) return;

  const config = getConfig().computeWorker;
  manager.registerWorker(
    'compute',
    config?.createWorker ?? createComputeWorker,
    {
      maxWorkerInstances: 1,
      autoTerminateOnIdle: config?.autoTerminateOnIdle ?? {
        enabled: true,
        idleTimeThreshold: 2000,
      },
    }
  );
}
