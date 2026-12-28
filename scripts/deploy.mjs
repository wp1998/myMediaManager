#!/usr/bin/env node
/**
 * 部署到群晖 Web Station 站点目录（默认 \\192.168.1.37\web\mediamanager）。
 *
 * 安全约定：
 *  - 站点目录只放前端与 PHP API；运行数据（SQLite、设置、备份、引擎 bundle、会话）放在站点根之外
 *    （默认 NAS 路径 /volume1/homes/wp1998/mediamanager-data，SMB 路径 \\192.168.1.37\home\mediamanager-data），
 *    不能通过 HTTP 直接下载。
 *  - 远端数据目录中的文件永远保留；仅在 settings.php 不存在时写入模板。
 *  - 清理 api/ 下本次产物中已不存在的旧 PHP 文件（保留 data_dir.php）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleEngine } from './bundle-engine.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_TARGET = '\\\\192.168.1.37\\web\\mediamanager';
const DEFAULT_DATA_SMB = '\\\\192.168.1.37\\home\\mediamanager-data';
const DEFAULT_DATA_ABS = '/volume1/homes/wp1998/mediamanager-data';

function parseArgs(argv) {
  const opts = {
    target: process.env.DEPLOY_TARGET || DEFAULT_TARGET,
    dataSmb: process.env.DEPLOY_DATA_DIR || DEFAULT_DATA_SMB,
    dataAbs: process.env.DEPLOY_DATA_ABS || DEFAULT_DATA_ABS,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--target') opts.target = argv[++i];
    else if (a.startsWith('--target=')) opts.target = a.slice('--target='.length);
    else if (a === '--data-dir') opts.dataSmb = argv[++i];
    else if (a.startsWith('--data-dir=')) opts.dataSmb = a.slice('--data-dir='.length);
    else if (a === '--data-abs') opts.dataAbs = argv[++i];
    else if (a.startsWith('--data-abs=')) opts.dataAbs = a.slice('--data-abs='.length);
    else throw new Error('未知参数: ' + a);
    if (!opts.target || !opts.dataSmb || !opts.dataAbs) throw new Error('参数缺少取值');
  }
  return opts;
}

function listFiles(dir, rel = '') {
  const abs = rel ? path.join(dir, rel) : dir;
  const out = [];
  if (!fs.existsSync(abs)) return out;
  for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
    const r = rel ? rel + '/' + ent.name : ent.name;
    if (ent.isDirectory()) out.push(...listFiles(dir, r));
    else if (ent.isFile()) out.push(r);
  }
  return out;
}

function copyFile(src, dst, dryRun) {
  if (dryRun) return;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const target = path.resolve(opts.target);
  const dataDir = path.resolve(opts.dataSmb);
  const distDir = path.join(root, 'dist');
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error('找不到 dist/index.html，请先运行 npm run build');
  }
  const engineOut = await bundleEngine();
  console.log('本地产物：' + distDir);
  console.log('站点目录：' + target + (opts.dryRun ? '（dry-run）' : ''));
  console.log('数据目录：' + dataDir + '（NAS 路径 ' + opts.dataAbs + '）');

  // 1. 前端与 PHP API（dist 不含 data/；api/data_dir.php 由部署脚本生成）
  const files = listFiles(distDir).filter((r) => !/^data(\/|$)/.test(r));
  for (const rel of files) {
    copyFile(path.join(distDir, rel), path.join(target, rel), opts.dryRun);
  }
  console.log('已复制前端与 API：' + files.length + ' 个文件');

  // 2. 清理远端 api/ 中已不存在的旧产物文件（保留 data_dir.php）
  if (!opts.dryRun) {
    const localApi = new Set(files.filter((r) => r.startsWith('api/')).map((r) => r.slice(4)));
    const remoteApiDir = path.join(target, 'api');
    if (fs.existsSync(remoteApiDir)) {
      for (const ent of fs.readdirSync(remoteApiDir, { withFileTypes: true })) {
        if (ent.isFile() && !localApi.has(ent.name) && ent.name !== 'data_dir.php') {
          fs.unlinkSync(path.join(remoteApiDir, ent.name));
          console.log('清理旧 API 文件：api/' + ent.name);
        }
      }
    }
  }

  // 2b. 清理远端 assets/ 中不属于本次构建的旧哈希文件
  if (!opts.dryRun) {
    const localAssets = new Set(files.filter((r) => r.startsWith('assets/')).map((r) => r.slice(7)));
    const remoteAssets = path.join(target, 'assets');
    if (fs.existsSync(remoteAssets)) {
      for (const ent of fs.readdirSync(remoteAssets, { withFileTypes: true })) {
        if (ent.isFile() && !localAssets.has(ent.name)) {
          fs.unlinkSync(path.join(remoteAssets, ent.name));
          console.log('清理旧静态资源：assets/' + ent.name);
        }
      }
    }
  }

  // 3. 写入 data_dir.php（站点根之外的绝对路径）
  // 2c. 动态首页入口：index.html 作为 SPA 壳改名为 app.html，由 index.php 注入网站标题/介绍
  if (!opts.dryRun) {
    const builtIndex = path.join(target, 'index.html');
    if (fs.existsSync(builtIndex)) {
      fs.copyFileSync(builtIndex, path.join(target, 'app.html'));
      fs.unlinkSync(builtIndex);
      console.log('已写入动态入口：index.php + app.html（移除静态 index.html）');
    }
  } else {
    console.log('[试运行] 将把 index.html 转为 app.html 并由 index.php 提供动态 HTML 源码介绍');
  }

  const dataDirPhp = "<?php\nif (!defined('MM_APP')) { http_response_code(404); exit; }\nreturn " + JSON.stringify(opts.dataAbs) + ";\n";
  if (!opts.dryRun) {
    fs.writeFileSync(path.join(target, 'api', 'data_dir.php'), dataDirPhp, 'utf8');
  }

  // 4. 远端数据目录（站点根之外）
  if (opts.dryRun) {
    console.log('[试运行] 将写入数据目录 ' + dataDir + ' 的 engine/settings/sessions');
  } else {
    fs.mkdirSync(path.join(dataDir, 'engine'), { recursive: true });
    fs.mkdirSync(path.join(dataDir, 'sessions'), { recursive: true });
    fs.mkdirSync(path.join(dataDir, 'playback', 'sessions'), { recursive: true });
    fs.copyFileSync(engineOut, path.join(dataDir, 'engine', 'engine.bundle.mjs'));
    console.log('引擎 bundle：' + path.join(dataDir, 'engine', 'engine.bundle.mjs'));
    console.log('播放会话目录：' + path.join(dataDir, 'playback', 'sessions') + '（站点根之外）');
    const remoteSettings = path.join(dataDir, 'settings.php');
    if (!fs.existsSync(remoteSettings)) {
      fs.copyFileSync(path.join(root, 'scripts', 'settings.template.php'), remoteSettings);
      console.log('已创建默认 settings.php（默认密码：mediamanager）');
    } else {
      console.log('保留远端 settings.php');
    }
  }

  // 5. 迁移提示：旧版本曾把 data/ 放在站点内（可被 HTTP 下载）
  const legacyData = path.join(target, 'data');
  if (fs.existsSync(legacyData)) {
    console.log('警告：站点内存在旧 data/ 目录（可被 HTTP 直接下载），请确认迁移后删除：' + legacyData);
  }

  if (opts.dryRun) console.log('试运行完成。');
  else console.log('部署完成。');
}

main().catch((e) => {
  console.error('部署失败：' + (e && e.message ? e.message : e));
  process.exitCode = 1;
});
