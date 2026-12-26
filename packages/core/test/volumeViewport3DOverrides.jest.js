import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import vtkRenderer from '@kitware/vtk.js/Rendering/Core/Renderer';
import * as cornerstone3D from '../src/index';
import VolumeViewport3D from '../src/RenderingEngine/Viewports/Volume3D/VolumeViewport3D';
import { cleanUp, createLocalVolume } from './utils/cpuPlanarViewport';
import { createLocalDynamicVolume } from './utils/localDynamicVolume';
import { recordOverridableSteps } from './utils/recordOverridableSteps';
import {
  createSurface,
  createVolumeViewport3D,
} from './utils/volumeViewport3DOnStandInEngine';

const { cache, Enums } = cornerstone3D;
const { Events } = Enums;

/**
 * What a class of an application gets when it extends the 3D viewport and
 * overrides a public or a protected member: the answer or the step shows
 * everywhere where 6.0.0-beta.33 asked for it, and nowhere else. The class
 * hands work to files of functions, which do not know the viewport, so these
 * tests see when one of them is given something else than the member answers.
 */

const DYNAMIC = 'cornerstoneStreamingDynamicImageVolume:4d';

let made;

/** Mounts display sets on a viewport of a class. */
async function mount(ViewportClass, displaySets, defaultOptions = {}) {
  made = createVolumeViewport3D('3d', { ViewportClass, defaultOptions });
  await made.viewport.setDisplaySets(
    ...displaySets.map((displaySetId) => ({ displaySetId }))
  );

  return made.viewport;
}

const cameraOf = (viewport) => {
  const { focalPoint, parallelScale } = viewport.getViewState();

  return { focalPoint: focalPoint.map(Math.round), parallelScale };
};

beforeEach(async () => {
  cornerstone3D.init({});
  createLocalVolume('ct', { dimensions: [10, 20, 30] });
  createLocalVolume('pt', { dimensions: [8, 8, 8], spacing: [5, 5, 5] });
  createLocalDynamicVolume('4d', { groups: 4 });
  await createSurface('liver', [
    [100, 0, 0],
    [140, 0, 0],
    [100, 20, 60],
  ]);
});

afterEach(() => {
  made.destroy();
  cleanUp();
});

