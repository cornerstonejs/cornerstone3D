---
id: configuration
title: Configuration
summary: Guide for configuring various aspects of the Cornerstone3D library, including rendering engine settings, tools, and image loaders
---

# Configuration

Cornerstone Core accepts configuration through its `init` function. Pass the
configuration on the first call to `init`; subsequent calls return immediately
after Cornerstone has been initialized.

## Translations

Cornerstone shows some text to the user, for example the labels of the
measurements and the fidelity indicator. This text is in English. To show it in
a different language, give a `translate` function to the `init` function of
`@cornerstonejs/core`. `@cornerstonejs/tools` uses the same function.

```ts
import { init } from '@cornerstonejs/core';
import i18next from 'i18next';

init({
  translate: (key, defaultText, values) =>
    i18next.t(key, {
      defaultValue: defaultText,
      interpolation: { escapeValue: false },
      ...values,
    }),
});
```

The function gets these arguments, and returns the text to show:

- `key` identifies the text, for example `measurement.area`.
- `defaultText` is the complete English text.
- `values` holds the variable parts of the text, if it has any. For example, the
  text `42% of data arrived.` has the values `{ percent: 42 }`, so a translation
  can be `{{percent}} % der Daten geladen.`

`percent` is a number. The other values are text. `zoomFactor`, `x`, `y` and `z`
are already rounded, for example `2.0`. Do not use a number formatter for `x`,
`y` and `z`: a reduction factor can be `<1.01`, which gives `NaN`.

When the function throws, or returns a blank text or `undefined`, Cornerstone
shows the English text. Cornerstone writes the result as plain text, not as HTML.

Cornerstone calls the function each time that it draws a text, so the function
must be fast. After a change of the language, render the viewports, for example
with `renderingEngine.render()`. The measurements, the fidelity indicator and the
status text of a WSI viewport then show the new language, and you do not create
the annotations again.

The function does not get the numbers and the units of a measurement. They keep
the English format. This includes unit words such as `voxels`, `seconds`,
`percent`, `raw` and `unitless`, and the calibration note after a unit, for
example `cm US Region`.

### Keys

| Key                                    | English text                                                                             | Values        |
| -------------------------------------- | ---------------------------------------------------------------------------------------- | ------------- |
| `measurement.area`                     | Area                                                                                     |               |
| `measurement.mean`                     | Mean                                                                                     |               |
| `measurement.max`                      | Max                                                                                      |               |
| `measurement.min`                      | Min                                                                                      |               |
| `measurement.stdDev`                   | Std Dev                                                                                  |               |
| `measurement.perimeter`                | Perimeter                                                                                |               |
| `measurement.radius`                   | Radius                                                                                   |               |
| `measurement.length`                   | L                                                                                        |               |
| `measurement.width`                    | W                                                                                        |               |
| `measurement.obliqueNotSupported`      | Oblique not supported                                                                    |               |
| `measurement.incompleteAngle`          | Incomplete Angle                                                                         |               |
| `annotation.enterText`                 | Enter your annotation:                                                                   |               |
| `segmentation.unnamedSegment`          | (unnamed segment)                                                                        |               |
| `magnify.zoomFactor`                   | Zoom factor 1.5                                                                          | `zoomFactor`  |
| `wsi.initial`                          | Initial                                                                                  |               |
| `wsi.loading`                          | Loading                                                                                  |               |
| `fidelity.label.low`                   | Low Fidelity                                                                             |               |
| `fidelity.label.transientLow`          | Transient Low Fidelity                                                                   |               |
| `fidelity.data.image`                  | Image                                                                                    |               |
| `fidelity.data.labelmap`               | Labelmap                                                                                 |               |
| `fidelity.details.fullDetail`          | Image is at full available detail.                                                       |               |
| `fidelity.details.noData`              | No image data in this viewport yet                                                       |               |
| `fidelity.details.loading`             | Image is still loading.                                                                  |               |
| `fidelity.details.otherDataLoading`    | Other data is still loading.                                                             |               |
| `fidelity.details.progress`            | 42% of data arrived.                                                                     | `percent`     |
| `fidelity.details.reduction`           | Reduction: x/2, y/2, z/4                                                                 | `x`, `y`, `z` |
| `fidelity.details.waitingHelps`        | Waiting should improve the image.                                                        |               |
| `fidelity.details.waitingDoesNotHelp`  | Waiting will not improve the image.                                                      |               |
| `fidelity.details.missingFrames`       | Missing frame(s)                                                                         |               |
| `fidelity.details.interaction`         | Detail is reduced while you interact.                                                    |               |
| `fidelity.details.interactionEnds`     | Full detail returns when interaction stops.                                              |               |
| `fidelity.details.displaySpeed`        | Detail is reduced to keep the display fast.                                              |               |
| `fidelity.details.lossyDecode`         | Image uses reduced decode quality.                                                       |               |
| `fidelity.details.deviceLimit`         | Image detail is reduced to fit the limits of this device.                                |               |
| `fidelity.details.memoryLimit`         | Image detail is reduced to fit the available memory.                                     |               |
| `fidelity.details.temporarilyReduced`  | Image detail is temporarily reduced.                                                     |               |
| `fidelity.details.reduced`             | Image detail is reduced.                                                                 |               |
| `fidelity.issue.unknownVOILUTFunction` | The metadata gives an unknown VOI LUT function "CUBIC". The default display uses LINEAR. | `value`       |

