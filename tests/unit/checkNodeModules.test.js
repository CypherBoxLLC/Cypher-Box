/* global describe, it, expect, beforeEach, afterEach */
/**
 * A build must not come from a node_modules that is not what package-lock.json says.
 *
 * The pods and the JS bundle both come from node_modules as installed. A checkout whose lockfile changed after its last
 * `npm ci` (a merge of main, say) builds an app whose JavaScript expects newer native modules than it carries. On
 * 2026-12-11 such a build had react-native-tcp-socket 5.6.2 under a lockfile saying 6.4.1, so every TLS connection to an
 * Electrum server failed before leaving the phone, and the app said it could not connect to the server. The check in
 * scripts/check-node-modules.js names such a package; ios/Podfile and scripts/ios-archive.sh stop on it.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { checkNodeModules } = require('../../scripts/check-node-modules');

const ROOT = path.join(__dirname, '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'check-node-modules.js');

const GIT_A = 'git+ssh://git@github.com/example/lib.git#aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const GIT_B = 'git+ssh://git@github.com/example/lib.git#bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

// the lockfile of a project with a registry package, a git package, a linked folder and a dev dependency
const LOCKFILE = {
  name: 'project',
  lockfileVersion: 3,
  packages: {
    '': {
      dependencies: { 'registry-pkg': '6.4.1', 'git-pkg': 'https://github.com/example/lib#aaaaaaa', 'linked-pkg': 'file:linked' },
      devDependencies: { 'dev-pkg': '^2.0.0' },
    },
    'node_modules/registry-pkg': { version: '6.4.1', resolved: 'https://registry.npmjs.org/registry-pkg/-/registry-pkg-6.4.1.tgz' },
    'node_modules/git-pkg': { version: '2.0.0', resolved: GIT_A },
    'node_modules/linked-pkg': { resolved: 'linked', link: true },
    'node_modules/dev-pkg': { version: '2.3.0', resolved: 'https://registry.npmjs.org/dev-pkg/-/dev-pkg-2.3.0.tgz' },
    'node_modules/transitive-pkg': { version: '1.0.0', resolved: 'https://registry.npmjs.org/transitive-pkg/-/transitive-pkg-1.0.0.tgz' },
  },
};

let root;

function write(file, json) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(json, null, 2));
}

/** a node_modules installed from `installed` (npm's record), with each package's own package.json saying the same */
function install(installed) {
  write(path.join(root, 'node_modules', '.package-lock.json'), { name: 'project', lockfileVersion: 3, packages: installed });
  for (const [key, entry] of Object.entries(installed)) {
    if (entry.link) continue;
    write(path.join(root, key, 'package.json'), { name: key.replace('node_modules/', ''), version: entry.version });
  }
}

const installedAsLocked = () => {
  const installed = {};
  for (const [key, entry] of Object.entries(LOCKFILE.packages)) if (key) installed[key] = { ...entry };
  return installed;
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'check-node-modules-'));
  write(path.join(root, 'package-lock.json'), LOCKFILE);
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('checkNodeModules', () => {
  it('finds nothing wrong with a node_modules installed from the lockfile', () => {
    install(installedAsLocked());
    expect(checkNodeModules(root)).toEqual([]);
  });

  it('names a package installed at another version than the lockfile says, as the 2026-12-11 build had', () => {
    const installed = installedAsLocked();
    installed['node_modules/registry-pkg'] = {
      version: '5.6.2',
      resolved: 'https://registry.npmjs.org/registry-pkg/-/registry-pkg-5.6.2.tgz',
    };
    install(installed);
    expect(checkNodeModules(root)).toEqual(['registry-pkg: 5.6.2 installed, 6.4.1 in package-lock.json']);
  });

  it('names a git package installed from another commit, even at the same version', () => {
    const installed = installedAsLocked();
    installed['node_modules/git-pkg'] = { version: '2.0.0', resolved: GIT_B };
    install(installed);
    expect(checkNodeModules(root)).toEqual([`git-pkg: installed from ${GIT_B}, package-lock.json says ${GIT_A}`]);
  });

  it('lets a registry package come from another registry', () => {
    const installed = installedAsLocked();
    installed['node_modules/registry-pkg'].resolved = 'https://mirror.example/registry-pkg/-/registry-pkg-6.4.1.tgz';
    install(installed);
    expect(checkNodeModules(root)).toEqual([]);
  });

  it('names a direct dependency that is not installed, and leaves transitive ones to npm', () => {
    const installed = installedAsLocked();
    delete installed['node_modules/dev-pkg'];
    delete installed['node_modules/transitive-pkg'];
    install(installed);
    expect(checkNodeModules(root)).toEqual(['dev-pkg: not installed (2.3.0 in package-lock.json)']);
  });

  it("reads each package's own package.json where npm left no record", () => {
    install(installedAsLocked());
    fs.unlinkSync(path.join(root, 'node_modules', '.package-lock.json'));
    expect(checkNodeModules(root)).toEqual([]);
    write(path.join(root, 'node_modules', 'registry-pkg', 'package.json'), { name: 'registry-pkg', version: '5.6.2' });
    expect(checkNodeModules(root)).toEqual(['registry-pkg: 5.6.2 installed, 6.4.1 in package-lock.json']);
  });

  it('says so when node_modules or the lockfile is missing', () => {
    expect(checkNodeModules(root)).toEqual(['node_modules is missing']);
    fs.unlinkSync(path.join(root, 'package-lock.json'));
    expect(checkNodeModules(root)).toEqual([`${path.join(root, 'package-lock.json')} not found`]);
  });
});

describe('the script', () => {
  it('exits 0 and says nothing when node_modules matches', () => {
    install(installedAsLocked());
    const run = spawnSync(process.execPath, [SCRIPT, root], { encoding: 'utf8' });
    expect(run.status).toBe(0);
    expect(run.stdout + run.stderr).toBe('');
  });

  it('exits 1 and says what to run when it does not', () => {
    const installed = installedAsLocked();
    installed['node_modules/registry-pkg'] = { version: '5.6.2' };
    install(installed);
    const run = spawnSync(process.execPath, [SCRIPT, root], { encoding: 'utf8' });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('Run `npm ci`');
    expect(run.stderr).toContain('registry-pkg: 5.6.2 installed, 6.4.1 in package-lock.json');
  });
});

describe('this checkout', () => {
  it('has the node_modules its lockfile says, so what the tests run against is what a build would carry', () => {
    expect(checkNodeModules(ROOT)).toEqual([]);
  });
});
