import { promises as fs } from 'node:fs';
import path from 'node:path';
import { AppDb } from './db';
import { TmdbClient, tmdbImageUrl } from './tmdb';
import type { TmdbMovieDetails } from './tmdb';
import { generateFixture, probeMedia } from './media';
import { buildMovieNfo, validateNfo } from './nfo';
import {
  copyFileAtomic,
  ensureDir,
  errMsg,
  extLower,
  listDir,
  moveFile,
  pathExists,
  removeIfExists,
  safeFilename,
  shortId,
  timestamp,
  writeFileAtomic,
} from './util';

export interface P0Config {
  action?: 'run' | 'undo' | 'status' | 'reset';
  dataDir: string;
  roots: { movie?: string; tv?: string };
  tmdbKey?: string;
  jellyfinUrl?: string;
  jellyfinKey?: string;
  p0Root?: string;
  tmdbId?: number;
  language?: string;
}

export interface P0Step {
  name: string;
  status: 'pass' | 'fail' | 'warn' | 'skip';
  detail: string;
  ms?: number;
}

export interface P0Report {
  ok: boolean;
  action: string;
  error?: string;
  steps: P0Step[];
  operationId?: string;
  target?: {
    dir: string;
    video: string;
    nfo: string;
    poster: string;
    fanart: string;
  };
  tmdb?: { id: number; title: string; originalTitle: string; year: number };
  db?: { operations: number; steps: number; backups: number };
  jellyfin?: { itemId?: string; status?: number };
}

const ITEM_ID = 'p0-test';
const LEGACY_NFO =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
  '<movie><title>OLD P0 NFO</title><year>1900</year><plot>legacy content to be backed up</plot></movie>\n';

export async function p0Command(cfg: P0Config): Promise<P0Report> {
  const action = cfg.action || 'run';
  const steps: P0Step[] = [];
  const started = Date.now();
  try {
    if (action === 'run') return await runChain(cfg, steps, started);
    if (action === 'undo') return await undoChain(cfg, steps, started);
    if (action === 'status') return await status(cfg, steps, started);
    if (action === 'reset') return await reset(cfg, steps, started);
    throw new Error('未知 P0 动作：' + action);
  } catch (e) {
    steps.push({ name: '执行失败', status: 'fail', detail: errMsg(e), ms: Date.now() - started });
    return { ok: false, action, error: errMsg(e), steps };
  }
}

function p0RootOf(cfg: P0Config): string {
  const root = cfg.p0Root || (cfg.roots.movie ? path.join(cfg.roots.movie, '__mm_p0_test__') : '');
  if (!root) throw new Error('未配置电影根目录');
  const base = path.basename(root);
  if (base !== '__mm_p0_test__') {
    throw new Error('安全保护：P0 测试目录必须名为 __mm_p0_test__，实际为 ' + root);
  }
  return root;
}

async function resetRoot(p0Root: string): Promise<void> {
  await fs.rm(p0Root, { recursive: true, force: true });
  await ensureDir(p0Root);
}