An image loader can add its own display issues to `image.fidelityIssues`. The key
of such an issue is `fidelity.issue.<code>`.

### Labels of statistics

The `label` of a statistic, for example `Max Pixel`, is always in English,
because a web worker computes many of the statistics, and annotations store
them. To show a statistic in your application, use `getStatisticLabel`. It gives
the label through the `translate` function, with the key `statistics.<name>`:

```ts
import { utilities } from '@cornerstonejs/tools';

const text = `${utilities.getStatisticLabel(stats.max)}: ${stats.max.value}`;
```

The names with a label are `min`, `max`, `mean`, `stdDev`, `median`, `skewness`,
`kurtosis`, `count`, `maxLPS`, `minLPS`, `center`, `volume`, `peakValue`,
`peakLPS` and `lesionGlycolysis`.

### Text of your own tools

A custom tool can use the same function:

```ts
import { utilities } from '@cornerstonejs/core';

const label = utilities.translate('myTool.depth', 'Depth');
```

Call it when you draw the text, and do not store the result in the annotation.

## Logging

Cornerstone writes its messages with [loglevel](https://github.com/pimterry/loglevel),
through the same log root as dcmjs 1.0 (`@dcmjs-org/dcmjs`).
Configure the logs with the loglevel interface, not with the `init`
configuration. Thus one interface controls the logs of Cornerstone, of dcmjs,
and of the other components of your application. An application that also
loads `dcmjs` 0.x has a second dcmjs copy: the `log` of that copy does not
control the Cornerstone loggers.

```ts
import { logging } from '@cornerstonejs/utils';

logging.log.getLogger('cs3d.dicomImageLoader.wadouri').setLevel('info');
```

The levels, from the most messages to the fewest messages, are:

- `trace`
- `debug`
- `info`
- `warn`
- `error`
- `silent`

### Logger names

A logger name has this structure:

```
cs3d.<PACKAGE>.<PATH>.<FILEORAREA>
```

- `cs3d` is the root of all Cornerstone logs.
- `<PACKAGE>` is the package, for example `core`, `tools`, `dicomImageLoader`,
  `niftiVolumeLoader`, `polymorphicSegmentation`, `labelmapInterpolation`,
  `adapters`, `metadata` or `ai`.
- `<PATH>` is the folder in the source of that package. It can have more than
  one part, and a file at the root of the package has no path.
- `<FILEORAREA>` is the file, or the area of the code when the messages come
  from more than one file.

Examples of names:

- `cs3d.core.RenderingEngine.StackViewport`
- `cs3d.core.utilities.VoxelManager`
- `cs3d.dicomImageLoader.wadouri`
- `cs3d.adapters.Cornerstone3D.MeasurementReport`

Two loggers are not below `cs3d`: `consistency.dicom` and `consistency.image`.
These loggers are on the root of dcmjs, because dcmjs writes the same
consistency messages.

### Set a level

Logger names are independent strings; dots in a name do not create a
parent and child relationship. Setting a named logger's level therefore affects
only that exact logger. To find the loggers that exist, use
`logging.log.getLoggers()`.

```ts
import { logging } from '@cornerstonejs/utils';

// One exact logger
logging.log.getLogger('cs3d.core.RenderingEngine').setLevel('debug');

// All existing loggers whose names start with an area prefix
const prefix = 'cs3d.core.RenderingEngine';
Object.entries(logging.log.getLoggers()).forEach(([name, logger]) => {
  if (name === prefix || name.startsWith(`${prefix}.`)) {
    logger.setLevel('debug');
  }
});

// Update the root, then update existing loggers that do not have their own level
logging.log.setLevel('warn');
logging.log.rebuild();
```

You can set a level at any time, and the new level is immediately applicable.
Named loggers created after a root level change inherit the new root level.
Named loggers that already exist keep their inherited level until you call
`logging.log.rebuild()`. Thus you can also give this control to your users, for
example in a menu for support.

### Send the logs to a different location

loglevel lets you replace the function that makes each log method. Use this to
send the messages to a server, to a file, or to the interface of your
application. Call `setLevel` after you replace the function, because the new
methods are made at that time.

```ts
import { logging } from '@cornerstonejs/utils';

const logger = logging.log.getLogger('cs3d.core.RenderingEngine');
const originalFactory = logger.methodFactory;

logger.methodFactory = (methodName, level, loggerName) => {
  const originalMethod = originalFactory(methodName, level, loggerName);

  return (...args) => {
    originalMethod(...args);

    if (methodName === 'warn' || methodName === 'error') {
      myTelemetry.send({ logger: String(loggerName), methodName, args });
    }
  };
};

logger.setLevel(logger.getLevel());
```
