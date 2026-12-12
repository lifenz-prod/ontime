const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { compareVersions, getMinimumSystemVersion, getMacOSVersionProblem } = require('../src/macosVersion.js');

describe('compareVersions()', () => {
  it('orders by each part as a number, not as text', () => {
    assert.ok(compareVersions('12.7.4', '13.0') < 0);
    assert.ok(compareVersions('10.15.7', '10.9') > 0);
    assert.ok(compareVersions('26.1', '13.0') > 0);
  });

  it('treats missing parts as zero', () => {
    assert.equal(compareVersions('13', '13.0.0'), 0);
    assert.equal(compareVersions('13.0', '13'), 0);
    assert.ok(compareVersions('13.0.1', '13') > 0);
  });
});

describe('getMinimumSystemVersion()', () => {
  it('reads the value from an XML Info.plist', () => {
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
	<key>CFBundleName</key>
	<string>ontime</string>
	<key>LSMinimumSystemVersion</key>
	<string>13.0</string>
</dict>
</plist>`;
    assert.equal(getMinimumSystemVersion(plist), '13.0');
  });

  it('gives null when the bundle states no minimum', () => {
    assert.equal(
      getMinimumSystemVersion('<plist><dict><key>CFBundleName</key><string>ontime</string></dict></plist>'),
      null,
    );
  });
});

describe('getMacOSVersionProblem()', () => {
  it('refuses an update needing a newer macOS than this Mac has', () => {
    const problem = getMacOSVersionProblem('13.0', '12.7.4');
    assert.match(problem, /needs macOS 13\.0 or later/);
    assert.match(problem, /this Mac has macOS 12\.7\.4/);
  });

  it('allows an update this Mac meets or exceeds', () => {
    assert.equal(getMacOSVersionProblem('13.0', '13.0'), '');
    assert.equal(getMacOSVersionProblem('13.0', '26.1'), '');
    assert.equal(getMacOSVersionProblem('10.15', '12.7.4'), '');
  });

  it('does not stand in the way when either version is unknown', () => {
    assert.equal(getMacOSVersionProblem(null, '12.7.4'), '');
    assert.equal(getMacOSVersionProblem('13.0', ''), '');
  });
});