async function runChain(cfg: P0Config, steps: P0Step[], started: number): Promise<P0Report> {
  const p0Root = p0RootOf(cfg);
  let t = Date.now();
  await resetRoot(p0Root);
  steps.push({ name: '准备测试目录', status: 'pass', detail: p0Root + '（已清空）', ms: Date.now() - t });

  let rawExt = '.mp4';
  let rawPath = path.join(p0Root, 'The.Player.1992.1080p.BluRay.x264-GROUP' + rawExt);
  t = Date.now();
  const fixture = await generateFixture(rawPath);
  if (!fixture.ok) {
    await removeIfExists(rawPath);
    steps.push({
      name: '生成测试视频（ffmpeg）',
      status: 'warn',
      detail: 'ffmpeg 无 lavfi 支持，改为复制库内小视频做测试样本：' + fixture.stderr.trim().slice(-200),
      ms: Date.now() - t,
    });
    t = Date.now();
    const source = await findFixtureSource(cfg);
    if (!source) throw new Error('找不到可用于 P0 的测试视频（ffmpeg 生成失败且库内无小文件）');
    rawExt = extLower(source) || '.mp4';
    rawPath = path.join(p0Root, 'The.Player.1992.1080p.BluRay.x264-GROUP' + rawExt);
    await fs.copyFile(source, rawPath);
    steps.push({ name: '复制测试视频样本', status: 'pass', detail: source + ' -> ' + rawPath, ms: Date.now() - t });
  } else {
    const fixtureSize = (await fs.stat(rawPath)).size;
    steps.push({ name: '生成测试视频（ffmpeg）', status: 'pass', detail: rawPath + ' (' + fixtureSize + ' bytes)', ms: Date.now() - t });
  }

  t = Date.now();
  const media = await probeMedia(rawPath);
  steps.push({
    name: '探测分辨率/音频',
    status: media.source === 'ffmpeg' ? 'pass' : 'warn',
    detail:
      'source=' + media.source + ', ' + (media.width || '?') + 'x' + (media.height || '?') +
      ', resolution=' + (media.resolution || '?') + ', video=' + (media.videoCodec || '?') +
      ', audio=' + (media.audioCodec || '?'),
    ms: Date.now() - t,
  });

  const tmdbKey = (cfg.tmdbKey || '').trim();
  if (!tmdbKey) throw new Error('未配置 TMDB API Key');
  const tmdb = new TmdbClient(tmdbKey, cfg.language || 'zh-CN');
  t = Date.now();
  const search = await tmdb.searchMovie('The Player', 1992);
  const results = search.results || [];
  const chosen = results.find((r) => r.id === (cfg.tmdbId || 10403)) || results[0];
  if (!chosen) throw new Error('TMDB 搜索无结果');
  const details: TmdbMovieDetails = await tmdb.getMovie(chosen.id);
  const year = details.release_date ? Number(details.release_date.slice(0, 4)) : 1992;
  const title = safeFilename(details.title || details.original_title || 'The Player');
  steps.push({
    name: 'TMDB 识别',
    status: 'pass',
    detail: 'tmdb=' + details.id + ', title=' + title + ', original=' + (details.original_title || '') + ', year=' + year,
    ms: Date.now() - t,
  });

  const ext = extLower(rawPath) || '.mp4';
  const baseName = [title + ' (' + year + ')', media.resolution || '', media.audioCodec || '']
    .filter(Boolean)
    .join(' ');
  const targetDir = path.join(p0Root, title + ' (' + year + ')');
  const targetVideo = path.join(targetDir, baseName + ext);
  const targetNfo = path.join(targetDir, baseName + '.nfo');
  const targetPoster = path.join(targetDir, 'poster.jpg');
  const targetFanart = path.join(targetDir, 'fanart.jpg');
  steps.push({
    name: '预览目标路径',
    status: 'pass',
    detail: path.relative(p0Root, targetVideo),
    ms: 0,
  });

  const db = new AppDb(cfg.dataDir);
  db.supersedeRunning(ITEM_ID);
  const opId = shortId('op');
  db.createOperation(opId, 'p0-organize', ITEM_ID);
  const backupDir = path.join(cfg.dataDir, 'backups', opId);
  await ensureDir(backupDir);

  t = Date.now();
  await ensureDir(targetDir);
  db.addStep(opId, 'mkdir', null, targetDir);
  steps.push({ name: '创建目标目录', status: 'pass', detail: targetDir, ms: Date.now() - t });

  t = Date.now();
  await fs.writeFile(targetNfo, LEGACY_NFO, 'utf8');
  steps.push({ name: '预置旧 NFO（用于备份测试）', status: 'pass', detail: targetNfo, ms: Date.now() - t });

  t = Date.now();
  await moveFile(rawPath, targetVideo);
  db.addStep(opId, 'move', rawPath, targetVideo);
  steps.push({ name: '移动视频（rename）', status: 'pass', detail: targetVideo, ms: Date.now() - t });

  const posterUrl = details.poster_path ? tmdbImageUrl('w500', details.poster_path) : '';
  const fanartUrl = details.backdrop_path ? tmdbImageUrl('original', details.backdrop_path) : '';

  t = Date.now();
  const nfoXml = buildMovieNfo(details, posterUrl, fanartUrl, media);
  const validation = validateNfo(nfoXml);
  if (!validation.ok) throw new Error('生成的 NFO XML 校验失败：' + validation.error);
  const nfoBackup = await backupIfExists(targetNfo, backupDir, db, opId);
  db.addStep(opId, 'write', null, targetNfo, nfoBackup);
  await writeFileAtomic(targetNfo, nfoXml);
  steps.push({
    name: '写入 NFO',
    status: 'pass',
    detail: (await fs.stat(targetNfo)).size + ' bytes' + (nfoBackup ? ', 已备份旧 NFO -> ' + path.relative(cfg.dataDir, nfoBackup) : ''),
    ms: Date.now() - t,
  });

  t = Date.now();
  if (posterUrl) {
    const tmpPoster = path.join(targetDir, '.poster.tmp.jpg');
    const dl = await tmdb.downloadImage(posterUrl, tmpPoster);
    const backup = await backupIfExists(targetPoster, backupDir, db, opId);
    db.addStep(opId, 'write', null, targetPoster, backup);
    await moveFile(tmpPoster, targetPoster);
    steps.push({ name: '下载并写入 poster.jpg', status: 'pass', detail: dl.bytes + ' bytes', ms: Date.now() - t });
  } else {
    steps.push({ name: '下载并写入 poster.jpg', status: 'skip', detail: 'TMDB 无海报', ms: 0 });
  }

  t = Date.now();
  if (fanartUrl) {
    const tmpFanart = path.join(targetDir, '.fanart.tmp.jpg');
    const dl = await tmdb.downloadImage(fanartUrl, tmpFanart);
    const backup = await backupIfExists(targetFanart, backupDir, db, opId);
    db.addStep(opId, 'write', null, targetFanart, backup);
    await moveFile(tmpFanart, targetFanart);
    steps.push({ name: '下载并写入 fanart.jpg', status: 'pass', detail: dl.bytes + ' bytes', ms: Date.now() - t });
  } else {
    steps.push({ name: '下载并写入 fanart.jpg', status: 'skip', detail: 'TMDB 无背景图', ms: 0 });
  }

  t = Date.now();
  const finalNfo = await fs.readFile(targetNfo, 'utf8');
  const finalCheck = validateNfo(finalNfo);
  const files = await listDir(targetDir);
  const videoSize = (await fs.stat(targetVideo)).size;
  if (!finalCheck.ok) throw new Error('写回后 NFO 校验失败：' + finalCheck.error);
  steps.push({
    name: '写回后校验',
    status: 'pass',
    detail: 'NFO title=' + finalCheck.title + ', video=' + videoSize + ' bytes, files=' + files.map((f) => f.name).join(', '),
    ms: Date.now() - t,
  });

  t = Date.now();
  const jf = await refreshJellyfin(cfg, details.id, title, steps);
  db.setOperationStatus(opId, 'done');
  const counts = db.counts();
  db.close();
  steps.push({ name: '记录操作日志（SQLite）', status: 'pass', detail: 'operation=' + opId + ', operations=' + counts.operations + ', steps=' + counts.steps + ', backups=' + counts.backups, ms: 0 });
  steps.push({ name: 'P0 最小链路完成', status: 'pass', detail: '总耗时 ' + ((Date.now() - started) / 1000).toFixed(1) + 's', ms: Date.now() - started });
  return {
    ok: true,
    action: 'run',
    steps,
    operationId: opId,
    target: { dir: targetDir, video: targetVideo, nfo: targetNfo, poster: targetPoster, fanart: targetFanart },
    tmdb: { id: details.id, title, originalTitle: details.original_title || '', year },
    db: counts,
    jellyfin: jf,
  };
}

