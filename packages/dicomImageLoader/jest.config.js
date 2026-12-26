/* eslint-disable */
const base = require('../../jest.config.base.js');
const path = require('path');

module.exports = {
  ...base,
  displayName: 'dicomImageLoader',
  testMatch: [...base.testMatch, '<rootDir>/src/**/*.spec.ts'],
  moduleNameMapper: {
    ...base.moduleNameMapper,
    // Workspace packages resolve to source; the codec-* packages and the JPEG
    // Lossless decoder are external.
    '^@cornerstonejs/(?!codec-|jpeg-lossless-decoder-js)(.*)$': path.resolve(
      __dirname,
      '../$1/src'
    ),
  },
};
