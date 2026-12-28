import { test } from 'playwright-test-coverage';
import { checkDicomImageLoaderWADOURI } from '../utils/checkDicomImageLoaderWADOURI';

test.describe('PlanarViewport: Dicom Image Loader WADOURI', () => {
  checkDicomImageLoaderWADOURI(true);
});
