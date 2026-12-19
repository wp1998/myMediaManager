import { promises as fs } from 'node:fs';
import path from 'node:path';
import { AppDb } from './db';
import { TmdbClient, tmdbImageUrl, sleep } from './tmdb';
import type { TmdbCollectionDetails, TmdbCollectionPart } from './tmdb';
import { errMsg } from './util';

export interface CollectionSyncConfig {
  dataDir: string;
  jobId?: string;
  tmdbKey?: string;
  language?: string;
  force?: boolean;
  ttlDays?: number;
  concurrency?: number;
  requestDelayMs?: number;
  imageConcurrency?: number;
}

export interface CollectionSyncSummary {
  ok: boolean;
  jobId: string;
  durationMs: number;
  moviesTotal: number;
  moviesWithoutTmdb: number;
  moviesChecked: number;
  moviesSkipped: number;
  moviesFailed: number;
  moviesWithCollection: number;
  moviesWithoutCollection: number;
  collectionsActive: number;
  collectionsSynced: number;
  collectionsSkipped: number;
  collectionsFailed: number;
  imagesDownloaded: number;
  imagesFailed: number;
  prunedCollections: number;
  missingParts: number;
  error?: string;
}

interface SyncRow {
  tmdb_movie_id: string;
  collection_id: number | null;
  status: string;
  error: string | null;
  checked_at: string | null;
}

interface CollectionRow {
  tmdb_id: number;
  name: string;
  overview: string | null;
  poster_path: string | null;
  fanart_path: string | null;
  part_count: number | null;
  updated_at: string | null;
  synced_at: string | null;
}

interface NormalizedPart {
  tmdbMovieId: string;
  title: string;
  originalTitle: string | null;
  releaseDate: string | null;
  year: number | null;
  overview: string | null;
  tmdbPosterPath: string | null;
  sortOrder: number;
}

interface PreparedCollection {
  cid: number;
  detail: TmdbCollectionDetails;
  name: string;
  overview: string | null;
  posterTmdbPath: string | null;
  backdropTmdbPath: string | null;
  parts: NormalizedPart[];
}

interface ImageTask {
  key: string;
  collectionId: number;
  baseName: string;
  url: string;
  previousPath: string | null;
  destDir: string;
}

interface ImageResult {
  path: string | null;
  downloaded: boolean;
  failed: boolean;
}

function nowIso(): string {
  return new Date().toISOString();
}

function beginJob(db: AppDb, jobId: string): void {
  const now = nowIso();
  db.raw
    .prepare(
      "INSERT INTO jobs(id, type, status, phase, progress, total, payload_json, created_at, started_at) " +
        "VALUES (?, 'collections', 'running', '准备', 0, 0, NULL, ?, ?) " +
        "ON CONFLICT(id) DO UPDATE SET status = 'running', phase = '准备', progress = 0, total = 0, error = NULL, started_at = excluded.started_at",
    )
    .run(jobId, now, now);
}

function updateJob(db: AppDb, jobId: string, phase: string, progress: number, total: number): void {
  db.raw.prepare('UPDATE jobs SET phase = ?, progress = ?, total = ? WHERE id = ?').run(phase, progress, total, jobId);
}

function finishJob(db: AppDb, jobId: string, summary: CollectionSyncSummary): void {
  const total = Math.max(0, summary.collectionsActive || summary.moviesTotal || 0);
  db.raw
    .prepare('UPDATE jobs SET status = ?, phase = ?, progress = ?, total = ?, finished_at = ?, result_json = ? WHERE id = ?')
    .run('done', '完成', total, total, nowIso(), JSON.stringify(summary), jobId);
}

function failJob(db: AppDb, jobId: string, message: string): void {
  db.raw
    .prepare('UPDATE jobs SET status = ?, phase = ?, finished_at = ?, error = ? WHERE id = ?')
    .run('failed', '失败', nowIso(), message, jobId);
}

async function runPool<T>(items: T[], concurrency: number, worker: (item: T, index: number) => Promise<void>): Promise<void> {
  if (items.length === 0) return;
  let next = 0;
  const size = Math.max(1, Math.min(concurrency, items.length));
  const runners: Array<Promise<void>> = [];
  for (let r = 0; r < size; r++) {
    runners.push(
      (async () => {
        while (true) {
          const i = next++;
          if (i >= items.length) return;
          await worker(items[i], i);
        }
      })(),
    );
  }
  await Promise.all(runners);
}

function detectImageExt(buf: Uint8Array): string | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    return 'webp';
  }
  return null;
}

