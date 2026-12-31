import { promises as fs } from 'node:fs';
import path from 'node:path';
import { AppDb } from './db';
import { refreshPaths } from './scan';
import type { RefreshSummary } from './scan';
import { errMsg, pathExists, shortId } from './util';
import { parseSeasonDirName } from './seasonDir';

export interface NormalizeSeasonDirsConfig {
  dataDir?: string;
  roots?: { movie?: string; tv?: string };
  mediaRoots?: { movie?: string[]; tv?: string[] };
  tvRoot?: string;
  /** 仅处理指定电视剧目录（详情页单剧规范命名）；不传则处理全部电视剧 */
  targets?: string[];
  apply?: boolean;
}

export interface SeasonDirChange {
  show: string;
  showPath: string;
  itemId: string | null;
  season: number;
  action: 'rename' | 'merge';
  from: string;
  to: string;
  filesMoved?: number;
}

export interface SeasonDirSkip {
  show: string;
  showPath: string;
  from: string;
  to: string;
  reason: string;
}

export interface NormalizeSeasonDirsResult {
  ok: boolean;
  action: 'normalize-season-dirs';
  dryRun: boolean;
  showsChecked: number;
  renameCount: number;
  mergeCount: number;
  changes: SeasonDirChange[];
  skipped: SeasonDirSkip[];
  operations: string[];
  staleIndexShows: string[];
  refresh?: RefreshSummary;
  error?: string;
}

interface ShowPlan {
  show: string;
  showPath: string;
  itemId: string | null;
  plans: Array<{ season: number; action: 'rename' | 'merge'; from: string; to: string; files: string[] }>;
}

async function hasExactEntry(parent: string, name: string): Promise<boolean> {
  try {
    const names = await fs.readdir(parent);
    return names.includes(name);
  } catch {
    return false;
  }
}

async function renameDirVerified(fromAbs: string, toAbs: string, parent: string): Promise<void> {
  const fromName = path.basename(fromAbs);
  const toName = path.basename(toAbs);
  await fs.rename(fromAbs, toAbs);
  let names = await fs.readdir(parent);
  if (names.includes(toName)) return;
  if (names.includes(fromName)) {
    // 大小写不敏感文件系统上直接改名可能未生效：用临时目录两步改名
    const tmp = path.join(parent, '.mm-season-tmp-' + shortId('s'));
    await fs.rename(path.join(parent, fromName), tmp);
    try {
      await fs.rename(tmp, toAbs);
    } catch (e) {
      await fs.rename(tmp, path.join(parent, fromName)).catch(() => undefined);
      throw e;
    }
    names = await fs.readdir(parent);
    if (names.includes(toName)) return;
  }
  throw new Error('重命名后未找到目标季目录：' + toName);
}

