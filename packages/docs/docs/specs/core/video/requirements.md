---
id: video-requirements
title: Video viewport requirements
summary: What a clinician must see and be able to do when Cornerstone3D shows a DICOM video
---

# Video viewport requirements

## Scope

This specification gives the user requirements of the video viewport: what a
clinician sees, and what a clinician can do, with a DICOM video, for example of
an endoscopy. It names no class, file or algorithm. A "frame" is one picture of
the video; frame numbers start at 1. The "fit" is the view that shows the whole
frame in the centre, as large as the viewport can show it.

The code design is in the
[Viewport code design](../generic-viewport-code-design.md).

Change rule: change a requirement of this document only when the requirement
describes the behaviour wrongly, or when the intended behaviour for the
clinician changes. An implementation that is inconvenient is not a reason to
change a requirement.

## Opening

- **VIDEO-U-1** A video opens paused on its first frame, or on the frame that the
  application names, and on the fit, in its own shape. The application can also
  stretch the video to the viewport, or fill the viewport and cut off what lies
  outside.
- **VIDEO-U-2** Another video opens in the same way. It takes over no zoom, pan,
  rotation, frame range, window, speed, mask or measurement of the video before.
- **VIDEO-U-3** When the clinician opens videos in a row, the viewport ends with
  the video that was opened last, and with nothing of the others.
- **VIDEO-U-4** A video that cannot be opened gives the application an error that
  names the video and the reason. The viewport can then open another video.

## Frames

- **VIDEO-U-5** The clinician can go to any frame, by its number, by a time or by
  scrolling. The picture, the frame number, the masks, the measurements and
  their values are then those of one frame.
- **VIDEO-U-6** While the browser loads the frame that the clinician asked for,
  the frame before stays on display with its own masks and measurements. When
  the clinician asks for several frames in a row, the viewport ends with the
  last one.
- **VIDEO-U-7** When the browser cannot show the frame, the frame before stays on
  display, and the application learns it.
- **VIDEO-U-8** A scroll goes one frame for each step, or as many frames or
  seconds as the application sets. It stops at the first and at the last frame.
  A scroll pauses a video that plays.

## Playback

- **VIDEO-U-9** The clinician can play and pause the video. After a pause, the
  picture, the frame number, the masks and the measurements are those of one
  frame, and a scroll or a new playback goes on from there.
- **VIDEO-U-10** A video plays at the frame rate of its file. The clinician can
  set the speed from 1/16 to 16 times that rate. A change of the speed does not
  start or stop the video.
- **VIDEO-U-11** By default a video starts again when it reaches its end. Without
  this loop it stops on its last frame, and the next playback starts at the
  first frame.
- **VIDEO-U-12** A video plays without sound, unless the application turns the
  sound on.
- **VIDEO-U-13** The clinician can play a range of frames. A video that loops goes
  from the end of the range back to its start. A paused video can still go to a
  frame outside the range. A reset of the view ends the range.

## Zoom, pan and rotation

- **VIDEO-U-14** The clinician can zoom and pan. A zoom at a point keeps that
  point in its place on the screen. A pan moves the picture with the pointer, at
  each magnification and rotation.
- **VIDEO-U-15** The clinician can rotate the picture clockwise by any angle,
  about the centre of the viewport.
- **VIDEO-U-16** The zoom, the pan and the rotation stay from frame to frame. A
  change of them, of the window or of the size of the viewport does not
  interrupt a video that plays.
- **VIDEO-U-17** A reset of the view gives the fit, with no rotation. It keeps the
  frame and the look.
- **VIDEO-U-18** When the viewport gets another size, the point in the centre
  stays in the centre, and the viewport shows the same height of the picture, as
  with an image. A stretched video fills the new size. A viewport that is hidden
  and shown again has the view that it had.

## Window and colour

- **VIDEO-U-19** The clinician can set the window, balance the white, and invert
  the picture. A narrower window gives more contrast. What the clinician sets
  holds for each frame, and for that viewport only.
- **VIDEO-U-20** The window and the colours change the picture on the screen. They
  change no measured value and no colour of a mask.

## Measurements

- **VIDEO-U-21** A measurement shows on the frame where the clinician made it, and
  on no other frame. The application can give it a range of frames, and it then
  shows on each frame of the range.
- **VIDEO-U-22** A measurement stays on its place in the picture when the
  clinician zooms, pans or rotates, and when the viewport gets another size.
- **VIDEO-U-23** The values of a region are those of the frame on display, one
  each for red, green and blue. While the viewport cannot read that frame, a
  region gets no new value, and never the value of another frame. This can
  happen for some frames while the video plays.
- **VIDEO-U-24** A size is in millimetres when the file gives the size of a pixel,
  and in pixels when it does not.

## Masks

- **VIDEO-U-25** Each frame has its own mask. The mask lies over the picture and
  under the measurements, and changes with the frame, also while the video
  plays. A frame without a mask shows none.
- **VIDEO-U-26** The mask stays on its pixels of the picture at each zoom, pan,
  rotation, size and shape.
- **VIDEO-U-27** The clinician can paint and erase on the frame on display. It
  changes the mask of that frame only.
