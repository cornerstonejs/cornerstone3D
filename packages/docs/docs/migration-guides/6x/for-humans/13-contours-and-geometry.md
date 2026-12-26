---
id: contours-and-geometry
title: Contours, masks and geometry
summary: What changes when masks become contours, when contours become masks, and when RTSTRUCT and SEG files are read and written.
---

# Contours, masks and geometry

6.0 keeps the shape of a segment when it goes from a mask to contours, into a
file, and back. Some shapes and numbers therefore differ from 5.x. This page
says which ones, so you can tell a fix from a fault.

## Contours from a mask

**The outline goes around the voxels.** In 5.x it went through their centers, so
a segment was half a voxel too small on each side, and a segment of one voxel
had no contour at all.

| A square of 9 × 9 voxels of 1 mm | 5.x             | 6.0             |
| -------------------------------- | --------------- | --------------- |
| Longest diameter (bidirectional) | 11.31 mm        | 12.04 mm        |
| Back from contours to a mask     | 64 of 81 voxels | 81 of 81 voxels |

**A segment at the edge of the image has a closed contour.** 5.x wrote it as open
pieces and lost voxels at the edge. **A hole stays a hole.**

## Masks from contours

**A tilted series fills one layer.** An axial contour on a series that was
scanned at an angle now gives the voxels that its plane goes through. In 5.x
it filled a thick slab: about six times the voxels at 10 degrees. Volumes from
such conversions get smaller. Labelmaps that you stored stay as they are.
Convert the contours again to get the new mask.

**An open contour fills nothing.** It is a line or a marker. 5.x filled every
contour, so a U-shaped line became a region. Pieces that 5.x wrote for a mask
at the edge of the image are recognized and still fill.

**Contours of a 4D series are converted group by group.** Say which one you
want, or pass the viewport that shows it. Otherwise the call rejects. It
never mixes groups.

```ts
const mask = await polySeg.computeLabelmapData('tumorContours', {
  viewport,
  dimensionGroupNumber: 10,
});
if (mask) keepMask(mask);
```

A result that you ask for belongs to you. A labelmap that a viewport makes
for its own display changes when the contours change, so do not keep that one.

## Cut a spline

When a stroke cuts a stored spline or livewire contour, the control points no
longer describe the shape. As in 5.x, the result is stored as a freehand
contour. One Undo gives the spline and its control points back. A cut inside a
hole leaves the spline as it is.

## RTSTRUCT files

- **Coordinates can move a little at import.** Files round their numbers. A
  closed contour is put back onto its image, by up to 0.01 mm, or 0.09 mm in a
  file with one decimal. To find out whether a user edited a contour, compare
  it with the imported annotation, not with the file.
- **Markers and lines keep their type.** A `POINT` or an open line comes back
  out as it went in. To see a marker, turn on its cross:

```ts
segmentation.setDefaultStyle('Contour', { renderOnePointAsCrosshairs: true });
```

- **Keep markers in a segment of their own.** DICOM has one rule for a whole ROI:
  if one contour cuts a hole, no contour of it can be a marker or a line. The
  export refuses such a mix and says why.
- **Long outlines lose no shape.** Above the size limit of a DICOM number list
  the export leaves out points in the middle of straight lines.

## SEG files

A SEG with a broken frame rejects with the error of that frame. Before, the
import could wait for ever. Catch the error, and tell the user:

```ts
try {
  await loadSegmentation(dicomSeg);
} catch (error) {
  showMessage(`This segmentation cannot be read: ${(error as Error).message}`);
}
```

The images that the import had made are removed, so you can try again.
Segments that overlap in the file open and can be edited.

Very large files keep all their voxels. A file with one bit for each voxel can
have more than 8,192 frames of 512 x 512, for example with many segments on a
long series. Some older versions, 5.29.8 among them, can lose voxels of such a
file or move them to other frames when they save or read it, without an error. If
such a version read a good file, open the file again. If it saved the file,
voxels can be missing in it: save it again if you still have the original
segmentation.

## Series with missing or uneven slices

Images that do not form a regular volume stay in their acquisition plane, and
their masks keep one mask image for each image. You can paint them there, and
edit them from your code with
[`grid: { imageIds }`](./10-edit-segments.md#say-where-the-voxels-are).
[Volumes and statistics](./7-measurements.md#the-volume-of-a-segment) use the
real position of each slice.
