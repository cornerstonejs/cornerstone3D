import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import cache from '../src/cache/cache';
import eventTarget from '../src/eventTarget';
import Events from '../src/enums/Events';
import {
  createAndCacheGeometry,
  loadAndCacheGeometry,
} from '../src/loaders/geometryLoader';
import GeometryType from '../src/enums/GeometryType';
import MeshType from '../src/enums/MeshType';
import { createMesh } from '../src/loaders/utils/mesh/createMesh';

// One triangle away from the origin, in ASCII STL.
const STL = `solid tri
facet normal 0 0 1
  outer loop
    vertex -120.5 34.25 -310
    vertex -100.5 34.25 -310
    vertex -120.5 54.25 -310
  endloop
endfacet
endsolid tri
`;

const stlOptions = (id = 'mesh1') => ({
  type: GeometryType.MESH,
  geometryData: {
    id,
    format: MeshType.STL,
    arrayBuffer: new TextEncoder().encode(STL).buffer,
  },
});

describe('createAndCacheGeometry with a mesh', () => {
  beforeEach(() => {
    cache.purgeCache();
    for (const id of ['meshGeometry', 'meshGeometry2', 'meshMaterial']) {
      if (cache.getGeometryLoadObject(id)) {
        cache.removeGeometryLoadObject(id);
      }
    }
  });

  it('returns the mesh geometry and caches it', () => {
    const geometry = createAndCacheGeometry('meshGeometry', stlOptions());

    expect(geometry).toBeDefined();
    expect(geometry.id).toBe('meshGeometry');
    expect(geometry.type).toBe(GeometryType.MESH);
    expect(geometry.data.actors.length).toBe(1);
    expect(geometry.sizeInBytes).toBeGreaterThan(0);
    expect(cache.getGeometry('meshGeometry')).toBe(geometry);
  });

  it('gives the cached mesh to a second call instead of throwing', () => {
    const first = createAndCacheGeometry('meshGeometry', stlOptions());

    expect(() =>
      createAndCacheGeometry('meshGeometry', stlOptions())
    ).not.toThrow();
    expect(createAndCacheGeometry('meshGeometry', stlOptions())).toBe(first);
  });

  it('lets loadAndCacheGeometry resolve to the cached mesh', async () => {
    const geometry = createAndCacheGeometry('meshGeometry2', stlOptions());

    expect(geometry).toBeDefined();
    await expect(loadAndCacheGeometry('meshGeometry2')).resolves.toBe(geometry);
  });

  it('rejects a mesh with a material and leaves nothing in the cache', () => {
    const options = stlOptions();
    options.geometryData.materialUrl = 'https://example.com/mesh.mtl';

    expect(() => createAndCacheGeometry('meshMaterial', options)).toThrow(
      /loadAndCacheGeometry/
    );
    expect(cache.getGeometryLoadObject('meshMaterial')).toBeUndefined();
  });

  it('rejects mesh data without an array buffer, as before', () => {
    const options = stlOptions();
    delete options.geometryData.arrayBuffer;

    expect(() => createAndCacheGeometry('meshMaterial', options)).toThrow(
      'Mesh must have an arrayBuffer'
    );
    expect(cache.getGeometryLoadObject('meshMaterial')).toBeUndefined();
  });

  it('keeps createMesh resolving to the same mesh geometry', async () => {
    const geometry = await createMesh('meshAsync', stlOptions().geometryData);

    expect(geometry.id).toBe('meshAsync');
    expect(geometry.type).toBe(GeometryType.MESH);
    expect(geometry.data.actors.length).toBe(1);
    expect(cache.getGeometryLoadObject('meshAsync')).toBeUndefined();
  });

  it('rejects an unknown mesh format without caching anything', () => {
    const options = stlOptions();
    options.geometryData.format = 'GLB';

    expect(() => createAndCacheGeometry('meshMaterial', options)).toThrow(
      /Mesh format must be one of/
    );
    expect(cache.getGeometryLoadObject('meshMaterial')).toBeUndefined();
  });

  it('rejects an inherited property name as a mesh format', () => {
    const options = stlOptions();
    options.geometryData.format = 'toString';

    expect(() => createAndCacheGeometry('meshMaterial', options)).toThrow(
      /Mesh format must be one of/
    );
    expect(cache.getGeometryLoadObject('meshMaterial')).toBeUndefined();
  });

  describe('after a pending load with the same id was removed', () => {
    let pendingLoad;
    let stored;
    let mesh;

    beforeEach(() => {
      const promise = new Promise((resolve, reject) => {
        pendingLoad = { resolve, reject };
      });
      stored = cache.putGeometryLoadObject('meshGeometry', { promise });
      cache.removeGeometryLoadObject('meshGeometry');
      mesh = createAndCacheGeometry('meshGeometry', stlOptions());
    });

    it('keeps the new mesh when the removed load fails', async () => {
      pendingLoad.reject(new Error('load failed'));

      await expect(stored).rejects.toThrow('load failed');
      expect(cache.getGeometry('meshGeometry')).toBe(mesh);
    });

    it('does not count or announce the removed load when it resolves', async () => {
      const onAdded = jest.fn();
      eventTarget.addEventListener(
        Events.GEOMETRY_CACHE_GEOMETRY_ADDED,
        onAdded
      );
      const increment = jest.spyOn(cache, 'incrementGeometryCacheSize');

      try {
        pendingLoad.resolve({ ...mesh, sizeInBytes: 1000 });
        await stored;

        expect(onAdded).not.toHaveBeenCalled();
        expect(increment).not.toHaveBeenCalled();
        expect(cache.getGeometry('meshGeometry')).toBe(mesh);
      } finally {
        increment.mockRestore();
        eventTarget.removeEventListener(
          Events.GEOMETRY_CACHE_GEOMETRY_ADDED,
          onAdded
        );
      }
    });
  });
});
