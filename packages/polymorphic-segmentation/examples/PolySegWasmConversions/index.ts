import './example.css';
import '@kitware/vtk.js/Rendering/Profiles/Geometry';
import vtkGenericRenderWindow from '@kitware/vtk.js/Rendering/Misc/GenericRenderWindow';
import vtkActor from '@kitware/vtk.js/Rendering/Core/Actor';
import vtkMapper from '@kitware/vtk.js/Rendering/Core/Mapper';
import vtkPolyData from '@kitware/vtk.js/Common/DataModel/PolyData';
import type { Labelmap, PolyData } from '@cornerstonejs/polyseg-wasm';
import setTitleAndDescription from '../../../../utils/demo/helpers/setTitleAndDescription';

setTitleAndDescription(
  'PolySeg conversions',
  'Choose an ICR sample. Drag a mesh to rotate it or scroll through a labelmap with the slider. The timer measures one converter call inside the worker.'
);

const samples: { name: string; url: URL; labels?: number[] }[] = [
  {
    name: 'Transverse · 21 contours',
    url: new URL(
      '../../../polyseg-wasm/test/fixtures/contour_rois/Trans.dat',
      import.meta.url
    ),
  },
  {
    name: 'Sagittal · 34 contours',
    url: new URL(
      '../../../polyseg-wasm/test/fixtures/contour_rois/Saggital.dat',
      import.meta.url
    ),
  },
  {
    name: 'Coronal · 57 contours',
    url: new URL(
      '../../../polyseg-wasm/test/fixtures/contour_rois/coronal.dat',
      import.meta.url
    ),
  },
  {
    name: 'Mixed · 21 contours',
    url: new URL(
      '../../../polyseg-wasm/test/fixtures/contour_rois/mixed.dat',
      import.meta.url
    ),
  },
  {
    name: 'BODY · 482 contours',
    url: new URL(
      '../../../polyseg-wasm/test/fixtures/contour_rois/BODY.dat',
      import.meta.url
    ),
  },
  {
    name: 'Body · NIfTI',
    url: new URL(
      '../../../polyseg-wasm/test/fixtures/niftis/body.nii.gz',
      import.meta.url
    ),
    labels: [1],
  },
  {
    name: 'Lungs · NIfTI',
    url: new URL(
      '../../../polyseg-wasm/test/fixtures/niftis/lungs.nii.gz',
      import.meta.url
    ),
    labels: [1, 2],
  },
  {
    name: 'Segmentator · NIfTI',
    url: new URL(
      '../../../polyseg-wasm/test/fixtures/niftis/segmentator.nii.gz',
      import.meta.url
    ),
    labels: [13, 14, 15, 16, 17],
  },
];

const toolbar = document.getElementById('demo-toolbar');
const content = document.getElementById('content');
const sample = document.createElement('select');
const conversion = document.createElement('select');
const run = document.createElement('button');
const status = document.createElement('output');
sample.ariaLabel = 'ICR sample';
conversion.ariaLabel = 'Conversion';
run.textContent = 'Run conversion';
samples.forEach(({ name }) => sample.add(new Option(name)));
for (const method of [
  'Contour → surface',
  'Contour → labelmap',
  'Labelmap → surface',
  'Surface → labelmap',
  'Contour → ribbon',
  'Ribbon → labelmap',
]) {
  conversion.add(new Option(method));
}
toolbar.append(sample, conversion, run, status);

const scene = document.createElement('div');
const canvas = document.createElement('canvas');
const slider = document.createElement('input');
slider.type = 'range';
slider.ariaLabel = 'Labelmap slice';
const slice = document.createElement('output');
content.append(scene, canvas, slider, slice);
const view = vtkGenericRenderWindow.newInstance({
  background: [0.05, 0.1, 0.16],
});
view.setContainer(scene);
const mapper = vtkMapper.newInstance();
const actor = vtkActor.newInstance();
actor.setMapper(mapper);
actor.getProperty().setColor(0.36, 0.86, 0.81);
view.getRenderer().addActor(actor);
const camera = view.getRenderer().getActiveCamera();
camera.setPosition(1, -1.5, 0.8);
camera.setViewUp(0, 0, 1);

function showMesh({ points, polys }: PolyData) {
  const mesh = vtkPolyData.newInstance();
  mesh.getPoints().setData(points, 3);
  mesh.getPolys().setData(polys);
  mapper.setInputData(mesh);
  view.resize();
  view.getRenderer().resetCamera();
  view.getRenderWindow().render();
  return (points.length / 3).toLocaleString() + ' vertices';
}

function showMask({ data, dimensions }: Labelmap) {
  const [width, height, depth] = dimensions;
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const pixels = ctx.createImageData(width, height);
  slider.min = '1';
  slider.max = String(depth);
  slider.value = String(Math.ceil(depth / 2));
  function paint() {
    const offset = (slider.valueAsNumber - 1) * width * height;
    const label = [92, 219, 206, 255];
    const empty = [13, 26, 41, 255];
    for (let i = 0; i < width * height; i++) {
      pixels.data.set(data[offset + i] ? label : empty, i * 4);
    }
    ctx.putImageData(pixels, 0, 0);
    slice.value = ' Slice ' + slider.value + ' / ' + depth;
  }
  slider.oninput = paint;
  paint();
  return dimensions.join(' × ') + ' voxels';
}

const worker = new Worker(new URL('./convert.ts', import.meta.url), {
  type: 'module',
});
function busy(active: boolean) {
  sample.disabled = conversion.disabled = run.disabled = active;
}
function start() {
  const { url, labels } = samples[sample.selectedIndex];
  for (const option of Array.from(conversion.options)) {
    option.disabled = Boolean(labels) && option.value !== 'Labelmap → surface';
  }
  if (labels) conversion.value = 'Labelmap → surface';
  busy(true);
  status.value = 'Converting…';
  worker.postMessage({ file: url.href, method: conversion.value, labels });
}
worker.onmessage = ({ data: { output, elapsed, error } }) => {
  busy(false);
  if (error || (!output?.points && !output?.data)) {
    status.value = error ?? 'Empty result';
    return;
  }
  scene.hidden = Boolean(output.data);
  canvas.hidden = slider.hidden = slice.hidden = !scene.hidden;
  slider.oninput = null;
  const summary = output.data ? showMask(output) : showMesh(output);
  status.value = elapsed.toFixed(2) + ' ms · ' + summary;
};
worker.onerror = (event) => {
  busy(false);
  status.value = event.message;
};
sample.onchange = conversion.onchange = run.onclick = start;
canvas.hidden = slider.hidden = slice.hidden = true;
start();
