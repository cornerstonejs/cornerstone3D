---
id: render-backends
title: Render Backends
summary: How planar viewports select a render backend, and how extensions register additional backends with registerRenderBackend
---

# Render Backends

A render backend is the named rendering implementation a planar
viewport mounts data through. Cornerstone ships two concrete backends, `'gpu'`
(VTK/WebGL) and `'cpu'`, plus the `'auto'` preference that resolves to one of
them from the capability detection performed at `init()` (WebGL availability
and texture-format probes): `'cpu'` on a device without WebGL.

Backends are addressed by plain wire strings. The `Enums.RenderBackends`
constants object maps readable names to those strings (`RenderBackends.GPU ===
'gpu'`) and, unlike a TypeScript enum, grows at runtime as extension backends
register themselves.

## Selecting A Backend

The backend used for a mounted dataset is resolved with this precedence:

1. The per-mount `renderBackend` option on `setDisplaySets()` /
   `addDisplaySet()`. A concrete backend pins that dataset; `'auto'` resolves
   from capability detection even when the global backend is pinned.
2. The global configuration at `rendering.planar.renderBackend`, set at
   `init()` or changed at runtime with `setRenderBackend()`.
3. The `'auto'` resolution: CPU when no usable WebGL context was detected,
   GPU otherwise.

`setRenderBackend(backend, reason?)` live-switches all mounted viewports in
place — viewport ids, mounted data, cameras, the appearance of each display set, and tool
annotations are preserved; only the render paths are rebuilt. It emits
`RENDER_BACKEND_CHANGED` on the eventTarget.

Cornerstone never changes this preference on its own. With `'auto'`, a planar
viewport draws on the CPU while its WebGL context stays lost, and after a
WebGL draw that failed, for example because a shader does not compile. The
failed draw triggers `RENDER_PATH_ERROR` once, and the other viewports keep
drawing with WebGL. `retryGpu()` tries WebGL again. A viewport pinned to
`'gpu'` stays on WebGL, and a 3D viewport has no other way to draw.

An image that is larger than the largest 2D texture of the device is drawn on
the canvas, also when its display set is pinned to `'gpu'`, because WebGL
shows nothing of it. The whole stack then stays on the canvas, and its entry in
`viewport.getRenderPlan()` has the reason `textureSize`.

`getRenderBackend()` returns the configured preference;
`getEffectiveRenderBackend()` returns the resolved concrete backend.

### When The GPU Has No Room

`ImageVolume.setTextureBudget(bytes)` limits the memory of 3D textures. Without a
budget nothing changes. When it is used up:

- A slab of a planar viewport is cut on the CPU, with the same depth. The entry of
  the layer in `viewport.getRenderPlan()` has the reason `textureBudget`. The
  picture is not reduced.
- A 3D viewport, or a color volume in a slab, has no other way to draw. It shows
  nothing of that volume, and `getFidelityState().shownState` is `'unavailable'`. The
  messages in `issues` are written for the user.

Each layer goes back to its texture when there is room again. A viewport never
shows another dimension group in place of the one that was asked for.

### WebGL Contexts With The CPU Backend

A planar viewport that draws on the CPU needs no WebGL context. A rendering
engine made, or a planar viewport mounted, while the backend resolves to
`'cpu'` makes none: the engine makes its context when a viewport draws
through WebGL, a 3D viewport at its mount, or a planar viewport when the GPU
draws one of its display sets (`setRenderBackend('gpu')` or `'auto'`, a
display set pinned with `renderBackend: 'gpu'`, the restore of a lost
context). The viewport keeps its `getRenderer()`. `init()` opens one WebGL
context, which it releases at once, to find out whether the device has
WebGL, which `'auto'` and the render plan read. With `'auto'` or `'gpu'`, an
engine has its context from its first planar viewport, also when that
viewport pins its display sets to the CPU.

`OrientationMarkerTool` and `OrientationControllerTool` draw their marker
with WebGL, so they show none on a planar viewport that draws on the CPU,
and make no context for it. Each adds its marker when the viewport draws
through WebGL, and takes it off when the viewport draws on the CPU again.