async function discoverShowPlans(showPath: string, show: string, itemId: string | null): Promise<{ plans: ShowPlan['plans']; skipped: SeasonDirSkip[] }> {
  const plans: ShowPlan['plans'] = [];
  const skipped: SeasonDirSkip[] = [];
  let entries: import('node:fs').Dirent[] = [];
  try {
    entries = await fs.readdir(showPath, { withFileTypes: true });
  } catch {
    return { plans, skipped };
  }
  const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);
  const bySeason = new Map<number, string[]>();
  for (const d of dirs) {
    const n = parseSeasonDirName(d);
    if (n == null) continue;
    if (d === 'Season ' + n) continue;
    const list = bySeason.get(n) || [];
    list.push(d);
    bySeason.set(n, list);
  }
  const seasons = [...bySeason.keys()].sort((a, b) => a - b);
  for (const n of seasons) {
    const std = 'Season ' + n;
    const sources = (bySeason.get(n) || []).slice().sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const hasStd = dirs.includes(std);
    if (!hasStd && sources.length > 1) {
      for (const src of sources) {
        skipped.push({ show, showPath, from: src, to: std, reason: '同一季存在多个不规范目录且没有标准季目录，需人工处理' });
      }
      continue;
    }
    if (!hasStd) {
      plans.push({ season: n, action: 'rename', from: sources[0], to: std, files: [] });
      continue;
    }
    // 标准季目录已存在：把不规范目录中的文件无损并入标准目录（要求无子目录、无同名冲突）
    const targetAbs = path.join(showPath, std);
    let targetNames: string[] = [];
    try {
      targetNames = (await fs.readdir(targetAbs, { withFileTypes: true })).map((e) => e.name);
    } catch (e) {
      skipped.push({ show, showPath, from: sources[0], to: std, reason: '无法读取目标季目录：' + errMsg(e) });
      continue;
    }
    const reservedLower = new Set(targetNames.map((x) => x.toLowerCase()));
    for (const src of sources) {
      const srcAbs = path.join(showPath, src);
      let srcEntries: import('node:fs').Dirent[] = [];
      try {
        srcEntries = await fs.readdir(srcAbs, { withFileTypes: true });
      } catch (e) {
        skipped.push({ show, showPath, from: src, to: std, reason: '无法读取源目录：' + errMsg(e) });
        continue;
      }
      if (srcEntries.some((e) => e.isDirectory())) {
        skipped.push({ show, showPath, from: src, to: std, reason: '源目录包含子目录，无法安全合并' });
        continue;
      }
      const files = srcEntries.map((e) => e.name);
      const conflict = files.find((f) => reservedLower.has(f.toLowerCase()));
      if (conflict) {
        skipped.push({ show, showPath, from: src, to: std, reason: '目标季目录已存在同名文件：' + conflict });
        continue;
      }
      for (const f of files) reservedLower.add(f.toLowerCase());
      plans.push({ season: n, action: 'merge', from: src, to: std, files });
    }
  }
  return { plans, skipped };
}

/**
 * 规范化电视剧季目录命名：所有可识别的季目录（Season N / S0N / 含 S0N 的发布名 / 第N季 / Specials 等）统一为 "Season N"。
 * - 仅当 apply=true 时执行文件系统重命名/合并，并写入 operations / operation_steps 审计；
 * - 标准季目录已存在时，把不规范目录内文件无损移入标准目录（要求无子目录、无同名冲突），再移除空的原目录；
 * - 重命名完成后只定向刷新受影响剧集的索引（不触发全库扫描）。
 */
