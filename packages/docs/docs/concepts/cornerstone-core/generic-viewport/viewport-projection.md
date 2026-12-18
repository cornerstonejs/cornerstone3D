---
id: viewport-projection
title: Viewport Projection
summary: How the viewports expose cross-viewport framing, transforms, and renderer-camera output without making ICamera universal
---

# Viewport Projection

Viewport Projection is the construct of the viewports for asking how a
viewport's semantic state maps into framing, coordinate transforms, and
renderer output.

It exists because `zoom`, `scale`, `pan`, and camera fields do not mean the same
thing for every viewport family. A planar viewport has a semantic anchor,
slice geometry, display area, and derived renderer camera. A 3D viewport is
runtime-camera-backed. Video, ECG, and WSI have their own mapping rules. The
shared abstraction is therefore not `ICamera`; `ICamera` remains renderer
output when a renderer needs it.

## What "projection" means here

In this codebase, "projection" is the mathematical sense — the act of
_projecting_ a viewport's semantic state onto a framing, a set of
coordinate transforms, and (when applicable) a renderer camera. A `Projection`
is the adaptation seam between a viewport's internal model and the cross-family
surface that synchronizers and tools consume.

It is **not** VTK's parallel-vs-perspective projection (`parallelProjection`,
`setParallelProjection`). That concept is a renderer-matrix setting and lives
inside the resolved `ICamera` payload (`rendererCamera.parallelProjection`).
Both terms can coexist in the same code path:

```ts
// Cross-viewport projection adapter — this file's subject.
const snapshot = viewportProjection.get(viewport);

// VTK projection matrix — unrelated, set on the renderer camera.
snapshot?.rendererCamera?.parallelProjection; // boolean
```

If you are reading code that mentions "projection," check the noun: a
`ProjectionSnapshot`, `ViewportProjectionAdapter`, or `viewportProjection`
refers to the cross-viewport seam below. A `parallelProjection` flag or
`setParallelProjection` call refers to VTK's render-matrix mode.

## Public Contract And Stability

The stable entry point is the projection service and the generic projection
types:

- `viewportProjection`
- `ViewportProjectionService`
- `ViewportProjectionTypes.ts`
- `ProjectionSnapshot`
- `ProjectionFraming`, the type of `snapshot.metrics`
- `ProjectionScale`
- `ProjectionPosition`
- `ViewportProjectionAdapter`

The family namespaces are intentionally exported as advanced helpers:

- `planarProjection`
- `volume3DProjection`
- `videoProjection`
- `ecgProjection`
- `wsiProjection`

Use those namespaces when building a custom synchronizer, tool, test, or new
viewport family that needs lower-level snapshot or renderer-camera behavior.
They are a tier below the core viewport methods and may change while the
viewport API is still settling. Application code should prefer
`viewportProjection.getFraming()` and
`viewportProjection.withFraming()`, or `viewport.getViewFraming()` and
`viewport.setViewFraming()`, for framing reads and writes.

## Core Types

The projection interface lives in `ViewportProjectionTypes.ts`.

```ts
interface ViewportProjectionAdapter<TViewState, TFraming> {
  id: string;
  viewportTypes: string[];

  getSnapshot(request: ProjectionRequest): ProjectionSnapshot | undefined;
  getFraming(
    snapshot: ProjectionSnapshot,
    selector?: ViewFramingSelector
  ): TFraming;
  withFraming(
    snapshot: ProjectionSnapshot,
    framing: Partial<TFraming>,
    options?: ProjectionWriteOptions
  ): TViewState;
  applyToRenderer?(snapshot: ProjectionSnapshot, target: unknown): void;
}
```

A `ProjectionSnapshot` is capability-based:

```ts
interface ProjectionSnapshot {
  kind: string;
  frameOfReferenceUID?: string;

  spaces: {
    canvas?: boolean;
    world?: boolean;
    image?: boolean;
    renderer?: boolean;
  };

  transforms?: {
    canvasToWorld?(point: Point2): Point3;
    worldToCanvas?(point: Point3): Point2;
  };

  metrics: ProjectionFraming;
  rendererCamera?: ICamera;
}
```

