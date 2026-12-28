/**
 * The ids of the render modes of the built-in planar render backends. They
 * are private to core: an application reads `viewport.getRenderPlan()`,
 * whose `reslice`, `slab`, `draw` and `backend` say what a layer does in
 * public words.
 *
 * The prefix says what draws the slice (vtk.js on the GPU, or a 2D canvas),
 * the rest names the slot of `registerRenderBackend()` that holds the mode:
 *
 * | id                  | slot        | `reslice`                        | `draw`   |
 * | ------------------- | ----------- | -------------------------------- | -------- |
 * | `vtkFrame`          | `frame`     | `none`                           | `webgl`  |
 * | `vtkCpuSlice`       | `cpu`       | `none`, `gather` or `resample`   | `webgl`  |
 * | `vtkGpuVolumeSlice` | `gpuVolume` | `texture3d`                      | `webgl`  |
 * | `canvasFrame`       | `frame`     | `none`                           | `canvas` |
 * | `canvasCpuSlice`    | `cpu`       | `none`, `gather` or `resample`   | `canvas` |
 *
 * @internal
 */
export enum PlanarRenderModeId {
  VTK_FRAME = 'vtkFrame',
  VTK_CPU_SLICE = 'vtkCpuSlice',
  VTK_GPU_VOLUME_SLICE = 'vtkGpuVolumeSlice',
  CANVAS_FRAME = 'canvasFrame',
  CANVAS_CPU_SLICE = 'canvasCpuSlice',
}
