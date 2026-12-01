import { registerTag } from '@dcmjs-org/core';

/**
 * Registers the VR of the private tags that the PET SUV calculation reads, so
 * that dcmjs reads them as typed values also from Implicit VR data, or from a
 * DICOMweb server that sends them as UN. Without the registration the value is
 * bytes, and `@cornerstonejs/calculate-suv` cannot use it.
 *
 * The name is the input field name of calculate-suv.
 */
export function registerPrivateTags(): void {
  // shortcut: registered by number, so every creator in block 10 of group 0009 matches;
  // register by creator, (0009,"GEMS_PETD_01",0D), when dcmjs-org/dcmjs#693 is released.
  registerTag('0009100D', {
    name: 'GEPrivatePostInjectionDateTime',
    vr: 'DT',
    vm: '1',
  });
}
