---
id: video-slides-and-cine
title: Video, slides and cine
summary: Go to an exact frame, measure on it, window a video or a slide, and play a clip forward or backward.
---

# Video, slides and cine

## Go to a frame and wait for it

A video needs a moment to show another frame. In 5.x you could not tell when it
was there, so a measurement could read the frame before.

```ts title="5.x"
// Which frame is on the screen now?
viewport.setFrameNumber(12);
measureRoi();
```

```ts
// Resolves when frame 12 shows, or a newer one that somebody asked for
await video.setFrameNumber(12);
measureRoi();
```

`seek(seconds)` returns a promise too. While the video goes to a frame, two
answers are possible. Do not mix them:

| The frame that you see                      | The frame that was asked for          |
| ------------------------------------------- | ------------------------------------- |
| `getCurrentImageId()`, `getViewReference()` | `getFrameNumber()`, `getSliceIndex()` |

A stack has the same two answers while it loads an image, see
[The image on the screen](./2-planar-viewport.md#the-image-on-the-screen).

**If the browser cannot decode a frame,** both promises reject and
`viewportStatus` is `LOAD_FAILED`. The frame before stays on the screen. Mount the
video again to go on.

## Measure on a video

- **A value belongs to the frame whose pixels were read.** While a video moves to
  another frame, tools cannot start a drawing and store no value.
- **During playback** some frames get no value, because the browser does not say
  which frame it drew. Pause the video, and the value of that frame appears.
- **After a pause** the frame number, the picture, the annotations and the mask
  all show the same frame.
- **Sizes are in pixels** (`px`, `px²`, `voxels`) unless the file states a pixel size.

## Window a video or a slide

`voiRange` works as on any image: `lower` is black and `upper` is white. A
narrower window gives more contrast. In 5.x it was the wrong way round.

```ts
video.setDisplaySetAppearance({ voiRange: { lower: 40, upper: 200 } });
```

If your application stored windows that were chosen to look right in 5.x,
drop them. The window and the white balance of slides (`averageWhite`) also
work in Safari now.

## Whole slides

- **Annotations draw over the slide.** The slide lies inside
  `.viewport-element` now, under the drawings. If your CSS looks for
  `.DicomMicroscopyViewer` directly under your element, look one level deeper.
- **A saved view comes back at the same place,** at any rotation. The zoom counts
  against the slide before it is turned, so a zoom that you saved on a turned
  slide in a 6.0 beta can look different.
- **A reset shows the whole slide again,** as on every other viewport. In 5.x it
  did nothing.
- **Another slide opens whole and straight.** The slide before leaves at once,
  so the viewport is empty until the new one is there.
- **The zoom has an end:** one pixel of the slide gets at most 32 pixels wide on
  the screen. A saved view that is closer opens at that limit.
- **Linked viewports follow every move of a slide,** also a zoom with the mouse
  wheel or two fingers, and a drag in the overview.
- **One gesture does one thing.** If your zoom tool is on the wheel, a slide no
  longer zooms twice for each step.
- **A click on a measurement in a list can show it:**
  `viewport.setViewReference(annotation.metadata)` moves the slide there.
- **The two magnify tools do nothing on a slide.** They threw before. Zoom in on
  the slide instead, and disable their buttons while a slide is active.
- **A slide that does not load says so.** `viewportStatus` is `'loadFailed'`, and
  `IMAGE_LOAD_FAILED` names each part that is missing.

## Play a clip

```ts
utilities.cine.playClip(element, { framesPerSecond: 15, loop: true });
```

Three things to know:

- **`reverse` works together with a rate.** Before, a given rate made the clip
  run forward:

```ts
utilities.cine.playClip(element, { framesPerSecond: 15, reverse: true });
```

- **An option stays until you change it,** also after `stopClip`. To play forward
  again, say so with `reverse: false`.
- **Clips of a 4D series** step the dimension group. Viewports without a group of
  their own share one clock. A viewport with its
  [own group](./3-dimension-groups.md#independent-dimension-groups-per-viewport)
  plays alone.

## Follow the picture, not the request

If your code reacts to a new image, for example to move another viewport or to
update a slice counter, listen to `NEW_IMAGE`. It fires when the picture
changes. `CAMERA_MODIFIED` of a stack fires earlier, when the image is asked
for. Both events say why they fired in `cause`:

```ts
function onNewImage({ detail }: Types.EventTypes.NewImageEvent) {
  // The same image, only sharper. Nothing to follow.
  if (detail.cause === 'betterStage') return;
  sliceCounter.textContent = String(detail.sliceIndex + 1);
}

element.addEventListener(
  CoreEnums.Events.NEW_IMAGE,
  onNewImage as EventListener
);
```
