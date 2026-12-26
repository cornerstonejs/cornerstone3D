import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import cache from '../../src/cache/cache';
import eventTarget from '../../src/eventTarget';
import { Events, GeometryType, MeshType } from '../../src/enums';
import {
  loadAndCacheGeometry,
  loadGeometry,
} from '../../src/loaders/geometryLoader';

// One triangle, as a Wavefront OBJ file.
const OBJ_TEXT = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';

/**
 * A stand-in for XMLHttpRequest that answers every GET with OBJ_TEXT and
 * records the URLs it was asked for.
 */
function installFakeXhr(requestedUrls) {
  const original = global.XMLHttpRequest;

  class FakeXhr {
    constructor() {
      this.listeners = {};
      this.response = undefined;
    }
    open(method, url) {
      requestedUrls.push(url);
    }
    setRequestHeader() {}
    addEventListener(type, listener) {
      this.listeners[type] = listener;
    }
    removeEventListener(type) {
      delete this.listeners[type];
    }
    abort() {}
    send() {
      this.response = new TextEncoder().encode(OBJ_TEXT).buffer;
      setTimeout(() => this.listeners.load?.({}), 0);
    }
  }

  global.XMLHttpRequest = FakeXhr;
  return () => {
    global.XMLHttpRequest = original;
  };
}

// cache.purgeCache does not clear geometries, so each test uses its own URL.
let urlCount = 0;
function nextUrl() {
  urlCount += 1;
  return `https://example.com/meshes/triangle-${urlCount}.obj`;
}

const meshOptions = {
  type: GeometryType.MESH,
  geometryData: { id: 'triangle', format: MeshType.OBJ },
};

describe('cornerstoneMeshLoader', () => {
  let requestedUrls;
  let restoreXhr;

  beforeEach(() => {
    requestedUrls = [];
    restoreXhr = installFakeXhr(requestedUrls);
  });

  afterEach(() => {
    restoreXhr();
  });

  it('gives the loaded geometry the id it is cached under', async () => {
    const geometryId = `mesh:${nextUrl()}`;

    const geometry = await loadAndCacheGeometry(geometryId, meshOptions);

    expect(geometry.id).toBe(geometryId);
    expect(cache.getGeometry(geometry.id)).toBe(geometry);
  });

  it('lets the geometry be removed from the cache by its own id', async () => {
    const geometryId = `mesh:${nextUrl()}`;

    const geometry = await loadAndCacheGeometry(geometryId, meshOptions);

    expect(() => cache.removeGeometryLoadObject(geometry.id)).not.toThrow();
    expect(cache.getGeometry(geometryId)).toBeUndefined();
  });

  it('reports the requested id in the GEOMETRY_LOADED event', async () => {
    const geometryId = `mesh:${nextUrl()}`;
    const loadedIds = [];
    const listener = (evt) => loadedIds.push(evt.detail.geometry.id);
    eventTarget.addEventListener(Events.GEOMETRY_LOADED, listener);

    try {
      await loadAndCacheGeometry(geometryId, meshOptions);
      // The event fires in a `then` attached before the caller's await.
      await Promise.resolve();
    } finally {
      eventTarget.removeEventListener(Events.GEOMETRY_LOADED, listener);
    }

    expect(loadedIds).toEqual([geometryId]);
  });

  it('keeps the full id for loadGeometry, which does not cache', async () => {
    const geometryId = `mesh:${nextUrl()}`;

    const geometry = await loadGeometry(geometryId, meshOptions);

    expect(geometry.id).toBe(geometryId);
  });

  // Guards: the request URL is the id without its `mesh:` scheme.
  it('fetches the id without the mesh: scheme', async () => {
    const url = nextUrl();

    await loadAndCacheGeometry(`mesh:${url}`, meshOptions);

    expect(requestedUrls).toEqual([url]);
  });

  it('keeps colons after the scheme in the URL and in the id', async () => {
    const url = 'http://localhost:8080/mesh?name=a:b';
    const geometryId = `mesh:${url}`;

    const geometry = await loadAndCacheGeometry(geometryId, meshOptions);

    expect(requestedUrls).toEqual([url]);
    expect(geometry.id).toBe(geometryId);
  });

  it('keeps the mesh name from geometryData on the mesh itself', async () => {
    const geometry = await loadAndCacheGeometry(
      `mesh:${nextUrl()}`,
      meshOptions
    );

    expect(geometry.type).toBe(GeometryType.MESH);
    expect(geometry.data.id).toBe('triangle');
    expect(geometry.data.actors.length).toBe(1);
  });
});