async function fetchImageBytes(url: string): Promise<{ buf: Uint8Array; ext: string } | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(25000), headers: { 'User-Agent': 'myMediaManager/1.0' } });
      if (res.ok) {
        const buf = new Uint8Array(await res.arrayBuffer());
        if (buf.length < 100 || buf.length > 15 * 1024 * 1024) return null;
        const ext = detectImageExt(buf);
        if (!ext) return null;
        return { buf, ext };
      }
      if (res.status === 404) return null;
    } catch {
      // retry once
    }
    if (attempt === 0) await sleep(300);
  }
  return null;
}

async function fileExists(file: string | null | undefined): Promise<boolean> {
  if (!file) return false;
  try {
    const st = await fs.stat(file);
    return st.isFile() && st.size > 0;
  } catch {
    return false;
  }
}

async function keepPrevious(previousPath: string | null): Promise<string | null> {
  if (previousPath && (await fileExists(previousPath))) return previousPath;
  return null;
}

async function runImageTask(task: ImageTask): Promise<ImageResult> {
  try {
    await fs.mkdir(task.destDir, { recursive: true });
    const fetched = await fetchImageBytes(task.url);
    if (!fetched) {
      return { path: await keepPrevious(task.previousPath), downloaded: false, failed: true };
    }
    const dest = path.join(task.destDir, task.baseName + '.' + fetched.ext);
    const tmp = dest + '.tmp-' + Math.random().toString(36).slice(2, 8);
    await fs.writeFile(tmp, fetched.buf);
    await fs.rename(tmp, dest);
    for (const ext of ['jpg', 'jpeg', 'png', 'webp']) {
      const other = path.join(task.destDir, task.baseName + '.' + ext);
      if (other !== dest) await fs.unlink(other).catch(() => undefined);
    }
    return { path: dest, downloaded: true, failed: false };
  } catch {
    return { path: await keepPrevious(task.previousPath), downloaded: false, failed: true };
  }
}

function normalizeCollectionParts(detail: TmdbCollectionDetails): NormalizedPart[] {
  const rawParts: TmdbCollectionPart[] = Array.isArray(detail.parts) ? detail.parts : [];
  const byId = new Map<string, NormalizedPart>();
  for (const p of rawParts) {
    const pid = Number(p && p.id);
    if (!Number.isFinite(pid) || pid <= 0) continue;
    const idStr = String(Math.trunc(pid));
    if (byId.has(idStr)) continue;
    const rdRaw = typeof p.release_date === 'string' ? p.release_date.trim() : '';
    const releaseDate = /^\d{4}-\d{2}-\d{2}$/.test(rdRaw) ? rdRaw : null;
    const title = String(p.title || p.original_title || '').trim() || 'TMDB ' + idStr;
    const originalTitle = String(p.original_title || '').trim() || null;
    const overview = String(p.overview || '').trim() || null;
    const poster = typeof p.poster_path === 'string' && p.poster_path.trim() !== '' ? p.poster_path.trim() : null;
    byId.set(idStr, {
      tmdbMovieId: idStr,
      title,
      originalTitle,
      releaseDate,
      year: releaseDate ? Number(releaseDate.slice(0, 4)) : null,
      overview,
      tmdbPosterPath: poster,
      sortOrder: byId.size,
    });
  }
  return [...byId.values()];
}

export interface CollectionPruneResult {
  prunedCollections: number;
  removedSync: number;
}

/**
 * 按当前电影库清理系列数据：
 * - 删除已不属于任何库内电影的 TMDB 同步记录；
 * - 系列下已没有任何库内电影时，删除该系列及其缓存目录 data/collections/<系列ID>。
 * 只写 app.db 与 data/collections，不触碰媒体目录。
 */
