#!/usr/bin/env node
/**
 * 递归生成媒体根目录的「相对路径 + 大小 + mtime」只读清单，用于扫描前后对比证明零改动。
 * 用法：node scripts/media-snapshot.mjs <outFile> <rootDir> [...rootDir]
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const SKIP_DIRS = new Set(['@eaDir', '#recycle', '$RECYCLE.BIN', 'System Volume Information']);

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

const [, , outFile, ...roots] = process.argv;
if (!outFile || roots.length === 0) {
  console.error('用法: node scripts/media-snapshot.mjs <outFile> <rootDir> [...rootDir]');
  process.exit(2);
}

const lines = [];
let fileCount = 0;

async function walk(rootLabel, dir, rel) {
  let ents;
  try {
    ents = await fsp.readdir(dir, { withFileTypes: true });
  } catch (e) {
    lines.push([rootLabel, rel + '/*READDIR_ERROR*', String(e && e.code ? e.code : e), '0'].join('\t'));
    return;
  }
  const files = [];
  const subdirs = [];
  for (const e of ents) {
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      subdirs.push(e.name);
    } else if (e.isFile()) {
      files.push(e.name);
    }
  }
  const stats = await mapLimit(files, 16, async (name) => {
    try {
      const st = await fsp.stat(path.join(dir, name));
      return [name, String(st.size), String(Math.round(st.mtimeMs))];
    } catch {
      return [name, 'STAT_ERROR', '0'];
    }
  });
  for (let i = 0; i < files.length; i++) {
    const relPath = rel ? rel + '/' + files[i] : files[i];
    lines.push([rootLabel, relPath, stats[i][1], stats[i][2]].join('\t'));
    fileCount++;
  }
  await mapLimit(subdirs, 4, (d) => walk(rootLabel, path.join(dir, d), rel ? rel + '/' + d : d));
}

for (const root of roots) {
  const label = path.basename(root.replace(/[\\/]+$/, ''));
  const started = Date.now();
  await walk(label, root, '');
  console.error('snapshot ' + root + ' done in ' + ((Date.now() - started) / 1000).toFixed(1) + 's, files=' + fileCount);
}

lines.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
fs.writeFileSync(outFile, lines.join('\n') + '\n', 'utf8');
console.log(JSON.stringify({ ok: true, out: path.resolve(outFile), files: lines.length, roots }));
