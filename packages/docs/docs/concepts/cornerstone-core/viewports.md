---
id: viewports
title: Viewports
summary: Core rendering components that act as cameras for displaying medical images with different capabilities including the acquisition plane, reformats and MPR, 3D rendering, and video playback
---

# Viewports

A viewport can be thought of as:

- A camera viewing an image from a specific perspective.
- A canvas to display the output of this camera.
- A set of transforms from the image data to viewable data (LUT, Window Level, Pan etc)

In `Cornerstone3D` viewports are created from HTML elements, and the consumer should
pass the `element` for which the viewport should be created. For example, a CT series can be
viewed via 4 viewports in a “4-up” view: Axial MPR, Sagittal MPR, Coronal MPR, A 3D perspective volume render.

See [Viewport Reference and Framing](./viewportReferencePresentation.md) for more details on the reference
and the framing that select which image and how that image is presented.

Every viewport uses a semantic `ViewState` as its mutation source of truth. Code that needs cross-viewport pan, zoom, rotation,
scale, or renderer-camera output should use
[`Viewport Projection`](./generic-viewport/viewport-projection.md) instead of
copying camera objects between viewport families.

<div style={{textAlign: 'center'}}>

![](../../assets/viewports.png)

</div>

## Planar viewport

`PlanarViewport`, made with `ViewportType.PLANAR`. One class shows every 2D
view of a series. The application says what to show and in which plane:

- **Acquisition**: the mount names no orientation, or `ACQUISITION`. The
  viewport shows the images in the plane they were acquired in, also when
  that plane is tilted. The images might or might not belong to the same
  series, and can have various shapes, sizes and directions.
- **Reformat**: the mount names an anatomical plane (`AXIAL`, `SAGITTAL`,
  `CORONAL`) or view vectors, and the viewport reconstructs that plane from
  the images, so they need enough geometry for it. Several planar viewports
  of one series, each in another plane, make an MPR layout. `setOrientation`
  turns a viewport to another plane in place.
- **Fusion**: the first display set is the source and the others are
  overlays, in either plane.

How the viewport draws is its own choice. In the acquisition plane it draws
the images as they are, or cuts the slice from the volume of the images, and
the picture is the same either way. A reformat and a slab are cut from the
volume. A `volumeId` names the volume in the cache and never chooses how the
viewport draws. `viewport.getRenderPlan()` reports how each layer is drawn,
for diagnostics only.

While a stack loads the next image, the viewport keeps showing the image before.
`getCurrentImageId()` and `getViewReference()` name the image on the screen, and
`getCurrentImageIdIndex()` the one that was asked for. See
[The image on the screen](../../migration-guides/6x/for-humans/2-planar-viewport.md#the-image-on-the-screen).

## 3D Viewport

`VolumeViewport3D`, made with `ViewportType.VOLUME_3D`.

- Suitable for actual 3D rendering of a volumetric data. See the tutorial
  [3D Volume and Surface](../../tutorials/volume-3d-and-surface.md).
- For having different types of presets such as Bone, Soft Tissue, Lung, etc.,
  as the `preset` key of the appearance.
- A surface is a geometry display set of a 3D viewport.
- Its view state is a camera. A direction alone,
  `setViewState({ viewPlaneNormal })`, turns it about the point that it looks at.

:::note

Every viewport is created via the `RenderingEngine` API.

:::

## Video Viewport

`VideoViewport`, made with `ViewportType.VIDEO`.

- Suitable for rendering video data
- Video can include MPEG 4 encoded vide streams. In theory, MPEG2 is also supported,
  but practically the browser doesn't support that.
- `setFrameNumber(n)` and `seek(seconds)` return a promise that resolves when the
  frame shows. Until then `getFrameNumber()` is the frame that was asked for, and
  `getCurrentImageId()` the one on the screen. The promise rejects when the
  browser cannot decode the frame.
- `voiRange` in the appearance works as on an image: `lower` is black and `upper`
  is white.

## Whole Slide Image Viewport

`WSIViewport`, made with `ViewportType.WHOLE_SLIDE`.

- Suitable for rendering whole slide images
- `voiRange` and `averageWhite` in the appearance set the window and the white
  balance.

## ECG Viewport

`ECGViewport`, made with `ViewportType.ECG`.

- Suitable for rendering the waveform of an ECG, in a trace layout

## Initial Display Area

A planar viewport takes a display area as the key `displayArea` of its view
state: `viewport.setViewState({ displayArea })`. It can be used to programmatically set
the zoom and pan on an image. By default, the viewport will fit the dicom image to
the screen. A display area in the options of a viewport (`defaultOptions.displayArea`)
is the first one of its view state, and with `storeAsInitialCamera: true` it is the
one that `resetViewState()` shows. The `displayArea` takes a `DisplayArea` type which
has the following fields.

```js
type DisplayArea = {
  imageArea: [number, number], // areaX, areaY
  imageCanvasPoint: {
    imagePoint: [number, number], // imageX, imageY
    canvasPoint: [number, number], // canvasX, canvasY
  },
};
```

The image is meant as the viewport shows it. After
`viewport.setViewState({ rotation: 90 })` a tall image lies on its side, and
`imageArea: [1, 1]` fits it by its turned width and height.

Zoom and pan are all relative to the initial "fit to screen" view.

In order to zoom into the image 200%, we would set the `imageArea` to [0.5, 0.5].

Panning is controlled by a provided `imagePoint` and a provided `canvasPoint`. You can imagine the canvas as a sheet of white paper and the image as another sheet of paper like a chest x-ray. Mark a point in the canvas paper with a pen and then mark another point on your chest x-ray image. Now try to "pan" your image so the point so the `imagePoint` matches the
`canvasPoint`. This is what the API design of `imageCanvasPoint` represents.

Thus if you wanted to left align you image, you could provide the following value:

```js
imageCanvasPoint: {
  imagePoint: [0, 0.5], // imageX, imageY
  canvasPoint: [0, 0.5], // canvasX, canvasY
};
```

This means the left (0) middle (0.5) point on the canvas needs to align with the
left (0) middle (0.5) point on the image. Values are based on % size of the full image.
In this example, if we had a 1024 x 1024 x-ray image. The imagePoint would be [0, 512].
Let's say we were on a mobile iPhone in landscape mode (844 x 390). The canvasPoint would be [0, 195].
