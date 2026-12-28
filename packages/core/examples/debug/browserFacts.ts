/**
 * The browser, the system and the model code, read from the client hints and
 * the user agent string. The page reads the user agent here and keeps only
 * these words: the string itself, with the app, build, region, carrier and
 * language tags some browsers add, is never kept.
 */
import { isModelCode } from './shared/reportFormat';

export type Brand = { brand: string; version: string };

/** Brands of the client hints, as the report names them. */
const BRANDS: Array<[string, string]> = [
  ['Microsoft Edge', 'Edge'],
  ['Opera', 'Opera'],
  ['Samsung Internet', 'Samsung Internet'],
  ['Google Chrome', 'Chrome'],
  ['Chromium', 'Chromium'],
];

/** Browsers by the token of their user agent, the more specific first. */
const AGENTS: Array<[RegExp, string]> = [
  [/EdgiOS\/(\d{1,4})/, 'Edge on iOS'],
  [/EdgA?\/(\d{1,4})/, 'Edge'],
  [/OPR\/(\d{1,4})/, 'Opera'],
  [/SamsungBrowser\/(\d{1,4})/, 'Samsung Internet'],
  [/FxiOS\/(\d{1,4})/, 'Firefox on iOS'],
  [/Firefox\/(\d{1,4})/, 'Firefox'],
  [/CriOS\/(\d{1,4})/, 'Chrome on iOS'],
  [/Chrome\/(\d{1,4})/, 'Chrome'],
  [/Version\/(\d{1,4})[.\d]* (?:Mobile\/\S+ )?Safari/, 'Safari'],
];

/**
 * The browser and its major version, such as `Chrome 159`: from the client
 * hints where the browser has them, else from the user agent string.
 */
export function browserWords(userAgent: string, brands?: Brand[]): string {
  for (const [brand, name] of BRANDS) {
    const version = brands?.find((entry) => entry.brand === brand)?.version;

    if (version && /^\d{1,4}$/.test(version)) {
      return `${name} ${version}`;
    }
  }

  for (const [pattern, name] of AGENTS) {
    const match = pattern.exec(userAgent);

    if (match) {
      return `${name} ${match[1]}`;
    }
  }

  return 'an unknown browser';
}

/** The systems of the client hints, as the report names them. */
const PLATFORMS: Record<string, string> = {
  Android: 'Android',
  macOS: 'macOS',
  Windows: 'Windows',
  Linux: 'Linux',
  'Chrome OS': 'ChromeOS',
  ChromeOS: 'ChromeOS',
};

/** Systems by their user agent token, whose versions are frozen or unsure. */
const SYSTEMS: Array<[RegExp, string]> = [
  [/iPhone|iPad|iPod/, 'iOS'],
  [/Android/, 'Android'],
  [/CrOS/, 'ChromeOS'],
  [/Windows/, 'Windows'],
  [/Macintosh|Mac OS X/, 'macOS'],
  [/Linux/, 'Linux'],
];

/**
 * The system, with its version only where the browser gives it reliably:
 * the client hints' version of Android (its major) and of macOS (major and
 * minor). The versions in user agent strings are frozen (macOS 10.15.7,
 * Android 10, iOS 18.6) and are not taken.
 */
export function systemWords(
  userAgent: string,
  platform?: string,
  platformVersion?: string
): string | undefined {
  const system =
    (platform && PLATFORMS[platform]) ??
    SYSTEMS.find(([pattern]) => pattern.test(userAgent))?.[1];

  if (!system) {
    return undefined;
  }

  const parts = /^(\d{1,2})(?:\.(\d{1,2}))?/.exec(platformVersion ?? '');

  if (platform === 'Android' && parts) {
    return `Android ${parts[1]}`;
  }

  if (platform === 'macOS' && parts) {
    return `macOS ${parts[1]}.${parts[2] ?? 0}`;
  }

  return system;
}

/**
 * Explicit marks of a web view or an app's own browser: Android's `; wv`,
 * the Android WebView brand of the client hints, and the tokens apps add to
 * the user agent. Nothing is guessed from a token that is missing.
 */
const EMBEDDED = [
  /; wv\)/,
  /\b(?:FBAN|FBAV|FB_IAB|FBIOS)\//,
  /\bInstagram\b/,
  /\bLine\//,
  /\bMicroMessenger\//,
  /\bGSA\//,
  /\bSnapchat\b/,
  /\bmusical_ly\b|\bBytedanceWebview\b/,
];

/** True only where the browser marks itself as embedded in an app. */
export function isEmbeddedBrowser(
  userAgent: string,
  brands?: Brand[]
): boolean {
  return (
    !!brands?.some((entry) => entry.brand === 'Android WebView') ||
    EMBEDDED.some((pattern) => pattern.test(userAgent))
  );
}

/** The hints a system needs: its version on Android and macOS, the model on Android. */
export function hintsFor(platform?: string): string[] {
  if (platform === 'Android') {
    return ['platformVersion', 'model'];
  }

  return platform === 'macOS' ? ['platformVersion'] : [];
}

/**
 * The model code the browser reports, when it is of a known format: the
 * client hints' model on Android, the model token of an Android user agent,
 * or the device code of an in-app browser (`FBDV/iPhone18,1`). Anything
 * else is left out.
 */
export function modelCode(
  userAgent: string,
  hintedModel?: string
): string | undefined {
  const candidates = [
    hintedModel,
    /Android [\d.]+; ([^;)]+?)(?: Build\/[^;)]*)?[;)]/.exec(userAgent)?.[1],
    /FBDV\/([^;)]+)/.exec(userAgent)?.[1],
  ];

  return candidates
    .map((candidate) => candidate?.trim())
    .find((candidate): candidate is string =>
      candidate ? isModelCode(candidate) : false
    );
}
