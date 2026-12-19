/** Reconstruct a categorical boundary in display space. Each nearby voxel
 * votes for its own label. Numbers such as 1 and 255 must never blend to 128.
 * A cubic tail spreads the corner over three samples without losing isolated
 * voxels. The weights sum to one and preserve the centre of a straight edge.
 * Keep this kernel in sync with smoothLabelmapShader.js. */
export function createSmoothLabelSampler(
  labels: ArrayLike<number>,
  width: number,
  height: number
) {
  const samples = new Float64Array(9);
  const weights = new Float64Array(9);

  function score(label: number) {
    let sum = 0;
    for (let i = 0; i < 9; i++) if (samples[i] === label) sum += weights[i];
    return sum;
  }
  return (u: number, v: number) => {
    const i = Math.floor(u),
      j = Math.floor(v);
    const px = u - i - 0.5,
      py = v - j - 0.5;
    const center = j * width + i;
    const a = labels[center];
    const sx = px < 0 ? -1 : 1,
      sy = py < 0 ? -1 : 1;
    const x = i + sx < 0 || i + sx >= width ? 0 : sx;
    const y = j + sy < 0 || j + sy >= height ? 0 : sy * width;
    const b = labels[center + x],
      c = labels[center + y],
      d = labels[center + x + y];
    if (a === b && a === c && a === d) return a;
    // Most sampled neighbourhoods have one label. Resolve them before
    // computing the cubic weights without changing the edge arithmetic.
    const dx = Math.abs(px),
      dy = Math.abs(py);
    const x0 = (1 - 2 * dx) ** 3 / 12;
    const y0 = (1 - 2 * dy) ** 3 / 12;
    const x1 = 1 - dx - 2 * x0,
      y1 = 1 - dy - 2 * y0;
    const x2 = dx + x0,
      y2 = dy + y0;
    if (x1 * y1 > 0.5) return a;
    const backX = i - sx < 0 || i - sx >= width ? 0 : -sx;
    const backY = j - sy < 0 || j - sy >= height ? 0 : -sy * width;
    samples[0] = a;
    samples[1] = b;
    samples[2] = c;
    samples[3] = d;
    samples[4] = labels[center + backX];
    samples[5] = labels[center + backY];
    samples[6] = labels[center + backX + y];
    samples[7] = labels[center + x + backY];
    samples[8] = labels[center + backX + backY];
    weights[0] = x1 * y1;
    weights[1] = x2 * y1;
    weights[2] = x1 * y2;
    weights[3] = x2 * y2;
    weights[4] = x0 * y1;
    weights[5] = x1 * y0;
    weights[6] = x0 * y2;
    weights[7] = x2 * y0;
    weights[8] = x0 * y0;
    let best = a,
      value = score(a);
    for (let k = 1; k < 4; k++) {
      const candidate = samples[k];
      if (candidate === best || candidate === a) continue;
      const next = score(candidate);
      if (next > value) {
        value = next;
        best = candidate;
      }
    }
    return best;
  };
}
