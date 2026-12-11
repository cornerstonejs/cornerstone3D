/**
 * Tags that belong to more than one metadata module (for example
 * StudyInstanceUID in generalStudyModule and generalSeriesModule) must be
 * returned by every one of those tag modules.
 */

import { describe, it, expect, beforeEach } from '@jest/globals';
import { getMetaData, removeAllProviders } from '../src/metaData';
import { registerDefaultProviders } from '../src/registerDefaultProviders';
import {
  setCacheData,
  clearCacheData,
} from '../src/utilities/metadataProvider/cacheData';
import { MetadataModules } from '../src/enums';
import { mapModuleTags, addTag, createTagEntry } from '../src/utilities/Tags';
import { moduleDefinitions } from '../src/utilities/modules';

const BASE_IMAGE_ID = 'wadouri:https://example.com/shared-module-tags.dcm';

const instance = {
  StudyInstanceUID: '1.2.3',
  SeriesInstanceUID: '1.2.3.4',
  SOPInstanceUID: '1.2.3.4.5',
  SOPClassUID: '1.2.840.10008.5.1.4.1.1.2',
  Modality: 'CT',
  SeriesNumber: 7,
  SeriesDescription: 'Axial',
  InstanceNumber: 12,
};

describe('tags shared between metadata modules', () => {
  beforeEach(() => {
    removeAllProviders();
    clearCacheData();
    registerDefaultProviders();
    setCacheData(MetadataModules.NATURALIZED, BASE_IMAGE_ID, instance);
  });

  it('returns studyInstanceUID from generalSeriesModule', () => {
    const result = getMetaData(MetadataModules.GENERAL_SERIES, BASE_IMAGE_ID);
    expect(result).toMatchObject({
      studyInstanceUID: '1.2.3',
      seriesInstanceUID: '1.2.3.4',
      modality: 'CT',
      seriesNumber: 7,
    });
  });

  it('returns sopInstanceUID from generalImageModule', () => {
    const result = getMetaData(MetadataModules.GENERAL_IMAGE, BASE_IMAGE_ID);
    expect(result).toMatchObject({
      sopInstanceUID: '1.2.3.4.5',
      sopClassUID: '1.2.840.10008.5.1.4.1.1.2',
      instanceNumber: 12,
    });
  });

  it('keeps studyInstanceUID in generalStudyModule and the uids in sopCommonModule', () => {
    expect(
      getMetaData(MetadataModules.GENERAL_STUDY, BASE_IMAGE_ID)
    ).toMatchObject({ studyInstanceUID: '1.2.3' });
    expect(getMetaData(MetadataModules.SOP_COMMON, BASE_IMAGE_ID)).toEqual({
      sopInstanceUID: '1.2.3.4.5',
      sopClassUID: '1.2.840.10008.5.1.4.1.1.2',
    });
  });

  it('registers every keyword of a module definition in that module', () => {
    const missing = [];
    for (const [moduleName, keywords] of moduleDefinitions) {
      if (moduleName === null) {
        continue;
      }
      const registered = new Set(
        (mapModuleTags.get(moduleName) ?? []).map((entry) => entry.name)
      );
      for (const entry of keywords) {
        const keyword = typeof entry === 'string' ? entry : entry[0];
        if (!registered.has(keyword)) {
          missing.push(`${moduleName}.${keyword}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it('adds a tag to each of its groups when the first group is new', () => {
    addTag(
      'TestSharedTag',
      createTagEntry('00991001', 'testNewModuleA', 'testNewModuleB')
    );
    expect(
      mapModuleTags.get('testNewModuleA').map((entry) => entry.name)
    ).toEqual(['TestSharedTag']);
    expect(
      mapModuleTags.get('testNewModuleB').map((entry) => entry.name)
    ).toEqual(['TestSharedTag']);
    mapModuleTags.delete('testNewModuleA');
    mapModuleTags.delete('testNewModuleB');
  });
});
