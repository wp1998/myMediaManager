import type { DatabaseSync } from 'node:sqlite';

/**
 * 标准类型中文映射（原类型名 -> 中文类型名）。
 * 同时用于：
 *  - 迁移/扫描时把旧 NFO / TMDB 的原始类型名统一为中文规范名；
 *  - 生成 NFO 时写入中文规范类型；
 *  - 网页展示、筛选、FTS 检索均使用中文规范类型。
 */
export const DEFAULT_GENRE_MAP: Record<string, string> = {
  // 电影 & 剧集通用
  'Action': '动作',
  'Adventure': '冒险',
  'Animation': '动画',
  'Comedy': '喜剧',
  'Crime': '犯罪',
  'Documentary': '纪录片',
  'Drama': '剧情',
  'Family': '家庭',
  'Fantasy': '奇幻',
  'History': '历史',
  'Horror': '恐怖',
  'Music': '音乐',
  'Mystery': '悬疑',
  'Romance': '爱情',
  'Science Fiction': '科幻',
  'Sci-Fi': '科幻',
  'TV Movie': '电视电影',
  'Thriller': '惊悚',
  'War': '战争',
  'Western': '西部',
  // 剧集常见
  'Action & Adventure': '动作冒险',
  'Sci-Fi & Fantasy': '科幻奇幻',
  'Kids': '儿童',
  'News': '新闻',
  'Reality': '真人秀',
  'Reality TV': '真人秀',
  'Soap': '肥皂剧',
  'Talk': '脱口秀',
  'War & Politics': '战争与政治',
  // 兼容旧库/第三方刮削器可能出现的别名
  'Film-Noir': '黑色电影',
  'Film Noir': '黑色电影',
  'Game Show': '游戏节目',
  'Short': '短片',
  'Sport': '体育',
  'Musical': '歌舞',
  'Biography': '传记',
  'Adult': '成人',
};

export type GenreMap = Map<string, string>;

function buildDefaultGenreMap(): GenreMap {
  const map: GenreMap = new Map();
  for (const [original, zh] of Object.entries(DEFAULT_GENRE_MAP)) {
    map.set(original.trim().toLowerCase(), zh);
  }
  return map;
}

const DEFAULT_MAP = buildDefaultGenreMap();

/** 从 genres/genre_map 表加载映射（数据库映射优先，缺省回退内置标准映射） */
export function loadGenreMap(raw: Pick<DatabaseSync, 'prepare'> | null | undefined): GenreMap {
  const map = new Map(DEFAULT_MAP);
  if (!raw) return map;
  try {
    const rows = raw.prepare('SELECT original_name, name FROM genre_map').all() as Array<{ original_name?: unknown; name?: unknown }>;
    for (const row of rows) {
      const original = String(row.original_name ?? '').trim();
      const zh = String(row.name ?? '').trim();
      if (original && zh) map.set(original.toLowerCase(), zh);
    }
  } catch {
    // genre_map 尚未创建时使用内置映射
  }
  return map;
}

/** 单个类型名规范化为中文规范类型（未知类型保持原样） */
export function translateGenre(name: string, map?: GenreMap | null): string {
  const text = String(name ?? '').trim();
  if (!text) return '';
  return (map || DEFAULT_MAP).get(text.toLowerCase()) || text;
}

/** 规范化并去重一组类型名 */
export function translateGenres(names: Iterable<string> | null | undefined, map?: GenreMap | null): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of names || []) {
    const zh = translateGenre(raw, map);
    if (!zh) continue;
    const key = zh.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(zh);
  }
  return out;
}
