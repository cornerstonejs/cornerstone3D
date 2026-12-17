export async function hash(array) {
  const bytes = await crypto.subtle.digest('SHA-256', array);
  return Array.from(new Uint8Array(bytes), (x) =>
    x.toString(16).padStart(2, '0')
  ).join('');
}

// Validate outside the measured interval, including every warm run.
export async function describe(output) {
  const { points, polys, data } = output;
  if (points?.length && polys?.length) {
    if (
      !(points instanceof Float32Array) ||
      !(polys instanceof Uint32Array) ||
      points.length % 3 ||
      !points.every(Number.isFinite)
    ) {
      throw new Error('Invalid mesh points');
    }
    let cells = 0;
    for (let i = 0; i < polys.length; ) {
      const count = polys[i++];
      if (count < 3 || count > polys.length - i)
        throw new Error('Invalid polygon');
      for (let j = 0; j < count; j++) {
        if (polys[i++] >= points.length / 3)
          throw new Error('Invalid point index');
      }
      cells++;
    }
    return {
      points: points.length / 3,
      cells,
      hashes: [await hash(points), await hash(polys)],
    };
  }

  const { dimensions, spacing, origin, direction } = output;
  if (
    !(data instanceof Uint8Array) ||
    !data.length ||
    dimensions?.length !== 3 ||
    !dimensions.every((d) => Number.isInteger(d) && d > 0) ||
    data.length !== dimensions.reduce((a, b) => a * b) ||
    spacing?.length !== 3 ||
    !spacing.every((s) => Number.isFinite(s) && s > 0) ||
    origin?.length !== 3 ||
    !origin.every(Number.isFinite) ||
    direction?.length !== 9 ||
    !direction.every(Number.isFinite)
  ) {
    throw new Error('Invalid labelmap dimensions');
  }
  let filled = 0;
  for (let i = 0; i < data.length; i++) {
    if (data[i]) filled++;
  }
  if (!filled) throw new Error('Empty labelmap');
  return {
    dimensions: [...dimensions],
    filled,
    hashes: [await hash(data)],
    spacing: [...spacing],
    origin: [...origin],
    direction: [...direction],
  };
}