async function undoChain(cfg: P0Config, steps: P0Step[], started: number): Promise<P0Report> {
  const db = new AppDb(cfg.dataDir);
  const op = db.latestOperation(ITEM_ID);
  if (!op) {
    db.close();
    throw new Error('没有可撤销的 P0 操作');
  }
  const opSteps = db.steps(op.id);
  let restoredNfoContent = '';
  const reversed = [...opSteps].reverse();
  for (const s of reversed) {
    const t = Date.now();
    if (s.action === 'write') {
      if (s.backup_path && (await pathExists(s.backup_path))) {
        await copyFileAtomic(s.backup_path, s.dst as string);
        if ((s.dst || '').toLowerCase().endsWith('.nfo')) {
          restoredNfoContent = await fs.readFile(s.dst as string, 'utf8');
        }
        steps.push({ name: '恢复备份', status: 'pass', detail: (s.dst || '') + ' <- ' + s.backup_path, ms: Date.now() - t });
      } else if (s.dst) {
        await removeIfExists(s.dst);
        steps.push({ name: '删除新增文件', status: 'pass', detail: s.dst, ms: Date.now() - t });
      }
    } else if (s.action === 'move') {
      if (s.dst && (await pathExists(s.dst)) && s.src) {
        await moveFile(s.dst, s.src);
        steps.push({ name: '移回视频', status: 'pass', detail: s.dst + ' -> ' + s.src, ms: Date.now() - t });
      }
    } else if (s.action === 'mkdir') {
      if (s.dst) {
        try {
          await fs.rmdir(s.dst);
          steps.push({ name: '删除空目录', status: 'pass', detail: s.dst, ms: Date.now() - t });
        } catch {
          steps.push({ name: '保留非空目录', status: 'skip', detail: s.dst, ms: Date.now() - t });
        }
      }
    }
    db.markStepUndone(s.id);
  }

  // P0 自带的“旧 NFO”是测试种子文件，撤销后一并清理，保持测试目录干净
  const seededNfo = opSteps.find((s) => s.action === 'write' && (s.dst || '').toLowerCase().endsWith('.nfo'))?.dst;
  let legacyOk = false;
  if (seededNfo) {
    legacyOk = restoredNfoContent.includes('OLD P0 NFO');
    if (legacyOk && (await pathExists(seededNfo))) {
      const content = await fs.readFile(seededNfo, 'utf8');
      if (content === LEGACY_NFO) {
        await removeIfExists(seededNfo);
        try {
          await fs.rmdir(path.dirname(seededNfo));
        } catch {
          // 目录非空则保留
        }
        steps.push({ name: '清理测试种子 NFO', status: 'pass', detail: seededNfo, ms: 0 });
      }
    }
  }

  db.setOperationStatus(op.id, 'undone', true);
  const counts = db.counts();
  db.close();

  const p0Root = p0RootOf(cfg);
  const moveStep = opSteps.find((s) => s.action === 'move');
  const rawPath = moveStep?.src || '';
  const entries = await listRecursive(p0Root, 3);
  const videoRestored = rawPath !== '' && (await pathExists(rawPath));
  steps.push({
    name: '撤销后校验',
    status: videoRestored && legacyOk ? 'pass' : 'fail',
    detail: 'raw_restored=' + videoRestored + ', legacy_nfo_restored=' + legacyOk + ', p0_root=' + (entries.length ? entries.join(' | ') : '（空）'),
    ms: 0,
  });
  steps.push({ name: 'P0 撤销完成', status: 'pass', detail: '总耗时 ' + ((Date.now() - started) / 1000).toFixed(1) + 's', ms: Date.now() - started });
  return { ok: videoRestored && legacyOk, action: 'undo', steps, operationId: op.id, db: counts };
}