If a viewport cannot provide a transform, it should omit that capability. Do
not add placeholder transforms just to satisfy a universal shape.

## Metrics And Framing

The `metrics` of a snapshot measure the view on the canvas it is drawn on
now. `metrics.canvasPan` is the pan in pixels of that canvas, at the zoom of
the view. The framing that `viewport.getViewFraming()` gives is what another
viewport can take: its `pan` is in canvas pixels at zoom 1, and its
`worldPan` is in world units where the family has them. At zoom 2 one view
has `canvasPan` `[80, -40]` and `pan` `[40, -20]`; on an image of 256 mm
fitted to 512 pixels its `worldPan` is `[20, -10]` mm.

```ts
const metrics = viewportProjection.get(viewport)?.metrics;
const framing = viewport.getViewFraming();

metrics?.canvasPan; // pixels of this canvas, at the zoom of the view
framing?.pan; // canvas pixels at zoom 1
framing?.worldPan; // world units
```

## Semantic Scale And Position

Projection scale and position are tagged so callers can read intent before
using values:

```ts
type ProjectionScale =
  | { kind: 'fit'; value: number }
  | { kind: 'fitWidth'; value: number }
  | { kind: 'fitHeight'; value: number }
  | { kind: 'displayArea'; value: number; area: DisplayArea }
  | { kind: 'nativePixel'; pixelsPerCanvasPixel: number }
  | { kind: 'physical'; mmPerCanvasPixel: number }
  | {
      kind: 'signal';
      samplesPerCanvasPixel: number;
      valueUnitsPerCanvasPixel: number;
    };

type ProjectionPosition =
  | { kind: 'anchor'; worldPoint?: Point3; canvasPoint: Point2 }
  | { kind: 'imagePoint'; imagePoint: Point2; canvasPoint: Point2 }
  | { kind: 'mediaPoint'; mediaPoint: Point2; canvasPoint: Point2 }
  | {
      kind: 'signalPoint';
      sampleIndex: number;
      value: number;
      channelIndex: number;
      canvasPoint: Point2;
    }
  | { kind: 'focalPoint'; worldPoint: Point3 };
```

Do not treat `metrics.zoom`, `metrics.scale`, or `metrics.canvasPan`
as universal values. Use the tag first, then branch on the semantics your
tool or synchronizer supports.

## Projection Service

The package-level projection service is exported as `viewportProjection`.

```ts
import { viewportProjection } from '@cornerstonejs/core';

const projection = viewportProjection.get(viewport, {
  kind: 'planar',
  displaySetId,
});
```

The service is package/global, not per rendering engine. That keeps custom
synchronizers and advanced tools independent from rendering-engine ownership.

Built-in viewport types and explicit `kind` requests have typed helper aliases
for downstream code:

```ts
import type {
  ProjectionFramingForKind,
  ProjectionSnapshotForKind,
  ProjectionViewStateForKind,
} from '@cornerstonejs/core';

type PlanarSnapshot = ProjectionSnapshotForKind<'planar'>;
type PlanarFraming = ProjectionFramingForKind<'planar'>;
type PlanarViewState = ProjectionViewStateForKind<'planar'>;
```

When the viewport instance has a literal viewport type, the service can
infer those same types from the viewport argument. Explicit `kind` requests are
available for custom synchronizers that only know a viewport as `unknown`.

Built-in adapters are registered for:

- `planarProjection`
- `volume3DProjection`
- `videoProjection`
- `ecgProjection`
- `wsiProjection`

The advanced namespaces expose lower-level helpers for code that intentionally
works below the core viewport API.

`createZoomPanSynchronizer` in `@cornerstonejs/tools` uses the service for
every viewport, and so do `ZoomTool`, `PanTool` and the view framing and
camera position synchronizers.

## When To Care

