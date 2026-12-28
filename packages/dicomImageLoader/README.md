# @cornerstonejs/dicom-image-loader

Loads DICOM images over HTTP for Cornerstone3D: `wadors:` for the frames of a DICOMweb server, and `wadouri:` for DICOM P10 files. It decodes them in web workers.

```ts
import { init } from '@cornerstonejs/dicom-image-loader';

init({ maxWebWorkers: 4 });
```

It registers its image loaders and metadata providers with `@cornerstonejs/core`. See how to [install it](https://www.cornerstonejs.org/docs/getting-started/installation), and how to [set up your bundler](https://www.cornerstonejs.org/docs/getting-started/vue-angular-react-etc) for the workers and the decoders.
