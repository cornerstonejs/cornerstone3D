---
id: check-after-upgrade
title: Check after the upgrade
summary: What to remove from your code, which numbers and pictures can differ from 5.x, and a short test for each area of the viewer.
---

# Check after the upgrade

Your viewer compiles and shows images. This page lists what a compiler cannot
tell you: behavior that changed under a name that stayed, and numbers that
differ because they are right now.

## Numbers that can differ from 5.x

Measure a known study again before you compare it with saved values. A
difference in this table is expected.

| Value                                                                 | Why it differs                                                                                                                                                                                      |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lengths and areas in `px` where a reformat said `mm`                  | The file states no pixel size. See [Units](./7-measurements.md#units-you-can-trust)                                                                                                                 |
| Volume of a segment in a series with gaps                             | Each slice has its [own depth](./7-measurements.md#the-volume-of-a-segment)                                                                                                                         |
| Volume in `voxels`                                                    | The depth or the pixel size is unknown                                                                                                                                                              |
| `BQML` or `raw` where a PET said `SUV`                                | The loader applied no factor. See [Units](./7-measurements.md#units-you-can-trust)                                                                                                                  |
| Values of a PET that is opened as a file                              | The loader now finds the dose in the file, so the values are SUV                                                                                                                                    |
| Values of a PET in g/mL, or of a Philips PET in counts                | The unit or the factor in the file gives SUV, also without a dose                                                                                                                                   |
| SUV peak near the edge of the scan                                    | Places outside the image no longer count as 0                                                                                                                                                       |
| Threshold of a series that still loads                                | A slice that has not arrived marks nothing. 5.x took it for zeros. [Wait for the volume](./12-loading-and-memory.md#wait-for-a-volume)                                                              |
| SUV peak with missing or uneven slices, or with a mask on some slices | The sphere lies [around the hottest voxel](./7-measurements.md#the-suv-peak), not at the best of ten places. The value is the same or lower. A complete series keeps the rule of 5.x, loaded or not |
| Start and end threshold ROIs, coronal and sagittal                    | They now go through the slices, not through one line of pixels                                                                                                                                      |
| Thresholds with another series, on a mask that is not axial           | With unequal spacing such as 1 x 1 x 4 mm, 5.x marked voxels beside the right ones                                                                                                                  |
| Longest diameter of a segment                                         | [Outlines](./13-contours-and-geometry.md#contours-from-a-mask) go around the voxels                                                                                                                 |
| Masks made from contours on a tilted series                           | [One layer](./13-contours-and-geometry.md#masks-from-contours), not a slab                                                                                                                          |
| Rings of the ETDRS grid                                               | 1, 3 and 6 mm by default, the sizes of the standard. 5.x drew 10, 30 and 60 mm. Saved grids change too. For other rings set `diameters` in the configuration of the tool                            |
| Areas with cutouts                                                    | A hole is subtracted                                                                                                                                                                                |
| NIfTI values                                                          | The [scale](./12-loading-and-memory.md#nifti-files) of the file is applied                                                                                                                          |

Values of a report that you load can be measured again. See
[Values from a report](./7-measurements.md#values-from-a-report).

## Code to remove

- Your own correction of a slice thickness, a NIfTI scale, or colors of an
  ultrasound file. The library does these now, and yours would apply twice.
- Code that turns the rows of a sagittal or coronal slice around after
  `utilities.getCurrentSliceData`. The first value is the top left of the screen.
- Windows for videos and slides that were chosen to
  [look right in 5.x](./14-video-slides-and-cine.md#window-a-video-or-a-slide).
- `recordHistory` on segment calls, and undo steps that you built with
  `LabelmapMemo`. See [Undo and previews](./11-undo-and-previews.md).
- Code that hides the brush for overlapping segments, stops at 255 segments, or
  adds a labelmap layer for the next one. The library handles all three.
- Code that converts a labelmap when a viewport changes its plane.
- Code that puts the orientation marker back into its corner after another
  viewport opened or closed. The marker stays there now.
- Code that reverses `labelmaps2D` from `generateLabelMaps2DFrom3D` before a SEG
  export. Entry `i` is now slice `i`, as `generateSegmentation` reads it.

## Code to add

- **Let go of images that you derive.** Call `cache.releaseImages`, see
  [What a full cache keeps](./12-loading-and-memory.md#what-a-full-cache-keeps).
- **Handle an answer that can be missing:** `undefined` statistics, `tlg`
  without SUV, `false` from an edit that was refused.
- **Catch promises that can reject:** a SEG that cannot be read, a NIfTI file that is
  not supported, an `AbortError` when a study closes while it opens.
- **`hasPixelSpacing`** in your own metadata provider.
- **Decide what a model may overwrite.** An AI mask now follows the same
  [overwrite mode](./10-edit-segments.md#overlap-and-locks) as a brush, so by
  default it takes voxels from other unlocked segments. Set `'none'` to keep
  them.
- **Choose the target of a drawing** when several segmentations fit a viewport:
  `view.configure({ activeSegmentationId })`.
- **Whole lists in a tool configuration.** Your array replaces the default array.
  5.x kept the default entries that yours left out.

## Events that fire at another moment

| Event                            | Now                                                                 |
| -------------------------------- | ------------------------------------------------------------------- |
| `SEGMENTATION_DATA_MODIFIED`     | Once for a stroke, when the button is released                      |
| `NEW_IMAGE`                      | When the picture changes, with a `cause`                            |
| `CAMERA_MODIFIED`                | Also when a stack is asked for an image. Read `cause`               |
| `IMAGE_VOLUME_LOADING_COMPLETED` | At the end of each load, also when images failed. It can fire again |

## Try these ten things

They take a few minutes and cover the places where a viewer usually depends on
the old behavior.

1. Open a CT. Scroll fast, and zoom while an image is on its way.
2. Turn a viewport to sagittal and back. Your measurements are still there.
3. Paint a tumor inside the liver with the
   [overwrite mode](./10-edit-segments.md#overlap-and-locks) that you want, and
   erase it again.
4. Lock the liver and paint over it. Then press Undo.
5. Run your model with a preview. Paint while it runs, and see that your
   message appears. Run it again, accept, and undo twice.
6. Export the segmentation and open the file again.
7. Open an old report, also beside an MPR, and compare the
   [values that show](./7-measurements.md#values-from-a-report) with those of the file.
8. Open a PET/CT, and read an SUV on the PET and on the fusion.
9. Open a 4D series in two viewports, and step one of them.
10. Open three large studies one after the other. Go back to the first. Its
    masks are still there.

## Saved data from 5.x

Open one file of each kind that your 5.x viewer wrote: a SEG, an RTSTRUCT and
an SR. Two things to know:

- **Layouts** that name `'stack'`, `'orthographic'` or `'perspective'` viewports
  have to be changed to
  [`'planar'` or `'volume3d'`](./2-planar-viewport.md#one-viewport-for-every-plane).
- **RTSTRUCT files that 5.x made from a mask** keep the voxels that they showed
  before, also where 5.x left an outline open at the edge of the image. What 5.x
  already lost when it wrote the file does not come back.
