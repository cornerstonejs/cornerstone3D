import { LabelmapBaseTool } from '@cornerstonejs/tools';
import ONNXSegmentationController from './ONNXSegmentationController';

jest.mock('onnxruntime-web/webgpu', () => ({
  __esModule: true,
  default: { env: { wasm: {} } },
}));

/**
 * The model takes a box as its top left corner, label 2, and its bottom right
 * corner, label 3, in pixels of the drawn image. The user can start the drag at
 * any corner, in any plane.
 */
describe('a box prompt', () => {
  type Point = [number, number, number];
  const at = (origin: Point, right: Point, down: Point) => (x, y) =>
    origin.map((o, i) => o + x * right[i] + y * down[i]) as Point;
  /** Where the image is drawn: its corner and the step of one pixel. */
  const planes: Record<string, [Point, Point, Point]> = {
    axial: [
      [-100, -80, 30],
      [0.5, 0, 0],
      [0, 0.5, 0],
    ],
    sagittal: [
      [12, -80, 200],
      [0, 0.5, 0],
      [0, 0, -0.5],
    ],
    coronal: [
      [-100, 7, 200],
      [0.5, 0, 0],
      [0, 0, -0.5],
    ],
  };
  const [left, top, right, bottom] = [40, 60, 300, 412];
  const drags = {
    'top left to bottom right': [left, top, right, bottom],
    'top right to bottom left': [right, top, left, bottom],
    'bottom left to top right': [left, bottom, right, top],
    'bottom right to top left': [right, bottom, left, top],
  };

  /** What the model gets for a box with these corners. */
  function prompt(plane: string, corners: number[][]) {
    const [origin, rightVector, downVector] = planes[plane];
    const world = at(origin, rightVector, downVector);
    const viewport = {
      id: 'pane',
      element: document.createElement('div'),
      getCurrentImageId: () => 'one',
      getViewReferenceId: () => 'one',
    };
    const controller = new ONNXSegmentationController({
      getPromptAnnotations: () => [
        {
          annotationUID: 'box',
          metadata: { toolName: 'BoxPrompt' },
          data: {
            handles: { points: corners.map(([x, y]) => world(x, y)) },
          },
        } as never,
      ],
    });
    controller.enabled = true;
    jest
      .spyOn(LabelmapBaseTool.prototype, 'prepareMask')
      .mockReturnValue({ needsMask: true } as never);
    const internals = controller as unknown as {
      points: number[];
      labels: number[];
      runDecode(): Promise<void>;
    };
    const decode = jest.spyOn(internals, 'runDecode').mockResolvedValue();
    Object.assign(controller, {
      sessions: [
        {
          imageId: 'one',
          imageEmbeddings: {},
          canvasPosition: { origin, rightVector, downVector },
        },
      ],
    });
    controller.initViewport(viewport);
    expect(decode).toHaveBeenCalledTimes(1);
    controller.disconnectViewport(viewport);
    return { points: internals.points, labels: internals.labels };
  }

  afterEach(() => jest.restoreAllMocks());

  describe.each(Object.keys(planes))('in the %s plane', (plane) => {
    it.each(Object.entries(drags))(
      'drawn from %s is the same box',
      (_name, [x0, y0, x1, y1]) => {
        // The order of the handles of a rectangle: start, along x, along y, end.
        const corners = [
          [x0, y0],
          [x1, y0],
          [x0, y1],
          [x1, y1],
        ];

        expect(prompt(plane, corners)).toEqual({
          points: [left, top, right, bottom],
          labels: [2, 3],
        });
      }
    );
  });

  it('on a turned view holds the whole rectangle', () => {
    const corners = [
      [200, 100],
      [300, 200],
      [100, 200],
      [200, 300],
    ];

    expect(prompt('axial', corners).points).toEqual([100, 100, 300, 300]);
  });
});
