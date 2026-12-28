/** The transforms for the browsers of the `browserslist` in package.json. */
const forBrowsers = {
  presets: [
    '@babel/preset-react',
    '@babel/preset-env',
    '@babel/preset-typescript',
  ],
  plugins: [
    '@babel/plugin-proposal-class-properties',
    '@babel/plugin-transform-runtime',
    '@babel/plugin-transform-typescript',
    '@babel/plugin-transform-class-static-block',
    '@babel/plugin-transform-private-methods',
  ],
};

/**
 * Jest runs the sources in the Node of the repository, which knows classes,
 * private members and async functions as the published packages have them. To
 * rewrite them for old browsers took longer than most of the tests.
 */
const forJest = {
  presets: [
    '@babel/preset-react',
    ['@babel/preset-env', { targets: { node: 'current' } }],
    '@babel/preset-typescript',
  ],
};

module.exports = (api) =>
  api?.caller((caller) => caller?.name === 'babel-jest')
    ? forJest
    : forBrowsers;
