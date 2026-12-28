import { test } from 'playwright-test-coverage';
import { checkDicomImageLoaderWADOURI } from './utils/checkDicomImageLoaderWADOURI';

test.describe('Dicom Image Loader WADOURI', () => {
  checkDicomImageLoaderWADOURI(false);
});
