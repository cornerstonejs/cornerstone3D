// Match exact phone families. The S24 Ultra, for example, can exercise a
// different GPU than the S24. Record the actual GL renderer on every run.
const phones = {
  iphone: /\biPhone 16$/,
  pixel: /\bPixel 9$/,
  galaxy: /\bGalaxy S24$/,
};
const extended = {
  ipad: /\biPad Pro\b/,
  galaxyM32: /\bGalaxy M32$/,
  pixel6: /\bPixel 6$/,
};
// Reported, never a failure of the run: the vertex probe describes the
// device, and released 5.29.5 cannot be fixed by the candidate.
export const advisoryCases = new Set(['probe', 'v5']);
export function devicePlan(catalog, includeTablets = false) {
  return Object.entries(
    includeTablets ? { ...phones, ...extended } : phones
  ).map(([id, re]) => {
    const choice = catalog
      .filter((d) => re.test(d.device) && /^(?:\d+\.)?\d+$/.test(d.os_version))
      .sort((a, b) => parseFloat(b.os_version) - parseFloat(a.os_version))[0];
    const apple = id === 'iphone' || id === 'ipad';
    return {
      id,
      device: choice?.device,
      osVersion: choice?.os_version,
      browser: apple ? 'safari' : 'chrome',
      tablet: id === 'ipad',
      // The probe and automatic rendering first: they answer the most if a
      // session ends early.
      cases: includeTablets
        ? ['probe', 'auto', 'canvas', '2d', '3d', 'synthetic', 'v5']
        : ['probe', 'auto', 'synthetic', 'v5'],
    };
  });
}
export function capacity(plan) {
  const {
    parallel_sessions_max_allowed: limit,
    parallel_sessions_running: inUse,
  } = plan;
  return (
    Number.isInteger(limit) &&
    limit > 0 &&
    Number.isInteger(inUse) &&
    inUse >= 0 &&
    limit > inUse
  );
}

export function category(e) {
  return e?.name === 'TimeoutError' ? 'timeout' : 'unavailable';
}
