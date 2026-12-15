export const ms = (value) => Number(value.toFixed(3));

function median(sorted) {
  const mid = Math.floor(sorted.length / 2);
  return (sorted[mid] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2;
}

export function summarize(samples) {
  if (!samples.length || !samples.every((x) => Number.isFinite(x) && x >= 0)) {
    throw new Error('Expected finite, nonnegative durations');
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const center = median(sorted);
  const deviations = sorted
    .map((x) => Math.abs(x - center))
    .sort((a, b) => a - b);
  return {
    median: ms(center),
    mad: ms(median(deviations)),
    min: sorted[0],
    max: sorted.at(-1),
    // Nearest rank. Do not report the maximum of three calls as a p95.
    ...(samples.length >= 20 && {
      p95: sorted[Math.ceil(samples.length * 0.95) - 1],
    }),
    samples,
  };
}

function describeStages(first, warm) {
  return Object.fromEntries(
    Object.keys(first).map((name) => [
      name,
      { first: ms(first[name]), ...summarize(warm.map((s) => ms(s[name]))) },
    ])
  );
}

export function createTimer(report, api, describe) {
  return async (
    name,
    run,
    { inspect = describe, n = report.n, variant } = {}
  ) => {
    const memory = () => ({
      wasmBytes: /^(worker|addon)\./.test(name)
        ? undefined
        : api?.HEAPU8?.byteLength,
      jsBytes: performance.memory?.usedJSHeapSize,
    });
    const startMemory = memory();
    if (report.profile) console.debug('PolySeg profile ' + name);
    const durations = [],
      stages = [],
      snapshots = [];
    const checks = new Map();
    let firstResult;
    for (let i = 0; i <= n; i++) {
      const parts = {};
      let last = '',
        previous,
        nativeBytes = 0;
      const allocations = {};
      if (report.profile) {
        api.profileStage = (next, live, capacity) => {
          const now = performance.now();
          if (last) {
            parts[last] = (parts[last] ?? 0) + now - previous;
            if (!allocations[last] || live > allocations[last].live) {
              allocations[last] = { live, capacity };
            }
          }
          last = next;
          previous = now;
          nativeBytes = Math.max(nativeBytes, live);
        };
      }
      const start = performance.now();
      const output = await run(i, parts);
      const elapsed = performance.now() - start;
      if (i === 0) firstResult = output;
      if (report.profile) {
        delete api.profileStage;
        if (!Object.keys(parts).length)
          throw new Error('Native profile markers missing');
        parts.other = Math.max(
          0,
          elapsed - Object.values(parts).reduce((a, b) => a + b, 0)
        );
      }
      durations.push(ms(elapsed));
      stages.push(parts);
      snapshots.push({
        ...memory(),
        ...(report.profile && { nativeBytes, allocations }),
      });
      // All validation is outside the interval. For edits, compare like states.
      const key = variant?.(i) ?? 'normal';
      const current = await inspect(output, i);
      if (
        checks.has(key) &&
        JSON.stringify(current) !== JSON.stringify(checks.get(key))
      ) {
        throw new Error(name + ' returned inconsistent results on run ' + i);
      }
      checks.set(key, current);
    }
    const [first, ...samples] = durations;
    const [initial, ...warm] = stages;
    report.tests.push({
      name,
      first,
      ...summarize(samples),
      expected: variant ? Object.fromEntries(checks) : checks.get('normal'),
      memory: { start: startMemory, after: snapshots },
      ...(Object.keys(initial).length && {
        stages: describeStages(initial, warm),
      }),
    });
    return firstResult;
  };
}