async function status(cfg: P0Config, steps: P0Step[], started: number): Promise<P0Report> {
  const db = new AppDb(cfg.dataDir);
  const op = db.latestOperation(ITEM_ID);
  const counts = db.counts();
  const p0Root = p0RootOf(cfg);
  const entries = (await pathExists(p0Root)) ? await listRecursive(p0Root, 3) : [];
  const opSteps = op ? db.steps(op.id) : [];
  db.close();
  steps.push({
    name: 'P0 状态',
    status: 'pass',
    detail:
      'root=' + p0Root + ', latest_operation=' + (op ? op.id + '/' + op.status : 'none') +
      ', db_operations=' + counts.operations + ', db_steps=' + counts.steps,
    ms: Date.now() - started,
  });
  steps.push({
    name: 'P0 目录内容',
    status: 'pass',
    detail: entries.length ? entries.join(' | ') : '（空）',
    ms: 0,
  });
  if (op) {
    steps.push({
      name: '最近操作步骤',
      status: 'pass',
      detail: opSteps.map((s) => s.action + ':' + s.status + (s.dst ? ' ' + s.dst : '')).join(' | '),
      ms: 0,
    });
  }
  return { ok: true, action: 'status', steps, operationId: op?.id, db: counts };
}

async function reset(cfg: P0Config, steps: P0Step[], started: number): Promise<P0Report> {
  const p0Root = p0RootOf(cfg);
  await resetRoot(p0Root);
  steps.push({ name: '清空 P0 测试目录', status: 'pass', detail: p0Root, ms: Date.now() - started });
  return { ok: true, action: 'reset', steps };
}

async function listRecursive(root: string, maxDepth = 3): Promise<string[]> {
  const out: string[] = [];
  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      const rel = path.relative(root, full);
      if (ent.isDirectory()) {
        out.push(rel + '/');
        await walk(full, depth + 1);
      } else {
        out.push(rel + ' (' + (await fs.stat(full)).size + ' bytes)');
      }
    }
  }
  await walk(root, 0);
  return out;
}

