import { promises as fs } from 'node:fs';
import path from 'node:path';
import { AppDb } from './db';
import { errMsg } from './util';
import { sleep } from './tmdb';

/**
 * OMDb API 客户端与 IMDb 评分同步任务。
 * 仅补齐/刷新 IMDb 评分与票数，独立保存到 imdb_rating / imdb_votes；
 * 主评分 rating 始终按 IMDb 优先、缺失回退 TMDB 计算。不修改任何媒体文件与 NFO。
 */

const OMDB_BASE = 'https://www.omdbapi.com/';
const PROVIDER = 'omdb';

export interface OmdbLookupResult {
  notFound: boolean;
  imdbId: string | null;
  rating: number | null;
  votes: number | null;
  title: string;
}

export interface ImdbSyncConfig {
  dataDir: string;
  jobId?: string;
  omdbKey: string;
  dailyLimit?: number;
  force?: boolean;
  delayMs?: number;
}

export interface ImdbSyncResult {
  ok: boolean;
  jobId: string;
  processed: number;
  total: number;
  updatedItems: number;
  updatedEpisodes: number;
  notFoundItems: number;
  notFoundEpisodes: number;
  failed: number;
  requestsThisRun: number;
  todayUsed: number;
  dailyLimit: number;
  quotaReached: boolean;
  stopped: boolean;
  remainingItems: number;
  remainingEpisodes: number;
  error?: string;
}

class OmdbAuthError extends Error {}
class OmdbQuotaError extends Error {}
class SyncStopError extends Error {}

function localDay(d = new Date()): string {
  // 与 PHP 端 gmdate('Y-m-d') 对齐，使用 UTC 日期作为每日额度计数键
  return d.toISOString().slice(0, 10);
}

