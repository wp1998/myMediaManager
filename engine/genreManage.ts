import { AppDb } from './db';
import { DEFAULT_GENRE_MAP } from './genres';

export interface GenreManageConfig {
  dataDir: string;
  action?: string;
  original?: unknown;
  name?: unknown;
}

export interface GenreManageResult {
  ok: boolean;
  action?: string;
  error?: string;
  code?: string;
  initialized?: boolean;
  mappings?: Array<{
    original: string;
    name: string;
    defaultName: string | null;
    source: 'builtin' | 'overridden' | 'custom';
    updatedAt: string | null;
  }>;
  genres?: Array<{ name: string; count: number; movieCount: number; tvCount: number }>;
  stats?: {
    mappingCount: number;
    defaultCount: number;
    builtinCount: number;
    overriddenCount: number;
    customCount: number;
    mappedNameCount: number;
    libraryTypeCount: number;
  };
  mapping?: {
    original: string;
    name: string;
    defaultName: string | null;
    source: 'builtin' | 'overridden' | 'custom';
    updatedAt: string | null;
  };
}

class GenreError extends Error {
  code: string;
  constructor(message: string, code = 'bad_request') {
    super(message);
    this.name = 'GenreError';
    this.code = code;
  }
}

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const DEFAULT_BY_LOWER = (() => {
  const m = new Map<string, { original: string; name: string }>();
  for (const [original, name] of Object.entries(DEFAULT_GENRE_MAP)) {
    m.set(original.trim().toLowerCase(), { original: original.trim(), name });
  }
  return m;
})();

function cleanText(value: unknown, label: string, maxLen: number): string {
  if (typeof value !== 'string') throw new GenreError(label + '必须是字符串', 'bad_text');
  const s = value.trim();
  if (!s) throw new GenreError(label + '不能为空', 'bad_text');
  if (s.length > maxLen) throw new GenreError(label + '过长（最多 ' + maxLen + ' 个字符）', 'bad_text');
  if (/[\u0000-\u001f\u007f]/.test(s)) throw new GenreError(label + '不能包含换行或控制字符', 'bad_text');
  return s;
}

function cleanOriginal(value: unknown): string {
  return cleanText(value, '原类型名', 120);
}

function cleanName(value: unknown): string {
  const s = cleanText(value, '中文类型名', 40);
  if (/[\/\\<>]/.test(s)) throw new GenreError('中文类型名不能包含 / \\ < > 字符', 'bad_text');
  return s;
}

function mappingView(rowOriginal: string, rowName: string, updatedAt: string | null) {
  const def = DEFAULT_BY_LOWER.get(rowOriginal.trim().toLowerCase());
  if (def) {
    const name = rowName || def.name;
    return {
      original: rowOriginal.trim(),
      name,
      defaultName: def.name,
      source: (name === def.name ? 'builtin' : 'overridden') as 'builtin' | 'overridden',
      updatedAt,
    };
  }
  return {
    original: rowOriginal.trim(),
    name: rowName,
    defaultName: null,
    source: 'custom' as const,
    updatedAt,
  };
}

function buildList(db: AppDb): GenreManageResult {
  const raw = db.raw;
  let rows: Array<{ original_name?: unknown; name?: unknown; updated_at?: unknown }> = [];
  let hasMapTable = true;
  try {
    rows = raw.prepare('SELECT original_name, name, updated_at FROM genre_map').all() as typeof rows;
  } catch {
    hasMapTable = false;
  }
  const dbByLower = new Map<string, { original: string; name: string; updatedAt: string | null }>();
  for (const r of rows) {
    const original = String(r.original_name ?? '').trim();
    const name = String(r.name ?? '').trim();
    if (!original || !name) continue;
    const key = original.toLowerCase();
    if (!dbByLower.has(key)) {
      dbByLower.set(key, {
        original,
        name,
        updatedAt: typeof r.updated_at === 'string' && r.updated_at ? r.updated_at : null,
      });
    }
  }
  const mappings: NonNullable<GenreManageResult['mappings']> = [];
  const seen = new Set<string>();
  for (const [key, def] of DEFAULT_BY_LOWER) {
    const row = dbByLower.get(key);
    if (row) {
      mappings.push(mappingView(row.original, row.name, row.updatedAt));
    } else {
      mappings.push({
        original: def.original,
        name: def.name,
        defaultName: def.name,
        source: 'builtin',
        updatedAt: null,
      });
    }
    seen.add(key);
  }
  for (const [key, row] of dbByLower) {
    if (seen.has(key)) continue;
    mappings.push(mappingView(row.original, row.name, row.updatedAt));
  }
  mappings.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') || a.original.localeCompare(b.original));

  let genres: NonNullable<GenreManageResult['genres']> = [];
  try {
    const genreRows = raw
      .prepare(
        "SELECT g.name AS name, COUNT(ig.item_id) AS c, " +
          "COALESCE(SUM(CASE WHEN i.type = 'movie' THEN 1 ELSE 0 END), 0) AS mc, " +
          "COALESCE(SUM(CASE WHEN i.type = 'tv' THEN 1 ELSE 0 END), 0) AS tc " +
          'FROM genres g LEFT JOIN item_genres ig ON ig.genre_id = g.id LEFT JOIN items i ON i.id = ig.item_id ' +
          'GROUP BY g.id ORDER BY c DESC, g.name ASC',
      )
      .all() as Array<{ name?: unknown; c?: unknown; mc?: unknown; tc?: unknown }>;
    genres = genreRows
      .map((r) => ({
        name: String(r.name ?? '').trim(),
        count: Number(r.c || 0),
        movieCount: Number(r.mc || 0),
        tvCount: Number(r.tc || 0),
      }))
      .filter((g) => g.name !== '');
  } catch {
    genres = [];
  }
  const mappedNames = new Set(mappings.map((m) => m.name));
  const stats = {
    mappingCount: mappings.length,
    defaultCount: Object.keys(DEFAULT_GENRE_MAP).length,
    builtinCount: mappings.filter((m) => m.source === 'builtin').length,
    overriddenCount: mappings.filter((m) => m.source === 'overridden').length,
    customCount: mappings.filter((m) => m.source === 'custom').length,
    mappedNameCount: mappedNames.size,
    libraryTypeCount: genres.length,
  };
  return { ok: true, action: 'list', initialized: hasMapTable, mappings, genres, stats };
}

