import { describe, it, expect } from '@jest/globals';
import { registerTag } from '@dcmjs-org/core';
import { stripPrivateTags } from '../src/adapters/helpers/stripPrivateTags';

describe('stripPrivateTags', () => {
  // A registered private tag without a creator naturalizes under its keyword.
  it('removes hex, block, and registered private keys and keeps standard keys', () => {
    registerTag('00291001', { name: 'StripTestVendorNote', vr: 'LO' });
    const item = {
      PixelSpacing: [1, 1],
      '00291002': ['hex'],
      '0029:ACME': { '00291010': ['block'] },
      StripTestVendorNote: ['registered'],
      _vrMap: { StripTestVendorNote: 'LO', '00291002': 'LO' },
    };

    stripPrivateTags([item]);

    expect(item).toEqual({ PixelSpacing: [1, 1], _vrMap: {} });
  });
});