export function parseOmdbRating(v: unknown): number | null {
  if (v == null) return null;
  const s = String(v).trim();
  if (!s || /^n\/?a$/i.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function parseOmdbVotes(v: unknown): number | null {
  if (v == null) return null;
  const digits = String(v).replace(/[^0-9]/g, '');
  if (!digits) return null;
  const n = Number(digits);
  return Number.isFinite(n) ? n : null;
}

function isImdbId(v: unknown): boolean {
  return /^tt\d+$/i.test(String(v ?? '').trim());
}

interface OmdbRawResponse {
  Response?: string;
  Error?: string;
  Title?: string;
  Type?: string;
  imdbID?: string;
  imdbRating?: string;
  imdbVotes?: string;
}

async function rawOmdbRequest(key: string, params: Record<string, string>): Promise<OmdbRawResponse> {
  const u = new URL(OMDB_BASE);
  u.searchParams.set('apikey', key);
  for (const [k, v] of Object.entries(params)) {
    if (v !== '') u.searchParams.set(k, v);
  }
  const res = await fetch(u.toString(), {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(20000),
  });
  if (res.status === 401) throw new OmdbAuthError('OMDb API Key 无效或未被接受（HTTP 401）');
  if (res.status === 429) throw new OmdbQuotaError('OMDb 今日请求额度已用完（HTTP 429）');
  if (!res.ok) throw new Error('OMDb 请求失败：HTTP ' + res.status);
  const data = (await res.json()) as OmdbRawResponse;
  if (String(data.Response ?? '').toLowerCase() === 'false') {
    const msg = String(data.Error || 'OMDb 返回失败').trim();
    const low = msg.toLowerCase();
    if (low.includes('invalid api key') || low.includes('invalid key')) {
      throw new OmdbAuthError('OMDb API Key 无效：' + msg);
    }
    if (low.includes('limit') || low.includes('quota') || low.includes('too many')) {
      throw new OmdbQuotaError('OMDb 今日请求额度已用完：' + msg);
    }
    if (low.includes('not found') || low.includes('incorrect imdb id') || low.includes('no results')) {
      return { Response: 'False', Error: msg };
    }
    throw new Error('OMDb 返回错误：' + msg);
  }
  return data;
}

function parseLookupResult(data: OmdbRawResponse, requestedId: string | null): OmdbLookupResult {
  if (String(data.Response ?? '').toLowerCase() === 'false') {
    return { notFound: true, imdbId: requestedId, rating: null, votes: null, title: '' };
  }
  return {
    notFound: false,
    imdbId: data.imdbID || requestedId,
    rating: parseOmdbRating(data.imdbRating),
    votes: parseOmdbVotes(data.imdbVotes),
    title: String(data.Title || ''),
  };
}

/** 直接按参数查询 OMDb（供测试 / 未来复用）；不处理额度计数 */
export async function omdbLookupRaw(key: string, params: Record<string, string>): Promise<OmdbLookupResult> {
  const trimmed = String(key || '').trim();
  if (!trimmed) throw new Error('缺少 OMDb API Key');
  const data = await rawOmdbRequest(trimmed, params);
  return parseLookupResult(data, params.i || null);
}

export async function omdbLookupByImdb(key: string, imdbId: string): Promise<OmdbLookupResult> {
  return await omdbLookupRaw(key, { i: String(imdbId).trim() });
}

export async function omdbLookupByTitle(key: string, title: string, year?: number | null, type?: 'movie' | 'series'): Promise<OmdbLookupResult> {
  const params: Record<string, string> = { t: title.trim() };
  if (year != null && Number.isFinite(Number(year))) params.y = String(Math.trunc(Number(year)));
  if (type) params.type = type;
  return await omdbLookupRaw(key, params);
}

interface ItemSyncRow {
  id: string;
  type: string;
  title: string | null;
  year: number | null;
  imdb_id: string | null;
  rating: number | null;
  votes: number | null;
  tmdb_rating: number | null;
  tmdb_votes: number | null;
  imdb_rating: number | null;
  imdb_votes: number | null;
}

interface EpisodeSyncRow {
  id: string;
  show_id: string;
  season: number | null;
  episode: number | null;
  imdb_id: string | null;
  rating: number | null;
  tmdb_rating: number | null;
  tmdb_votes: number | null;
  imdb_rating: number | null;
  imdb_votes: number | null;
  show_imdb_id: string | null;
  show_title: string | null;
  show_year: number | null;
}

function numOrNull(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function computeItemMain(
  row: ItemSyncRow,
  imdbRating: number | null,
  imdbVotes: number | null,
  force: boolean,
): { rating: number | null; votes: number | null } {
  if (imdbRating != null) return { rating: imdbRating, votes: imdbVotes };
  if (row.tmdb_rating != null) return { rating: row.tmdb_rating, votes: row.tmdb_votes };
  if (!force) return { rating: row.rating, votes: row.votes };
  return { rating: null, votes: null };
}

function computeEpisodeMain(row: EpisodeSyncRow, imdbRating: number | null, force: boolean): number | null {
  if (imdbRating != null) return imdbRating;
  if (row.tmdb_rating != null) return row.tmdb_rating;
  if (!force) return row.rating;
  return null;
}

function startJob(db: AppDb, jobId: string, total: number, payload: Record<string, unknown>): void {
  const now = new Date().toISOString();
  db.raw
    .prepare(
      `INSERT INTO jobs(id, type, status, phase, progress, total, payload_json, created_at, started_at)
       VALUES (?, 'imdb_sync', 'running', '准备', 0, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET status = 'running', phase = '准备', progress = 0, total = excluded.total,
         payload_json = excluded.payload_json, error = NULL, result_json = NULL, started_at = excluded.started_at, finished_at = NULL`,
    )
    .run(jobId, total, JSON.stringify(payload), now, now);
}

function updateJob(db: AppDb, jobId: string, phase: string, progress: number, total: number): void {
  db.raw.prepare('UPDATE jobs SET phase = ?, progress = ?, total = ? WHERE id = ?').run(phase, progress, total, jobId);
}

function finishJob(db: AppDb, jobId: string, phase: string, progress: number, total: number, result: ImdbSyncResult): void {
  db.raw
    .prepare("UPDATE jobs SET status = 'done', phase = ?, progress = ?, total = ?, finished_at = ?, result_json = ?, error = NULL WHERE id = ?")
    .run(phase, progress, total, new Date().toISOString(), JSON.stringify(result), jobId);
}

function failJob(db: AppDb, jobId: string, message: string): void {
  db.raw
    .prepare("UPDATE jobs SET status = 'failed', phase = '失败', finished_at = ?, error = ? WHERE id = ?")
    .run(new Date().toISOString(), message, jobId);
}

function countRemaining(db: AppDb): { items: number; episodes: number } {
  const itemRow = db.raw
    .prepare('SELECT COUNT(*) AS c FROM items WHERE imdb_rating IS NULL AND imdb_checked_at IS NULL')
    .get() as { c?: unknown } | undefined;
  const epRow = db.raw
    .prepare(
      `SELECT COUNT(*) AS c FROM episodes e
       WHERE e.season IS NOT NULL AND e.episode IS NOT NULL
         AND e.imdb_rating IS NULL AND e.imdb_checked_at IS NULL`,
    )
    .get() as { c?: unknown } | undefined;
  return { items: Number(itemRow?.c || 0), episodes: Number(epRow?.c || 0) };
}

export interface OmdbTestResult {
  ok: boolean;
  result?: { title: string; year: string; imdb_id: string; rating: string; votes: string };
  error?: string;
}

export async function omdbTestCommand(cfg: { omdbKey?: string }): Promise<OmdbTestResult> {
  const key = String(cfg?.omdbKey || '').trim();
  if (!key) return { ok: false, error: '未配置 OMDb API Key' };
  try {
    const data = await rawOmdbRequest(key, { i: 'tt0111161' });
    if (String(data.Response ?? '').toLowerCase() === 'false') {
      return { ok: false, error: String(data.Error || 'OMDb 测试失败') };
    }
    return {
      ok: true,
      result: {
        title: String(data.Title || ''),
        year: String((data as { Year?: unknown }).Year || ''),
        imdb_id: String(data.imdbID || ''),
        rating: String(data.imdbRating || ''),
        votes: String(data.imdbVotes || ''),
      },
    };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
}

export async function imdbSyncCommand(cfg: ImdbSyncConfig): Promise<ImdbSyncResult> {
  const jobId = cfg.jobId || 'imdb_' + Date.now().toString(36);
  const force = cfg.force === true;
  const dailyLimitRaw = Number(cfg.dailyLimit);
  const dailyLimit = Number.isFinite(dailyLimitRaw) && dailyLimitRaw > 0 ? Math.min(100000, Math.trunc(dailyLimitRaw)) : 900;
  const delayMs = Number.isFinite(Number(cfg.delayMs)) ? Math.max(0, Math.min(2000, Number(cfg.delayMs))) : 100;
  const baseResult: ImdbSyncResult = {
    ok: false,
    jobId,
    processed: 0,
    total: 0,
    updatedItems: 0,
    updatedEpisodes: 0,
    notFoundItems: 0,
    notFoundEpisodes: 0,
    failed: 0,
    requestsThisRun: 0,
    todayUsed: 0,
    dailyLimit,
    quotaReached: false,
    stopped: false,
    remainingItems: 0,
    remainingEpisodes: 0,
  };
  const key = String(cfg.omdbKey || '').trim();
  if (!cfg.dataDir) return { ...baseResult, error: '缺少 dataDir' };
  if (!key) return { ...baseResult, error: '未配置 OMDb API Key' };
  const db = new AppDb(cfg.dataDir);
  const lockFile = path.join(cfg.dataDir, 'imdb.lock');
  const stopFile = path.join(cfg.dataDir, 'imdb-sync.stop');
  let currentPhase = '准备';
  let total = 0;
  let processed = 0;
  let used = 0;
  try {
    startJob(db, jobId, 0, { force, dailyLimit });
    const day = localDay();
    const usedRow = db.raw.prepare('SELECT requests FROM api_usage WHERE provider = ? AND day = ?').get(PROVIDER, day) as { requests?: unknown } | undefined;
    used = Number(usedRow?.requests || 0);
    const itemWhere = force ? "1 = 1" : 'imdb_rating IS NULL AND imdb_checked_at IS NULL';
    const epWhere = force
      ? 'e.season IS NOT NULL AND e.episode IS NOT NULL'
      : 'e.season IS NOT NULL AND e.episode IS NOT NULL AND e.imdb_rating IS NULL AND e.imdb_checked_at IS NULL';
    const itemRows = db.raw
      .prepare(
        `SELECT id, type, title, year, imdb_id, rating, votes, tmdb_rating, tmdb_votes, imdb_rating, imdb_votes
         FROM items WHERE ${itemWhere}
         ORDER BY CASE type WHEN 'movie' THEN 0 ELSE 1 END, id ASC`,
      )
      .all() as unknown as ItemSyncRow[];
    const epRows = db.raw
      .prepare(
        `SELECT e.id, e.show_id, e.season, e.episode, e.imdb_id, e.rating, e.tmdb_rating, e.tmdb_votes, e.imdb_rating, e.imdb_votes,
                s.imdb_id AS show_imdb_id, s.title AS show_title, s.year AS show_year
         FROM episodes e JOIN items s ON s.id = e.show_id
         WHERE ${epWhere}
         ORDER BY e.show_id ASC, e.season ASC, e.episode ASC, e.id ASC`,
      )
      .all() as unknown as EpisodeSyncRow[];
    total = itemRows.length + epRows.length;
    db.raw.prepare('UPDATE jobs SET total = ? WHERE id = ?').run(total, jobId);
    updateJob(db, jobId, '准备', 0, total);

    const incUsageStmt = db.raw.prepare(
      `INSERT INTO api_usage(provider, day, requests) VALUES (?, ?, 1)
       ON CONFLICT(provider, day) DO UPDATE SET requests = requests + 1`,
    );

    const checkStop = async (): Promise<void> => {
      try {
        const content = (await fs.readFile(stopFile, 'utf8')).trim();
        if (content === '' || content === jobId || content === '*') {
          await fs.unlink(stopFile).catch(() => undefined);
          throw new SyncStopError('用户停止同步');
        }
      } catch (e) {
        if (e instanceof SyncStopError) throw e;
      }
    };

    const callOmdb = async (params: Record<string, string>, requestedId: string | null): Promise<OmdbLookupResult> => {
      let lastError = '';
      for (let attempt = 0; attempt < 3; attempt++) {
        await checkStop();
        if (used >= dailyLimit) throw new OmdbQuotaError('今日 OMDb 请求额度已用完');
        // 发起请求前计入当日额度，避免重试/异常时超出免费 Key 的 1000 次/日限制
        incUsageStmt.run(PROVIDER, day);
        used++;
        baseResult.requestsThisRun++;
        try {
          const data = await rawOmdbRequest(key, params);
          return parseLookupResult(data, requestedId);
        } catch (e) {
          if (e instanceof OmdbAuthError || e instanceof OmdbQuotaError) throw e;
          lastError = errMsg(e);
        }
        if (attempt < 2) await sleep(600 * (attempt + 1));
      }
      throw new Error(lastError || 'OMDb 请求失败');
    };

    const updateItemStmt = db.raw.prepare(
      `UPDATE items SET imdb_id = ?, imdb_rating = ?, imdb_votes = ?, imdb_checked_at = ?, rating = ?, votes = ? WHERE id = ?`,
    );
    const updateEpStmt = db.raw.prepare(
      `UPDATE episodes SET imdb_id = ?, imdb_rating = ?, imdb_votes = ?, imdb_checked_at = ?, rating = ? WHERE id = ?`,
    );

    try {
      // 1) 优先同步电影与电视剧
      currentPhase = '同步电影/剧集 IMDb 评分';
      updateJob(db, jobId, currentPhase, processed, total);
      for (let i = 0; i < itemRows.length; i++) {
        const row = itemRows[i];
        await checkStop();
        updateJob(db, jobId, currentPhase, processed, total);
        let result: OmdbLookupResult;
        try {
          if (isImdbId(row.imdb_id)) {
            result = await callOmdb({ i: String(row.imdb_id).trim() }, String(row.imdb_id).trim());
          } else {
            const title = String(row.title || '').trim();
            if (!title) {
              db.raw.prepare('UPDATE items SET imdb_checked_at = ? WHERE id = ?').run(new Date().toISOString(), row.id);
              processed++;
              continue;
            }
            result = await callOmdb({ t: title, y: row.year != null ? String(row.year) : '', type: row.type === 'tv' ? 'series' : 'movie' }, null);
          }
        } catch (e) {
          if (e instanceof SyncStopError || e instanceof OmdbQuotaError || e instanceof OmdbAuthError) throw e;
          baseResult.failed++;
          processed++;
          continue;
        }
        const now = new Date().toISOString();
        const imdbRating = result.notFound ? null : result.rating;
        const imdbVotes = result.notFound ? null : result.votes;
        const imdbId = result.imdbId || row.imdb_id || null;
        const main = computeItemMain(row, imdbRating, imdbVotes, force);
        updateItemStmt.run(imdbId, imdbRating, imdbVotes, now, main.rating, main.votes, row.id);
        if (result.notFound || imdbRating == null) baseResult.notFoundItems++;
        else baseResult.updatedItems++;
        processed++;
        if (delayMs > 0 && i < itemRows.length - 1) await sleep(delayMs);
      }

      // 2) 同步分集
      currentPhase = '同步分集 IMDb 评分';
      updateJob(db, jobId, currentPhase, processed, total);
      for (let i = 0; i < epRows.length; i++) {
        const row = epRows[i];
        await checkStop();
        if (processed % 5 === 0) updateJob(db, jobId, currentPhase, processed, total);
        let result: OmdbLookupResult;
        try {
          if (isImdbId(row.imdb_id)) {
            result = await callOmdb({ i: String(row.imdb_id).trim() }, String(row.imdb_id).trim());
          } else if (isImdbId(row.show_imdb_id) && row.season != null && row.episode != null) {
            result = await callOmdb(
              { i: String(row.show_imdb_id).trim(), Season: String(row.season), Episode: String(row.episode) },
              null,
            );
          } else if (String(row.show_title || '').trim() && row.season != null && row.episode != null) {
            result = await callOmdb(
              {
                t: String(row.show_title || '').trim(),
                y: row.show_year != null ? String(row.show_year) : '',
                type: 'series',
                Season: String(row.season),
                Episode: String(row.episode),
              },
              null,
            );
          } else {
            db.raw.prepare('UPDATE episodes SET imdb_checked_at = ? WHERE id = ?').run(new Date().toISOString(), row.id);
            processed++;
            continue;
          }
        } catch (e) {
          if (e instanceof SyncStopError || e instanceof OmdbQuotaError || e instanceof OmdbAuthError) throw e;
          baseResult.failed++;
          processed++;
          continue;
        }
        const now = new Date().toISOString();
        const imdbRating = result.notFound ? null : result.rating;
        const imdbVotes = result.notFound ? null : result.votes;
        const imdbId = result.imdbId || row.imdb_id || null;
        const mainRating = computeEpisodeMain(row, imdbRating, force);
        updateEpStmt.run(imdbId, imdbRating, imdbVotes, now, mainRating, row.id);
        if (result.notFound || imdbRating == null) baseResult.notFoundEpisodes++;
        else baseResult.updatedEpisodes++;
        processed++;
        if (delayMs > 0 && i < epRows.length - 1) await sleep(delayMs);
      }
    } catch (e) {
      if (e instanceof SyncStopError) {
        baseResult.stopped = true;
      } else if (e instanceof OmdbQuotaError) {
        baseResult.quotaReached = true;
      } else {
        throw e;
      }
    }

    if (!baseResult.stopped && !baseResult.quotaReached && used >= dailyLimit && processed < total) {
      baseResult.quotaReached = true;
    }
    const remaining = countRemaining(db);
    baseResult.remainingItems = remaining.items;
    baseResult.remainingEpisodes = remaining.episodes;
    baseResult.ok = true;
    baseResult.processed = processed;
    baseResult.total = total;
    baseResult.todayUsed = used;
    const phase = baseResult.stopped
      ? '已停止'
      : baseResult.quotaReached || processed < total
        ? '今日额度已用完'
        : '完成';
    finishJob(db, jobId, phase, processed, total, baseResult);
    return baseResult;
  } catch (e) {
    const message = errMsg(e);
    if (e instanceof OmdbAuthError) {
      baseResult.error = message;
      failJob(db, jobId, message);
      return baseResult;
    }
    baseResult.error = message;
    try {
      failJob(db, jobId, message);
    } catch {
      // ignore
    }
    return baseResult;
  } finally {
    try {
      const lockContent = (await fs.readFile(lockFile, 'utf8')).trim();
      if (lockContent === jobId) await fs.unlink(lockFile).catch(() => undefined);
    } catch {
      // ignore
    }
    // 兜底清理可能含 Key 的临时配置文件
    await fs.unlink(path.join(cfg.dataDir, 'imdb-config-' + jobId + '.json')).catch(() => undefined);
    try {
      db.close();
    } catch {
      // ignore
    }
  }
}
