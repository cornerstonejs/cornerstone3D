import { NaturalTagListener } from '../src/utilities/dicomStream/NaturalTagListener';
import { Tags } from '../src/utilities/Tags';

import { registerDefaultProviders } from '../src/registerDefaultProviders';
import { getPrivateTagValue } from '@cornerstonejs/utils';
import { AsyncDicomReader, DicomDict } from '@dcmjs-org/legacy';

import { describe, beforeEach, it } from '@jest/globals';

const abList = ['a', 'b'];
describe('NaturalTagListener', () => {
  let listener;

  describe('as DicomMetadataListener filter', () => {
    beforeEach(() => {
      listener = NaturalTagListener.createMetadataListener();
    });

    it('accepts simple values', () => {
      listener.startObject();

      listener.addTag('abList1');
      abList.forEach((item) => listener.value(item));
      listener.pop();

      listener.addTag('abList2');
      abList.forEach((item) => listener.value(item));
      listener.pop();

      listener.addTag(Tags.SOPClassUID.tag, { vr: 'UI' });
      listener.value('1.2.3');
      listener.pop();

      const instance = listener.pop();

      expect(instance.abList1).toEqual(abList);
      expect(instance.abList2).toEqual(abList);
      expect(instance.SOPClassUID).toEqual('1.2.3');
    });

    it('accepts sequences', () => {
      const root = {};
      listener.startObject(root);

      listener.addTag('sequence', { vr: 'SQ' });
      listener.startObject();

      listener.addTag('abList');
      abList.forEach((item) => listener.value(item));
      listener.pop(); // pop abList -> at item1
      listener.pop(); // pop item1 -> at sequence

      listener.startObject();
      listener.addTag('abList');
      abList.forEach((item) => listener.value(item));
      listener.pop();

      // Ends the second item (startObject) -> back to sequence tag
      listener.pop();

      // Ends the sequence tag -> back to root
      listener.pop();

      // Gets the root (same object we passed to startObject)
      const instance = listener.pop();

      expect(instance).toBe(root);
      expect(root.sequence).toBeDefined();
      expect(Array.isArray(root.sequence)).toBe(true);
      expect(root.sequence.length).toBe(2);
      expect(root.sequence[0].abList).toEqual(abList);
      expect(root.sequence[1].abList).toEqual(abList);
    });

    it('keeps the hex key of a registered private tag', async () => {
      registerDefaultProviders();
      const dicomDict = new DicomDict({
        '00020010': { vr: 'UI', Value: ['1.2.840.10008.1.2.1'] },
        '00020002': { vr: 'UI', Value: ['1.2.840.10008.5.1.4.1.1.128'] },
        '00020003': { vr: 'UI', Value: ['1.2.3'] },
      });
      dicomDict.dict = {
        '00090010': { vr: 'LO', Value: ['GEMS_PETD_01'] },
        '0009100D': { vr: 'DT', Value: ['20130606113000.00'] },
      };
      const reader = new AsyncDicomReader();
      reader.stream.addBuffer(dicomDict.write());
      reader.stream.setComplete();
      await reader.readFile({ listener });

      expect(
        getPrivateTagValue(reader.dict, 0x0009, 'GEMS_PETD_01', 0x0d)
      ).toEqual(['20130606113000.00 ']);
    });
  });
});
