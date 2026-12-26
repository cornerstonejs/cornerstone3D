---
id: viewportReferencePresentation
title: Viewport Image Selection Reference and Framing
summary: System for specifying which image a viewport displays and how it is presented, enabling transfer of views between viewports and navigation to specific images
---

# Viewport Image Selection Reference and Framing

The reference and the framing of a viewport specify what image a viewport
is displaying, and how the image is framed. These are specified in several ways
so that a view can be transfered from one viewport to another, or can be remembered in order
to restore a view later. Getting a reference can be done either for the current image,
or a specific slice of the view, ordered/numbered in the same way that the scrolling positions
are numbered/ordered.

Some specific use cases for this are:

- Referencing a specific image for a tool
  - Uses `ViewReference` to specify an image to apply to
  - Uses `isReferenceViewable` to determine if the tool should be displayed or not
  - Uses `isReferenceViewable` to determine which of a set of viewports is best suited to navigating to an image
  - Uses `setViewReference(viewRef)` to navigate to the specified image
- Restoring an earlier view, or showing it again in another plane or another viewport
  - Uses `ViewReference` and `ViewFraming` to store the image information,
    and `getDisplaySetAppearance` to store the VOI, which the framing
    does not hold
- Applying interpolation to image sets
  - Uses `getViewReference` with a specific image position to get references to
    images in between or related to nearby annotations to interpolate
- Resizing and sync display framing
  - Viewports read the framing with `viewport.getViewFraming()` and apply it
    with `viewport.setViewFraming(...)`, which calls
    `viewportProjection.withFraming(...)` and `viewport.setViewState(...)`

## View Reference

A view reference specifies what image a view contains, typically identified as the referenced
image id, as well as the frame of reference/focal point related information. Specifically, this
allows correct correlation between viewports containing the same images or same frame of reference
but in different orders of their image ids, or in volumes.

