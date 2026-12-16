const DEFAULT_EXAMPLE_BASE_URL = 'http://localhost:3333';

function normalizeBaseURL(baseURL: string): string {
  return baseURL.endsWith('/') ? baseURL : `${baseURL}/`;
}

export function getForcedTextureMode(): 'auto' | '2d' | '3d' | undefined {
  const value = process.env.PLAYWRIGHT_TEXTURE_MODE;
  return value === 'auto' || value === '2d' || value === '3d'
    ? value
    : undefined;
}

export function setForcedTextureMode(url: URL): void {
  const mode = getForcedTextureMode();
  if (mode) url.searchParams.set('textureMode', mode);
}

export function createExampleUrl(path: string): URL {
  const url = new URL(
    path,
    normalizeBaseURL(
      process.env.PLAYWRIGHT_BASE_URL ||
        process.env.PLAYWRIGHT_EXAMPLE_BASE_URL ||
        DEFAULT_EXAMPLE_BASE_URL
    )
  );

  setForcedTextureMode(url);

  return url;
}
