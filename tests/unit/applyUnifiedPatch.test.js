/* global describe, it, expect, beforeEach, afterEach */
/**
 * Patches the build depends on are applied with node, not with the `patch` program.
 *
 * scripts/fix-compile-sdk.sh patches libraries in node_modules after install. The release build runs in a pinned
 * container (Dockerfile.build) that has no `patch` program, so a step that calls it cannot succeed there, and a patch
 * the build may not go without stops the build. scripts/apply-unified-patch.js applies a unified diff with node alone:
 * exactly or not at all, and a second run changes nothing.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const { parsePatch, applyHunks, applyPatch } = require('../../scripts/apply-unified-patch');

const ROOT = path.join(__dirname, '..', '..');

const ORIGINAL = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', ''].join('\n');
const PATCH = [
  '--- a/lib/file.txt',
  '+++ b/lib/file.txt',
  '@@ -1,4 +1,4 @@',
  ' one',
  '-two',
  '+TWO',
  ' three',
  ' four',
  '@@ -5,3 +5,4 @@',
  ' five',
  ' six',
  '+six and a half',
  ' seven',
  '',
].join('\n');
const PATCHED = ['one', 'TWO', 'three', 'four', 'five', 'six', 'six and a half', 'seven', ''].join('\n');

let dir;
const file = () => path.join(dir, 'lib', 'file.txt');

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apply-patch-'));
  fs.mkdirSync(path.join(dir, 'lib'));
  fs.writeFileSync(file(), ORIGINAL);
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('applying a unified diff with node', () => {
  it('changes the file as the diff says', () => {
    expect(applyPatch(PATCH, { root: dir })).toEqual([{ file: 'b/lib/file.txt', applied: 2, already: 0 }]);
    expect(fs.readFileSync(file(), 'utf8')).toBe(PATCHED);
  });

  it('changes nothing the second time', () => {
    applyPatch(PATCH, { root: dir });
    const written = fs.statSync(file()).mtimeMs;
    expect(applyPatch(PATCH, { root: dir })).toEqual([{ file: 'b/lib/file.txt', applied: 0, already: 2 }]);
    expect(fs.readFileSync(file(), 'utf8')).toBe(PATCHED);
    expect(fs.statSync(file()).mtimeMs).toBe(written);
  });

  it('finishes a file that was patched halfway', () => {
    fs.writeFileSync(file(), ORIGINAL.replace('two', 'TWO'));
    expect(applyPatch(PATCH, { root: dir })).toEqual([{ file: 'b/lib/file.txt', applied: 1, already: 1 }]);
    expect(fs.readFileSync(file(), 'utf8')).toBe(PATCHED);
  });

  it('refuses a file the diff was not made for, and writes nothing', () => {
    const other = ORIGINAL.replace('three', 'drei');
    fs.writeFileSync(file(), other);
    expect(() => applyPatch(PATCH, { root: dir })).toThrow(/does not fit/);
    expect(fs.readFileSync(file(), 'utf8')).toBe(other);
  });

  it('writes no file at all when one of several does not fit', () => {
    fs.writeFileSync(path.join(dir, 'lib', 'second.txt'), 'something else\n');
    const two = PATCH + ['--- a/lib/second.txt', '+++ b/lib/second.txt', '@@ -1 +1 @@', '-alpha', '+beta', ''].join('\n');
    expect(() => applyPatch(two, { root: dir })).toThrow(/second\.txt/);
    expect(fs.readFileSync(file(), 'utf8')).toBe(ORIGINAL);
  });

  it('says so when the file is not there', () => {
    fs.rmSync(file());
    expect(() => applyPatch(PATCH, { root: dir })).toThrow(/no such file/);
  });

  it('allows no fuzz: a context line that differs only in spacing is another file', () => {
    fs.writeFileSync(file(), ORIGINAL.replace('three', 'three '));
    expect(() => applyPatch(PATCH, { root: dir })).toThrow(/does not fit/);
  });

  it('takes the place the line number points at when the old lines occur twice', () => {
    const twice = ['a', 'x', 'b', 'a', 'x', 'b', ''].join('\n');
    const second = ['--- a/f', '+++ b/f', '@@ -4,3 +4,3 @@', ' a', '-x', '+y', ' b', ''].join('\n');
    expect(applyHunks(twice, parsePatch(second)[0].hunks, 'f').text).toBe(['a', 'x', 'b', 'a', 'y', 'b', ''].join('\n'));
    // and refuses to guess when the line number points at neither
    const nowhere = second.replace('@@ -4,3 +4,3 @@', '@@ -9,3 +9,3 @@');
    expect(() => applyHunks(twice, parsePatch(nowhere)[0].hunks, 'f')).toThrow(/fits in 2 places/);
  });

  it('reads a removed line that begins with "-- " as a line, not as a file header', () => {
    const sql = ['keep', '-- a comment', 'end', ''].join('\n');
    const patch = ['--- a/q.sql', '+++ b/q.sql', '@@ -1,3 +1,2 @@', ' keep', '--- a comment', ' end', ''].join('\n');
    const files = parsePatch(patch);
    expect(files).toHaveLength(1);
    expect(applyHunks(sql, files[0].hunks, 'q.sql').text).toBe(['keep', 'end', ''].join('\n'));
  });

  it('rejects text that is no diff', () => {
    expect(() => parsePatch('just some text\n')).toThrow(/no file in the patch/);
    expect(() => parsePatch('--- a/f\n+++ b/f\n@@ -1,2 +1,2 @@\n one\n')).toThrow(/ends early/);
  });
});

describe('the socket library patch the Android build depends on', () => {
  const patchFile = path.join(ROOT, 'patches', 'react-native-tcp-socket+6.4.1.patch');
  const script = fs.readFileSync(path.join(ROOT, 'scripts', 'fix-compile-sdk.sh'), 'utf8');

  it('is a diff this applier reads: three files, five hunks', () => {
    const files = parsePatch(fs.readFileSync(patchFile, 'utf8'));
    expect(files.map(f => path.basename(f.file))).toEqual(['build.gradle', 'SSLCertificateHelper.java', 'TcpSocketClient.java']);
    expect(files.map(f => f.hunks.length)).toEqual([1, 3, 1]);
  });

  it('is applied by fix-compile-sdk.sh with node, never with the `patch` program the release container lacks', () => {
    const from = script.indexOf('# react-native-tcp-socket 6.4.1, Android.');
    const to = script.indexOf('# react-native 0.77.3 Fabric leak-tolerance patch');
    expect(from).toBeGreaterThan(-1);
    expect(to).toBeGreaterThan(from);
    const commands = script
      .slice(from, to)
      .split('\n')
      .filter(line => !line.trim().startsWith('#'))
      .join('\n');
    expect(commands).toContain('node scripts/apply-unified-patch.js "$TCPSOCKET_PATCH"');
    expect(commands).not.toMatch(/\bpatch\s+(-|--)/);
    // and the build stops when the patch, or what it is for, is missing
    expect(commands.match(/exit 1/g).length).toBeGreaterThanOrEqual(3);
  });

  it('is in place in the installed library', () => {
    const android = path.join(ROOT, 'node_modules', 'react-native-tcp-socket', 'android');
    const java = path.join(android, 'src', 'main', 'java', 'com', 'asterinet', 'react', 'tcpsocket');
    expect(fs.readFileSync(path.join(java, 'TcpSocketClient.java'), 'utf8')).toContain('setEndpointIdentificationAlgorithm("HTTPS")');
    expect(fs.readFileSync(path.join(java, 'SSLCertificateHelper.java'), 'utf8')).not.toContain('org.bouncycastle');
    expect(fs.readFileSync(path.join(android, 'build.gradle'), 'utf8')).not.toContain('org.bouncycastle');
    // applying it again finds every hunk in place
    const results = applyPatch(fs.readFileSync(patchFile, 'utf8'), { root: ROOT });
    expect(results.map(r => r.applied)).toEqual([0, 0, 0]);
    expect(results.map(r => r.already)).toEqual([1, 3, 1]);
  });
});