export async function pruneCollectionsByLibrary(
  db: AppDb,
  dataDir: string,
  keepTmdbIds?: Iterable<string>,
): Promise<CollectionPruneResult> {
  const activeIds = new Set<string>();
  for (const r of db.raw
    .prepare("SELECT DISTINCT TRIM(tmdb_id) AS t FROM items WHERE type = 'movie' AND tmdb_id IS NOT NULL AND TRIM(tmdb_id) <> ''")
    .all() as Array<{ t?: unknown }>) {
    const t = String(r.t ?? '').trim();
    if (/^\d+$/.test(t)) activeIds.add(t);
  }
  if (keepTmdbIds) {
    for (const id of keepTmdbIds) {
      const t = String(id ?? '').trim();
      if (/^\d+$/.test(t)) activeIds.add(t);
    }
  }
  const activeCollections = new Set<number>();
  const delSync = db.raw.prepare('DELETE FROM movie_collection_sync WHERE tmdb_movie_id = ?');
  let removedSync = 0;
  for (const r of db.raw
    .prepare('SELECT tmdb_movie_id, collection_id FROM movie_collection_sync')
    .all() as Array<{ tmdb_movie_id?: unknown; collection_id?: unknown }>) {
    const tid = String(r.tmdb_movie_id ?? '').trim();
    if (!activeIds.has(tid)) {
      delSync.run(tid);
      removedSync++;
      continue;
    }
    const c = r.collection_id != null ? Number(r.collection_id) : NaN;
    if (Number.isFinite(c) && c > 0) activeCollections.add(Math.trunc(c));
  }
  // 兼容没有同步记录但 items.tmdb_id 能匹配 part 的库内电影
  if (activeIds.size > 0) {
    for (const r of db.raw
      .prepare('SELECT DISTINCT collection_id, tmdb_movie_id FROM collection_parts')
      .all() as Array<{ collection_id?: unknown; tmdb_movie_id?: unknown }>) {
      const tid = String(r.tmdb_movie_id ?? '').trim();
      if (!activeIds.has(tid)) continue;
      const c = Number(r.collection_id);
      if (Number.isFinite(c) && c > 0) activeCollections.add(Math.trunc(c));
    }
  }
  const collectionsRoot = path.resolve(dataDir, 'collections');
  let prunedCollections = 0;
  for (const r of db.raw.prepare('SELECT tmdb_id FROM collections').all() as Array<{ tmdb_id?: unknown }>) {
    const c = Number(r.tmdb_id);
    if (!Number.isFinite(c) || activeCollections.has(c)) continue;
    try {
      db.raw.exec('BEGIN');
      db.raw.prepare('DELETE FROM collections WHERE tmdb_id = ?').run(c);
      db.raw.exec('COMMIT');
    } catch {
      try {
        db.raw.exec('ROLLBACK');
      } catch {
        // ignore
      }
      continue;
    }
    prunedCollections++;
    if (/^\d+$/.test(String(c))) {
      const target = path.resolve(collectionsRoot, String(c));
      if (path.dirname(target) === collectionsRoot) {
        await fs.rm(target, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }
  return { prunedCollections, removedSync };
}

export interface MovieCollectionRefreshConfig {
  dataDir: string;
  tmdbKey?: string;
  language?: string;
  imageConcurrency?: number;
}

export interface MovieCollectionRefreshResult {
  ok: boolean;
  tmdbMovieId: string;
  collectionId: number | null;
  collectionName?: string | null;
  created?: boolean;
  prunedCollections?: number;
  imagesDownloaded?: number;
  imagesFailed?: number;
  missingParts?: number;
  error?: string;
}

async function existingImagePath(destDir: string, baseName: string, preferred?: string | null): Promise<string | null> {
  if (preferred && (await fileExists(preferred))) return preferred;
  for (const ext of ['jpg', 'jpeg', 'png', 'webp']) {
    const p = path.join(destDir, baseName + '.' + ext);
    if (await fileExists(p)) return p;
  }
  return null;
}

/**
 * 单部电影削刮后的系列自动刷新：
 * 读取该电影的 TMDB 归属系列，刷新该系列全部条目与缺失图片缓存，更新本电影同步记录，
 * 清理不再被库内电影引用的旧系列与缓存目录。只写入 app.db 与 data/collections，不改媒体文件。
 * 调用方（refreshPaths）在影视索引已更新后调用，失败不影响刮削本身。
 */
export async function refreshMovieCollection(
  db: AppDb,
  cfg: MovieCollectionRefreshConfig,
  tmdbMovieIdRaw: string | number,
): Promise<MovieCollectionRefreshResult> {
  const tmdbMovieId = String(tmdbMovieIdRaw ?? '').trim();
  const result: MovieCollectionRefreshResult = { ok: false, tmdbMovieId, collectionId: null };
  const dataDir = String(cfg.dataDir || '').trim();
  const tmdbKey = String(cfg.tmdbKey || '').trim();
  if (!/^\d+$/.test(tmdbMovieId)) {
    result.error = '无效的 TMDB 电影 ID';
    return result;
  }
  if (!dataDir) {
    result.error = '缺少 dataDir';
    return result;
  }
  if (!tmdbKey) {
    result.error = '未配置 TMDB API Key';
    return result;
  }
  const imageConcurrency = Math.max(1, Math.min(8, Number(cfg.imageConcurrency) || 4));
  const collectionsRoot = path.resolve(dataDir, 'collections');
  try {
    const tmdb = new TmdbClient(tmdbKey, String(cfg.language || 'zh-CN'));
    const details = await tmdb.getMovie(Number(tmdbMovieId));
    const coll = details.belongs_to_collection;
    const cidRaw = coll && typeof coll === 'object' ? Number((coll as { id?: unknown }).id) : NaN;
    const cid = Number.isFinite(cidRaw) && cidRaw > 0 ? Math.trunc(cidRaw) : null;
    const nowStr = nowIso();
    const upsertSyncOk = db.raw.prepare(
      'INSERT INTO movie_collection_sync(tmdb_movie_id, collection_id, status, error, checked_at) VALUES (?, ?, ?, NULL, ?) ' +
        'ON CONFLICT(tmdb_movie_id) DO UPDATE SET collection_id = excluded.collection_id, status = excluded.status, error = NULL, checked_at = excluded.checked_at',
    );

    if (cid != null) {
      const prevCol = db.raw.prepare('SELECT * FROM collections WHERE tmdb_id = ?').get(cid) as CollectionRow | undefined;
      const prevParts = db.raw
        .prepare('SELECT tmdb_movie_id, poster_path FROM collection_parts WHERE collection_id = ?')
        .all(cid) as Array<{ tmdb_movie_id?: unknown; poster_path?: unknown }>;
      const prevPartPoster = new Map<string, string | null>();
      for (const p of prevParts) {
        prevPartPoster.set(String(p.tmdb_movie_id ?? ''), p.poster_path != null ? String(p.poster_path) : null);
      }

      const detail = await tmdb.getCollection(cid);
      const name = String(detail.name || '').trim() || 'TMDB 系列 ' + cid;
      const overview = String(detail.overview || '').trim() || null;
      const posterTmdb = typeof detail.poster_path === 'string' && detail.poster_path.trim() !== '' ? detail.poster_path.trim() : null;
      const backdropTmdb = typeof detail.backdrop_path === 'string' && detail.backdrop_path.trim() !== '' ? detail.backdrop_path.trim() : null;
      const parts = normalizeCollectionParts({ ...detail, id: cid });
      const destDir = path.join(collectionsRoot, String(cid));
      const tasks: ImageTask[] = [];
      const taskBases = new Set<string>();
      const addTask = (baseName: string, tmdbImagePath: string, previousPath: string | null): void => {
        const size = baseName === 'poster' ? 'w500' : baseName === 'fanart' ? 'w780' : 'w342';
        tasks.push({
          key: cid + ':' + baseName,
          collectionId: cid,
          baseName,
          url: tmdbImageUrl(size, tmdbImagePath),
          previousPath,
          destDir,
        });
        taskBases.add(baseName);
      };

      // 已缓存且存在的图片直接复用，只补下缺失的图片（新系列会下载全套海报/条目图）
      let posterPath = await existingImagePath(destDir, 'poster', prevCol?.poster_path ?? null);
      if (posterTmdb && !posterPath) addTask('poster', posterTmdb, null);
      let fanartPath = await existingImagePath(destDir, 'fanart', prevCol?.fanart_path ?? null);
      if (backdropTmdb && !fanartPath) addTask('fanart', backdropTmdb, null);

      const partPosterPaths = new Map<string, string | null>();
      for (const part of parts) {
        const base = 'part-' + part.tmdbMovieId;
        const existing = await existingImagePath(destDir, base, prevPartPoster.get(part.tmdbMovieId) ?? null);
        if (!existing && part.tmdbPosterPath) {
          addTask(base, part.tmdbPosterPath, prevPartPoster.get(part.tmdbMovieId) ?? null);
        } else {
          partPosterPaths.set(part.tmdbMovieId, existing);
        }
      }

      let imagesDownloaded = 0;
      let imagesFailed = 0;
      if (tasks.length > 0) {
        await runPool(tasks, imageConcurrency, async (task) => {
          const res = await runImageTask(task);
          if (res.downloaded) imagesDownloaded++;
          else if (res.failed) imagesFailed++;
          if (task.baseName === 'poster') posterPath = res.path;
          else if (task.baseName === 'fanart') fanartPath = res.path;
          else if (task.baseName.startsWith('part-')) {
            const key = task.baseName.slice('part-'.length);
            partPosterPaths.set(key, res.path);
          }
        });
      }
      const upsertCollection = db.raw.prepare(
        'INSERT INTO collections(tmdb_id, name, overview, poster_path, fanart_path, part_count, updated_at, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ' +
          'ON CONFLICT(tmdb_id) DO UPDATE SET name = excluded.name, overview = excluded.overview, poster_path = excluded.poster_path, fanart_path = excluded.fanart_path, part_count = excluded.part_count, updated_at = excluded.updated_at, synced_at = excluded.synced_at',
      );
      const delParts = db.raw.prepare('DELETE FROM collection_parts WHERE collection_id = ?');
      const insPart = db.raw.prepare(
        'INSERT OR REPLACE INTO collection_parts(collection_id, tmdb_movie_id, title, original_title, release_date, year, overview, poster_path, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      );
      try {
        db.raw.exec('BEGIN');
        delParts.run(cid);
        upsertCollection.run(cid, name, overview, posterPath ?? null, fanartPath ?? null, parts.length, nowStr, nowStr);
        for (const part of parts) {
          insPart.run(
            cid,
            part.tmdbMovieId,
            part.title,
            part.originalTitle,
            part.releaseDate,
            part.year,
            part.overview,
            partPosterPaths.get(part.tmdbMovieId) ?? null,
            part.sortOrder,
          );
        }
        upsertSyncOk.run(tmdbMovieId, cid, 'ok', nowStr);
        db.raw.exec('COMMIT');
      } catch (e) {
        try {
          db.raw.exec('ROLLBACK');
        } catch {
          // ignore
        }
        result.error = '保存系列数据失败：' + errMsg(e);
        return result;
      }
      result.ok = true;
      result.collectionId = cid;
      result.collectionName = name;
      result.created = !prevCol;
      result.imagesDownloaded = imagesDownloaded;
      result.imagesFailed = imagesFailed;
    } else {
      upsertSyncOk.run(tmdbMovieId, null, 'no_collection', nowStr);
      result.ok = true;
      result.collectionId = null;
      result.collectionName = null;
    }

    // 清理不再属于库内电影（或已被重新刮削替换）的同步记录与空合集
    try {
      const pruned = await pruneCollectionsByLibrary(db, dataDir, [tmdbMovieId]);
      result.prunedCollections = pruned.prunedCollections;
      const missRow = db.raw
        .prepare(
          "SELECT COUNT(*) AS c FROM collection_parts cp WHERE NOT EXISTS (SELECT 1 FROM items i WHERE i.type = 'movie' AND TRIM(i.tmdb_id) = cp.tmdb_movie_id)",
        )
        .get() as { c?: unknown };
      result.missingParts = Number(missRow?.c || 0);
    } catch (e) {
      process.stderr.write('collections: 清理系列缓存失败：' + errMsg(e) + '\n');
      result.prunedCollections = result.prunedCollections ?? 0;
    }
    return result;
  } catch (e) {
    result.error = errMsg(e);
    return result;
  }
}

/** 同步电影库中电影所属的 TMDB 系列（合集）：发现归属 -> 拉取系列全部条目 -> 下载并缓存海报 -> 写入数据库 */
export async function collectionSyncCommand(cfg: CollectionSyncConfig): Promise<CollectionSyncSummary> {
  const started = Date.now();
  const dataDir = String(cfg.dataDir || '').trim();
  const jobId = String(cfg.jobId || '').trim() || 'collections_' + Date.now().toString(36);
  const summary: CollectionSyncSummary = {
    ok: false,
    jobId,
    durationMs: 0,
    moviesTotal: 0,
    moviesWithoutTmdb: 0,
    moviesChecked: 0,
    moviesSkipped: 0,
    moviesFailed: 0,
    moviesWithCollection: 0,
    moviesWithoutCollection: 0,
    collectionsActive: 0,
    collectionsSynced: 0,
    collectionsSkipped: 0,
    collectionsFailed: 0,
    imagesDownloaded: 0,
    imagesFailed: 0,
    prunedCollections: 0,
    missingParts: 0,
  };
  if (!dataDir) {
    summary.error = '缺少 dataDir';
    return summary;
  }
  const lockFile = path.join(dataDir, 'collections.lock');
  let db: AppDb | null = null;
  try {
    const tmdbKey = String(cfg.tmdbKey || '').trim();
    if (!tmdbKey) throw new Error('未配置 TMDB API Key');
    db = new AppDb(dataDir);
    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(lockFile, jobId, 'utf8').catch(() => undefined);
    beginJob(db, jobId);

    const force = !!cfg.force;
    const ttlDays = cfg.ttlDays != null && Number.isFinite(Number(cfg.ttlDays)) ? Number(cfg.ttlDays) : 7;
    const ttlMs = Math.max(0, ttlDays) * 86400000;
    const concurrency = Math.max(1, Math.min(8, Number(cfg.concurrency) || 3));
    const requestDelay = Math.max(0, Number(cfg.requestDelayMs ?? 150));
    const imageConcurrency = Math.max(1, Math.min(8, Number(cfg.imageConcurrency) || 4));
    const now = new Date();
    const nowMs = now.getTime();
    const nowStr = now.toISOString();

    // ---------- 1) 读取电影库中的电影与 TMDB ID ----------
    const movieRows = db.raw.prepare("SELECT id, tmdb_id FROM items WHERE type = 'movie'").all() as Array<{ id?: unknown; tmdb_id?: unknown }>;
    const tmdbCounts = new Map<string, number>();
    let moviesWithoutTmdb = 0;
    for (const row of movieRows) {
      const raw = String(row.tmdb_id ?? '').trim();
      if (!raw || !/^\d+$/.test(raw)) {
        moviesWithoutTmdb++;
        continue;
      }
      tmdbCounts.set(raw, (tmdbCounts.get(raw) || 0) + 1);
    }
    const allTmdbIds = [...tmdbCounts.keys()];
    const allTmdbSet = new Set(allTmdbIds);
    summary.moviesTotal = movieRows.length;
    summary.moviesWithoutTmdb = moviesWithoutTmdb;

    const syncRows = new Map<string, SyncRow>();
    for (const r of db.raw
      .prepare('SELECT tmdb_movie_id, collection_id, status, error, checked_at FROM movie_collection_sync')
      .all() as unknown as SyncRow[]) {
      syncRows.set(String(r.tmdb_movie_id), {
        tmdb_movie_id: String(r.tmdb_movie_id),
        collection_id: r.collection_id != null ? Number(r.collection_id) : null,
        status: String(r.status || ''),
        error: r.error != null ? String(r.error) : null,
        checked_at: r.checked_at != null ? String(r.checked_at) : null,
      });
    }

    const isFresh = (row: SyncRow | undefined): boolean => {
      if (!row) return false;
      if (row.status !== 'ok' && row.status !== 'no_collection') return false;
      const t = Date.parse(row.checked_at || '');
      return Number.isFinite(t) && nowMs - t < ttlMs;
    };

    const toCheck = force ? allTmdbIds : allTmdbIds.filter((id) => !isFresh(syncRows.get(id)));
    summary.moviesChecked = toCheck.length;
    summary.moviesSkipped = allTmdbIds.length - toCheck.length;

    const upsertSyncOk = db.raw.prepare(
      'INSERT INTO movie_collection_sync(tmdb_movie_id, collection_id, status, error, checked_at) VALUES (?, ?, ?, NULL, ?) ' +
        'ON CONFLICT(tmdb_movie_id) DO UPDATE SET collection_id = excluded.collection_id, status = excluded.status, error = NULL, checked_at = excluded.checked_at',
    );
    const upsertSyncErr = db.raw.prepare(
      "INSERT INTO movie_collection_sync(tmdb_movie_id, collection_id, status, error, checked_at) VALUES (?, ?, 'error', ?, ?) " +
        "ON CONFLICT(tmdb_movie_id) DO UPDATE SET status = 'error', error = excluded.error, checked_at = excluded.checked_at",
    );

    const tmdb = new TmdbClient(tmdbKey, String(cfg.language || 'zh-CN'));
    updateJob(db, jobId, '读取电影所属系列', 0, toCheck.length);
    let checkDone = 0;
    await runPool(toCheck, concurrency, async (tmdbId) => {
      if (requestDelay > 0) await sleep(requestDelay);
      try {
        const detail = await tmdb.getMovie(Number(tmdbId));
        const coll = detail.belongs_to_collection;
        const cidRaw = coll && typeof coll === 'object' ? Number((coll as { id?: unknown }).id) : NaN;
        const cid = Number.isFinite(cidRaw) && cidRaw > 0 ? Math.trunc(cidRaw) : null;
        if (cid != null) {
          upsertSyncOk.run(tmdbId, cid, 'ok', nowIso());
        } else {
          upsertSyncOk.run(tmdbId, null, 'no_collection', nowIso());
        }
      } catch (e) {
        summary.moviesFailed++;
        const prev = syncRows.get(tmdbId);
        upsertSyncErr.run(tmdbId, prev?.collection_id ?? null, errMsg(e).slice(0, 300), nowIso());
      }
      checkDone++;
      updateJob(db as AppDb, jobId, '读取电影所属系列', checkDone, toCheck.length);
    });

    // ---------- 2) 汇总当前库内电影归属的系列 ----------
    const freshSync = new Map<string, SyncRow>();
    for (const r of db.raw
      .prepare('SELECT tmdb_movie_id, collection_id, status, error, checked_at FROM movie_collection_sync')
      .all() as unknown as SyncRow[]) {
      freshSync.set(String(r.tmdb_movie_id), {
        tmdb_movie_id: String(r.tmdb_movie_id),
        collection_id: r.collection_id != null ? Number(r.collection_id) : null,
        status: String(r.status || ''),
        error: r.error != null ? String(r.error) : null,
        checked_at: r.checked_at != null ? String(r.checked_at) : null,
      });
    }
    const activeCollectionIds = new Set<number>();
    let withCollection = 0;
    let withoutCollection = 0;
    for (const id of allTmdbIds) {
      const row = freshSync.get(id);
      if (row && row.collection_id != null && row.collection_id > 0) {
        activeCollectionIds.add(row.collection_id);
        withCollection++;
      } else {
        withoutCollection++;
      }
    }
    summary.moviesWithCollection = withCollection;
    summary.moviesWithoutCollection = withoutCollection;
    summary.collectionsActive = activeCollectionIds.size;

    // 清理已不在电影库中的 TMDB ID 同步记录
    const delSync = db.raw.prepare('DELETE FROM movie_collection_sync WHERE tmdb_movie_id = ?');
    for (const id of freshSync.keys()) {
      if (!allTmdbSet.has(id)) delSync.run(id);
    }

    const existingCollections = new Map<number, CollectionRow>();
    for (const r of db.raw.prepare('SELECT * FROM collections').all() as unknown as CollectionRow[]) {
      existingCollections.set(Number(r.tmdb_id), { ...r, tmdb_id: Number(r.tmdb_id) });
    }
    const prevPartPoster = new Map<string, string | null>();
    for (const r of db.raw.prepare('SELECT collection_id, tmdb_movie_id, poster_path FROM collection_parts').all() as Array<{
      collection_id?: unknown;
      tmdb_movie_id?: unknown;
      poster_path?: unknown;
    }>) {
      prevPartPoster.set(String(Number(r.collection_id)) + ':' + String(r.tmdb_movie_id ?? ''), r.poster_path != null ? String(r.poster_path) : null);
    }

    const toFetchCollections: number[] = [];
    for (const cid of activeCollectionIds) {
      const row = existingCollections.get(cid);
      const syncedAt = row?.synced_at ? Date.parse(row.synced_at) : NaN;
      const fresh = Number.isFinite(syncedAt) && nowMs - syncedAt < ttlMs;
      if (force || !fresh) toFetchCollections.push(cid);
    }
    summary.collectionsSkipped = activeCollectionIds.size - toFetchCollections.length;

    // ---------- 3) 拉取系列详情 ----------
    const fetched: Array<{ cid: number; detail: TmdbCollectionDetails }> = [];
    updateJob(db, jobId, '获取系列详情', 0, toFetchCollections.length);
    let detailDone = 0;
    await runPool(toFetchCollections, concurrency, async (cid) => {
      if (requestDelay > 0) await sleep(requestDelay);
      try {
        const detail = await tmdb.getCollection(cid);
        fetched.push({ cid, detail: { ...detail, id: cid } });
      } catch {
        summary.collectionsFailed++;
      }
      detailDone++;
      updateJob(db as AppDb, jobId, '获取系列详情', detailDone, toFetchCollections.length);
    });

    const prepared: PreparedCollection[] = fetched.map(({ cid, detail }) => ({
      cid,
      detail,
      name: String(detail.name || '').trim() || 'TMDB 系列 ' + cid,
      overview: String(detail.overview || '').trim() || null,
      posterTmdbPath: typeof detail.poster_path === 'string' && detail.poster_path.trim() !== '' ? detail.poster_path.trim() : null,
      backdropTmdbPath: typeof detail.backdrop_path === 'string' && detail.backdrop_path.trim() !== '' ? detail.backdrop_path.trim() : null,
      parts: normalizeCollectionParts(detail),
    }));

    // ---------- 4) 下载并缓存系列图片（海报 / 背景图 / 各条目海报） ----------
    const collectionsRoot = path.resolve(dataDir, 'collections');
    const tasks: ImageTask[] = [];
    for (const pc of prepared) {
      const destDir = path.join(collectionsRoot, String(pc.cid));
      const prevCol = existingCollections.get(pc.cid);
      if (pc.posterTmdbPath) {
        tasks.push({
          key: pc.cid + ':poster',
          collectionId: pc.cid,
          baseName: 'poster',
          url: tmdbImageUrl('w500', pc.posterTmdbPath),
          previousPath: prevCol?.poster_path ?? null,
          destDir,
        });
      }
      if (pc.backdropTmdbPath) {
        tasks.push({
          key: pc.cid + ':fanart',
          collectionId: pc.cid,
          baseName: 'fanart',
          url: tmdbImageUrl('w780', pc.backdropTmdbPath),
          previousPath: prevCol?.fanart_path ?? null,
          destDir,
        });
      }
      for (const part of pc.parts) {
        if (!part.tmdbPosterPath) continue;
        tasks.push({
          key: pc.cid + ':part-' + part.tmdbMovieId,
          collectionId: pc.cid,
          baseName: 'part-' + part.tmdbMovieId,
          url: tmdbImageUrl('w342', part.tmdbPosterPath),
          previousPath: prevPartPoster.get(pc.cid + ':' + part.tmdbMovieId) ?? null,
          destDir,
        });
      }
    }
    const imageResults = new Map<string, ImageResult>();
    updateJob(db, jobId, '下载系列图片', 0, tasks.length);
    let imageDone = 0;
    await runPool(tasks, imageConcurrency, async (task) => {
      const res = await runImageTask(task);
      imageResults.set(task.key, res);
      if (res.downloaded) summary.imagesDownloaded++;
      else if (res.failed) summary.imagesFailed++;
      imageDone++;
      updateJob(db as AppDb, jobId, '下载系列图片', imageDone, tasks.length);
    });

    // ---------- 5) 写入系列与条目 ----------
    updateJob(db, jobId, '保存系列数据', 0, prepared.length);
    const upsertCollection = db.raw.prepare(
      'INSERT INTO collections(tmdb_id, name, overview, poster_path, fanart_path, part_count, updated_at, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ' +
        'ON CONFLICT(tmdb_id) DO UPDATE SET name = excluded.name, overview = excluded.overview, poster_path = excluded.poster_path, fanart_path = excluded.fanart_path, part_count = excluded.part_count, updated_at = excluded.updated_at, synced_at = excluded.synced_at',
    );
    const delParts = db.raw.prepare('DELETE FROM collection_parts WHERE collection_id = ?');
    const insPart = db.raw.prepare(
      'INSERT OR REPLACE INTO collection_parts(collection_id, tmdb_movie_id, title, original_title, release_date, year, overview, poster_path, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    let saveDone = 0;
    for (const pc of prepared) {
      const prevCol = existingCollections.get(pc.cid);
      const posterTask = imageResults.get(pc.cid + ':poster');
      const fanartTask = imageResults.get(pc.cid + ':fanart');
      const posterPath = posterTask ? posterTask.path : await keepPrevious(prevCol?.poster_path ?? null);
      const fanartPath = fanartTask ? fanartTask.path : await keepPrevious(prevCol?.fanart_path ?? null);
      const savedAt = nowIso();
      try {
        // 先计算条目海报路径（含可能的异步文件检查），再进入同步事务
        const partPosters: Array<string | null> = [];
        for (const part of pc.parts) {
          const pTask = imageResults.get(pc.cid + ':part-' + part.tmdbMovieId);
          const pPoster = pTask
            ? pTask.path
            : await keepPrevious(prevPartPoster.get(pc.cid + ':' + part.tmdbMovieId) ?? null);
          partPosters.push(pPoster);
        }
        db.raw.exec('BEGIN');
        delParts.run(pc.cid);
        upsertCollection.run(pc.cid, pc.name, pc.overview, posterPath, fanartPath, pc.parts.length, savedAt, savedAt);
        for (let pi = 0; pi < pc.parts.length; pi++) {
          const part = pc.parts[pi];
          insPart.run(
            pc.cid,
            part.tmdbMovieId,
            part.title,
            part.originalTitle,
            part.releaseDate,
            part.year,
            part.overview,
            partPosters[pi],
            part.sortOrder,
          );
        }
        db.raw.exec('COMMIT');
        summary.collectionsSynced++;
      } catch (e) {
        try {
          db.raw.exec('ROLLBACK');
        } catch {
          // ignore
        }
        summary.collectionsFailed++;
        process.stderr.write('collections: 保存系列 ' + pc.cid + ' 失败：' + errMsg(e) + '\n');
      }
      saveDone++;
      updateJob(db as AppDb, jobId, '保存系列数据', saveDone, prepared.length);
    }

    // ---------- 6) 清理不再被库内电影引用的系列及其缓存目录 ----------
    const afterIds: number[] = [];
    for (const r of db.raw.prepare('SELECT tmdb_id FROM collections').all() as Array<{ tmdb_id?: unknown }>) {
      afterIds.push(Number(r.tmdb_id));
    }
    const delCollection = db.raw.prepare('DELETE FROM collections WHERE tmdb_id = ?');
    for (const cid of afterIds) {
      if (activeCollectionIds.has(cid)) continue;
      try {
        db.raw.exec('BEGIN');
        delCollection.run(cid);
        db.raw.exec('COMMIT');
      } catch {
        try {
          db.raw.exec('ROLLBACK');
        } catch {
          // ignore
        }
        continue;
      }
      summary.prunedCollections++;
      if (/^\d+$/.test(String(cid))) {
        const target = path.resolve(collectionsRoot, String(cid));
        if (path.dirname(target) === collectionsRoot) {
          await fs.rm(target, { recursive: true, force: true }).catch(() => undefined);
        }
      }
    }

    const missRow = db.raw
      .prepare(
        "SELECT COUNT(*) AS c FROM collection_parts cp WHERE NOT EXISTS (SELECT 1 FROM items i WHERE i.type = 'movie' AND TRIM(i.tmdb_id) = cp.tmdb_movie_id)",
      )
      .get() as { c?: unknown };
    summary.missingParts = Number(missRow?.c || 0);

    summary.ok = true;
    summary.durationMs = Date.now() - started;
    finishJob(db, jobId, summary);
    return summary;
  } catch (e) {
    summary.durationMs = Date.now() - started;
    summary.error = errMsg(e);
    summary.ok = false;
    if (db) {
      try {
        failJob(db, jobId, summary.error);
      } catch {
        // ignore
      }
    }
    return summary;
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
    try {
      const content = await fs.readFile(lockFile, 'utf8').catch(() => '');
      if (!content || content.trim() === jobId) await fs.unlink(lockFile).catch(() => undefined);
    } catch {
      // ignore
    }
  }
}
