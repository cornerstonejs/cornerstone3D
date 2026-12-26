# rtstruct-5.29.8

`rtstruct-5.29.8.dcm` is an RTSTRUCT that the published 5.29.8 wrote. Do not
make it again with newer code: it shows how old files look.

- Written on 22 Dec 2026 in Chromium with `@cornerstonejs/core`, `tools` and
  `adapters` 5.29.8 from npm, `@kitware/vtk.js` 36.4.1 and `@dcmjs-org/*` 1.1.1.
- `RTSS.generateRTSSFromRepresentation` exported a stack labelmap through the
  compute worker of the package. `datasetToBlob` wrote the file.
- Synthetic data: three axial images of 16 x 12 pixels, pixel spacing 1.1 by
  0.6 mm (rows, columns), positions `[-41.3, 12.7, 905.625 + 2 * k]`.
- SHA-256: `27f2235c62c8f6d46b0deca25c4fa69a2435dbee843a78fe1747f01e8678dfea`

`rtstruct-5.29.8.json` has two sets of slices, one character per voxel:

- `mask`: the labelmap that was exported.
- `shown`: the voxels that an import of the file gives in 6.0.0-beta.30, which
  closes every contour like 5.x.

  5.x set the first and last column to 0 and traced through the voxel centres. It
  did not close an outline at the first and last row, and broke it once more where
  it began to trace. So segments 1, 2, 3 and 6 are `OPEN_PLANAR` pieces that join
  end to start, and `shown` has fewer voxels than `mask`. All contours of a segment
  name the image of its first slice, also those of segments 1 and 2 on slice 2.

# rtstruct-5.29.8-tilted

`rtstruct-5.29.8-tilted.dcm` was written in the same way, from a series tilted by
3 degrees: three images of 14 x 14 pixels with the same pixel spacing, slices 2 mm
apart, rows along `[0.99863, 0, 0.05234]` and columns along `[0, 1, 0]`. Slices 1
and 2 have a disc that the last row cuts. 5.x rounded its points to hundredths of a
millimetre, so they lie up to 0.005 mm off their slice.

- SHA-256: `02a5f2248533d75566918eb14216bad1fcbfbd1a755eebc9027fa8cd912ec5b9`
