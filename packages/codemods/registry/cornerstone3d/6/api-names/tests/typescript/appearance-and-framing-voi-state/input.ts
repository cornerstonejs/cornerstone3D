import { Enums } from '@cornerstonejs/core';

element.addEventListener(Enums.Events.VOI_MODIFIED, evt => {
  const { voiLUTSequenceApplied: active, VOILUTFunction, range } = evt.detail;
  draw(active, VOILUTFunction, range);
  console.log(evt.detail.voiLUTSequenceApplied, evt.detail.VOILUTFunction);
});