export async function normalizeSeasonDirsCommand(cfg: NormalizeSeasonDirsConfig): Promise<NormalizeSeasonDirsResult> {
  const apply = !!cfg?.apply;
  const result: NormalizeSeasonDirsResult = {
    ok: false,
    action: 'normalize-season-dirs',
    dryRun: !apply,
    showsChecked: 0,
    renameCount: 0,
    mergeCount: 0,
    changes: [],
    skipped: [],
    operations: [],
    staleIndexShows: [],
  };
  let db: AppDb | null = null;
  let dbClosed = false;
  try {
    const dataDir = String(cfg?.dataDir || '').trim();
    if (!dataDir) throw new Error('缺少 dataDir');
    const tvRootList = Array.isArray(cfg?.mediaRoots?.tv) && cfg.mediaRoots.tv.length > 0
      ? cfg.mediaRoots.tv.map((r) => String(r || '').trim()).filter(Boolean)
      : [String(cfg?.roots?.tv || cfg?.tvRoot || '').trim()].filter(Boolean);
    if (tvRootList.length === 0) throw new Error('未配置电视剧根目录');
    const tvRoots = Array.from(new Set(tvRootList.map((r) => path.resolve(r))));
    const tvRoot = tvRoots[0];
    const existingTvRoots: string[] = [];
    for (const r of tvRoots) {
      const st = await fs.stat(r).catch(() => null);
      if (st && st.isDirectory()) existingTvRoots.push(r);
    }
    if (existingTvRoots.length === 0) throw new Error('电视剧根目录不存在：' + tvRoot);

    db = new AppDb(dataDir);
    const itemRows = db.raw
      .prepare("SELECT id, folder_path, extra_json FROM items WHERE type = 'tv' ORDER BY folder_path")
      .all() as Array<{ id?: unknown; folder_path?: unknown; extra_json?: unknown }>;
    const itemByPath = new Map<string, string | null>();
    const pathById = new Map<string, string>();
    let showPaths: string[] = [];
    const staleDbPaths = new Set<string>();
    const markStaleByExtra = (folderAbs: string, extraRaw: unknown): void => {
      try {
        const ex = JSON.parse(String(extraRaw ?? '{}')) as { seasons?: Array<{ season?: unknown; dir?: unknown }> };
        for (const s of Array.isArray(ex.seasons) ? ex.seasons : []) {
          const season = Number(s.season);
          const dir = String(s.dir ?? '').trim();
          if (Number.isFinite(season) && dir && dir !== 'Season ' + season) {
            staleDbPaths.add(folderAbs);
            return;
          }
        }
      } catch {
        // ignore malformed extra_json
      }
    };
    for (const row of itemRows) {
      const folder = String(row.folder_path ?? '').trim();
      const id = String(row.id ?? '').trim();
      if (!folder) continue;
      const abs = path.resolve(folder);
      const underRoot = existingTvRoots.some((root) => {
        const rel = path.relative(root, abs);
        return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel) && !rel.includes(path.sep);
      });
      if (!underRoot) continue; // 只处理电视剧根目录下的剧集目录
      itemByPath.set(abs, id || null);
      if (id) pathById.set(id, abs);
      if (!showPaths.includes(abs)) showPaths.push(abs);
      markStaleByExtra(abs, row.extra_json);
    }
    // 数据库里仍引用不规范季目录（文件系统可能已手动改名但索引未刷新）的剧集也需要定向刷新
    try {
      const epRows = db.raw
        .prepare('SELECT show_id, video_path, extra_json FROM episodes')
        .all() as Array<{ show_id?: unknown; video_path?: unknown; extra_json?: unknown }>;
      for (const ep of epRows) {
        const showId = String(ep.show_id ?? '').trim();
        const folderAbs = pathById.get(showId);
        if (!folderAbs) continue;
        if (staleDbPaths.has(folderAbs)) continue;
        let stale = false;
        const vp = String(ep.video_path ?? '');
        const segs = vp.split(/[\\/]/).filter(Boolean);
        const parentDir = segs.length >= 2 ? segs[segs.length - 2] : '';
        const sn = parseSeasonDirName(parentDir);
        if (sn != null && parentDir !== 'Season ' + sn) stale = true;
        if (!stale) {
          try {
            const ex = JSON.parse(String(ep.extra_json ?? '{}')) as { season_dir?: unknown };
            const sd = String(ex.season_dir ?? '').trim();
            if (sd && !/^Season \d+$/.test(sd)) stale = true;
          } catch {
            // ignore
          }
        }
        if (stale) staleDbPaths.add(folderAbs);
      }
    } catch {
      // ignore
    }
    showPaths.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const targetList = Array.isArray(cfg?.targets)
      ? cfg.targets.map((t) => String(t ?? '').trim()).filter(Boolean).map((t) => path.resolve(t))
      : [];
    if (targetList.length > 0) {
      const targetSet = new Set(targetList);
      showPaths = showPaths.filter((p) => targetSet.has(p));
    }
    result.staleIndexShows = showPaths.filter((p) => staleDbPaths.has(p));

    const allPlans: ShowPlan[] = [];
    for (const showPath of showPaths) {
      const show = path.basename(showPath);
      const showSt = await fs.stat(showPath).catch(() => null);
      if (!showSt || !showSt.isDirectory()) continue;
      result.showsChecked++;
      const itemId = itemByPath.get(showPath) || null;
      const { plans, skipped } = await discoverShowPlans(showPath, show, itemId);
      result.skipped.push(...skipped);
      if (plans.length > 0) allPlans.push({ show, showPath, itemId, plans });
    }

    if (!apply) {
      for (const sp of allPlans) {
        for (const p of sp.plans) {
          result.changes.push({
            show: sp.show,
            showPath: sp.showPath,
            itemId: sp.itemId,
            season: p.season,
            action: p.action,
            from: p.from,
            to: p.to,
            filesMoved: p.action === 'merge' ? p.files.length : undefined,
          });
        }
      }
      result.renameCount = result.changes.filter((c) => c.action === 'rename').length;
      result.mergeCount = result.changes.filter((c) => c.action === 'merge').length;
      result.ok = true;
      return result;
    }

    const refreshTargets: string[] = [];
    for (const sp of allPlans) {
      let success = 0;
      let failed = 0;
      let opId: string | null = null;
      const ensureOp = (): string => {
        if (!opId) {
          opId = shortId('op');
          db!.createOperation(opId, 'normalize-season-dirs', sp.itemId || 'show:' + sp.showPath);
          result.operations.push(opId);
        }
        return opId;
      };
      for (const p of sp.plans) {
        const fromAbs = path.join(sp.showPath, p.from);
        const toAbs = path.join(sp.showPath, p.to);
        try {
          if (p.action === 'rename') {
            if (await hasExactEntry(sp.showPath, p.to)) throw new Error('目标季目录已存在');
            const currentId = ensureOp();
            await renameDirVerified(fromAbs, toAbs, sp.showPath);
            db!.addStep(currentId, 'rename', fromAbs, toAbs);
            result.changes.push({
              show: sp.show,
              showPath: sp.showPath,
              itemId: sp.itemId,
              season: p.season,
              action: 'rename',
              from: p.from,
              to: p.to,
            });
            result.renameCount++;
            success++;
          } else {
            const dstSt = await fs.stat(toAbs).catch(() => null);
            if (!dstSt || !dstSt.isDirectory()) throw new Error('目标季目录不存在');
            const currentId = ensureOp();
            const moved: string[] = [];
            try {
              for (const f of p.files) {
                const srcFile = path.join(fromAbs, f);
                const dstFile = path.join(toAbs, f);
                if (await pathExists(dstFile)) throw new Error('目标文件已存在：' + f);
                await fs.rename(srcFile, dstFile);
                moved.push(f);
              }
              const left = await fs.readdir(fromAbs);
              if (left.length > 0) throw new Error('源目录中仍有未处理内容');
              await fs.rmdir(fromAbs);
            } catch (e) {
              for (const f of moved.slice().reverse()) {
                await fs.rename(path.join(toAbs, f), path.join(fromAbs, f)).catch(() => undefined);
              }
              throw e;
            }
            for (const f of moved) {
              db!.addStep(currentId, 'move', path.join(fromAbs, f), path.join(toAbs, f));
            }
            db!.addStep(currentId, 'delete', fromAbs, null);
            result.changes.push({
              show: sp.show,
              showPath: sp.showPath,
              itemId: sp.itemId,
              season: p.season,
              action: 'merge',
              from: p.from,
              to: p.to,
              filesMoved: moved.length,
            });
            result.mergeCount++;
            success++;
          }
        } catch (e) {
          failed++;
          result.skipped.push({
            show: sp.show,
            showPath: sp.showPath,
            from: p.from,
            to: p.to,
            reason: '执行失败：' + errMsg(e),
          });
        }
      }
      if (opId) {
        db.setOperationStatus(opId, failed > 0 ? 'failed' : 'done');
        if (success > 0) refreshTargets.push(sp.showPath);
      }
    }

    // 关闭审计写入连接后，定向刷新受影响剧集索引（episodes/extra_json/FTS 均更新为新季目录路径）
    for (const stalePath of result.staleIndexShows) {
      if (!refreshTargets.includes(stalePath)) {
        const st = await fs.stat(stalePath).catch(() => null);
        if (st && st.isDirectory()) refreshTargets.push(stalePath);
      }
    }
    db.close();
    dbClosed = true;
    if (refreshTargets.length > 0) {
      const refresh = await refreshPaths({ dataDir, roots: { tv: tvRoot }, mediaRoots: { tv: tvRoots }, targets: refreshTargets });
      result.refresh = refresh;
      if (!refresh.ok) {
        result.ok = false;
        result.error = '季目录已重命名，但索引刷新失败：' + (refresh.error || '未知错误');
        return result;
      }
    }
    result.ok = true;
    return result;
  } catch (e) {
    result.error = errMsg(e);
    return result;
  } finally {
    if (db && !dbClosed) {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }
}