## Registering A Custom Backend

:::caution Experimental
Registered custom backends are not fully functional yet, and the registration
API is intentionally incomplete. `registerRenderBackend()` currently captures
the wiring the planar viewport needs to select and mount a backend, but it is
intended to grow additional parameters describing the backend-specific
changes and behaviours it registers — for example participation in the
`'auto'` capability resolution, backend-owned canvas/surface creation instead
of drawing to an existing surface, and per-backend context-loss/degradation
handling. Expect the `RegisterRenderBackendOptions` shape to change.
:::

`registerRenderBackend()` follows the same extensible-enum model as
`registerViewportType`: the backend id becomes a valid value for
`setRenderBackend()`, the global `rendering.planar.renderBackend`
configuration, and per-mount `renderBackend` options.

```ts
import {
  registerRenderBackend,
  setRenderBackend,
  Enums,
} from '@cornerstonejs/core';

registerRenderBackend({
  name: 'WEBGPU',
  backend: 'myOrg:webgpu',
  renderModes: {
    frame: {
      id: 'myOrg:webgpuFrame',
      createDefinition: () => new WebGPUFramePath(),
    },
    gpuVolume: {
      id: 'myOrg:webgpuVolumeSlice',
      createDefinition: () => new WebGPUVolumeSlicePath(),
    },
  },
});

setRenderBackend(Enums.RenderBackends.WEBGPU);
```

The definition carries the semantic wiring the viewport needs today:

- `backend` — the wire id, e.g. `'myOrg:webgpu'`. Prefix custom ids with an
  organization namespace; `'auto'` is reserved.
- `renderModes` — the render mode of each code path, one slot each,
  co-locating each mode's wire `id` with the `createDefinition` factory for
  the planar render path definition that implements it (see
  [Render Paths](./render-paths.md) for what a path implements). The slots
  name code paths: `frame` (a stack, whose acquired frame is the image) is
  required; `cpu` (a slice of a volume read on the CPU and drawn as a 2D
  image) and `gpuVolume` (a slice or a slab cut on the GPU from a 3D texture
  of the volume) are optional. The render plan says what a layer does in its
  own words: a layer of the `frame` slot reads `reslice: 'none'`, of the
  `gpuVolume` slot `reslice: 'texture3d'`, and of the `cpu` slot `'none'`,
  `'gather'` or `'resample'` by the plane of the view. With both,
  slice first picks `cpu` for a plain slice and for a slab within
  `rendering.planar.cpuSlab` (10 mm by default), and `gpuVolume` for a
  thicker slab; with
  one, a volume-backed dataset always takes it; with neither, selecting the
  backend for such a dataset fails with a descriptive error. Each slot needs
  its own id. The factory is called once per viewport (each planar viewport
  owns its render path resolver), so it must return a fresh definition
  instance on every call. A layer drawn by a mode of the backend reads that
  backend in `backend` of its render plan entry.
- `surface` — which existing composited canvas the backend's render modes draw
  to, `'vtk'` (default) or `'cpu'`. Custom backends cannot yet register their
  own surface; this is one of the planned extension points noted above.
- `name` — optional constant name added to `Enums.RenderBackends`, e.g.
  `RenderBackends.WEBGPU`.

## TypeScript Augmentation

The backend string type stays open through two augmentable interfaces in
`@cornerstonejs/core`. Augment them in your extension's `.d.ts` to get the new
wire string and constant name into completions and checks:

```ts
declare module '@cornerstonejs/core' {
  interface RenderBackendRegistry {
    'myOrg:webgpu': 'myOrg:webgpu';
  }
  interface RenderBackendConstants {
    readonly WEBGPU: 'myOrg:webgpu';
  }
}
```

`RenderBackendRegistry` feeds the `RenderBackendValue` string union accepted by
`setRenderBackend()` and `renderBackend` options; `RenderBackendConstants`
types the properties of `Enums.RenderBackends`.