async function findFixtureSource(cfg: P0Config): Promise<string | null> {
  const roots = [cfg.roots.tv, cfg.roots.movie].filter(Boolean) as string[];
  let bestPath: string | null = null;
  let bestSize = Number.POSITIVE_INFINITY;
  for (const root of roots) {
    if (!(await pathExists(root))) continue;
    const stack = [root];
    while (stack.length > 0) {
      const dir = stack.pop() as string;
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const ent of entries) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          if (ent.name.startsWith('.') || ent.name === '__mm_p0_test__') continue;
          stack.push(full);
          continue;
        }
        if (!ent.isFile() || !['.mp4', '.mkv'].includes(extLower(ent.name))) continue;
        try {
          const st = await fs.stat(full);
          if (st.size < 1024 * 1024 || st.size > 300 * 1024 * 1024) continue;
          if (st.size < bestSize) {
            bestPath = full;
            bestSize = st.size;
          }
        } catch {
          // ignore
        }
      }
    }
    if (bestPath) break;
  }
  return bestPath;
}

async function backupIfExists(
  target: string,
  backupDir: string,
  db: AppDb,
  opId: string,
): Promise<string | null> {
  if (!(await pathExists(target))) return null;
  const backup = path.join(backupDir, timestamp() + '-' + path.basename(target));
  await copyFileAtomic(target, backup);
  db.addBackup(opId, target, backup);
  return backup;
}

async function refreshJellyfin(
  cfg: P0Config,
  tmdbId: number,
  title: string,
  steps: P0Step[],
): Promise<{ itemId?: string; status?: number }> {
  const base = (cfg.jellyfinUrl || '').trim().replace(/\/+$/, '');
  const key = (cfg.jellyfinKey || '').trim();
  if (!base || !key) {
    steps.push({ name: 'Jellyfin 刷新', status: 'skip', detail: '未配置 Jellyfin URL/API Key', ms: 0 });
    return {};
  }
  const headers = { 'X-Emby-Token': key, accept: 'application/json' };
  const t = Date.now();
  try {
    let itemId = '';
    const searchUrl =
      base +
      '/Items?Recursive=true&IncludeItemTypes=Movie&Fields=ProviderIds&Limit=100&SearchTerm=' +
      encodeURIComponent(title);
    const searchRes = await fetch(searchUrl, { headers, signal: AbortSignal.timeout(20000) });
    if (searchRes.ok) {
      const data = (await searchRes.json()) as {
        Items?: Array<{ Id?: string; Name?: string; ProviderIds?: { Tmdb?: string } }>;
      };
      const match = (data.Items || []).find((i) => i.ProviderIds?.Tmdb === String(tmdbId));
      if (match?.Id) itemId = match.Id;
    }
    if (!itemId) {
      const allUrl = base + '/Items?Recursive=true&IncludeItemTypes=Movie&Fields=ProviderIds&Limit=5000';
      const allRes = await fetch(allUrl, { headers, signal: AbortSignal.timeout(30000) });
      if (allRes.ok) {
        const data = (await allRes.json()) as {
          Items?: Array<{ Id?: string; Name?: string; ProviderIds?: { Tmdb?: string } }>;
        };
        const match = (data.Items || []).find((i) => i.ProviderIds?.Tmdb === String(tmdbId));
        if (match?.Id) itemId = match.Id;
      }
    }
    if (!itemId) {
      steps.push({ name: 'Jellyfin 刷新', status: 'warn', detail: '未找到 tmdb=' + tmdbId + ' 的 Jellyfin 条目', ms: Date.now() - t });
      return {};
    }
    const refreshUrl =
      base + '/Items/' + encodeURIComponent(itemId) +
      '/Refresh?MetadataRefreshMode=FullRefresh&ImageRefreshMode=FullRefresh&ReplaceAllMetadata=false';
    const res = await fetch(refreshUrl, { method: 'POST', headers, signal: AbortSignal.timeout(20000) });
    steps.push({
      name: 'Jellyfin 刷新',
      status: res.ok ? 'pass' : 'fail',
      detail: 'item=' + itemId + ', HTTP ' + res.status,
      ms: Date.now() - t,
    });
    return { itemId, status: res.status };
  } catch (e) {
    steps.push({ name: 'Jellyfin 刷新', status: 'fail', detail: errMsg(e), ms: Date.now() - t });
    return {};
  }
}