function findRow(db: AppDb, original: string): { original_name: string; name: string; updated_at?: string | null } | undefined {
  const rows = db.raw.prepare('SELECT original_name, name, updated_at FROM genre_map').all() as Array<{
    original_name?: unknown;
    name?: unknown;
    updated_at?: unknown;
  }>;
  const target = original.trim().toLowerCase();
  for (const r of rows) {
    const o = String(r.original_name ?? '');
    if (o.trim().toLowerCase() === target) {
      return {
        original_name: o,
        name: String(r.name ?? ''),
        updated_at: typeof r.updated_at === 'string' ? r.updated_at : null,
      };
    }
  }
  return undefined;
}

export async function genreManageCommand(cfg: GenreManageConfig): Promise<GenreManageResult> {
  const action = typeof cfg.action === 'string' && cfg.action.trim() ? cfg.action.trim() : 'list';
  let db: AppDb | null = null;
  try {
    if (!cfg || !cfg.dataDir) throw new GenreError('缺少 dataDir', 'config');
    db = new AppDb(cfg.dataDir);
    if (action === 'list') return buildList(db);
    if (action === 'save') {
      const original = cleanOriginal(cfg.original);
      const name = cleanName(cfg.name);
      let existing: ReturnType<typeof findRow>;
      try {
        existing = findRow(db, original);
      } catch {
        throw new GenreError('类型映射表尚未初始化，请先运行扫描', 'no_table');
      }
      const now = new Date().toISOString();
      if (existing) {
        if (existing.original_name.trim() !== original) {
          throw new GenreError(
            '原类型「' + existing.original_name.trim() + '」已存在映射，请直接编辑该条映射（原类型名不区分大小写）',
            'duplicate_original',
          );
        }
        db.raw.prepare('UPDATE genre_map SET name = ?, updated_at = ? WHERE original_name = ?').run(name, now, existing.original_name);
        return { ok: true, action: 'save', mapping: mappingView(existing.original_name, name, now) };
      }
      db.raw.prepare('INSERT INTO genre_map(original_name, name, updated_at) VALUES (?, ?, ?)').run(original, name, now);
      return { ok: true, action: 'save', mapping: mappingView(original, name, now) };
    }
    if (action === 'delete') {
      const original = cleanOriginal(cfg.original);
      const existing = findRow(db, original);
      if (!existing) throw new GenreError('未找到要删除的映射：' + original, 'not_found');
      if (DEFAULT_BY_LOWER.has(existing.original_name.trim().toLowerCase())) {
        throw new GenreError('内置映射不能删除，可修改映射或恢复默认', 'builtin_protected');
      }
      db.raw.prepare('DELETE FROM genre_map WHERE original_name = ?').run(existing.original_name);
      return { ok: true, action: 'delete', mapping: mappingView(existing.original_name, existing.name, existing.updated_at || null) };
    }
    if (action === 'reset') {
      const original = cleanOriginal(cfg.original);
      const key = original.trim().toLowerCase();
      const def = DEFAULT_BY_LOWER.get(key);
      if (!def) throw new GenreError('不是内置映射，无法恢复默认：' + original, 'not_builtin');
      const existing = findRow(db, original);
      const now = new Date().toISOString();
      if (existing) {
        db.raw.prepare('UPDATE genre_map SET name = ?, updated_at = ? WHERE original_name = ?').run(def.name, now, existing.original_name);
        return { ok: true, action: 'reset', mapping: mappingView(existing.original_name, def.name, now) };
      }
      db.raw.prepare('INSERT INTO genre_map(original_name, name, updated_at) VALUES (?, ?, ?)').run(def.original, def.name, now);
      return { ok: true, action: 'reset', mapping: mappingView(def.original, def.name, now) };
    }
    throw new GenreError('未知类型管理操作：' + action, 'bad_action');
  } catch (e) {
    return {
      ok: false,
      action,
      error: errMsg(e),
      ...(e instanceof GenreError ? { code: e.code } : {}),
    };
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }
}
