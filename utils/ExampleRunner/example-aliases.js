// Resolve old CLI names and keep links in published articles and bookmarks
// working without listing or bundling a second copy of each example.
const fs = require('node:fs');
const path = require('node:path');

const aliases = {
  stackBasic: ['basicPlanar'],
  volumeBasic: ['basicPlanar', '?plane=sagittal'],
  stacktovolume: ['basicPlanar', '?plane=acquisition'],
  multiVolumeAPI: ['genericMultiVolumeAPI'],
  labelmapSliceRendering: ['genericLabelmapRendering'],
  genericLabelmapSliceRendering: ['genericLabelmapRendering'],
  labelmapSliceRenderingTools: ['genericLabelmapSegmentationTools'],
  genericLabelmapSliceRenderingTools: ['genericLabelmapSegmentationTools'],
  dynamicVolume: ['genericDynamicVolume'],
  changeColormap: ['genericMultiVolumeAPI'],
  // Named after the plane they show, not the 5.x viewport class or labelmap kind.
  stackToVolumeFusion: ['acquisitionFusion'],
  segmentationStack: ['segmentationAcquisition'],
  segmentationVolume: ['segmentationMpr'],
  PolySegWasmContourToStackLabelmap: [
    'PolySegWasmContourToLabelmapAcquisition',
  ],
  PolySegWasmContourToVolumeLabelmap: ['PolySegWasmContourToLabelmapSagittal'],
  PolySegWasmSurfaceToStackLabelmap: [
    'PolySegWasmSurfaceToLabelmapAcquisition',
  ],
  PolySegWasmSurfaceToVolumeLabelmap: ['PolySegWasmSurfaceToLabelmapSagittal'],
  PolySegWasmStackLabelmapToSurface: [
    'PolySegWasmLabelmapToSurfaceAcquisition',
  ],
  PolySegWasmVolumeLabelmapToContour: ['PolySegWasmLabelmapToContour'],
  PolySegWasmVolumeLabelmapToSurface: ['PolySegWasmLabelmapToSurfaceMpr'],
  mprFromStack: ['mprFromAcquisition'],
  labelmapStatisticsVolume: ['labelmapStatisticsMpr'],
  stackToVolumeWithAnnotations: ['acquisitionToReformatWithAnnotations'],
  stackToVolumeWithSegmentations: ['acquisitionToReformatWithSegmentations'],
  stackViewportsWithSegmentationSync: [
    'acquisitionViewportsWithSegmentationSync',
  ],
  volumeViewportOrientation: ['acquisitionOrientation'],
  volumeViewportSynchronization: ['planarViewportSynchronization'],
  doubleClickWithStackAnnotationTools: ['doubleClickWithAnnotationTools'],
  // The PET/CT mask examples, named after the plane of the CT; the one with
  // the eye button on PET merged into the sagittal one.
  stackAndStackLabelmap: ['petCtLabelmapAcquisition'],
  stackAndVolumeLabelmap: ['petCtLabelmapSagittal'],
  volumeAndVolumeLabelmap: ['petCtLabelmapSagittal'],
};

function exampleName(name) {
  const key = Object.keys(aliases).find(
    (id) => id.toLowerCase() === name.toLowerCase()
  );
  return key ? aliases[key][0] : name;
}

function writeRedirects(output, examples) {
  for (const [from, [name, query = '']] of Object.entries(aliases)) {
    if (!examples.includes(name)) continue;
    const target = name + '.html' + query;
    fs.writeFileSync(
      path.join(output, from + '.html'),
      `<!doctype html>
<title>Cornerstone3D example moved</title>
<a href="${target}">Open ${name}</a>
<script>
  const target = new URL('${target}', location.href);
  for (const [key, value] of new URLSearchParams(location.search)) {
    target.searchParams.set(key, value);
  }
  target.hash = location.hash;
  location.replace(target.href);
</script>
`
    );
  }
}

module.exports = { exampleName, writeRedirects };