describe('An answer that a class of an application gives in a 3D viewport', () => {
  it('getDefaultActor: is what a reset and the zoom fit', async () => {
    class Mine extends VolumeViewport3D {
      getDefaultActor() {
        return this.getActors().find(
          ({ referencedId }) => referencedId === 'pt'
        );
      }
    }
    const viewport = await mount(Mine, ['ct', 'pt']);

    // The CT is 30 high and 10 wide, the PET 40 by 40, as the zoom counts it.
    expect(viewport.getZoom()).toBeCloseTo(40 / 20);
    viewport.resetViewState();
    expect(viewport.getZoom()).toBeCloseTo(1);
    expect(cameraOf(viewport).parallelScale).toBeCloseTo(20);
  });

  it('getActors: gives the default actor of a viewport that shows no display set, and the volumes by id', async () => {
    class Mine extends VolumeViewport3D {
      getActors() {
        return [{ uid: 'own', referencedId: 'own' }, ...super.getActors()];
      }
    }
    const viewport = await mount(Mine, []);

    expect(viewport.getDefaultActor().uid).toBe('own');
    expect(viewport.hasVolumeId('own')).toBe(true);
    await viewport.setDisplaySets({ displaySetId: 'ct' });
    expect(viewport.getDefaultActor().referencedId).toBe('ct');
  });

  it('getRenderer: gives the camera that the view state reads, and what an empty scene fits', async () => {
    const own = vtkRenderer.newInstance();

    own.getActiveCamera().setParallelScale(77);

    class Mine extends VolumeViewport3D {
      getRenderer() {
        return this.usesOwn ? own : super.getRenderer();
      }
    }
    const viewport = await mount(Mine, ['liver']);

    viewport.usesOwn = true;
    expect(viewport.getViewState().parallelScale).toBe(77);
    expect(viewport.getVtkActiveCamera()).toBe(own.getActiveCamera());
    // The own renderer shows nothing, so there is nothing to fit.
    expect(viewport.getZoom()).toBe(1);
    expect(viewport.getResolvedView().fit).toBeUndefined();
  });

  it('getVtkActiveCamera and getRenderer: give the view that the orientation of the options starts from', async () => {
    const asked = [];

    class Mine extends VolumeViewport3D {
      getRenderer() {
        asked.push('renderer');

        return super.getRenderer();
      }
      getVtkActiveCamera() {
        asked.push('camera');

        return { ...super.getVtkActiveCamera(), getViewUp: () => [1, 0, 0] };
      }
    }
    // An orientation without a view up takes the one of the camera.
    made = createVolumeViewport3D('3d', {
      ViewportClass: Mine,
      defaultOptions: { orientation: { viewPlaneNormal: [0, 0, 1] } },
    });

    expect(asked).toEqual(expect.arrayContaining(['camera', 'renderer']));
    expect(made.viewport.getRenderer().getActiveCamera().getViewUp()).toEqual([
      1, 0, 0,
    ]);
  });

  it('getBinding: says which volume a display set shows', async () => {
    class Mine extends VolumeViewport3D {
      getBinding(displaySetId) {
        return displaySetId === 'ct' && this.hidesCt
          ? undefined
          : super.getBinding(displaySetId);
      }
    }
    const viewport = await mount(Mine, ['ct', 'pt']);

    viewport.hidesCt = true;
    expect(viewport.getVolumeIds()).toEqual(['pt']);
    expect(viewport.getVolumeId({ volumeId: 'ct' })).toBeUndefined();
    expect(viewport.getImageIds('ct')).toEqual([]);
    expect(viewport.getImageData('ct')).toBeUndefined();
    expect(viewport.getDisplaySetIdForVolumeId('ct')).toBeUndefined();
    expect(viewport.getViewReference({ volumeId: 'ct' }).volumeId).toBe(
      undefined
    );
    expect(viewport.getDisplaySets()).toEqual([
      { displaySetId: 'ct', options: { role: 'source' } },
      { displaySetId: 'pt', options: { role: 'overlay', volumeId: 'pt' } },
    ]);
  });

  it.each([
    ['getVolumeIds', () => []],
    ['getDisplaySetIdForVolumeId', () => 'ct'],
  ])('%s: says which volume has the time points', async (member, answer) => {
    class Mine extends VolumeViewport3D {}
    const viewport = await mount(Mine, ['ct', '4d']);
    const groups = [];

    viewport.element.addEventListener(
      Events.VIEWPORT_DIMENSION_GROUP_CHANGED,
      ({ detail }) => groups.push(detail.dimensionGroupNumber)
    );
    cache.getVolume(DYNAMIC).dimensionGroupNumber = 2;
    viewport.setViewState({ dimensionGroupNumber: 3 });
    expect(groups).toEqual([2, 3]);
    expect(() => viewport.setViewState({ dimensionGroupNumber: 9 })).toThrow(
      RangeError
    );

    // Now no volume of this viewport has any.
    Mine.prototype[member] = answer;
    viewport.setViewState({ dimensionGroupNumber: 9 });
    viewport.setViewReference({ dimensionGroupNumber: 1 });
    viewport.resetViewState();
    cache.getVolume(DYNAMIC).dimensionGroupNumber = 4;
    expect(groups).toEqual([2, 3]);
  });

  it('getCurrentBinding: is the display set that a call without an id means', async () => {
    class Mine extends VolumeViewport3D {
      getCurrentBinding() {
        return this.bindings.get('pt') ?? super.getCurrentBinding();
      }
    }
    const viewport = await mount(Mine, ['ct', 'pt']);

    viewport.setDisplaySetAppearance({ sharpening: 1 });
    expect(viewport.getVolumeId()).toBe('pt');
    expect(viewport.getImageIds()).toEqual(cache.getVolume('pt').imageIds);
    expect(viewport.getImageData().spacing).toEqual([5, 5, 5]);
    expect(viewport.getDefaultActor().referencedId).toBe('pt');
    expect(viewport.getViewReference().displaySetId).toBe('pt');
    expect(viewport.getDisplaySetAppearance('pt')).toEqual({ sharpening: 1 });
    expect(viewport.getRenderPasses()).toHaveLength(1);
    expect(viewport.getZoom()).toBeCloseTo(2);
  });

  it('getSourceBinding: is not what a call without an id means, and gives the range', async () => {
    class Mine extends VolumeViewport3D {
      getSourceBinding() {
        return this.bindings.get('pt') ?? super.getSourceBinding();
      }
    }
    const viewport = await mount(Mine, ['ct', 'pt']);

    cache.getVolume('pt').voxelManager.setAtIJK(1, 1, 1, 7);
    expect(viewport.getVolumeId()).toBe('ct');
    expect(viewport.getScalarRange()).toEqual(
      cache.getVolume('pt').voxelManager.getRange()
    );
  });

  it('getRuntimeCamera, getViewState and getFrameOfReferenceUID: show in the view, its reference and its events', async () => {
    class Mine extends VolumeViewport3D {
      getRuntimeCamera() {
        return { ...super.getRuntimeCamera(), focalPoint: [1, 2, 3] };
      }
      getFrameOfReferenceUID() {
        return 'own frame';
      }
    }
    const viewport = await mount(Mine, ['ct']);
    const events = [];

    viewport.element.addEventListener(Events.CAMERA_MODIFIED, ({ detail }) =>
      events.push([detail.previousCamera.focalPoint, detail.camera.focalPoint])
    );
    viewport.setViewReference({ FrameOfReferenceUID: 'cpuPlanarFrame' });
    viewport.setViewReference({
      FrameOfReferenceUID: 'own frame',
      viewPlaneNormal: [1, 0, 0],
    });
    expect(events).toEqual([
      [
        [1, 2, 3],
        [1, 2, 3],
      ],
    ]);
    expect(viewport.getViewReference()).toMatchObject({
      FrameOfReferenceUID: 'own frame',
      cameraFocalPoint: [1, 2, 3],
    });
  });

  it('startSetDisplaySets: does not let an older call replace the scene of a newer one', async () => {
    class Mine extends VolumeViewport3D {
      startSetDisplaySets() {
        super.startSetDisplaySets();

        return () => false;
      }
    }
    const viewport = await mount(Mine, []);
    const { load } = viewport.dataProvider;
    let open;
    const gate = new Promise((resolve) => {
      open = resolve;
    });

    viewport.dataProvider.load = async (displaySetId, options) => {
      const data = await load.call(
        viewport.dataProvider,
        displaySetId,
        options
      );

      await (displaySetId === 'ct' && gate);

      return data;
    };

    const older = viewport.setDisplaySets({ displaySetId: 'ct' });

    await viewport.setDisplaySets({ displaySetId: 'pt' });
    open();
    await older;
    expect(viewport.getVolumeIds()).toEqual(['pt']);
  });

  it('bindDisplaySet: a volume that the class binds itself does not become the one that a call without an id means', async () => {
    const viewport = await mount(class extends VolumeViewport3D {}, ['ct']);

    await viewport.bindDisplaySet('pt', {
      renderMode: 'vtkVolume3d',
      role: 'source',
    });
    expect(viewport.getVolumeId()).toBe('ct');
    expect(viewport.getVolumeIds()).toEqual(['pt', 'ct']);
  });
});

