#!/usr/bin/env node
'use strict';
/**
 * Whether node_modules holds what package-lock.json says, for every package the project depends on directly.
 *
 * A build takes its JavaScript and its native modules from node_modules as it is, not from the lockfile. When the
 * lockfile changes under a node_modules installed before it (a merge, a checkout of another branch), node_modules is
 * out of date until `npm ci` is run again, and nothing in the build says so. On 2026-12-11 a build made that way carried
 * react-native-tcp-socket 5.6.2 under a lockfile saying 6.4.1: the TLS connection the Electrum code opens
 * (blue_modules/tls.js calls connectTLS, which 6.x added) failed before reaching any server, and the app told its user it
 * could not connect to its Electrum servers.
 *
 * usage: node scripts/check-node-modules.js [project root, default: the parent of scripts/]
 *
 * Prints nothing and exits 0 when node_modules matches. Otherwise names each package that differs, says to run
 * `npm ci`, and exits 1. ios/Podfile runs it before the pods are resolved from node_modules, and scripts/ios-archive.sh
 * before archiving.
 *
 * Compared, per direct dependency (the dependencies and devDependencies the lockfile records for the project): the
 * version installed, read from node_modules/.package-lock.json (npm's own record of what it installed; npm 7 and later)
 * or, where that record has no entry, from the package's package.json; and, for a package that comes from git, where it
 * came from (`resolved`, which names the commit), since another commit can carry the same version. A package the
 * lockfile links to a folder in the repository (`file:`) is not compared: there is nothing installed for it.
 */
const fs = require('fs');
const path = require('path');

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

const isGit = resolved => typeof resolved === 'string' && /^git(\+|:)/.test(resolved);

/**
 * @param root {string} the project root: where package-lock.json and node_modules are
 * @returns {string[]} one line per package that is not as the lockfile says; empty when node_modules matches
 */
function checkNodeModules(root) {
  const lockFile = path.join(root, 'package-lock.json');
  if (!fs.existsSync(lockFile)) return [`${lockFile} not found`];
  const lock = readJson(lockFile);
  const project = lock.packages && lock.packages[''];
  if (!project) return [`${lockFile} has no entry for the project itself (lockfileVersion 2 or 3 expected)`];

  const nodeModules = path.join(root, 'node_modules');
  if (!fs.existsSync(nodeModules)) return ['node_modules is missing'];
  let installedRecord = {};
  const recordFile = path.join(nodeModules, '.package-lock.json');
  if (fs.existsSync(recordFile)) {
    try {
      installedRecord = readJson(recordFile).packages || {};
    } catch (_) {
      installedRecord = {}; // unreadable: each package's own package.json is asked instead
    }
  }

  const problems = [];
  const names = Object.keys({ ...(project.dependencies || {}), ...(project.devDependencies || {}) }).sort();
  for (const name of names) {
    const key = `node_modules/${name}`;
    const expected = lock.packages[key];
    if (!expected || expected.link) continue;
    let installed = installedRecord[key];
    if (!installed) {
      const file = path.join(nodeModules, name, 'package.json');
      if (!fs.existsSync(file)) {
        problems.push(`${name}: not installed (${expected.version} in package-lock.json)`);
        continue;
      }
      try {
        installed = { version: readJson(file).version };
      } catch (_) {
        problems.push(`${name}: ${file} unreadable`);
        continue;
      }
    }
    if (installed.version !== expected.version) {
      problems.push(`${name}: ${installed.version} installed, ${expected.version} in package-lock.json`);
    } else if (isGit(expected.resolved) && installed.resolved && installed.resolved !== expected.resolved) {
      problems.push(`${name}: installed from ${installed.resolved}, package-lock.json says ${expected.resolved}`);
    }
  }
  return problems;
}

if (require.main === module) {
  const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
  const problems = checkNodeModules(root);
  if (problems.length > 0) {
    console.error(
      `node_modules in ${root} is not what package-lock.json says. Run \`npm ci\` there (and, for iOS, \`pod install\` after it):`,
    );
    for (const problem of problems) console.error(`  ${problem}`);
    process.exit(1);
  }
}

module.exports = { checkNodeModules };
