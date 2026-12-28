import { expect, test } from 'vitest';
import { getWebWorkerManager } from '@cornerstonejs/core';
import { runPolySegTask } from '../../packages/polymorphic-segmentation/src/utilities/runPolySegTask';

test.each(['startup', 'task'])(
  'a worker crash during %s releases the PolySeg queue',
  async (phase) => {
    const manager = getWebWorkerManager();
    const name = 'test-crash-' + phase;
    const crash = 'throw new Error("test worker failed")';
    const url = URL.createObjectURL(
      new Blob(
        [
          phase === 'startup'
            ? crash
            : 'self.onmessage = () => {' + crash + '}',
        ],
        { type: 'text/javascript' }
      )
    );
    let starts = 0;
    let started: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    manager.registerWorker(
      name,
      () => {
        if (++starts === 1) {
          started();
          return new Worker(url, { type: 'module' });
        }
        return new Worker(
          new URL('./harness/recovery.worker.ts', import.meta.url),
          { type: 'module' }
        );
      },
      { overwrite: true }
    );
    try {
      const send = () => manager.executeTask(name, 'answer');
      const first = runPolySegTask(send);
      await ready;
      const results = await Promise.allSettled([
        first,
        runPolySegTask(send, true),
      ]);
      expect(results[0]).toMatchObject({ status: 'rejected' });
      expect(results[1]).toEqual({ status: 'fulfilled', value: 42 });
      expect(starts).toBe(2);
      expect(manager.workerRegistry[name].loadCounters).toEqual([0]);
    } finally {
      manager.terminate(name);
      URL.revokeObjectURL(url);
    }
  }
);
