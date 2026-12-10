#!/usr/bin/env node
'use strict';
/**
 * Applies a unified diff with nothing but node.
 *
 * scripts/fix-compile-sdk.sh patches a few libraries in node_modules after install, and keeps the changes that span
 * several lines as unified diffs under patches/. The release build runs in a pinned container that has no `patch`
 * program (its packages are installed without the recommended ones, and `patch` is only recommended), so a diff the
 * build depends on is applied here instead, the same way on every machine.
 *
 * Stricter than `patch`: no fuzz and no guessing. The old lines of each hunk (context and removed) must be in the file
 * exactly, and are replaced by its new lines (context and added). A hunk whose new lines are already there, while its
 * old lines are not, counts as applied, so a second run changes nothing. Anything else is an error, and no file is
 * written unless every hunk of every file fits.
 *
 * usage: node scripts/apply-unified-patch.js <patch file> [leading path components to strip, default 1]
 */
const fs = require('fs');
const path = require('path');

/**
 * @param patchText {string} a unified diff
 * @returns {{file: string, hunks: {oldStart: number, newStart: number, oldLines: string[], newLines: string[]}[]}[]}
 *   `file` is the path from the `+++` line, as written
 */
function parsePatch(patchText) {
  const lines = patchText.split('\n');
  const files = [];
  let i = 0;
  while (i < lines.length) {
    if (!lines[i].startsWith('--- ') || !(lines[i + 1] || '').startsWith('+++ ')) {
      i++;
      continue;
    }
    const file = lines[i + 1].slice(4).split('\t')[0].trim();
    const hunks = [];
    i += 2;
    while (i < lines.length && lines[i].startsWith('@@')) {
      const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(lines[i]);
      if (!header) throw new Error(`${file}: hunk header not understood: ${lines[i]}`);
      // the counts say how long the hunk is: a removed line may itself begin with "-- ", and look like a file header
      let oldLeft = header[2] === undefined ? 1 : Number(header[2]);
      let newLeft = header[4] === undefined ? 1 : Number(header[4]);
      const hunk = { oldStart: Number(header[1]), newStart: Number(header[3]), oldLines: [], newLines: [] };
      i++;
      while (oldLeft > 0 || newLeft > 0) {
        // the last element is what follows the patch's final line break, not a line of it
        if (i >= lines.length || (i === lines.length - 1 && lines[i] === '')) {
          throw new Error(`${file}: hunk at line ${hunk.oldStart} ends early`);
        }
        const line = lines[i++];
        const mark = line[0];
        if (mark === '\\') continue; // "\ No newline at end of file"
        if (mark === '-') {
          hunk.oldLines.push(line.slice(1));
          oldLeft--;
        } else if (mark === '+') {
          hunk.newLines.push(line.slice(1));
          newLeft--;
        } else if (mark === ' ' || line === '') {
          // an empty context line may have lost its leading space on the way
          hunk.oldLines.push(line.slice(1));
          hunk.newLines.push(line.slice(1));
          oldLeft--;
          newLeft--;
        } else {
          throw new Error(`${file}: line not understood in the hunk at line ${hunk.oldStart}: ${line}`);
        }
      }
      if (oldLeft !== 0 || newLeft !== 0) throw new Error(`${file}: the hunk at line ${hunk.oldStart} does not add up`);
      // skip a trailing "\ No newline at end of file"
      while (i < lines.length && lines[i][0] === '\\') i++;
      hunks.push(hunk);
    }
    if (hunks.length === 0) throw new Error(`${file}: no hunks`);
    files.push({ file, hunks });
  }
  if (files.length === 0) throw new Error('no file in the patch');
  return files;
}

/** @returns {number[]} every index at which `block` sits in `lines` */
function findBlock(lines, block) {
  const found = [];
  if (block.length === 0) return found;
  for (let at = 0; at + block.length <= lines.length; at++) {
    let same = true;
    for (let k = 0; k < block.length && same; k++) same = lines[at + k] === block[k];
    if (same) found.push(at);
  }
  return found;
}

/** One place among several: the one the hunk's line number points at, or none. */
function pick(found, hint) {
  if (found.length === 1) return found[0];
  return found.includes(hint) ? hint : -1;
}

/**
 * @param text {string} the file
 * @param hunks the file's hunks, from parsePatch()
 * @param file {string} for error messages
 * @returns {{text: string, applied: number, already: number}}
 */
function applyHunks(text, hunks, file) {
  const lines = text.split('\n');
  let applied = 0;
  let already = 0;
  for (const hunk of hunks) {
    // earlier hunks have shifted the lines: by now the hunk sits where its new start says
    const hint = hunk.newStart - 1;
    const oldAt = findBlock(lines, hunk.oldLines);
    if (oldAt.length > 0) {
      const at = pick(oldAt, hint);
      if (at < 0) throw new Error(`${file}: the hunk at line ${hunk.oldStart} fits in ${oldAt.length} places, none of them its own`);
      lines.splice(at, hunk.oldLines.length, ...hunk.newLines);
      applied++;
      continue;
    }
    if (findBlock(lines, hunk.newLines).length > 0) {
      already++;
      continue;
    }
    throw new Error(`${file}: the hunk at line ${hunk.oldStart} does not fit: the file is not the one the patch was made for`);
  }
  return { text: lines.join('\n'), applied, already };
}

/**
 * @param patchText {string}
 * @param options {{strip?: number, root?: string}} `strip`: leading path components to drop, as `patch -p`
 * @returns {{file: string, applied: number, already: number}[]} per file; files are written only if all of them fit
 */
function applyPatch(patchText, { strip = 1, root = process.cwd() } = {}) {
  const results = [];
  for (const { file, hunks } of parsePatch(patchText)) {
    const target = path.join(root, file.split('/').slice(strip).join('/'));
    if (!fs.existsSync(target)) throw new Error(`${file}: no such file at ${target}`);
    const result = applyHunks(fs.readFileSync(target, 'utf8'), hunks, file);
    results.push({ target, file, ...result });
  }
  for (const { target, text, applied } of results) {
    if (applied > 0) fs.writeFileSync(target, text);
  }
  return results.map(({ file, applied, already }) => ({ file, applied, already }));
}

module.exports = { parsePatch, applyHunks, applyPatch };

if (require.main === module) {
  const [patchFile, strip] = process.argv.slice(2);
  if (!patchFile) {
    console.error('usage: node scripts/apply-unified-patch.js <patch file> [strip]');
    process.exit(2);
  }
  try {
    const results = applyPatch(fs.readFileSync(patchFile, 'utf8'), { strip: strip === undefined ? 1 : Number(strip) });
    for (const { file, applied, already } of results) {
      console.log(`    ${file}: ${applied} hunk(s) applied${already ? `, ${already} already in place` : ''}`);
    }
  } catch (e) {
    console.error(`    ${patchFile} was not applied: ${e.message}`);
    process.exit(1);
  }
}