describe('The steps of a 3D viewport that a class of an application can override', () => {
  it('come in one order for each call', async () => {
    const { Recorded, stepsOf } = recordOverridableSteps(VolumeViewport3D, [
      'addLoadedData',
      'applyMountedAppearance',
      'applyPendingViewFraming',
      'modified',
      'onDestroy',
      'queueAddDisplaySet',
      'removeAllData',
      'removeDisplaySetBinding',
      'render',
      'renderBindings',
      'resizeBindings',
      'resolveAddRole',
      'setAppearanceState',
      'stageMountedAppearance',
      'startSetDisplaySets',
      'takePendingViewFraming',
      'triggerCameraModifiedEvent',
      'triggerCameraResetEvent',
      'triggerDisplaySetsChanged',
    ]);
    const viewport = await mount(Recorded, ['ct']);
    const mountOf = (events) =>
      `stageMountedAppearance addLoadedData render renderBindings applyMountedAppearance ${events}`;

    expect({
      set: await stepsOf(() => viewport.setDisplaySets({ displaySetId: 'pt' })),
      add: await stepsOf(() => viewport.addDisplaySet('ct')),
      view: await stepsOf(() => viewport.setViewState({ parallelScale: 9 })),
      zoom: await stepsOf(() => viewport.setZoom(3)),
      reset: await stepsOf(() => viewport.resetViewState()),
      resize: await stepsOf(() => viewport.resize()),
      look: await stepsOf(() =>
        viewport.setDisplaySetAppearance({ opacity: 0.5 })
      ),
      remove: await stepsOf(() => viewport.removeDisplaySet('ct')),
      destroy: await stepsOf(() => viewport.destroy()),
    }).toEqual({
      set: `startSetDisplaySets removeAllData removeDisplaySetBinding render renderBindings ${mountOf('triggerCameraModifiedEvent triggerDisplaySetsChanged')}`,
      add: `queueAddDisplaySet resolveAddRole ${mountOf('triggerDisplaySetsChanged')}`,
      view: 'modified render renderBindings triggerCameraModifiedEvent',
      zoom: 'modified render renderBindings triggerCameraModifiedEvent',
      reset:
        'render renderBindings triggerCameraModifiedEvent triggerCameraResetEvent',
      resize: 'takePendingViewFraming resizeBindings applyPendingViewFraming',
      look: 'setAppearanceState render renderBindings',
      remove:
        'removeDisplaySetBinding render renderBindings triggerDisplaySetsChanged',
      destroy: 'removeDisplaySetBinding onDestroy',
    });
  });
});
