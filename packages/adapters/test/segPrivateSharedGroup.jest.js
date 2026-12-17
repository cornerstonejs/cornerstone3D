import { describe, it, expect } from '@jest/globals';
import { DicomMetaDictionary } from '@dcmjs-org/core';
import { DicomDict, DicomMessage } from '@dcmjs-org/legacy';
import { buildLabelmap3D, datasetToPart10Buffer } from './helpers/segRoundTrip';
import {
  _createSegFromImages,
  fillSegmentation,
} from '../src/adapters/Cornerstone/Segmentation_4X';

const el = (vr, Value) => ({ vr, Value });

/** An enhanced CT whose shared functional group holds a private block. */
function makeEnhancedCtImage() {
  const dicomDict = new DicomDict({
    '00020001': el('OB', [new Uint8Array([0, 1]).buffer]),
    '00020002': el('UI', ['1.2.840.10008.5.1.4.1.1.2.1']),
    '00020003': el('UI', ['1.2.3.4']),
    '00020010': el('UI', ['1.2.840.10008.1.2.1']),
    '00020012': el('UI', ['1.2.3']),
  });
  const frame = (z) => ({
    '00209113': el('SQ', [{ '00200032': el('DS', [0, 0, z]) }]),
  });
  dicomDict.dict = {
    '00080016': el('UI', ['1.2.840.10008.5.1.4.1.1.2.1']),
    '00080018': el('UI', ['1.2.3.4']),
    '00080060': el('CS', ['CT']),
    '0020000D': el('UI', ['5.5']),
    '0020000E': el('UI', ['6.6']),
    '00200052': el('UI', ['7.7']),
    '00280008': el('IS', [2]),
    '00280010': el('US', [2]),
    '00280011': el('US', [2]),
    '00280100': el('US', [16]),
    '00280101': el('US', [16]),
    '00280102': el('US', [15]),
    '00280103': el('US', [0]),
    52009229: el('SQ', [
      {
        '00209116': el('SQ', [{ '00200037': el('DS', [1, 0, 0, 0, 1, 0]) }]),
        '00289110': el('SQ', [
          { '00280030': el('DS', [1, 1]), '00180050': el('DS', [1]) },
        ]),
        '00290010': el('LO', ['ACME']),
        '00291001': el('LO', ['private-shared-value']),
      },
    ]),
    52009230: el('SQ', [frame(0), frame(1)]),
    '7FE00010': el('OW', [new Uint16Array(8).buffer]),
  };
  return { data: { byteArray: new Uint8Array(dicomDict.write()) } };
}

describe('legacy SEG export from a multiframe source', () => {
  it('does not copy private elements of the source shared functional group', () => {
    const image = makeEnhancedCtImage();
    const source = DicomMessage.readFile(image.data.byteArray.buffer);
    expect(source.dict['52009229'].Value[0]['00291001'].Value[0]).toBe(
      'private-shared-value'
    );
    const seg = _createSegFromImages([image], true);

    const [shared] = DicomMetaDictionary.denaturalizeDataset(seg.dataset)[
      '52009229'
    ].Value;
    const tags = Object.keys(shared);
    expect(tags.filter((tag) => tag.startsWith('0029'))).toEqual([]);
    expect(tags).toEqual(expect.arrayContaining(['00209116', '00289110']));

    const mask = buildLabelmap3D(2, { 0: [1, 0, 0, 1] });
    Object.assign(mask.labelmaps2D[0], { rows: 2, columns: 2 });
    const { dataset } = fillSegmentation(seg, mask);
    const bytes = datasetToPart10Buffer(dataset);
    const { dict } = DicomMessage.readFile(bytes);
    expect(dict['00080060'].Value[0]).toBe('SEG');
    expect(dict['7FE00010'].Value).toBeDefined();
    expect(Object.keys(dict['52009229'].Value[0])).toEqual(
      expect.arrayContaining(['00209116', '00289110'])
    );
    expect(
      Object.keys(dict['52009229'].Value[0]).filter((tag) =>
        tag.startsWith('0029')
      )
    ).toEqual([]);
    expect(Buffer.from(bytes).includes('private-shared-value')).toBe(false);
  });
});
