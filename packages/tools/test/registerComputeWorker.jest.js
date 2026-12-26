import { getWebWorkerManager } from '@cornerstonejs/core';
import { setConfig } from '../src/config';
import { registerComputeWorker } from '../src/utilities/registerComputeWorker';

afterEach(() => {
  delete getWebWorkerManager().workerRegistry.compute;
  setConfig({});
  jest.restoreAllMocks();
});

it('registers the application factory once and leaves creation to the worker pool', () => {
  const manager = getWebWorkerManager();
  const register = jest.spyOn(manager, 'registerWorker');
  const createWorker = jest.fn();
  const autoTerminateOnIdle = { enabled: true, idleTimeThreshold: 1234 };
  setConfig({ computeWorker: { createWorker, autoTerminateOnIdle } });

  registerComputeWorker();
  registerComputeWorker();

  expect(register).toHaveBeenCalledTimes(1);
  expect(register).toHaveBeenCalledWith('compute', createWorker, {
    maxWorkerInstances: 1,
    autoTerminateOnIdle,
  });
  expect(createWorker).not.toHaveBeenCalled();
});

it('leaves a manually registered compute worker in place', () => {
  const manager = getWebWorkerManager();
  manager.registerWorker('compute', jest.fn());
  const register = jest.spyOn(manager, 'registerWorker');
  registerComputeWorker();
  expect(register).not.toHaveBeenCalled();
});
