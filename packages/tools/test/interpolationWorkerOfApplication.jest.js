import { MessageChannel } from 'worker_threads';
import { expose } from 'comlink';
import { getWebWorkerManager } from '@cornerstonejs/core';
import { interpolate } from '@cornerstonejs/labelmap-interpolation';
import {
  closeScene,
  history,
  imagePixels,
  openScene,
  segmentationId,
  voxels,
} from './labelmapScene';

// An application can register a worker of its own as 'interpolation', before the
// package does. It gets the whole mask, and it may count its voxels from the start
// of the series. This file has the real worker manager and a real connection.

const FRAME = 16;
const SLICES = 40;
const target = { segmentationId, segmentIndex: 1 };
const DRAWN = [20, 22].map((slice) => FRAME * slice + 5);
/** Between the two drawn voxels. */
const FILLED = FRAME * 21 + 5;

const manager = getWebWorkerManager();
let sent;
let toAnswer;
let ports;

beforeAll(() => {
  manager.registerWorker('interpolation', () => {
    const { port1, port2 } = new MessageChannel();
    ports.push(port1, port2);
    port1.terminate = () => port1.close();
    const interpolateLabelmap = (input) => {
      sent = input;
      const filled = input.mask.slice();
      filled[FILLED] = 1;
      return toAnswer(filled);
    };
    expose({ interpolateLabelmap }, port2);
    return port1;
  });
});
beforeEach(() => {
  ports = [];
  openScene({
    slices: SLICES,
    layers: { A: undefined },
    segments: { 1: ['A', 1] },
  });
  for (const i of DRAWN)
    imagePixels('A', Math.floor(i / FRAME)).setAtIndex(i % FRAME, 1);
});
afterEach(() => {
  manager.terminate('interpolation');
  for (const port of ports) port.close();
  closeScene();
});

it.each([
  ['bytes', (mask) => mask],
  ['numbers of 16 bits', (mask) => Uint16Array.from(mask)],
  ['a plain array', (mask) => Array.from(mask)],
])('takes the whole mask and answers with %s', async (_, reply) => {
  toAnswer = reply;
  expect(await interpolate(target)).toBe(true);
  expect(sent.mask).toHaveLength(FRAME * SLICES);
  expect(sent.geometry).toMatchObject({
    dimensions: [4, 4, SLICES],
    origin: [0, 0, 0],
  });
  expect(voxels()).toEqual({ 1: [DRAWN[0], FILLED, DRAWN[1]] });
  expect(history.undo()).toBe(true);
  expect(voxels()).toEqual({ 1: DRAWN });
});
