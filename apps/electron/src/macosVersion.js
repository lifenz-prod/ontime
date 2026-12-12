/**
 * Whether a downloaded macOS app can run on this Mac.
 *
 * Each app bundle states the oldest macOS it runs on (LSMinimumSystemVersion in its Info.plist),
 * and an Electron upgrade can raise it. The updater checks it before swapping the app in, so an
 * older Mac keeps the version it has instead of getting one that will not open.
 *
 * Kept apart from updater.js, which needs Electron, so it can be tested with plain Node.
 */

/** turns a dotted version such as 12.7.4 into numbers, treating anything unreadable as 0 */
function toParts(version) {
  return String(version)
    .trim()
    .split('.')
    .map((part) => Number.parseInt(part, 10) || 0);
}

/** compares dotted versions: negative when a is older than b, 0 when equal, positive when newer */
function compareVersions(a, b) {
  const left = toParts(a);
  const right = toParts(b);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i++) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/**
 * Reads LSMinimumSystemVersion from an Info.plist in XML form
 * @param {string} plistXml
 * @returns {string | null} null when the bundle does not state one
 */
function getMinimumSystemVersion(plistXml) {
  const match = /<key>\s*LSMinimumSystemVersion\s*<\/key>\s*<string>\s*([^<]*?)\s*<\/string>/.exec(plistXml);
  return match?.[1] || null;
}

/**
 * Explains why an app needing `minimum` can not be installed on a Mac running `current`
 * @param {string | null} minimum - the bundle's LSMinimumSystemVersion
 * @param {string} current - this Mac's macOS version, eg. from process.getSystemVersion()
 * @returns {string} the reason to show the user, or an empty string if it can be installed
 */
function getMacOSVersionProblem(minimum, current) {
  // with nothing to compare we can not tell, and should not stand in the way
  if (!minimum || !current) return '';
  if (compareVersions(current, minimum) >= 0) return '';
  return `This update needs macOS ${minimum} or later, and this Mac has macOS ${current}. Ontime was not changed.`;
}

module.exports = { compareVersions, getMinimumSystemVersion, getMacOSVersionProblem };
