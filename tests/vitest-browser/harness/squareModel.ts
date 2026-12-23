// The controller of the AI package with a small model in place of SAM: every
// marker selects the square around it, an exclude marker takes its square away
// again, and a box selects what is in it. The rest of the pipeline is real.

import { ONNXSegmentationController } from '@cornerstonejs/ai';

/** Half the side of a square, in the 1024 pixels that a model gets. */
const REACH = 112;

type Tensor = { data: Float32Array };

function squares(points: Tensor, labels: Tensor, size: number) {
  const mask = new ImageData(size, size);
  const fill = (x0: number, y0: number, x1: number, y1: number, v: number) => {
    for (let y = Math.max(0, y0); y < Math.min(size, y1); y++)
      for (let x = Math.max(0, x0); x < Math.min(size, x1); x++)
        mask.data.fill(v, 4 * (y * size + x), 4 * (y * size + x) + 4);
  };
  const inputs = Array.from(labels.data, (label, i) => ({
    label,
    x: points.data[2 * i],
    y: points.data[2 * i + 1],
  }));
  // Labels 2 and 3 are the two corners of a box.
  inputs.forEach(({ label, x, y }, i) => {
    if (label === 1) fill(x - REACH, y - REACH, x + REACH, y + REACH, 255);
    if (label !== 2) return;
    const { x: x1, y: y1 } = inputs[i + 1];
    fill(
      Math.min(x, x1),
      Math.min(y, y1),
      Math.max(x, x1),
      Math.max(y, y1),
      255
    );
  });
  for (const { label, x, y } of inputs)
    if (label === 0) fill(x - REACH, y - REACH, x + REACH, y + REACH, 0);
  return mask;
}

export class SquareModel extends ONNXSegmentationController {
  /** The labels of each request, in order. */
  readonly requests: number[][] = [];
  /** How many images the model has seen. */
  encoded = 0;
  /** What the encoder says about an image. */
  picture = 0;
  private gate?: { promise: Promise<void>; open(): void };

  /** Requests from now on wait for `release`. */
  hold() {
    let open: () => void;
    const promise = new Promise<void>((resolve) => (open = resolve));
    this.gate = { promise, open };
  }
  release() {
    this.gate?.open();
    this.gate = undefined;
  }

  override async loadModels(_models, session) {
    Object.assign(this.getConfig(), { encoder: {}, decoder: {} });
    session.encoder = {
      run: async () => {
        this.encoded++;
        const data = [this.picture];
        return { embeddings: { type: 'float32', data, dims: [1] } };
      },
    };
    session.decoder = {
      run: async ({ point_coords, point_labels }) => {
        this.requests.push(Array.from(point_labels.data as number[]));
        await this.gate?.promise;
        const mask = squares(point_coords, point_labels, this.maxWidth);
        return { masks: { toImageData: () => mask } };
      },
    };
  }
}
