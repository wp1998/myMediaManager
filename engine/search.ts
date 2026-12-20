import { AppDb } from './db';

const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
const CJK_RUN_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]+/g;

/** 为 FTS5(unicode61) 预处理：CJK 逐字加空格，这样任意中文子串都能用短语查询命中 */
export function tokenizeField(input: string): string {
  if (!input) return '';
  const norm = input.normalize('NFKC').toLowerCase();
  let out = '';
  for (const ch of norm) {
    if (CJK_RE.test(ch)) out += ' ' + ch + ' ';
    else out += ch;
  }
  return out.replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** 由用户输入构造安全的 FTS5 MATCH 表达式 */
export function buildMatchQuery(raw: string): string {
  const norm = raw.normalize('NFKC').toLowerCase().trim();
  if (!norm) return '';
  const terms: string[] = [];
  // 1) CJK 连续段 → 短语（逐字 token，保证连续匹配）
  const cjkRuns = norm.match(CJK_RUN_RE) || [];
  for (const run of cjkRuns) {
    const chars = [...run].join(' ');
    terms.push('"' + chars.replace(/"/g, '') + '"');
  }
  // 2) 其余部分拆出字母数字词 → 前缀匹配
  const rest = norm.replace(CJK_RUN_RE, ' ');
  const words = rest.match(/[a-z0-9]+/g) || [];
  for (const w of words) terms.push(w + '*');
  // 去重
  const seen = new Set<string>();
  const uniq = terms.filter((t) => {
    if (seen.has(t)) return false;
    seen.add(t);
    return true;
  });
  return uniq.join(' AND ');
}

export interface SearchConfig {
  dataDir: string;
  query?: string;
  q?: string;
  limit?: number;
}

export interface SearchResponse {
  ok: boolean;
  query: string;
  match: string;
  total: number;
  items: Array<Record<string, unknown>>;
  episodes: Array<Record<string, unknown>>;
  error?: string;
}

export function searchCommand(cfg: SearchConfig): SearchResponse {
  const rawQuery = (cfg.query ?? cfg.q ?? '').toString();
  const limit = Math.max(1, Math.min(100, Number(cfg.limit) || 30));
  const match = buildMatchQuery(rawQuery);
  const empty: SearchResponse = { ok: true, query: rawQuery, match, total: 0, items: [], episodes: [] };
  if (!match) return empty;
  const db = new AppDb(cfg.dataDir);
  try {
    const rows = db.raw
      .prepare(
        'SELECT doc_id, doc_type, parent_id, bm25(search_fts, 0, 0, 0, 12.0, 8.0, 2.0, 1.0, 1.0) AS score FROM search_fts WHERE search_fts MATCH ? ORDER BY score LIMIT ?',
      )
      .all(match, Math.min(600, limit * 6)) as Array<{ doc_id: string; doc_type: string; parent_id: string | null; score: number }>;

    const itemIds = rows.filter((r) => r.doc_type === 'item').map((r) => r.doc_id);
    const epIds = rows.filter((r) => r.doc_type === 'episode').map((r) => r.doc_id);

    const itemMap = new Map<string, Record<string, unknown>>();
    if (itemIds.length > 0) {
      const ph = itemIds.map(() => '?').join(',');
      const stmt = db.raw.prepare(
        `SELECT i.id, i.type, i.title, i.original_title, i.year, i.rating, i.votes,
                i.tmdb_rating, i.tmdb_votes, i.imdb_rating, i.imdb_votes, i.state,
                i.poster_path, i.poster_path IS NOT NULL AS has_poster, i.episode_count, i.season_count,
                (SELECT GROUP_CONCAT(g.name, ' / ') FROM item_genres ig JOIN genres g ON g.id = ig.genre_id WHERE ig.item_id = i.id) AS genres
         FROM items i WHERE i.id IN (${ph})`,
      );
      for (const row of stmt.all(...itemIds) as Array<Record<string, unknown>>) {
        itemMap.set(String(row.id), {
          id: row.id,
          type: row.type,
          title: row.title,
          original_title: row.original_title,
          year: row.year,
          rating: row.rating,
          votes: row.votes,
          tmdb_rating: row.tmdb_rating,
          tmdb_votes: row.tmdb_votes,
          imdb_rating: row.imdb_rating,
          imdb_votes: row.imdb_votes,
          state: row.state,
          poster_path: row.poster_path,
          has_poster: Number(row.has_poster) === 1,
          episode_count: row.episode_count,
          season_count: row.season_count,
          genres: typeof row.genres === 'string' && row.genres ? String(row.genres).split(' / ') : [],
        });
      }
    }

    const epMap = new Map<string, Record<string, unknown>>();
    if (epIds.length > 0) {
      const ph = epIds.map(() => '?').join(',');
      const stmt = db.raw.prepare(
        `SELECT e.id, e.show_id, e.season, e.episode, e.title, e.original_title, e.air_date, e.runtime, e.rating,
                e.tmdb_rating, e.tmdb_votes, e.imdb_rating, e.imdb_votes,
                e.state, e.resolution, e.image_path IS NOT NULL AS has_image,
                s.title AS show_title, s.year AS show_year, s.poster_path IS NOT NULL AS show_has_poster,
                substr(COALESCE(e.overview, ''), 1, 220) AS overview
         FROM episodes e JOIN items s ON s.id = e.show_id WHERE e.id IN (${ph})`,
      );
      for (const row of stmt.all(...epIds) as Array<Record<string, unknown>>) {
        epMap.set(String(row.id), {
          id: row.id,
          show_id: row.show_id,
          show_title: row.show_title,
          show_year: row.show_year,
          show_has_poster: Number(row.show_has_poster) === 1,
          season: row.season,
          episode: row.episode,
          title: row.title,
          original_title: row.original_title,
          air_date: row.air_date,
          runtime: row.runtime,
          rating: row.rating,
          tmdb_rating: row.tmdb_rating,
          tmdb_votes: row.tmdb_votes,
          imdb_rating: row.imdb_rating,
          imdb_votes: row.imdb_votes,
          state: row.state,
          resolution: row.resolution,
          has_image: Number(row.has_image) === 1,
          overview: row.overview,
        });
      }
    }

    const items: Array<Record<string, unknown>> = [];
    const episodes: Array<Record<string, unknown>> = [];
    for (const r of rows) {
      if (r.doc_type === 'item') {
        const it = itemMap.get(r.doc_id);
        if (it && items.length < limit) items.push(it);
      } else if (r.doc_type === 'episode') {
        const ep = epMap.get(r.doc_id);
        if (ep && episodes.length < limit) episodes.push(ep);
      }
    }
    return { ok: true, query: rawQuery, match, total: items.length + episodes.length, items, episodes };
  } catch (e) {
    return {
      ok: false,
      query: rawQuery,
      match,
      total: 0,
      items: [],
      episodes: [],
      error: e instanceof Error ? e.message : String(e),
    };
  } finally {
    db.close();
  }
}
