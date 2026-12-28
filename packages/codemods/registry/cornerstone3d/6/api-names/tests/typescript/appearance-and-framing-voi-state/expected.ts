import { Enums } from '@cornerstonejs/core';

element.addEventListener(Enums.Events.DISPLAY_SET_APPEARANCE_CHANGED, evt => {
  const { voiLUTSequenceApplied: active, VOILUTFunction, effective: { voiRange: range } } = evt.detail;
  draw(active, VOILUTFunction, range);
  console.log(evt.detail.voiLUTSequenceApplied, evt.detail.VOILUTFunction);
});
