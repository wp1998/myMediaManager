import { AppDb } from './db';
import { TmdbClient } from './tmdb';
import { errMsg } from './util';

export interface CompaniesBackfillConfig {
  dataDir?: string;
  tmdbKey?: string;
  language?: string;
  limit?: number | string;
  afterId?: string;
  force?: boolean;
  concurrency?: number;
  requestDelayMs?: number;
}

export interface CompaniesBackfillResult {
  ok: boolean;
  action: string;
  moviesBackfilled: number;
  tvChecked: number;
  tvSynced: number;
  tvSkipped: number;
  tvFailed: number;
  failedIds: string[];
  nextAfterId: string;
  done: boolean;
  error?: string;
}

function uniqueNames(list: Array<{ name?: string | null }> | null | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list || []) {
    const name = String(item && item.name ? item.name : '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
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
 * 回填 items.production_companies / items.networks：
 * - 电影：从 extra_json.studios（NFO <studio> 即 TMDB production_companies）迁移，无需 TMDB 请求；
 * - 电视剧：按 id 游标分批调用 TMDB getTv，分别写入 production_companies 与 networks（仅写数据库，不改媒体/NFO）。
 */
export async function companiesBackfillCommand(cfg: CompaniesBackfillConfig): Promise<CompaniesBackfillResult> {
  const action = 'companies-backfill';
  const result: CompaniesBackfillResult = {
    ok: false,
    action,
    moviesBackfilled: 0,
    tvChecked: 0,
    tvSynced: 0,
    tvSkipped: 0,
    tvFailed: 0,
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
    const delayMs = Math.max(0, Number(cfg?.requestDelayMs ?? 120));
    const db = new AppDb(dataDir);
    try {
      const now = new Date().toISOString();
      // 电影：从 extra_json.studios 回填（仅缺失或强制时）
      const movieRows = db.raw
        .prepare("SELECT id, extra_json, production_companies, networks FROM items WHERE type = 'movie'")
        .all() as Array<{ id?: unknown; extra_json?: unknown; production_companies?: unknown; networks?: unknown }>;
      const updMovie = db.raw.prepare('UPDATE items SET production_companies = ?, networks = ? WHERE id = ?');
      for (const row of movieRows) {
        const id = String(row.id ?? '');
        if (!id) continue;
        const hasCompanies = row.production_companies !== null && row.production_companies !== undefined;
        const hasNetworks = row.networks !== null && row.networks !== undefined;
        if (!force && hasCompanies && hasNetworks) continue;
        let studios: string[] = [];
        try {
          const extra = JSON.parse(String(row.extra_json ?? '{}')) as { studios?: unknown };
          if (Array.isArray(extra.studios)) studios = uniqueNames(extra.studios.map((x) => ({ name: String(x ?? '') })));
        } catch {
          studios = [];
        }
        updMovie.run(JSON.stringify(studios), '[]', id);
        result.moviesBackfilled++;
      }

      // 电视剧：按 id 游标分批调用 TMDB getTv
      const tvRows = db.raw
        .prepare(
          "SELECT id, tmdb_id, production_companies, networks FROM items WHERE type = 'tv' AND id > ? ORDER BY id ASC LIMIT ?",
        )
        .all(afterId, limit) as Array<{ id?: unknown; tmdb_id?: unknown; production_companies?: unknown; networks?: unknown }>;
      const updTv = db.raw.prepare('UPDATE items SET production_companies = ?, networks = ? WHERE id = ?');
      const tmdb = new TmdbClient(tmdbKey, String(cfg?.language || 'zh-CN'));
      result.tvChecked = tvRows.length;
      if (tvRows.length > 0) result.nextAfterId = String(tvRows[tvRows.length - 1].id ?? afterId);
      result.done = tvRows.length < limit;
      await runPool(tvRows, concurrency, async (row) => {
        const id = String(row.id ?? '');
        if (!id) return;
        const hasCompanies = row.production_companies !== null && row.production_companies !== undefined;
        const hasNetworks = row.networks !== null && row.networks !== undefined;
        if (!force && hasCompanies && hasNetworks) {
          result.tvSkipped++;
          return;
        }
        const tid = String(row.tmdb_id ?? '').trim();
        if (!/^\d+$/.test(tid)) {
          result.tvFailed++;
          result.failedIds.push(id);
          return;
        }
        if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
        try {
          const details = await tmdb.getTv(Number(tid));
          const companies = uniqueNames(details.production_companies);
          const networks = uniqueNames(details.networks);
          updTv.run(JSON.stringify(companies), JSON.stringify(networks), id);
          result.tvSynced++;
        } catch {
          result.tvFailed++;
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