Most application code should use `setViewState` for native viewport mutation,
`resetViewState` for the viewport family's default navigation reset,
`getViewReference` / `setViewReference` for spatial navigation, and
`canvasToWorld` / `worldToCanvas` for coordinate conversion. Use projection when
code needs a portable framing layer across viewport families.

Use Viewport Projection when you are writing:

- a custom synchronizer that needs to work across viewport families
- a tool that must inspect capabilities before transforming points
- a new viewport family
- a bridge between semantic state and renderer-specific camera output

## Reading A Projection

Check capabilities before using transforms:

```ts
const projection = viewportProjection.get(viewport);

if (projection?.spaces.canvas && projection.spaces.world) {
  const worldPoint = projection.transforms?.canvasToWorld?.([100, 120]);
}
```

Check scale and position semantics before applying them:

```ts
const scale = projection?.metrics.scale;

if (scale?.kind === 'displayArea') {
  syncDisplayArea(scale.area);
}

if (scale?.kind === 'physical') {
  syncPhysicalSpacing(scale.mmPerCanvasPixel);
}
```

## Writing Framing

Use `withFraming` when you need the adapter to translate a framing
patch back into semantic state:

```ts
const nextState = viewportProjection.withFraming(viewport, {
  zoom: 2,
  pan: [10, -5],
});

if (nextState) {
  viewport.setViewState(nextState);
}
```

A viewport reads and writes its framing with `viewport.getViewFraming(selector)`
and `viewport.setViewFraming(framing)`, which call
`viewportProjection.getFraming` and `viewportProjection.withFraming` and write
the result with `setViewState`, the only viewport mutation primitive. The
`getViewPresentation` and `setViewPresentation` of the 5.x legacy viewports are
gone; the codemod rewrites them to the framing calls.

A zoom by a factor of two:

```ts
const framing = viewportProjection.getFraming(viewport, {
  selector: {
    pan: true,
    zoom: true,
  },
});

const nextViewState = viewportProjection.withFraming(viewport, {
  zoom: (framing?.zoom ?? 1) * 2,
});

if (nextViewState) {
  viewport.setViewState(nextViewState);
}
```

Do not make a custom projection adapter mutate its viewport. It should return
native view state and let the caller decide whether to call `setViewState`.

## Adding A New Adapter

For a new viewport family:

1. Define the family-specific snapshot, metrics and framing types.
2. Implement `getSnapshot` from current semantic state and resolved geometry.
3. Implement `getFraming` for the existing public framing shape.
4. Implement `withFraming` as a pure translation back to semantic state.
5. Implement `applyToRenderer` only if the viewport can produce renderer output.
6. Register the adapter in the viewport projection setup.

The adapter should not mutate the viewport in `withFraming`. Return the
next semantic state and let the viewport decide how to apply it.

## Current Adapters

Planar projection uses:

- `PlanarViewState` as semantic state
- `PlanarSliceBasis` and resolved view geometry for data/world/canvas mapping
- `PlanarResolvedICamera` only as renderer output
- helpers for the `getZoom`, `getPan`, and `getScale` members that a planar
  viewport keeps from 5.x

Volume3D projection uses:

- the current runtime VTK camera as its state source
- focal point as semantic position when available
- physical canvas spacing derived from `parallelScale`
- `ICamera` as renderer output

Video projection uses:

- `VideoViewState` as semantic state
- intrinsic media-pixel coordinates for world/canvas conversion
- `mediaPoint` position tags
- `nativePixel` scale tags
- optional renderer-camera output for legacy interop

ECG projection uses:

- `ECGViewState` as semantic state
- signal tuples shaped as `[sampleIndex, amplitude, leadIndex]`, with the
  amplitude in raw units of the first channel (see the camera page)
- `signalPoint` position tags
- `signal` scale tags with samples and value units per canvas pixel
- optional renderer-camera output for legacy interop

WSI projection uses:

- `WSIViewState` synchronized from OpenLayers
- slide/world transforms from the WSI resolved view
- `anchor` position tags
- physical scale when renderer-camera output can provide it

This gives cross-viewport callers one projection interface while preserving
the real differences between viewport families.
