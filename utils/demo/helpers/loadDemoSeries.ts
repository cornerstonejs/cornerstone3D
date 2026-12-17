import createImageIdsAndCacheMetaData from './createImageIdsAndCacheMetaData';

export const demoDicomWebRoot =
  'https://d14fa38qiwhyfd.cloudfront.net/dicomweb';

/** Retry the failed metadata request without reinitializing the demo or its tools. */
export async function loadDemoSeries({
  StudyInstanceUID,
  SeriesInstanceUID,
  wadoRsRoot = demoDicomWebRoot,
}: {
  StudyInstanceUID: string;
  SeriesInstanceUID: string;
  wadoRsRoot?: string;
}): Promise<string[]> {
  for (;;) {
    try {
      return await createImageIdsAndCacheMetaData({
        StudyInstanceUID,
        SeriesInstanceUID,
        wadoRsRoot,
      });
    } catch (error) {
      console.error('Could not load the sample series', error);
      await new Promise<void>((resolve) => {
        const notice = document.createElement('div');
        notice.setAttribute('role', 'alert');
        const retry = document.createElement('button');
        retry.textContent = 'Retry';
        retry.onclick = () => {
          notice.remove();
          resolve();
        };
        notice.append(
          'Could not load the sample series from DICOMweb. ',
          retry
        );
        document.getElementById('content').prepend(notice);
      });
    }
  }
}
