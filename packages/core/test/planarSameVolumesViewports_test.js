import * as cornerstone3D from '../src/index';
import * as testUtils from '../../../utils/test/testUtils';
import {
  createNextViewport,
  createSeries,
  showStack,
  showVolume,
} from './utils/planarSeriesBothModes';

const { utilities, Enums } = cornerstone3D;
const { OrientationAxis } = Enums;

const renderingEngineId = utilities.uuidv4();

/** The ids of the viewports, sorted. */
function idsOf(viewports) {
  return viewports.map(({ id }) => id).sort();
}

describe('utilities.getViewportsWithSameVolumes on direct next planar viewports -- ', () => {
  let renderingEngine;

  beforeEach(function () {
    renderingEngine = testUtils.setupTestEnvironment({
      renderingEngineId,
    }).renderingEngine;
  });

  afterEach(function () {
    testUtils.cleanupTestEnvironment({ renderingEngineId });
    cornerstone3D.displaySetRegistry.clear();
  });

  it('gives the planar viewports that show the same volume in any orientation, the target among them, as the 5.x volume viewports', async function () {
    const series = await createSeries({ id: 'sameVolumesFirst' });
    const other = await createSeries({ id: 'sameVolumesSecond' });
    const axial = createNextViewport(renderingEngine, 'axial');
    const copy = createNextViewport(renderingEngine, 'copy');
    const sagittal = createNextViewport(renderingEngine, 'sagittal');
    const otherVolume = createNextViewport(renderingEngine, 'otherVolume');
    const stack = createNextViewport(renderingEngine, 'stack');

    await showVolume(axial, series, 2);
    await showVolume(copy, series, 4);
    await showVolume(sagittal, series, 0, {
      orientation: OrientationAxis.SAGITTAL,
    });
    await showVolume(otherVolume, other, 2);
    await showStack(stack, series, 2);

    expect(axial.getCurrentMode()).toBe('volume');
    expect(stack.getCurrentMode()).toBe('stack');
    expect(idsOf(utilities.getViewportsWithSameVolumes(axial))).toEqual([
      'axial',
      'copy',
      'sagittal',
    ]);
    expect(
      idsOf(utilities.getViewportsWithSameVolumes(sagittal, renderingEngineId))
    ).toEqual(['axial', 'copy', 'sagittal']);
    expect(idsOf(utilities.getViewportsWithSameVolumes(otherVolume))).toEqual([
      'otherVolume',
    ]);
    // The 5.x name is a deprecated alias of the same function.
    expect(
      idsOf(utilities.getVolumeViewportsContainingSameVolumes(sagittal))
    ).toEqual(idsOf(utilities.getViewportsWithSameVolumes(sagittal)));
  });

  it('counts each volume as often as it is shown, so two display sets of one volume are not that volume and another', async function () {
    const series = await createSeries({ id: 'sameVolumesTwice' });
    const other = await createSeries({ id: 'sameVolumesOther' });
    const options = {
      orientation: OrientationAxis.ACQUISITION,
    };
    const twice = createNextViewport(renderingEngine, 'twice');
    const twiceToo = createNextViewport(renderingEngine, 'twiceToo');
    const mixed = createNextViewport(renderingEngine, 'mixed');

    [
      ['twice:first', series],
      ['twice:second', series],
      ['twice:other', other],
    ].forEach(([displaySetId, { imageIds, volumeId }]) =>
      cornerstone3D.displaySetRegistry.add(displaySetId, {
        imageIds,
        volumeId,
      })
    );
    await twice.setDisplaySets(
      { displaySetId: 'twice:first', options },
      { displaySetId: 'twice:second', options }
    );
    await twice.ensureVolume();
    await twiceToo.setDisplaySets(
      { displaySetId: 'twice:first', options },
      { displaySetId: 'twice:second', options }
    );
    await twiceToo.ensureVolume();
    await mixed.setDisplaySets(
      { displaySetId: 'twice:first', options },
      { displaySetId: 'twice:other', options }
    );
    await mixed.ensureVolume();

    expect(twice.getActors().map(({ referencedId }) => referencedId)).toEqual([
      series.volumeId,
      series.volumeId,
    ]);
    expect(mixed.getActors().length).toBe(2);
    expect(idsOf(utilities.getViewportsWithSameVolumes(twice))).toEqual([
      'twice',
      'twiceToo',
    ]);
    expect(idsOf(utilities.getViewportsWithSameVolumes(mixed))).toEqual([
      'mixed',
    ]);
  });
});
