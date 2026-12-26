# Labelmap interpolation

Draw one segment on two or more slices with a gap between them. Use `interpolate` to fill that gap with the [ITK morphological contour interpolation](https://www.npmjs.com/package/@itk-wasm/morphological-contour-interpolation) worker.

```sh
npm install @cornerstonejs/labelmap-interpolation
```

## Apply an edit

```ts
import { interpolate } from '@cornerstonejs/labelmap-interpolation';

const target = { segmentationId: 'liver', segmentIndex: 7 };
const changed = await interpolate({ ...target, viewport });
```

The viewport selects the phase and checks that this segment is editable. Omit the viewport for a data operation, and pass `dimensionGroupNumber` for a 4D segmentation. A successful edit is always one undo step.

The worker reads committed voxels of the selected segment. The result only fills empty voxels, so a segment between the drawn slices keeps its shape. It cannot overwrite a newer edit. A refused, stale, canceled or unchanged result returns `false`.

## Review before applying

```ts
import { segmentation } from '@cornerstonejs/tools';

const ready = await interpolate({
  ...target,
  viewport,
  preview: true,
  configuration: { axis: 2 },
});

acceptButton.disabled = rejectButton.disabled = !ready;
// Ask for the preview on each click. Undo and Redo open another one.
acceptButton.onclick = () => segmentation.getPreview(viewport)?.accept();
rejectButton.onclick = () => segmentation.getPreview(viewport)?.reject();
```

Use an actual viewport for a preview. The preview is one undo step, and accepting it is another: undoing the acceptance opens the preview again. Rejecting leaves the stored mask alone. In 6.0 `preview` belongs beside `viewport`. The old nested flag under `configuration` did not create a preview.

The optional `configuration` object passes `axis`, `noHeuristicAlignment`, `noUseDistanceTransform` and `useCustomSlicePositions` to ITK. To run offline, serve the contents of the installed ITK interpolation package's `dist/pipelines` directory and pass its absolute URL as `configuration.pipelinesBaseUrl`.

## License

MIT