A very important use case for the view reference is as a base for the metadata for annotations
where the annotation metadata specifies which image it applies to. The view reference in that
case is used both to determine if an image is applicable to a given view, as well as to
determine if a viewport could navigate to display the given annotation, either with or without
navigation and/or orientation changes. Then, to navigate to the given reference,
the `viewport.setViewReference` is called to apply the given navigation. A planar
viewport answers with one rule in the acquisition plane and in a reformat,
however it draws (see [One rule, however the viewport draws](#one-rule-however-the-viewport-draws)).

The `ViewReference` contains a number of fields that determine the view, the
important ones being `referencedImageId` for an image, and `cameraFocalPoint`,
`viewPlaneNormal` and `FrameOfReferenceUID` for a plane. A planar viewport
fills in both where it can, so that a reference applies to a view in the
acquisition plane and to a reformat.

### referencedImageId

The referenced image id names one image. An image identifies its data
itself, so it needs no frame of reference, and a viewport that has the image
can navigate to it. A planar viewport gives it whenever the slice on display
is an image, which is the case in the acquisition plane. A slice of a
reformat, such as a sagittal slice of an axial series, lies on no image and
names none.

#### `referencedImageId` and `sliceIndex`

The slice index counts the slices of the view. Where a planar viewport draws
its images, it is the index into its image ids. Where it cuts the slice from
the volume of the images, it counts the slices of its plane, sorted by
position, so the same image can have another index. A reference that names an
image or a point is checked by those, and its slice index counts only where
nothing else places it, or for a range of slices. `sliceIndex` is never
required.

For video viewports, the referenced image id will be the video image id, while the slice
index can be either a single frame or it can be an array range

### Frame of reference, focal point and normal

The frame of reference, focal point and normal place a reference in space,
so it also applies to a reformat and to other data of the same frame of
reference. A planar viewport gives them in every plane. A reference that
names only a frame of reference places nothing, and it is viewable on any
slice of that frame.

### `volumeId`, `sliceIndex` and `viewPlaneNormal`

Where a planar viewport cuts the slice from the volume of the images, its
reference also names that volume (`volumeId`), with the slice index and the
view plane normal of the view. Where it draws its images, the reference
names no volume. A reference that names a volume is viewable only on a
viewport that has mounted that volume (`viewport.hasVolumeId(volumeId)`),
and `setViewReference` uses its slice index only where the viewport cuts the
slice from that volume.

### One rule, however the viewport draws

`isReferenceViewable` gives the same answer for the same display set on the
same slice, whether the viewport draws its images or cuts the slice from
their volume, and after a change of render backend or texture mode. A
reference is viewable when what it names is mounted (its frame of reference,
display set, volume or image) and it lies in the plane, on the slice and in
the dimension group on display. `withNavigation` also takes another slice or
dimension group of that plane, and `withOrientation` another plane.

- **An image decides by itself.** In the acquisition plane a reference whose
  image is on display is viewable whatever plane it names, and one whose
  image the viewport has is viewable with navigation. In a reformat an image
  of the viewport is viewable with orientation and navigation.
- **A point places a reference.** A focal point, a plane restriction or the
  points of an annotation place it. With orientation alone the view turns
  about its focal point and moves through no slice.
- **Images turn only when they can be reformatted.** In the acquisition
  plane, `withOrientation` takes another plane when the images form a
  regular grid, and `asVolume` asks the same without the grid.

- **A plane without an up direction shows a standard view.** A finding from a
  DICOM SR often has only the points that span its plane
  (`planeRestriction`). The viewport then takes the closest of the axial,
  sagittal and coronal views, laid into that plane. A drawn line never becomes
  the up direction.

While a stack loads the image of a scroll, `getViewReference()` describes the
image on the screen, and `isReferenceViewable` answers for it. To ask about the
new image, await the jump, for example `await viewport.setImageIdIndex(40)`.

_warning_ do not assume that the slice index of one view correlates to the
slice index of another, even when both show the SAME image, or that the
frame number has ANY correlation to slice index or vice-versa.

`setViewReference` goes to the image that the reference names, else to the
slice of its point, else to its slice index. For a reference of another
plane it turns the view, where the images can be reformatted. A reference
that names an image that a viewport drawing its images does not hold moves
nothing. The [rendering changes](../../migration-guides/6x/for-agents/2-rendering-changes.md)
list every case that differs from the 5.x stack and volume viewports.

Specific additional behaviour for detecting 1d and 2d points maybe added in the
future (to allow lines and points to appear on view other than original).

## View Framing

The framing specifies the pan, zoom, rotation, flips and display
area of a viewport: the camera. `viewport.getViewFraming()` or
`viewportProjection.getFraming(viewport)` reads it, and
`viewport.setViewFraming(framing)` applies it (`viewportProjection.withFraming(viewport, framing)`
gives the view state that applies it).
The pan and zoom are specified as percentage values relative to the viewport size
and the original display area (which is included if specified). This allows
applying the same framing to a variety of viewport sizes that may
or may not display the same image instance.

The framing holds no VOI. The VOI (`voiRange`, the lower and upper
values of the window), the VOI LUT function (`voiLUTFunction`), `invert` and
the colormap belong to the appearance of a display set:
`viewport.getDisplaySetAppearance(displaySetId)` reads what a caller set,
`viewport.getEffectiveDisplaySetAppearance(displaySetId)` what is drawn, and
`viewport.setDisplaySetAppearance(displaySetId, props)` applies them. To show
an image again as it was, keep both (see "Remember a view and show it again"
below).

Some typical uses cases for the framing are:

- Remembering how an image is presented to allow displaying the same framing later,
  e.g., when a viewport shows another series and then returns to the
  original one.
- Syncing similar but not identical viewports, for example, syncing some or all framing
  attributes between different CT views.
- Resizing of viewports, used to remember the relative positions so that the
  image remains in the same "relative" position.

## `setViewReference` and View Framing

The `viewport.setViewReference` API navigates to the specified reference.
`viewport.setViewFraming(...)` applies a framing (it is the
`setViewPresentation` of the 5.x legacy viewports); it calls
`viewportProjection.withFraming(...)`, which translates a framing patch to the
viewport family's native `ViewState`, and `viewport.setViewState(...)`.
The VOI is not part of it: apply it with `viewport.setDisplaySetAppearance(...)`.
If both reference and framing are being applied, then the view reference
must be applied first. A render is required afterwards to complete the view
change since multiple parts of the view may be affected.

Some example code is shown below for various uses. This assumes that
`viewports` is an array of viewports of various types, and that `viewport` is
a specific one to apply a change to. The reference and the framing are
in `viewRef` and `viewPres` respectively.

### Navigate to a given annotation

```javascript
const { metadata } = annotation;
if (viewport.isReferenceViewable(metadata, { withNavigation: true })) {
  viewport.setViewReference(metadata);
} else {
  // throw error indicating view isn't compatible or other behaviour
  // such as mounting another display set
}
```

### Finding the best viewport for displaying an annotation

A viewport in the acquisition plane turns to another plane by itself when its
images form a regular grid. So `isReferenceViewable` without
`withOrientation` is false for a reference in another plane, and with
`withOrientation` it answers for that turn, as `setViewReference` makes it.
The option `asVolume` asks the same without the grid, as on the legacy stack
viewport. A reference made in a reformat names the volume (`volumeId`) and
the display set it was made on (`displaySetId`), and no image, so only a
viewport that has mounted that display set or volume takes it. To show such a
reference in a viewport that shows the same images under another display set,
mount the display set of the reference there. The function then resolves
with the viewport, and `viewport.setViewReference(metadata)` turns it to the
plane of the reference.

```ts
import { cache, PlanarViewport } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import type { Types as ToolsTypes } from '@cornerstonejs/tools';

async function findViewportForAnnotation(
  annotation: ToolsTypes.Annotation,
  viewports: Types.IViewport[]
): Promise<Types.IViewport | undefined> {
  const { metadata } = annotation;

  // If there is a viewport already displaying this, then just return it.
  const alreadyDisplayingViewport = viewports.find((viewport) =>
    viewport.isReferenceViewable(metadata)
  );
  if (alreadyDisplayingViewport) return alreadyDisplayingViewport;

  // If there is a viewport that just needs navigation, then return it
  const navigateViewport = viewports.find((viewport) =>
    viewport.isReferenceViewable(metadata, { withNavigation: true })
  );
  if (navigateViewport) return navigateViewport;

  // If there is a viewport showing the volume that could show it after a
  // change of orientation and a move to its slice, use it.
  const orientationViewport = viewports.find((viewport) =>
    viewport.isReferenceViewable(metadata, {
      withOrientation: true,
      withNavigation: true,
    })
  );
  if (orientationViewport) return orientationViewport;

  // If a viewport shows the images of the volume of the reference under
  // another display set, mount the display set of the reference there.
  const volumeImageIds = metadata.volumeId
    ? cache.getVolume(metadata.volumeId)?.imageIds
    : undefined;

  if (metadata.displaySetId && volumeImageIds) {
    const imagesViewport = viewports.find(
      (viewport): viewport is PlanarViewport =>
        viewport instanceof PlanarViewport &&
        viewport
          .getImageIds()
          .some((imageId) => volumeImageIds.includes(imageId))
    );

    if (imagesViewport) {
      await imagesViewport.setDisplaySets({
        displaySetId: metadata.displaySetId,
        options: { volumeId: metadata.volumeId },
      });
      return imagesViewport;
    }
  }

  // Might also look for viewport showing same frame of reference, but different volume

  // Find the set of image ids or volumeId from the metadata and apply that
  // to the viewport at position 0 and display it.
  return undefined;
}
```

### Remember a view and show it again

The view reference keeps the image, the framing keeps the camera,
and the appearance of the display set keeps the VOI.

```ts
import { viewportProjection } from '@cornerstonejs/core';
import type { PlanarViewport } from '@cornerstonejs/core';

function rememberView(viewport: PlanarViewport, displaySetId: string) {
  const viewRef = viewport.getViewReference();
  const viewPres = viewportProjection.getFraming(viewport);
  const displaySetAppearance = viewport.getDisplaySetAppearance(displaySetId);

  return function showAgain() {
    viewport.setViewReference(viewRef);

    const nextViewState = viewportProjection.withFraming(viewport, viewPres);

    if (nextViewState) {
      viewport.setViewState(nextViewState);
    }

    viewport.setDisplaySetAppearance(displaySetId, {
      voiRange: displaySetAppearance?.voiRange,
      voiLUTFunction: displaySetAppearance?.voiLUTFunction,
      invert: displaySetAppearance?.invert,
    });
    viewport.render();
  };
}
```

### Resize the viewport(s)

```javascript
const resizeObserver = new ResizeObserver(() => {
  if (resizeTimeout) {
    return;
  }
  resizeTimeout = setTimeout(resize, 100);
});

function resize() {
  resizeTimeout = null;
  const renderingEngine = getRenderingEngine(renderingEngineId);

  if (renderingEngine) {
    // Store the framing from before for after.
    const framings = viewports.map((viewport) => viewport.getViewFraming());

    // Apply the resize
    renderingEngine.resize(true, false);

    // Restore the framings as this will reset the relative positions
    // rather than resetting to null.
    viewports.forEach((viewport, index) => {
      if (framings[index]) {
        viewport.setViewFraming(framings[index]);
      }
    });
  }
}

resizeObserver.observe(viewportGrid);
```

The framing reads and writes work for every viewport family.
