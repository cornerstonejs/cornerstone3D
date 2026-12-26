# Cornerstone AI Client Package

This package provides AI interfaces for use with Cornerstone in client-side applications. It is designed to support the use of ONNX models, ensuring a clean separation between server-side AI processing and client-specific functionalities tied to Cornerstone.

## Key Features

- **ONNX Runtime Web Integration**: The package leverages the ONNX Runtime Web library, enabling AI models to run directly in the browser without relying on server-side execution.
- **Initial Model - Segment Anything Model (SAM)**: Our first supported model is the Segment Anything Model (SAM) https://segment-anything.com/, designed for segmentation tasks.

## Getting Started

### WASM Files

The ONNX Runtime Web requires WASM files to run in the browser. These files need to be copied to your application's public directory. The files should be placed in an `/ort/` directory in your public folder.

In Webpack you can add the WASM files to the public folder like this:

```js
new CopyPlugin({
  patterns: [
    {
      from: '../../../node_modules/onnxruntime-web/dist',
      to: '${destPath.replace(/\\/g, '/')}/ort',
    },
  ],
}),
```

This will copy all the necessary WASM files from the ONNX Runtime Web package to your application's public directory. Make sure your build system is configured to handle WASM files and that the `asyncWebAssembly` experiment is enabled in your build configuration.

### Running the Example

To see the package in action with the Segment Anything Model, use the following command:

```bash
pnpm run example SAMClientSide
```

This will load the SAM model in the browser and allow you to perform segmentation tasks on images.

### Markers and boxes

Make `MarkerIncludeTool`, `MarkerExcludeTool` or `BoxPromptTool` active, and each
finished click, drag or box asks the model for a mask. Markers belong to one mask,
on one slice of one time point:

- Scrolling away keeps the mask and its markers.
- Another segmentation or time point in the same pane has markers of its own.
  Showing or selecting it asks for nothing.
- A marker on another slice or in another pane replaces them, and Undo brings
  them back.
- Accept and Reject remove the markers, and Undo returns them with the preview.
- A marker moves only while its segmentation is the selected one. A locked or
  hidden mask takes no new marker and moves none, as it takes no brush stroke. The
  tools send `CHANGE_REFUSED` with the reason.
- The model runs once for the markers of a request. When the mask is edited or
  locked meanwhile, or the user looks at another image, its answer waits. It is
  then checked against the mask, the locks and the image of that moment.

To go on with the same markers on the next slice, use
`controller.interpolateScroll(viewport, 1)`. It accepts the mask, moves the pane
and asks for the next mask, all in one step.

Undo, Escape, Reject or Clear while the model runs take the markers back that wait
for it. They leave no step, and a late answer is dropped. After
`interpolateScroll` the step is then only the accepted mask and the move.

**Undo and Redo never run the model.** They bring back the masks that it gave, with
their markers, and show the slice of the step. Nothing is calculated there until
the user changes a marker or shows another slice. This also holds for a pane that
follows by a synchronizer, for `autoSegmentMode`, and for measurement tools that
you name in `promptAnnotationTypes`.

Markers are no findings: `annotation.state.getAnnotations` does not list them, and
they are not saved.

### Predictions and other segments

A mask of the model is a preview until the user accepts it, and each published
mask is one step of Undo. It follows the same rules as a brush: with the default
`overwriteMode` it can take voxels from other unlocked segments. To keep those,
initialize the tools with `init({ segmentation: { overwriteMode: 'none' } })`, or
call `segmentation.setOverwriteMode('none')` before the prediction.

To use a model of your own without this package, pass it to
`segmentation.modifySegment` of `@cornerstonejs/tools`. See
[Edit segments from your application](https://www.cornerstonejs.org/docs/migration-guides/6x/for-humans/edit-segments).

### When the model does not load

`initModel()` gives `false` and the event `Enums.Events.MODEL_LOADING_ERROR` of
`eventTarget` has the `error`. Call `initModel()` again to try once more.

### Model Files

The package does not include model binaries due to their size and to give users the flexibility to use their own models. You can download pre-trained model binaries from the following links:

Base model (vit_b) - 178 MB compressed

- https://ohif-assets-new.s3.us-east-1.amazonaws.com/SAM/sam_b.zip

Large model (vit_l) - 1.16 GB compressed

- https://ohif-assets-new.s3.us-east-1.amazonaws.com/SAM/sam_l.zip

Huge model (vit_h) - 2.38 GB compressed

- https://ohif-assets-new.s3.us-east-1.amazonaws.com/SAM/sam_h.zip

For the examples we are using the model url and fetch it from the web. If you see in example code we have:

#### URL to the model files

```js
const models = {
  sam_b: [
    {
      name: 'sam-b-encoder',
      url: 'https://huggingface.co/schmuell/sam-b-fp16/resolve/b64d0347d4d2cafd9a4e43b38853d6b5daa319fb/sam_vit_b_01ec64.encoder-fp16.onnx',
      size: 180,
      key: 'encoder',
    },
    {
      name: 'sam-b-decoder',
      url: 'https://huggingface.co/schmuell/sam-b-fp16/resolve/b64d0347d4d2cafd9a4e43b38853d6b5daa319fb/sam_vit_b_01ec64.decoder.onnx',
      size: 17,
      key: 'decoder',
    },
  ],
};

const ai = new ONNXSegmentationController({
  listeners: [mlLogger],
  models,
  modelName: 'sam_b',
});
```

which gives the url to the model files.

#### Models in binary

You can download the model files and use them offline by moving them to the public folder.

In Webpack you can add the model files to the public folder like this

```js
new CopyPlugin({
  patterns: [
    {
      from:
        '../../../externals/sam_l',
      to: '${destPath.replace(/\\/g, '/')}/sam_l',
    },
    {
      from:
        '../../../externals/sam_h',
      to: '${destPath.replace(/\\/g, '/')}/sam_h',
    },
  ],
}),
```

, other build systems might have a different way to do this.
