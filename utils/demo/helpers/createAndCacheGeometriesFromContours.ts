import { geometryLoader, Enums } from '@cornerstonejs/core';
import assetsURL from '../../assets/assetsURL.json';

/** Cache the example's contours and return their geometry IDs. */
export async function createAndCacheGeometriesFromContours(
  name: string
): Promise<string[]> {
  const data = await fetch(assetsURL[name]).then((res) => res.json());

  return data.contourSets.map((contourSet) => {
    geometryLoader.createAndCacheGeometry(contourSet.id, {
      type: Enums.GeometryType.CONTOUR,
      geometryData: contourSet,
    });
    return contourSet.id;
  });
}
