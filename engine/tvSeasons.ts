import { AppDb } from './db';
import { TmdbClient } from './tmdb';
import type { TmdbTvSeasonSummary } from './tmdb';
import { errMsg } from './util';

/** TMDB 电视剧季列表中的一季（仅记录正片季，不把特别篇 0 季算作缺失） */
export interface ExpectedSeason {
  season: number;
  name: string;
  episode_count: number | null;
  air_date: string | null;
}

export function normalizeExpectedSeasons(seasons: TmdbTvSeasonSummary[] | null | undefined): ExpectedSeason[] {
  const out: ExpectedSeason[] = [];
  const seen = new Set<number>();
  for (const raw of seasons || []) {
    if (!raw || typeof raw.season_number !== 'number' || !Number.isFinite(raw.season_number)) continue;
    const season = Math.trunc(raw.season_number);
    if (season < 1 || seen.has(season)) continue;
    const epRaw = raw.episode_count;
    const episodeCount = epRaw != null && Number.isFinite(Number(epRaw)) ? Math.trunc(Number(epRaw)) : null;
    if (episodeCount != null && episodeCount <= 0) continue;
    seen.add(season);
    out.push({
      season,
      name: String(raw.name || '').trim(),
      episode_count: episodeCount,
      air_date: raw.air_date ? String(raw.air_date) : null,
    });
  }
  out.sort((a, b) => a.season - b.season);
  return out;
}

export function expectedSeasonsJson(seasons: ExpectedSeason[]): string {
  return JSON.stringify(seasons);
}

export function writeExpectedSeasonsById(db: AppDb, itemId: string, seasons: ExpectedSeason[]): void {
  try {
    db.raw
      .prepare("UPDATE items SET expected_seasons_json = ? WHERE id = ? AND type = 'tv'")
      .run(expectedSeasonsJson(seasons), itemId);
  } catch {
    // 旧库尚未迁移时忽略
  }
}

export function writeExpectedSeasonsByDir(db: AppDb, dir: string, seasons: ExpectedSeason[]): void {
  try {
    db.raw
      .prepare("UPDATE items SET expected_seasons_json = ? WHERE folder_path = ? AND type = 'tv'")
      .run(expectedSeasonsJson(seasons), dir);
  } catch {
    // 旧库尚未迁移时忽略
  }
}

export interface TvSeasonsBackfillConfig {
  dataDir?: string;
  tmdbKey?: string;
  language?: string;
  limit?: number | string;
  afterId?: string;
  force?: boolean;
  concurrency?: number;
  requestDelayMs?: number;
}

export interface TvSeasonsBackfillResult {
  ok: boolean;
  action: string;
  checked: number;
  synced: number;
  skipped: number;
  failed: number;
  failedIds: string[];
  nextAfterId: string;
  done: boolean;
  error?: string;
}

async function runPool<T>(items: T[], concurrency: number, worker: (item: T) => Promise<void>): Promise<void> {
  if (items.length === 0) return;
  let next = 0;
  const size = Math.max(1, Math.min(concurrency, items.length));
  const runners: Array<Promise<void>> = [];
  for (let i = 0; i < size; i++) {
    runners.push(
      (async () => {
        while (true) {
          const idx = next++;
          if (idx >= items.length) return;
          await worker(items[idx]);
        }
      })(),
    );
  }
  await Promise.all(runners);
}

/**
 * 回填电视剧的 TMDB 预期季列表（items.expected_seasons_json）：
 * 按 id 游标分批调用 TMDB getTv，仅写数据库，不改媒体文件与 NFO。
 */
export async function tvSeasonsBackfillCommand(cfg: TvSeasonsBackfillConfig): Promise<TvSeasonsBackfillResult> {
  const action = 'tv-seasons-backfill';
  const result: TvSeasonsBackfillResult = {
    ok: false,
    action,
    checked: 0,
    synced: 0,
    skipped: 0,
    failed: 0,
    failedIds: [],
    nextAfterId: String(cfg?.afterId || ''),
    done: false,
  };
  try {
    const dataDir = String(cfg?.dataDir || '').trim();
    if (!dataDir) throw new Error('缺少 dataDir');
    const tmdbKey = String(cfg?.tmdbKey || '').trim();
    if (!tmdbKey) throw new Error('未配置 TMDB API Key');
    const limit = Math.max(1, Math.min(500, Number(cfg?.limit) || 60));
    const afterId = String(cfg?.afterId || '').trim();
    const force = !!cfg?.force;
    const concurrency = Math.max(1, Math.min(6, Number(cfg?.concurrency) || 3));
    const delayMs = Math.max(0, Number(cfg?.requestDelayMs ?? 100));
    const db = new AppDb(dataDir);
    try {
      const rows = db.raw
        .prepare(
          "SELECT id, tmdb_id, expected_seasons_json FROM items WHERE type = 'tv' AND id > ? ORDER BY id ASC LIMIT ?",
        )
        .all(afterId, limit) as Array<{ id?: unknown; tmdb_id?: unknown; expected_seasons_json?: unknown }>;
      const upd = db.raw.prepare("UPDATE items SET expected_seasons_json = ? WHERE id = ? AND type = 'tv'");
      const tmdb = new TmdbClient(tmdbKey, String(cfg?.language || 'zh-CN'));
      result.checked = rows.length;
      if (rows.length > 0) result.nextAfterId = String(rows[rows.length - 1].id ?? afterId);
      result.done = rows.length < limit;
      await runPool(rows, concurrency, async (row) => {
        const id = String(row.id ?? '');
        if (!id) return;
        const hasExpected = row.expected_seasons_json !== null && row.expected_seasons_json !== undefined && String(row.expected_seasons_json).trim() !== '';
        if (!force && hasExpected) {
          result.skipped++;
          return;
        }
        const tid = String(row.tmdb_id ?? '').trim();
        if (!/^\d+$/.test(tid)) {
          result.failed++;
          result.failedIds.push(id);
          return;
        }
        if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
        try {
          const details = await tmdb.getTv(Number(tid));
          const expected = normalizeExpectedSeasons(details.seasons);
          upd.run(expectedSeasonsJson(expected), id);
          result.synced++;
        } catch {
          result.failed++;
          result.failedIds.push(id);
        }
      });
      result.ok = true;
      return result;
    } finally {
      db.close();
    }
  } catch (e) {
    result.error = errMsg(e);
    return result;
  }
}
