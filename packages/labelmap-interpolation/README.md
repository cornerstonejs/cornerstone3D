# Labelmap interpolation

Draw one segment on two or more slices with a gap between them. Use `interpolate` to fill that gap with the [ITK morphological contour interpolation](https://www.npmjs.com/package/@itk-wasm/morphological-contour-interpolation) worker.

```sh
npm install @cornerstonejs/labelmap-interpolation
```

## Apply an edit

```ts
import { interpolate } from '@cornerstonejs/labelmap-interpolation';

const target = { segmentationId: 'liver', segmentIndex: 7 };
const changed = await interpolate({ ...target, viewport, recordHistory: true });
```

The viewport selects the phase and checks that this segment is editable. Omit the viewport for a data operation on the volume's current group. Passing `recordHistory: true` makes a successful edit one undo step. The default is off.

The worker reads committed voxels of the selected segment. It cannot overwrite a protected neighbor or a newer edit. A refused, stale, canceled or unchanged result returns `false`.

## Review before applying

```ts
import { display } from '@cornerstonejs/tools';

const ready = await interpolate({
  ...target,
  viewport,
  preview: true,
  configuration: { axis: 2 },
});

if (ready) {
  const { preview } = display.forViewport(viewport);
  acceptButton.onclick = () => preview.accept();
  rejectButton.onclick = () => preview.reject();
}
```

Use an actual viewport for a preview. Accepting rechecks access and records a single undo step. Rejecting leaves the stored mask alone. In 6.0 `preview` belongs beside `viewport`. The old nested flag under `configuration` did not create a preview.

The optional `configuration` object passes `axis`, `noHeuristicAlignment`, `noUseDistanceTransform` and `useCustomSlicePositions` to ITK. To run offline, serve the contents of the installed ITK interpolation package's `dist/pipelines` directory and pass its absolute URL as `configuration.pipelinesBaseUrl`.

## License

MIT
