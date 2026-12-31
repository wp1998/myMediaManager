import { promises as fs } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { AppDb } from './db';
import { TmdbClient, tmdbImageUrl } from './tmdb';
import { probeMedia } from './media';
import { parseEpisodeNfo, parseMovieNfo, parseShowNfo } from './nfo-parse';
import { buildEpisodeNfo, buildMovieNfo, buildTvShowNfo, extractFileInfo, injectFileInfo, validateNfoXml } from './nfo';
import { loadGenreMap } from './genres';
import { pruneCollectionsByLibrary } from './collections';
import { normalizeExpectedSeasons, writeExpectedSeasonsById, writeExpectedSeasonsByDir } from './tvSeasons';
import type { ExpectedSeason } from './tvSeasons';
import {
  copyFileAtomic,
  ensureDir,
  errMsg,
  pathExists,
  shortId,
  timestamp,
  writeFileAtomic,
} from './util';
import { parseSeasonDirName } from './seasonDir';

/**
 * 待整理项人工管理：
 * - inspect：只读列出待整理目录 / 文件树
 * - rename：手动重命名影视目录与其中的文件/子目录（仅名称，不跨目录移动）
 * - tmdb_search / rebuild_nfo：查询 TMDB 并重建 NFO（覆盖前备份）
 * - delete_dir：按确认名称删除单个顶层影视目录
 *
 * 所有路径都由 pending_items.id 推导并在 Node 侧再次校验必须位于配置的媒体根目录内。
 */

const VIDEO_EXTS = new Set(['.mkv', '.mp4', '.avi', '.ts', '.m2ts', '.mov', '.wmv', '.flv', '.webm', '.rmvb', '.rm']);
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp']);
const SUBTITLE_EXTS = new Set(['.srt', '.ass', '.ssa', '.sub', '.vtt']);
const META_EXTS = new Set(['.nfo', '.xml']);

/** 白名单内文件（视频 / NFO / 图片 / 字幕 / 主题曲 / xml 元数据）不允许在待整理清理中删除 */
function isWhitelistedFile(name: string): boolean {
  const lower = name.toLowerCase();
  const ext = path.extname(lower);
  if (VIDEO_EXTS.has(ext) || IMAGE_EXTS.has(ext) || SUBTITLE_EXTS.has(ext) || META_EXTS.has(ext)) return true;
  if (/^theme\.(mp3|flac|m4a|aac|ogg|opus|wav)$/.test(lower)) return true;
  return false;
}
const SKIP_NAMES = new Set(['@eaDir', '#recycle', '$RECYCLE.BIN', 'System Volume Information', '__mm_p0_test__']);
const MAX_ENTRIES = 4000;
const MAX_DEPTH = 6;

export interface ManageConfig {
  action?: string;
  dataDir: string;
  roots: { movie?: string; tv?: string };
  mediaRoots?: { movie?: string[]; tv?: string[] };
  tmdbKey?: string;
  language?: string;
  pendingId?: number | string;
  dirName?: string;
  renames?: Array<{ from?: unknown; to?: unknown }>;
  deletes?: unknown;
  query?: string;
  year?: number | string | null;
  tmdbId?: number | string;
  confirm?: string;
  itemId?: string;
  kind?: string;
  tmdbPath?: string;
  localName?: string;
  season?: number | string;
  episodeId?: string;
  tmdbSeason?: number | string;
  tmdbEpisode?: number | string;
  url?: string;
  source?: string;
  dir?: string;
  uploadPath?: string;
  uploadName?: string;
  /** 重选刮削指定内容：元数据字段（title/year/rating/...）、credits、poster、fanart、seasonPosters；兼容旧值 basic */
  parts?: unknown;
  /** 待整理刮削时，同 TMDB 已在库仍要作为单独条目继续（需前端明确确认后传 true） */
  allowExisting?: boolean;
}

export interface ManageResult {
  ok: boolean;
  action: string;
  error?: string;
  code?: string;
  [key: string]: unknown;
}

class ManageError extends Error {
  code: string;
  constructor(message: string, code = 'bad_request') {
    super(message);
    this.name = 'ManageError';
    this.code = code;
  }
}

const nowIso = (): string => new Date().toISOString();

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

const RESCRAPE_META_MOVIE = ['title', 'year', 'rating', 'plot', 'tagline', 'runtime', 'genres', 'countries', 'companies', 'status', 'ids'] as const;
const RESCRAPE_META_TV = ['title', 'year', 'rating', 'plot', 'tagline', 'mpaa', 'genres', 'countries', 'companies', 'status', 'ids'] as const;
const RESCRAPE_PARTS_MOVIE = [...RESCRAPE_META_MOVIE, 'credits', 'poster', 'fanart'] as const;
const RESCRAPE_PARTS_TV = [...RESCRAPE_META_TV, 'credits', 'poster', 'fanart', 'seasonPosters'] as const;
type RescrapePartMovie = (typeof RESCRAPE_PARTS_MOVIE)[number];
type RescrapePartTv = (typeof RESCRAPE_PARTS_TV)[number];
type RescrapePart = RescrapePartMovie | RescrapePartTv;

function resolveRescrapeParts(raw: unknown, mediaType: 'movie' | 'tv'): Set<RescrapePart> {
  const applicable: string[] = mediaType === 'tv' ? [...RESCRAPE_PARTS_TV] : [...RESCRAPE_PARTS_MOVIE];
  const metaFields: readonly string[] = mediaType === 'tv' ? RESCRAPE_META_TV : RESCRAPE_META_MOVIE;
  if (raw === undefined || raw === null) return new Set(applicable as RescrapePart[]);
  if (!Array.isArray(raw)) throw new ManageError('parts 必须是数组', 'bad_parts');
  const chosen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const v = item.trim();
    if (!v) continue;
    if (v === 'basic') {
      // 兼容旧调用：basic 等价于全部元数据字段
      for (const m of metaFields) chosen.add(m);
    } else if (applicable.includes(v)) {
      chosen.add(v);
    }
  }
  if (chosen.size === 0) throw new ManageError('请至少选择一项要刮削的内容', 'bad_parts');
  const ordered = new Set<RescrapePart>();
  for (const p of applicable) {
    if (chosen.has(p)) ordered.add(p as RescrapePart);
  }
  return ordered;
}

const RESCRAPE_IMAGE_PARTS = new Set(['poster', 'fanart', 'seasonPosters']);

function extractNfoPosterUrl(xml: string): string {
  const m = /<thumb[^>]*\baspect=["']poster["'][^>]*>([\s\S]*?)<\/thumb>/i.exec(xml);
  return m ? m[1].trim() : '';
}

function extractNfoFanartUrl(xml: string): string {
  const m = /<fanart[^>]*>[\s\S]*?<thumb[^>]*>([\s\S]*?)<\/thumb>[\s\S]*?<\/fanart>/i.exec(xml);
  return m ? m[1].trim() : '';
}

function updateItemCompaniesById(db: AppDb, itemId: string, companies: string[], networks: string[]): void {
  try {
    db.raw
      .prepare('UPDATE items SET production_companies = ?, networks = ? WHERE id = ?')
      .run(JSON.stringify(companies), JSON.stringify(networks), itemId);
  } catch {
    // items 新列尚未迁移时忽略
  }
}

function updateItemCompaniesByDir(db: AppDb, dir: string, type: 'movie' | 'tv', companies: string[], networks: string[]): void {
  try {
    db.raw
      .prepare('UPDATE items SET production_companies = ?, networks = ? WHERE folder_path = ? AND type = ?')
      .run(JSON.stringify(companies), JSON.stringify(networks), dir, type);
  } catch {
    // ignore
  }
}

function isSkippedName(name: string): boolean {
  return name.startsWith('.') || SKIP_NAMES.has(name);
}

function isStrictlyInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function isInsideOrEqual(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function likePrefix(dir: string): string {
  return (dir + path.sep).replace(/[\\%_]/g, '\\$&') + '%';
}

type PendingRow = {
  id: number;
  source_path: string;
  guessed_type: string;
  title: string | null;
  year: number | null;
  season: number | null;
  episode: number | null;
  show_hint: string | null;
  confidence: number;
  reason: string | null;
  status: string;
  created_at?: string;
  updated_at?: string;
};

function pendingRow(db: AppDb, rawId: unknown): PendingRow {
  const id = Number(rawId);
  if (!Number.isFinite(id) || id <= 0 || Math.trunc(id) !== id) {
    throw new ManageError('缺少有效的待整理项 id', 'bad_id');
  }
  const row = db.raw.prepare('SELECT * FROM pending_items WHERE id = ?').get(id) as PendingRow | undefined;
  if (!row) throw new ManageError('未找到待整理项（可能已被重新扫描清除）', 'not_found');
  return row;
}

interface RootInfo {
  kind: 'movie' | 'tv';
  root: string;
}

/** 某类型全部根目录原始路径（mediaRoots 多目录优先，回退单根） */
function allRootPaths(cfg: ManageConfig, kind: 'movie' | 'tv'): string[] {
  const list = cfg.mediaRoots?.[kind];
  const raw = Array.isArray(list) && list.length > 0 ? list : cfg.roots?.[kind] ? [cfg.roots[kind] as string] : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    const resolved = path.resolve(String(r || '').trim());
    if (!String(r || '').trim() || seen.has(resolved)) continue;
    seen.add(resolved);
    out.push(String(r).trim());
  }
  return out;
}

async function realRoots(cfg: ManageConfig): Promise<RootInfo[]> {
  const out: RootInfo[] = [];
  for (const kind of ['movie', 'tv'] as const) {
    for (const raw of allRootPaths(cfg, kind)) {
      try {
        const real = await fs.realpath(raw);
        if (!out.some((r) => r.kind === kind && r.root === real)) out.push({ kind, root: real });
      } catch {
        // 根目录不存在时忽略
      }
    }
  }
  return out;
}

/** 找到包含给定真实路径的电视剧根目录（多目录时按包含关系选择） */
async function findTvRootFor(cfg: ManageConfig, realPath: string): Promise<string> {
  const candidates = allRootPaths(cfg, 'tv');
  let fallback = candidates.length > 0 ? path.resolve(candidates[0]) : '';
  for (const raw of candidates) {
    let real = path.resolve(raw);
    try {
      real = await fs.realpath(raw);
    } catch {
      // 根目录不可解析时按原路径比较
    }
    if (!fallback) fallback = real;
    const rel = path.relative(real, realPath);
    if (rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)) return real;
  }
  return fallback;
}

interface ResolvedPending {
  path: string;
  kind: 'dir' | 'file';
  root: string;
  rootKind: 'movie' | 'tv';
}

async function resolvePendingPath(cfg: ManageConfig, row: PendingRow): Promise<ResolvedPending> {
  const raw = String(row.source_path || '').trim();
  if (!raw) throw new ManageError('待整理项路径为空', 'bad_path');
  let lst;
  try {
    lst = await fs.lstat(raw);
  } catch {
    throw new ManageError('待整理路径不存在或无法访问：' + raw, 'not_found');
  }
  if (lst.isSymbolicLink()) throw new ManageError('拒绝操作符号链接：' + raw, 'unsafe_path');
  const real = await fs.realpath(raw);
  const roots = await realRoots(cfg);
  const match = roots.find((r) => isStrictlyInside(r.root, real));
  if (!match) throw new ManageError('路径不在配置的媒体根目录内：' + raw, 'outside_root');
  const kind = lst.isDirectory() ? 'dir' : lst.isFile() ? 'file' : 'other';
  if (kind === 'other') throw new ManageError('不支持的路径类型：' + raw, 'unsupported_path');
  return { path: real, kind, root: match.root, rootKind: match.kind };
}

function validateNewName(value: unknown, label = '名称'): string {
  if (typeof value !== 'string') throw new ManageError(label + '必须是字符串', 'bad_name');
  const s = value;
  if (s === '') throw new ManageError(label + '不能为空', 'bad_name');
  if (s !== s.trim()) throw new ManageError(label + '不能以空白开头或结尾', 'bad_name');
  if (s === '.' || s === '..') throw new ManageError(label + '不能为 . 或 ..', 'bad_name');
  if (/[\/\\\u0000-\u001f\u007f]/.test(s)) {
    throw new ManageError(label + '包含非法字符（路径分隔符或控制字符）', 'bad_name');
  }
  if (/[<>:"|?*]/.test(s)) {
    throw new ManageError(label + '包含非法字符（<>:"|?*）', 'bad_name');
  }
  if (s.startsWith('.')) throw new ManageError(label + '不能以 . 开头（隐藏名称）', 'bad_name');
  if (Buffer.byteLength(s, 'utf8') > 255) throw new ManageError(label + '过长（超过 255 字节）', 'bad_name');
  return s;
}

interface InspectEntry {
  rel: string;
  name: string;
  parent: string;
  kind: 'file' | 'dir' | 'other';
  size: number;
  editable: boolean;
  deletable: boolean;
}

async function listTree(rootDir: string): Promise<{
  entries: InspectEntry[];
  totals: { files: number; dirs: number; size: number };
  hasVideo: boolean;
  truncated: boolean;
}> {
  const entries: InspectEntry[] = [];
  let totalFiles = 0;
  let totalDirs = 0;
  let totalSize = 0;
  let hasVideo = false;
  let truncated = false;

  async function walk(dir: string, relDir: string, depth: number): Promise<void> {
    let ents;
    try {
      ents = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    ents.sort(
      (a, b) =>
        Number(b.isDirectory()) - Number(a.isDirectory()) ||
        a.name.localeCompare(b.name, 'zh-CN'),
    );
    for (const ent of ents) {
      if (isSkippedName(ent.name)) continue;
      if (entries.length >= MAX_ENTRIES) {
        truncated = true;
        continue;
      }
      const full = path.join(dir, ent.name);
      const rel = relDir ? relDir + '/' + ent.name : ent.name;
      let kind: InspectEntry['kind'] = 'other';
      let size = 0;
      if (ent.isSymbolicLink()) {
        kind = 'other';
      } else if (ent.isDirectory()) {
        kind = 'dir';
        totalDirs++;
      } else if (ent.isFile()) {
        kind = 'file';
        try {
          size = (await fs.stat(full)).size;
        } catch {
          size = 0;
        }
        totalFiles++;
        totalSize += size;
        if (VIDEO_EXTS.has(path.extname(ent.name).toLowerCase())) hasVideo = true;
      }
      entries.push({ rel, name: ent.name, parent: relDir, kind, size, editable: kind !== 'other' && depth < MAX_DEPTH, deletable: kind === 'file' && !isWhitelistedFile(ent.name) });
      if (kind === 'dir' && depth + 1 < MAX_DEPTH) await walk(full, rel, depth + 1);
    }
  }

  await walk(rootDir, '', 0);
  return { entries, totals: { files: totalFiles, dirs: totalDirs, size: totalSize }, hasVideo, truncated };
}

function countIndexedDir(db: AppDb, dir: string): number {
  const like = likePrefix(dir);
  const a = db.raw
    .prepare("SELECT COUNT(*) AS c FROM items WHERE folder_path = ? OR folder_path LIKE ? ESCAPE '\\' OR video_path LIKE ? ESCAPE '\\'")
    .get(dir, like, like) as { c: number };
  const b = db.raw
    .prepare("SELECT COUNT(*) AS c FROM episodes WHERE video_path LIKE ? ESCAPE '\\'")
    .get(like) as { c: number };
  return Number(a.c || 0) + Number(b.c || 0);
}

const AUDIO_CODEC_NAMES: Record<string, string> = {
  aac: 'AAC',
  ac3: 'AC3',
  eac3: 'EAC3',
  dts: 'DTS',
  truehd: 'TrueHD',
  flac: 'FLAC',
  opus: 'Opus',
  mp3: 'MP3',
  vorbis: 'Vorbis',
  pcm: 'PCM',
  pcm_s16le: 'PCM',
  pcm_s24le: 'PCM',
};

function normalizeAudioCodec(raw: string | null | undefined): string {
  const k = String(raw || '').trim().toLowerCase();
  if (!k) return '';
  return AUDIO_CODEC_NAMES[k] || k.toUpperCase();
}

function resolutionFromHeight(height: number): string {
  if (height >= 2000) return '2160p';
  if (height >= 1000) return '1080p';
  if (height >= 700) return '720p';
  if (height >= 460) return '480p';
  if (height >= 340) return '360p';
  return height + 'p';
}

function parseNfoStreamInfo(xml: string): { resolution: string; audioCodec: string } {
  let resolution = '';
  let audioCodec = '';
  const sd = /<streamdetails>([\s\S]*?)<\/streamdetails>/i.exec(xml);
  if (!sd) return { resolution, audioCodec };
  const video = /<video>([\s\S]*?)<\/video>/i.exec(sd[1]);
  if (video) {
    const resTag = /<resolution>\s*(\d{3,4})\s*<\/resolution>/i.exec(video[1]);
    if (resTag) resolution = resTag[1] + 'p';
    else {
      const hTag = /<height>\s*(\d{2,5})\s*<\/height>/i.exec(video[1]);
      if (hTag) resolution = resolutionFromHeight(Number(hTag[1]));
    }
  }
  const audio = /<audio>([\s\S]*?)<\/audio>/i.exec(sd[1]);
  if (audio) {
    const codecTag = /<codec>\s*([^<\s]+)\s*<\/codec>/i.exec(audio[1]);
    if (codecTag) audioCodec = normalizeAudioCodec(codecTag[1]);
  }
  return { resolution, audioCodec };
}

async function buildMovieSuggestion(
  dir: string,
  row: PendingRow,
  entries: InspectEntry[],
): Promise<{
  suggestedDirName?: string;
  suggestedNames?: Record<string, string>;
  suggestedResolution?: string | null;
  suggestedAudioCodec?: string | null;
  suggestionError?: string;
}> {
  const title = String(row.title || '').trim();
  const year = row.year ? Number(row.year) : null;
  if (!title || !year) {
    return { suggestionError: '缺少片名或年份，无法自动填充，请手动输入。' };
  }
  const base = title + ' (' + year + ')';
  const top = entries.filter((e) => e.parent === '' && e.kind === 'file');
  const videos = top.filter((e) => VIDEO_EXTS.has(path.extname(e.name).toLowerCase()));
  if (videos.length !== 1) {
    return {
      suggestedDirName: base,
      suggestionError: videos.length === 0 ? '目录内没有视频文件，无法自动填充。' : '目录内存在多个视频文件，无法自动填充，请手动填写。',
    };
  }
  const video = videos[0];
  const ext = path.extname(video.name);
  const oldStem = ext ? video.name.slice(0, -ext.length) : video.name;
  const stemLower = oldStem.toLowerCase();
  const resMatch = /(?:^|[ .\-_])(\d{3,4}p)(?=[ .\-_]|$)/i.exec(oldStem);
  const audioMatch = /(?:^|[ .\-_])(AAC|AC3|EAC3|DTS|TrueHD|FLAC|Opus|MP3|Vorbis)(?=[ .\-_]|$)/i.exec(oldStem);
  let resolution = resMatch ? resMatch[1].toLowerCase() : '';
  let audioCodec = audioMatch ? normalizeAudioCodec(audioMatch[1]) : '';

  const nfoSame = top.find((e) => e.name.toLowerCase() === stemLower + '.nfo');
  const nfos = top.filter((e) => path.extname(e.name).toLowerCase() === '.nfo');
  const nfoEntry = nfoSame || (nfos.length === 1 ? nfos[0] : null);
  if (nfoEntry && (!resolution || !audioCodec)) {
    try {
      const xml = await fs.readFile(path.join(dir, nfoEntry.name), 'utf8');
      const info = parseNfoStreamInfo(xml);
      if (!resolution && info.resolution) resolution = info.resolution;
      if (!audioCodec && info.audioCodec) audioCodec = info.audioCodec;
    } catch {
      // ignore nfo read error
    }
  }
  if (!resolution || !audioCodec) {
    try {
      const media = await probeMedia(path.join(dir, video.name));
      if (!resolution && media.resolution) resolution = media.resolution.toLowerCase();
      if (!audioCodec && media.audioCodec) audioCodec = normalizeAudioCodec(media.audioCodec);
    } catch {
      // ignore probe error
    }
  }
  if (!resolution && !audioCodec) {
    return {
      suggestedDirName: base,
      suggestionError: '未能识别分辨率与音频编码，请手动填写文件名。',
    };
  }
  const newStem = [base, resolution, audioCodec].filter(Boolean).join(' ');
  const suggestedNames: Record<string, string> = {};
  suggestedNames[video.rel] = newStem + ext;
  if (nfoEntry) suggestedNames[nfoEntry.rel] = newStem + path.extname(nfoEntry.name);
  const subExts = new Set(['.srt', '.ass', '.ssa', '.sub', '.vtt']);
  for (const en of top) {
    if (en.rel === video.rel || (nfoEntry && en.rel === nfoEntry.rel)) continue;
    const eExt = path.extname(en.name);
    if (!subExts.has(eExt.toLowerCase())) continue;
    const eLower = en.name.toLowerCase();
    if (eLower === stemLower + eExt.toLowerCase() || eLower.startsWith(stemLower + '.')) {
      suggestedNames[en.rel] = newStem + en.name.slice(oldStem.length);
    }
  }
  return {
    suggestedDirName: base,
    suggestedNames,
    suggestedResolution: resolution || null,
    suggestedAudioCodec: audioCodec || null,
  };
}

async function handleInspect(cfg: ManageConfig, db: AppDb): Promise<ManageResult> {
  const row = pendingRow(db, cfg.pendingId);
  const rp = await resolvePendingPath(cfg, row);
  const guessed = String(row.guessed_type || '');
  if (rp.kind === 'dir') {
    const tree = await listTree(rp.path);
    const isMediaType = guessed === 'movie' || guessed === 'tv';
    const topLevel = path.dirname(rp.path) === rp.root;
    const indexedInDir = isMediaType && topLevel ? countIndexedDir(db, rp.path) : 0;
    const suggestion = guessed === 'movie' ? await buildMovieSuggestion(rp.path, row, tree.entries) : {};
    return {
      ok: true,
      action: 'inspect',
      item: row,
      targetKind: 'dir',
      rootKind: rp.rootKind,
      rootDirName: path.basename(rp.path),
      canRenameDir: true,
      canRebuildNfo: isMediaType && tree.hasVideo,
      canDeleteDir: isMediaType && topLevel && indexedInDir === 0,
      indexedInDir,
      entries: tree.entries,
      totals: tree.totals,
      hasVideo: tree.hasVideo,
      truncated: tree.truncated,
      ...suggestion,
    };
  }
  // 待整理项是文件（如单集视频）：仅列出自身及同名旁挂文件
  const parentDir = path.dirname(rp.path);
  const srcName = path.basename(rp.path);
  const stem = srcName.slice(0, srcName.length - path.extname(srcName).length).toLowerCase();
  const entries: InspectEntry[] = [];
  let totals = { files: 0, dirs: 0, size: 0 };
  let hasVideo = false;
  const ents = await fs.readdir(parentDir, { withFileTypes: true });
  ents.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  for (const ent of ents) {
    if (isSkippedName(ent.name) || !ent.isFile()) continue;
    if (ent.name !== srcName) {
      const entStem = ent.name.slice(0, ent.name.length - path.extname(ent.name).length).toLowerCase();
      if (entStem !== stem) continue;
    }
    const size = (await fs.stat(path.join(parentDir, ent.name))).size;
    entries.push({ rel: ent.name, name: ent.name, parent: '', kind: 'file', size, editable: true, deletable: !isWhitelistedFile(ent.name) });
    totals = { files: totals.files + 1, dirs: 0, size: totals.size + size };
    if (VIDEO_EXTS.has(path.extname(ent.name).toLowerCase())) hasVideo = true;
  }
  return {
    ok: true,
    action: 'inspect',
    item: row,
    targetKind: 'file',
    rootKind: rp.rootKind,
    rootDirName: path.basename(parentDir),
    canRenameDir: false,
    canRebuildNfo: false,
    canDeleteDir: false,
    indexedInDir: 0,
    entries,
    totals,
    hasVideo,
    truncated: false,
  };
}

interface PlannedRename {
  oldAbs: string;
  newAbs: string;
  parentDir: string;
  fromRel: string;
  fromName: string;
  toName: string;
  depth: number;
}

async function needsAutoNfoRebuild(dir: string, guessed: string): Promise<boolean> {
  let ents;
  try {
    ents = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  const files = ents.filter((e) => e.isFile()).map((e) => e.name);
  if (guessed === 'movie') {
    const videos = files
      .filter((f) => VIDEO_EXTS.has(path.extname(f).toLowerCase()))
      .sort((a, b) => a.localeCompare(b));
    if (videos.length === 0) return false;
    const primary = videos[0];
    const expectedNfo = primary.slice(0, primary.length - path.extname(primary).length) + '.nfo';
    const nfo = files.find((f) => f.toLowerCase() === expectedNfo.toLowerCase());
    if (!nfo) return true;
    try {
      const xml = await fs.readFile(path.join(dir, nfo), 'utf8');
      return !parseMovieNfo(xml).ok;
    } catch {
      return true;
    }
  }
  if (guessed === 'tv') {
    const nfo = files.find((f) => f.toLowerCase() === 'tvshow.nfo');
    if (!nfo) return true;
    try {
      const xml = await fs.readFile(path.join(dir, nfo), 'utf8');
      return !parseShowNfo(xml).ok;
    } catch {
      return true;
    }
  }
  return false;
}

async function handleRename(cfg: ManageConfig, db: AppDb): Promise<ManageResult> {
  const row = pendingRow(db, cfg.pendingId);
  const originalSourcePath = String(row.source_path || '');
  const guessed = String(row.guessed_type || '');
  const rp = await resolvePendingPath(cfg, row);
  const itemDir = rp.kind === 'dir' ? rp.path : path.dirname(rp.path);

  let rootRename: { oldAbs: string; newAbs: string; oldName: string; newName: string } | null = null;
  if (cfg.dirName !== undefined && cfg.dirName !== null) {
    const desired = String(cfg.dirName);
    const oldName = path.basename(itemDir);
    if (desired !== oldName) {
      if (rp.kind !== 'dir') throw new ManageError('该项是文件，不能重命名所在目录', 'not_dir');
      const newName = validateNewName(desired, '目录名');
      const parentAbs = path.dirname(itemDir);
      const siblings = await fs.readdir(parentAbs, { withFileTypes: true });
      const newLower = newName.toLowerCase();
      const oldLower = oldName.toLowerCase();
      for (const ent of siblings) {
        if (ent.name === oldName) continue;
        const nLower = ent.name.toLowerCase();
        if (nLower === newLower) {
          throw new ManageError('目标目录已存在同名项：' + ent.name, 'target_exists');
        }
        if (nLower === oldLower) {
          throw new ManageError('目标目录名与已有项仅大小写不同，可能冲突：' + ent.name, 'target_exists');
        }
      }
      if (newLower !== oldLower) {
        let exists = false;
        try {
          await fs.lstat(path.join(parentAbs, newName));
          exists = true;
        } catch {
          exists = false;
        }
        if (exists) throw new ManageError('目标目录已存在：' + newName, 'target_exists');
      }
      rootRename = { oldAbs: itemDir, newAbs: path.join(parentAbs, newName), oldName, newName };
    }
  }

  const planned: PlannedRename[] = [];
  const seenFrom = new Set<string>();
  if (cfg.renames !== undefined) {
    if (!Array.isArray(cfg.renames)) throw new ManageError('renames 必须是数组', 'bad_request');
    for (const raw of cfg.renames) {
      const rec = (raw && typeof raw === 'object' ? raw : {}) as { from?: unknown; to?: unknown };
      const fromRaw = typeof rec.from === 'string' ? rec.from : '';
      const fromNorm = fromRaw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
      if (fromNorm === '' || fromNorm.startsWith('/')) {
        throw new ManageError('无效的相对路径：' + fromRaw, 'bad_path');
      }
      const segs = fromNorm.split('/');
      if (segs.some((s) => s === '' || s === '.' || s === '..')) {
        throw new ManageError('路径包含非法片段：' + fromRaw, 'bad_path');
      }
      if (segs.some((s) => isSkippedName(s))) {
        throw new ManageError('不允许重命名跳过/隐藏项：' + fromRaw, 'bad_path');
      }
      if (seenFrom.has(fromNorm)) throw new ManageError('重复的重命名源路径：' + fromNorm, 'bad_request');
      seenFrom.add(fromNorm);
      const oldAbsRaw = path.join(itemDir, ...segs);
      if (!isStrictlyInside(itemDir, oldAbsRaw)) {
        throw new ManageError('路径越界：' + fromRaw, 'bad_path');
      }
      // 拒绝通过符号链接目录间接操作
      let cur = path.dirname(oldAbsRaw);
      let symlinkFound = false;
      while (cur !== itemDir && isInsideOrEqual(itemDir, cur)) {
        try {
          const st = await fs.lstat(cur);
          if (st.isSymbolicLink()) {
            symlinkFound = true;
            break;
          }
        } catch {
          throw new ManageError('要重命名的路径不存在：' + fromNorm, 'not_found');
        }
        const next = path.dirname(cur);
        if (next === cur) break;
        cur = next;
      }
      if (symlinkFound) throw new ManageError('拒绝通过符号链接目录操作：' + fromRaw, 'unsafe_path');
      let lst;
      try {
        lst = await fs.lstat(oldAbsRaw);
      } catch {
        throw new ManageError('要重命名的文件/目录不存在：' + fromNorm, 'not_found');
      }
      if (lst.isSymbolicLink()) throw new ManageError('拒绝重命名符号链接：' + fromNorm, 'unsafe_path');
      if (!lst.isFile() && !lst.isDirectory()) throw new ManageError('不支持的条目类型：' + fromNorm, 'unsupported');
      const currentName = segs[segs.length - 1];
      const toName = validateNewName(rec.to, '新名称');
      if (toName === currentName) continue;
      const parentAbs = path.dirname(oldAbsRaw);
      const parentReal = await fs.realpath(parentAbs);
      if (!isInsideOrEqual(itemDir, parentReal)) throw new ManageError('路径越界：' + fromRaw, 'bad_path');
      planned.push({
        oldAbs: path.join(parentReal, currentName),
        newAbs: path.join(parentReal, toName),
        parentDir: parentReal,
        fromRel: fromNorm,
        fromName: currentName,
        toName,
        depth: segs.length,
      });
    }
  }

  // 删除白名单位外文件：仅允许删除当前待整理影视目录/文件旁的普通文件，且必须在白名单之外
  const deleteRels: string[] = [];
  if (cfg.deletes !== undefined) {
    if (!Array.isArray(cfg.deletes)) throw new ManageError('deletes 必须是数组', 'bad_request');
    for (const raw of cfg.deletes) {
      const rawStr = typeof raw === 'string' ? raw : '';
      const rel = rawStr.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
      if (rel === '' || rel.startsWith('/')) throw new ManageError('无效的相对路径：' + rawStr, 'bad_path');
      const segs = rel.split('/');
      if (segs.some((x) => x === '' || x === '.' || x === '..')) {
        throw new ManageError('路径包含非法片段：' + rawStr, 'bad_path');
      }
      if (segs.some((x) => isSkippedName(x))) {
        throw new ManageError('不允许删除跳过/隐藏项：' + rawStr, 'bad_path');
      }
      const abs = path.resolve(itemDir, rel);
      if (!isStrictlyInside(itemDir, abs)) throw new ManageError('删除路径越界：' + rawStr, 'outside_root');
      if (planned.some((p) => p.oldAbs === abs)) {
        throw new ManageError('不能同时重命名和删除同一文件：' + rawStr, 'bad_request');
      }
      let lst;
      try {
        lst = await fs.lstat(abs);
      } catch {
        throw new ManageError('要删除的文件不存在：' + rawStr, 'not_found');
      }
      if (!lst.isFile() || lst.isSymbolicLink()) throw new ManageError('只能删除普通文件：' + rawStr, 'not_file');
      if (isWhitelistedFile(path.basename(abs))) {
        throw new ManageError('白名单内文件不允许删除：' + path.basename(abs), 'protected_file');
      }
      if (!deleteRels.includes(rel)) deleteRels.push(rel);
    }
  }

  if (!rootRename && planned.length === 0 && deleteRels.length === 0) {
    throw new ManageError('没有需要应用的更改（名称未变化，且未选择要删除的文件）', 'noop');
  }

  // 冲突预检：按父目录模拟最终名称（大小写不敏感，避免 SMB/Windows 冲突）
  const parentDirs = new Set<string>();
  for (const p of planned) parentDirs.add(p.parentDir);
  const groups = new Map<string, PlannedRename[]>();
  for (const p of planned) {
    const g = groups.get(p.parentDir) || [];
    g.push(p);
    groups.set(p.parentDir, g);
  }
  for (const [dir, group] of groups) {
    const ents = await fs.readdir(dir, { withFileTypes: true });
    const sourceNames = new Set(group.map((p) => p.fromName));
    const occupied = new Map<string, string>();
    for (const e of ents) {
      if (sourceNames.has(e.name)) continue;
      occupied.set(e.name.toLowerCase(), e.name);
    }
    for (const p of group) {
      const low = p.toName.toLowerCase();
      const existing = occupied.get(low);
      if (existing !== undefined) {
        throw new ManageError(
          '目标名称已存在或冲突：' + p.toName + (existing !== p.toName ? '（已有 ' + existing + '）' : ''),
          'target_exists',
        );
      }
      occupied.set(low, p.toName);
    }
  }

  const opId = shortId('op');
  const hasRenameChanges = !!rootRename || planned.length > 0;
  db.createOperation(opId, hasRenameChanges ? 'manual-rename' : 'manual-delete-files', 'pending:' + row.id);
  // 审计/返回使用最终路径：把基于旧目录结构的 dst 依次套用子目录与根目录重命名
  const plannedByOld = new Map(planned.map((pl) => [pl.oldAbs, pl]));
  const remapDst = (oldStylePath: string): string => {
    if (!isInsideOrEqual(itemDir, oldStylePath)) return oldStylePath;
    const rel = path.relative(itemDir, oldStylePath);
    const segs = rel.split(path.sep).filter(Boolean);
    let oldCur = itemDir;
    let out = rootRename ? rootRename.newAbs : itemDir;
    for (const seg of segs) {
      oldCur = path.join(oldCur, seg);
      const pl = plannedByOld.get(oldCur);
      out = path.join(out, pl ? pl.toName : seg);
    }
    return out;
  };
  const renameSteps: Array<{ src: string; dst: string; isRoot: boolean }> = [];
  const deleted: Array<{ rel: string; path: string }> = [];
  try {
    // 深层父目录优先处理；同一父目录两阶段重命名，兼容仅大小写变更/互换
    const dirs = Array.from(parentDirs).sort((a, b) => {
      const depthDiff = b.split(path.sep).length - a.split(path.sep).length;
      return depthDiff !== 0 ? depthDiff : a.localeCompare(b);
    });
    for (const dir of dirs) {
      const group = groups.get(dir) || [];
      const temps: Array<{ p: PlannedRename; tmp: string }> = [];
      try {
        for (let i = 0; i < group.length; i++) {
          const p = group[i];
          const tmp = path.join(dir, '.__mm_tmp_' + crypto.randomBytes(6).toString('hex') + '_' + i);
          await fs.rename(p.oldAbs, tmp);
          temps.push({ p, tmp });
        }
        for (const t of temps) {
          await fs.rename(t.tmp, t.p.newAbs);
          renameSteps.push({ src: t.p.oldAbs, dst: t.p.newAbs, isRoot: false });
        }
      } catch (e) {
        for (const t of temps) {
          try {
            if (await pathExists(t.tmp)) await fs.rename(t.tmp, t.p.oldAbs);
          } catch {
            // 忽略回滚失败
          }
        }
        throw e;
      }
    }
    if (rootRename) {
      const tmp = path.join(path.dirname(rootRename.oldAbs), '.__mm_tmp_dir_' + crypto.randomBytes(6).toString('hex'));
      await fs.rename(rootRename.oldAbs, tmp);
      try {
        await fs.rename(tmp, rootRename.newAbs);
      } catch (e) {
        try {
          await fs.rename(tmp, rootRename.oldAbs);
        } catch {
          // ignore
        }
        throw e;
      }
      renameSteps.push({ src: rootRename.oldAbs, dst: rootRename.newAbs, isRoot: true });
    }
    for (const st of renameSteps) {
      db.addStep(opId, 'rename', st.src, st.isRoot ? st.dst : remapDst(st.dst));
    }
    // 删除白名单位外文件（永久删除，记录到操作日志）
    const finalItemDir = rootRename ? rootRename.newAbs : itemDir;
    for (const rel of deleteRels) {
      const oldAbs = path.resolve(itemDir, rel);
      const finalAbs = remapDst(oldAbs);
      if (!isStrictlyInside(finalItemDir, finalAbs)) throw new ManageError('删除路径越界：' + rel, 'outside_root');
      let lst;
      try {
        lst = await fs.lstat(finalAbs);
      } catch {
        throw new ManageError('要删除的文件不存在：' + rel, 'not_found');
      }
      if (!lst.isFile() || lst.isSymbolicLink()) throw new ManageError('只能删除普通文件：' + rel, 'not_file');
      if (isWhitelistedFile(path.basename(finalAbs))) {
        throw new ManageError('白名单内文件不允许删除：' + path.basename(finalAbs), 'protected_file');
      }
      await fs.unlink(finalAbs);
      db.addStep(opId, 'delete', finalAbs, null);
      deleted.push({ rel, path: finalAbs });
    }
    db.setOperationStatus(opId, 'done');
  } catch (e) {
    db.setOperationStatus(opId, 'failed');
    throw e;
  }

  let newSourcePath = rp.path;
  if (rp.kind === 'dir') {
    newSourcePath = rootRename ? rootRename.newAbs : rp.path;
  } else {
    const selfRename = planned.find((p) => p.oldAbs === rp.path);
    if (selfRename) newSourcePath = selfRename.newAbs;
  }
  if (newSourcePath !== String(row.source_path)) {
    try {
      db.raw
        .prepare('UPDATE pending_items SET source_path = ?, updated_at = ? WHERE id = ?')
        .run(newSourcePath, nowIso(), row.id);
    } catch {
      // 与其它待整理项路径冲突时保留旧值，由重新扫描对账
    }
  }

  const newRoot = rootRename ? rootRename.newAbs : rp.kind === 'dir' ? rp.path : path.dirname(rp.path);
  const renamed = renameSteps.map((st) => ({
    from: st.src,
    to: st.isRoot ? st.dst : remapDst(st.dst),
  }));

  // 削刮/重命名完成后：若该影视缺少有效 NFO，自动用 TMDB 重建 NFO（不再需要手工点击「重建 NFO」）
  let nfoRebuild: Record<string, unknown> | null = null;
  if (hasRenameChanges && rp.kind === 'dir' && (guessed === 'movie' || guessed === 'tv')) {
    try {
      if (await needsAutoNfoRebuild(newRoot, guessed)) {
        try {
          const rebuilt = await handleRebuildNfo(cfg, db);
          nfoRebuild = {
            ok: true,
            operationId: rebuilt.operationId,
            nfoPath: rebuilt.nfoPath,
            backupPath: rebuilt.backupPath,
            tmdb: rebuilt.tmdb,
            ...(rebuilt.expectedSeasons ? { expectedSeasons: rebuilt.expectedSeasons } : {}),
          };
        } catch (e) {
          nfoRebuild = {
            ok: false,
            error: errMsg(e),
            ...(e instanceof ManageError ? { code: e.code } : {}),
          };
        }
      }
    } catch {
      // 自动重建检测失败不影响重命名本身
    }
  }

  return {
    ok: true,
    action: 'rename',
    operationId: opId,
    sourcePath: newSourcePath,
    previousPath: originalSourcePath,
    newRoot,
    dirName: path.basename(newRoot),
    renamed,
    deleted,
    ...(nfoRebuild ? { nfoRebuild } : {}),
  };
}

interface ExistingLibraryItem {
  id: string;
  title: string | null;
  year: number | null;
  folder_path: string;
  resolution: string | null;
  state: string | null;
}

interface TmdbCandidate {
  id: number;
  title: string;
  original_title: string;
  year: number | null;
  overview: string;
  vote_average: number | null;
  poster_path: string | null;
  score?: number;
  in_library?: boolean;
  existing_items?: ExistingLibraryItem[];
}

function normalizeMatchText(v: string): string {
  return String(v || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

function textSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const m = a.length;
  const n = b.length;
  if (m * n > 40000) return 0;
  const dp = new Array(n + 1);
  for (let j = 0; j <= n; j++) dp[j] = j;
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return 1 - dp[n] / Math.max(m, n);
}

function scoreCandidate(query: string, title: string, originalTitle: string, year: number | null, pendingYear: number | null): number {
  const q = normalizeMatchText(query);
  const t = normalizeMatchText(title);
  const o = normalizeMatchText(originalTitle);
  let sim = Math.max(textSimilarity(q, t), textSimilarity(q, o));
  if (q && ((t && (t.includes(q) || q.includes(t))) || (o && (o.includes(q) || q.includes(o))))) sim = Math.max(sim, 0.85);
  let score = Math.round(sim * 100);
  if (pendingYear && year) {
    if (pendingYear === year) score = Math.min(100, score + 8);
    else score = Math.max(0, score - 10);
  }
  return Math.max(0, Math.min(100, score));
}

function searchQueryAndYear(cfg: ManageConfig, row: PendingRow): { query: string; year: number | null } {
  const hasYearOverride =
    Object.prototype.hasOwnProperty.call(cfg, 'year') && cfg.year !== undefined && cfg.year !== null;
  let year: number | null;
  if (hasYearOverride) {
    const n = Number(cfg.year);
    year = Number.isFinite(n) && n >= 1800 && n <= 2200 ? Math.trunc(n) : null;
  } else {
    year = row.year != null && Number(row.year) >= 1800 && Number(row.year) <= 2200 ? Number(row.year) : null;
  }
  const q =
    typeof cfg.query === 'string' && cfg.query.trim() !== ''
      ? cfg.query.trim()
      : String(
          row.guessed_type === 'episode'
            ? row.show_hint || row.title || path.basename(path.dirname(path.dirname(String(row.source_path || ''))))
            : row.title || '',
        ).trim();
  return { query: q, year };
}

function sameFsPath(a: string, b: string): boolean {
  const na = path.resolve(String(a || '')).replace(/[\\/]+$/, '').toLowerCase();
  const nb = path.resolve(String(b || '')).replace(/[\\/]+$/, '').toLowerCase();
  return na !== '' && na === nb;
}

/** 待整理项自身已对应的库内目录（避免把自身标成重复）；单集取所属电视剧目录 */
async function pendingOwnLibraryDir(cfg: ManageConfig, row: PendingRow): Promise<string> {
  const guessed = String(row.guessed_type || '');
  const raw = String(row.source_path || '').trim();
  if (!raw) return '';
  try {
    const real = await fs.realpath(raw);
    if (guessed === 'episode') {
      const tvReal = await findTvRootFor(cfg, real);
      if (!tvReal) return '';
      const rel = path.relative(tvReal, real);
      if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return '';
      const segs = rel.split(path.sep).filter(Boolean);
      return segs.length >= 2 ? path.join(tvReal, segs[0]) : '';
    }
    if (guessed === 'movie' || guessed === 'tv') return real;
  } catch {
    // 路径不存在等情况下退化为不排除
  }
  return '';
}

function findExistingLibraryItems(
  db: AppDb,
  mediaType: 'movie' | 'tv',
  tmdbId: number | string,
  excludePath = '',
): ExistingLibraryItem[] {
  const tid = String(tmdbId ?? '').trim();
  if (!/^\d+$/.test(tid)) return [];
  const rows = db.raw
    .prepare(
      "SELECT id, title, year, folder_path, resolution, state FROM items WHERE type = ? AND TRIM(COALESCE(tmdb_id, '')) = ? ORDER BY folder_path",
    )
    .all(mediaType, tid) as Array<{
    id: string;
    title: string | null;
    year: number | string | null;
    folder_path: string | null;
    resolution: string | null;
    state: string | null;
  }>;
  const out: ExistingLibraryItem[] = [];
  for (const r of rows) {
    const folderPath = String(r.folder_path || '').trim();
    if (!folderPath) continue;
    if (excludePath && sameFsPath(folderPath, excludePath)) continue;
    out.push({
      id: r.id,
      title: r.title,
      year: r.year != null && Number.isFinite(Number(r.year)) ? Number(r.year) : null,
      folder_path: folderPath,
      resolution: r.resolution || null,
      state: r.state || null,
    });
  }
  return out;
}

async function searchTmdb(
  tmdb: TmdbClient,
  mediaType: 'movie' | 'tv',
  query: string,
  year: number | null,
  pendingYear: number | null = year,
): Promise<TmdbCandidate[]> {
  const trimmed = query.trim();
  if (/^tt\d{5,9}$/i.test(trimmed)) {
    const found = await tmdb.findByImdb(trimmed.toLowerCase());
    if (mediaType === 'movie') {
      return (found.movie_results || []).slice(0, 10).map((x) => ({
        id: x.id,
        title: x.title || x.original_title || '',
        original_title: x.original_title || '',
        year: x.release_date ? Number(x.release_date.slice(0, 4)) || null : null,
        overview: x.overview || '',
        vote_average: x.vote_average ?? null,
        poster_path: x.poster_path ?? null,
        score: 100,
      }));
    }
    return (found.tv_results || []).slice(0, 10).map((x) => ({
      id: x.id,
      title: x.name || x.original_name || '',
      original_title: x.original_name || '',
      year: x.first_air_date ? Number(x.first_air_date.slice(0, 4)) || null : null,
      overview: x.overview || '',
      vote_average: x.vote_average ?? null,
      poster_path: x.poster_path ?? null,
      score: 100,
    }));
  }
  if (mediaType === 'movie') {
    let res = await tmdb.searchMovie(trimmed, year ?? undefined);
    if ((res.results || []).length === 0 && year != null) res = await tmdb.searchMovie(trimmed);
    const list = (res.results || []).slice(0, 10).map((x) => {
      const title = x.title || x.original_title || '';
      const original = x.original_title || '';
      const y = x.release_date ? Number(x.release_date.slice(0, 4)) || null : null;
      return {
        id: x.id,
        title,
        original_title: original,
        year: y,
        overview: x.overview || '',
        vote_average: x.vote_average ?? null,
        poster_path: x.poster_path ?? null,
        score: scoreCandidate(trimmed, title, original, y, pendingYear),
      };
    });
    list.sort((a, b) => (b.score || 0) - (a.score || 0));
    return list;
  }
  let res = await tmdb.searchTv(trimmed, year ?? undefined);
  if ((res.results || []).length === 0 && year != null) res = await tmdb.searchTv(trimmed);
  const list = (res.results || []).slice(0, 10).map((x) => {
    const title = x.name || x.original_name || '';
    const original = x.original_name || '';
    const y = x.first_air_date ? Number(x.first_air_date.slice(0, 4)) || null : null;
    return {
      id: x.id,
      title,
      original_title: original,
      year: y,
      overview: x.overview || '',
      vote_average: x.vote_average ?? null,
      poster_path: x.poster_path ?? null,
      score: scoreCandidate(trimmed, title, original, y, pendingYear),
    };
  });
  list.sort((a, b) => (b.score || 0) - (a.score || 0));
  return list;
}

interface ItemCtxRow {
  id: string;
  type: string;
  title: string | null;
  original_title: string | null;
  year: number | null;
  tmdb_id: string | null;
  imdb_id: string | null;
  tvdb_id: string | null;
  imdb_rating: number | null;
  imdb_votes: number | null;
  folder_path: string;
  nfo_path: string | null;
  video_path: string | null;
  poster_path: string | null;
  fanart_path: string | null;
}

async function itemContext(cfg: ManageConfig, db: AppDb, rawItemId: unknown): Promise<{ row: ItemCtxRow; dir: string; root: RootInfo }> {
  const itemId = typeof rawItemId === 'string' ? rawItemId.trim() : '';
  if (!itemId) throw new ManageError('缺少有效的条目 id', 'bad_id');
  const row = db.raw
    .prepare(
      'SELECT id, type, title, original_title, year, tmdb_id, imdb_id, tvdb_id, imdb_rating, imdb_votes, folder_path, nfo_path, video_path, poster_path, fanart_path FROM items WHERE id = ?',
    )
    .get(itemId) as ItemCtxRow | undefined;
  if (!row) throw new ManageError('未找到影视条目：' + itemId, 'not_found');
  if (row.type !== 'movie' && row.type !== 'tv') throw new ManageError('不支持的条目类型：' + row.type, 'unsupported_type');
  const rawDir = String(row.folder_path || '').trim();
  if (!rawDir) throw new ManageError('条目缺少目录路径', 'bad_path');
  let realDir = '';
  try {
    realDir = await fs.realpath(rawDir);
  } catch {
    throw new ManageError('条目目录不存在或无法访问：' + rawDir, 'not_found');
  }
  let st;
  try {
    st = await fs.stat(realDir);
  } catch {
    throw new ManageError('无法读取条目目录：' + rawDir, 'not_found');
  }
  if (!st.isDirectory()) throw new ManageError('条目路径不是目录：' + rawDir, 'bad_path');
  const roots = await realRoots(cfg);
  const match = roots.find((r) => r.root === realDir || isStrictlyInside(r.root, realDir));
  if (!match) throw new ManageError('条目目录不在配置的媒体根目录内：' + rawDir, 'outside_root');
  return { row, dir: realDir, root: match };
}

interface EpisodeCtxRow {
  id: string;
  show_id: string;
  season: number | null;
  episode: number | null;
  title: string | null;
  imdb_id: string | null;
  imdb_rating: number | null;
  imdb_votes: number | null;
  video_path: string | null;
  image_path: string | null;
  nfo_path: string | null;
}

function episodeContext(db: AppDb, showId: string, rawEpisodeId: unknown): EpisodeCtxRow {
  const episodeId = typeof rawEpisodeId === 'string' ? rawEpisodeId.trim() : '';
  if (!episodeId) throw new ManageError('缺少有效的分集 id', 'bad_episode');
  const row = db.raw
    .prepare('SELECT id, show_id, season, episode, title, imdb_id, imdb_rating, imdb_votes, video_path, image_path, nfo_path FROM episodes WHERE id = ? AND show_id = ?')
    .get(episodeId, showId) as EpisodeCtxRow | undefined;
  if (!row) throw new ManageError('未找到指定分集：' + episodeId, 'not_found');
  return row;
}

async function resolveEpisodeThumbDir(showDir: string, ep: EpisodeCtxRow): Promise<{ dir: string; stem: string; videoPath: string }> {
  const rawVideo = String(ep.video_path || '').trim();
  if (!rawVideo) throw new ManageError('分集缺少视频路径，无法定位缩略图目录', 'no_video');
  let videoPath = '';
  try {
    videoPath = await fs.realpath(rawVideo);
  } catch {
    throw new ManageError('分集视频不存在或无法访问：' + rawVideo, 'not_found');
  }
  const seasonDir = path.dirname(videoPath);
  if (seasonDir !== showDir && !isStrictlyInside(showDir, seasonDir)) {
    throw new ManageError('分集视频不在电视剧目录内', 'outside_root');
  }
  const stem = path.basename(videoPath, path.extname(videoPath));
  return { dir: seasonDir, stem, videoPath };
}

async function resolveEpisodeThumbDest(showDir: string, ep: EpisodeCtxRow): Promise<{ dest: string; destName: string; localDir: string; videoPath: string }> {
  const info = await resolveEpisodeThumbDir(showDir, ep);
  let dest = '';
  const existingImg = String(ep.image_path || '').trim();
  if (existingImg) {
    const base = path.basename(existingImg);
    const ext = path.extname(base).toLowerCase();
    const candidate = path.join(info.dir, base);
    if ((ext === '.jpg' || ext === '.jpeg') && isStrictlyInside(info.dir, candidate)) dest = candidate;
  }
  if (!dest) dest = path.join(info.dir, info.stem + '-thumb.jpg');
  return { dest, destName: path.basename(dest), localDir: info.dir, videoPath: info.videoPath };
}

async function handleTmdbSearch(cfg: ManageConfig, db: AppDb): Promise<ManageResult> {
  const key = String(cfg.tmdbKey || '').trim();
  if (!key) throw new ManageError('未配置 TMDB API Key，请在设置页配置后重试', 'no_tmdb_key');
  const tmdb = new TmdbClient(key, cfg.language || 'zh-CN');
  const itemId = typeof cfg.itemId === 'string' ? cfg.itemId.trim() : '';
  if (itemId !== '') {
    const item = db.raw
      .prepare('SELECT id, type, title, original_title, year, tmdb_id, imdb_id FROM items WHERE id = ?')
      .get(itemId) as { id: string; type: string; title: string | null; original_title: string | null; year: number | null; tmdb_id: string | null; imdb_id: string | null } | undefined;
    if (!item) throw new ManageError('未找到影视条目：' + itemId, 'not_found');
    const mediaType: 'movie' | 'tv' = String(item.type) === 'tv' ? 'tv' : 'movie';
    const qRaw = typeof cfg.query === 'string' ? cfg.query.trim() : '';
    const query = qRaw || String(item.title || item.original_title || '').trim();
    if (!query) throw new ManageError('搜索关键词为空', 'bad_query');
    const hasYearOverride = Object.prototype.hasOwnProperty.call(cfg, 'year') && cfg.year !== undefined && cfg.year !== null && String(cfg.year).trim() !== '';
    let year: number | null;
    if (hasYearOverride) {
      const n = Number(cfg.year);
      year = Number.isFinite(n) && n >= 1800 && n <= 2200 ? Math.trunc(n) : null;
    } else {
      year = item.year != null && Number(item.year) >= 1800 && Number(item.year) <= 2200 ? Number(item.year) : null;
    }
    const candidates = await searchTmdb(tmdb, mediaType, query, year, year);
    return { ok: true, action: 'tmdb_search', mediaType, query, year, candidates };
  }
  const row = pendingRow(db, cfg.pendingId);
  const guessed = String(row.guessed_type || '');
  const mediaType = guessed === 'tv' || guessed === 'episode' ? 'tv' : guessed === 'movie' ? 'movie' : '';
  if (!mediaType) {
    throw new ManageError('仅支持电影或电视剧条目搜索 TMDB（当前类型：' + guessed + '）', 'unsupported_type');
  }
  const { query, year } = searchQueryAndYear(cfg, row);
  if (!query) throw new ManageError('搜索关键词为空', 'bad_query');
  const pendingYear = row.year != null ? Number(row.year) : null;
  const candidates = await searchTmdb(tmdb, mediaType, query, pendingYear != null ? pendingYear : year, pendingYear);
  // 标出同 TMDB 已入库的候选（排除待整理项自身目录/所属剧），供前端提示并阻止误刮
  const ownDir = await pendingOwnLibraryDir(cfg, row);
  for (const c of candidates) {
    const existing = findExistingLibraryItems(db, mediaType, c.id, ownDir);
    c.in_library = existing.length > 0;
    if (existing.length > 0) c.existing_items = existing;
  }
  return { ok: true, action: 'tmdb_search', mediaType, query, year, candidates };
}

async function handleRebuildNfo(cfg: ManageConfig, db: AppDb): Promise<ManageResult> {
  const row = pendingRow(db, cfg.pendingId);
  const guessed = String(row.guessed_type || '');
  if (guessed !== 'movie' && guessed !== 'tv') {
    throw new ManageError('仅支持电影 / 电视剧重建 NFO（单集请在后续版本处理）', 'unsupported_type');
  }
  const rp = await resolvePendingPath(cfg, row);
  const key = String(cfg.tmdbKey || '').trim();
  if (!key) throw new ManageError('未配置 TMDB API Key，请在设置页配置后重试', 'no_tmdb_key');
  const tmdb = new TmdbClient(key, cfg.language || 'zh-CN');
  const genreMap = loadGenreMap(db.raw);
  const dir = rp.kind === 'dir' ? rp.path : path.dirname(rp.path);
  let nfoPath = '';
  let xml = '';

  let chosenId = Number(cfg.tmdbId);
  if (!Number.isFinite(chosenId) || chosenId <= 0 || Math.trunc(chosenId) !== chosenId) {
    const { query, year } = searchQueryAndYear(cfg, row);
    if (!query) throw new ManageError('缺少 TMDB ID 且搜索关键词为空', 'bad_query');
    const candidates = await searchTmdb(tmdb, guessed, query, year);
    if (candidates.length === 0) throw new ManageError('TMDB 未找到匹配结果，请调整关键词或年份', 'no_match');
    chosenId = candidates[0].id;
  }

  let info: { id: number; title: string; originalTitle: string; year: number | null; mediaType: 'movie' | 'tv' };
  let expectedRoot: 'movie' | 'tvshow' = 'movie';
  let companyData: { productionCompanies: string[]; networks: string[] } = { productionCompanies: [], networks: [] };
  let expectedSeasons: ExpectedSeason[] | null = null;

  if (guessed === 'movie') {
    const ents = await fs.readdir(dir, { withFileTypes: true });
    const files = ents
      .filter((e) => e.isFile() && !isSkippedName(e.name))
      .map((e) => e.name);
    const videos = files
      .filter((f) => VIDEO_EXTS.has(path.extname(f).toLowerCase()))
      .sort((a, b) => a.localeCompare(b));
    if (videos.length === 0) throw new ManageError('目录内没有视频文件，无法重建 NFO', 'no_video');
    const primary = videos[0];
    const base = primary.slice(0, primary.length - path.extname(primary).length) + '.nfo';
    let existing = files.find((f) => f.toLowerCase() === base.toLowerCase());
    if (!existing) {
      // 兼容视频与 NFO 不同名：若目录顶层仅有一个 NFO，则在其原位置重建（覆盖前备份）
      const nfos = files.filter((f) => path.extname(f).toLowerCase() === '.nfo');
      if (nfos.length === 1) existing = nfos[0];
    }
    nfoPath = path.join(dir, existing || base);
    const details = await tmdb.getMovie(chosenId);
    companyData = { productionCompanies: uniqueNames(details.production_companies), networks: [] };
    const posterUrl = details.poster_path ? tmdbImageUrl('w500', details.poster_path) : '';
    const fanartUrl = details.backdrop_path ? tmdbImageUrl('original', details.backdrop_path) : '';
    let probed: import('./media').MediaInfo | null = null;
    try {
      probed = await probeMedia(path.join(dir, primary));
    } catch {
      probed = null;
    }
    let oldMovieNfo: ReturnType<typeof parseMovieNfo> | null = null;
    let oldFileInfo = '';
    if (await pathExists(nfoPath)) {
      try {
        const oldXml = await fs.readFile(nfoPath, 'utf8');
        oldFileInfo = extractFileInfo(oldXml);
        const parsedOld = parseMovieNfo(oldXml);
        if (parsedOld.ok) oldMovieNfo = parsedOld;
      } catch {
        // ignore: 旧 NFO 读取失败时保持新内容
      }
    }
    xml = buildMovieNfo(details, posterUrl, fanartUrl, probed, genreMap, {
      imdbRating: oldMovieNfo?.imdb_rating ?? null,
      imdbVotes: oldMovieNfo?.imdb_votes ?? null,
    });
    expectedRoot = 'movie';
    if (oldFileInfo && !xml.includes('<fileinfo>')) xml = injectFileInfo(xml, oldFileInfo, expectedRoot);
    const val = validateNfoXml(xml, expectedRoot);
    if (!val.ok) throw new ManageError('生成的 NFO 校验失败：' + (val.error || '未知错误'), 'bad_nfo');
    info = {
      id: details.id,
      title: details.title || details.original_title || '',
      originalTitle: details.original_title || '',
      year: details.release_date ? Number(details.release_date.slice(0, 4)) || null : null,
      mediaType: 'movie',
    };
  } else {
    const tree = await listTree(dir);
    if (!tree.hasVideo) throw new ManageError('目录内没有视频文件，无法重建 NFO', 'no_video');
    const ents = await fs.readdir(dir, { withFileTypes: true });
    const existing = ents
      .filter((e) => e.isFile())
      .map((e) => e.name)
      .find((f) => f.toLowerCase() === 'tvshow.nfo');
    nfoPath = path.join(dir, existing || 'tvshow.nfo');
    const details = await tmdb.getTv(chosenId);
    companyData = { productionCompanies: uniqueNames(details.production_companies), networks: uniqueNames(details.networks) };
    expectedSeasons = normalizeExpectedSeasons(details.seasons);
    const posterUrl = details.poster_path ? tmdbImageUrl('w500', details.poster_path) : '';
    const fanartUrl = details.backdrop_path ? tmdbImageUrl('original', details.backdrop_path) : '';
    let oldTvNfo: ReturnType<typeof parseShowNfo> | null = null;
    let oldTvFileInfo = '';
    if (await pathExists(nfoPath)) {
      try {
        const oldXml = await fs.readFile(nfoPath, 'utf8');
        oldTvFileInfo = extractFileInfo(oldXml);
        const parsedOld = parseShowNfo(oldXml);
        if (parsedOld.ok) oldTvNfo = parsedOld;
      } catch {
        // ignore: 旧 NFO 读取失败时保持新内容
      }
    }
    xml = buildTvShowNfo(details, posterUrl, fanartUrl, genreMap, {
      imdbRating: oldTvNfo?.imdb_rating ?? null,
      imdbVotes: oldTvNfo?.imdb_votes ?? null,
    });
    expectedRoot = 'tvshow';
    if (oldTvFileInfo) xml = injectFileInfo(xml, oldTvFileInfo, expectedRoot);
    const val = validateNfoXml(xml, expectedRoot);
    if (!val.ok) throw new ManageError('生成的 NFO 校验失败：' + (val.error || '未知错误'), 'bad_nfo');
    info = {
      id: details.id,
      title: details.name || details.original_name || '',
      originalTitle: details.original_name || '',
      year: details.first_air_date ? Number(details.first_air_date.slice(0, 4)) || null : null,
      mediaType: 'tv',
    };
  }

  if (!isStrictlyInside(rp.root, nfoPath)) {
    throw new ManageError('NFO 目标路径越界：' + nfoPath, 'outside_root');
  }

  const opId = shortId('op');
  db.createOperation(opId, 'manual-rebuild-nfo', 'pending:' + row.id);
  let backupPath: string | null = null;
  try {
    if (await pathExists(nfoPath)) {
      const backupDir = path.join(cfg.dataDir, 'backups', opId);
      await ensureDir(backupDir);
      backupPath = path.join(backupDir, timestamp() + '-' + path.basename(nfoPath));
      await copyFileAtomic(nfoPath, backupPath);
      db.addBackup(opId, nfoPath, backupPath);
    }
    db.addStep(opId, 'write', null, nfoPath, backupPath);
    await writeFileAtomic(nfoPath, xml);
    const written = await fs.readFile(nfoPath, 'utf8');
    const check = validateNfoXml(written, expectedRoot);
    if (!check.ok) throw new Error('写入后 NFO 校验失败：' + (check.error || '未知错误'));
    db.setOperationStatus(opId, 'done');
  } catch (e) {
    db.setOperationStatus(opId, 'failed');
    throw e;
  }
  updateItemCompaniesByDir(db, dir, info.mediaType, companyData.productionCompanies, companyData.networks);
  if (info.mediaType === 'tv' && expectedSeasons) writeExpectedSeasonsByDir(db, dir, expectedSeasons);
  return {
    ok: true,
    action: 'rebuild_nfo',
    operationId: opId,
    nfoPath,
    backupPath,
    mediaType: info.mediaType,
    tmdb: info,
    productionCompanies: companyData.productionCompanies,
    networks: companyData.networks,
    ...(expectedSeasons ? { expectedSeasons } : {}),
  };
}

function safeNamePart(raw: string): string {
  const s = String(raw || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  return s || 'Untitled';
}

function parseEpisodeCodeFromName(name: string): { season: number | null; episode: number | null } {
  const a = /(?:^|[^a-z0-9])s(\d{1,2})e(\d{1,3})/i.exec(name);
  if (a) return { season: Number(a[1]), episode: Number(a[2]) };
  const b = /(?:^|[^0-9])(\d{1,2})x(\d{1,3})(?:[^0-9]|$)/i.exec(name);
  if (b) return { season: Number(b[1]), episode: Number(b[2]) };
  const c = /第\s*(\d{1,2})\s*季[^0-9]*第\s*(\d{1,3})\s*集/.exec(name);
  if (c) return { season: Number(c[1]), episode: Number(c[2]) };
  const d = /(?:^|[^a-z0-9])e(\d{1,3})(?:[^0-9]|$)/i.exec(name);
  if (d) return { season: null, episode: Number(d[1]) };
  return { season: null, episode: null };
}

function titleFromEpisodeName(file: string): string {
  const base = file.slice(0, file.length - path.extname(file).length);
  const parts = base.split(/\s+-\s+/);
  const idx = parts.findIndex((p) => /^s\d{1,2}e\d{1,3}/i.test(p));
  if (idx >= 0 && parts.length > idx + 1) {
    return parts.slice(idx + 1).map((p) => p.trim()).filter(Boolean).join(' - ');
  }
  return '';
}

async function detectMovieEncoding(dir: string, files: string[], videoName: string): Promise<{ resolution: string; audioCodec: string }> {
  const ext = path.extname(videoName);
  const oldStem = ext ? videoName.slice(0, -ext.length) : videoName;
  const resMatch = /(?:^|[ .\-_])(\d{3,4}p)(?=[ .\-_]|$)/i.exec(oldStem) || /(?:^|[ .\-_])(\d{3,4}p)/i.exec(oldStem);
  const audioMatch = /(?:^|[ .\-_])(AAC|AC3|EAC3|DTS|TrueHD|FLAC|Opus|MP3|Vorbis)(?=[ .\-_]|$)/i.exec(oldStem);
  let resolution = resMatch ? resMatch[1].toLowerCase() : '';
  let audioCodec = audioMatch ? normalizeAudioCodec(audioMatch[1]) : '';
  if (!resolution || !audioCodec) {
    const nfoName = files.find((f) => f.toLowerCase() === (oldStem + '.nfo').toLowerCase()) || files.find((f) => f.toLowerCase().endsWith('.nfo'));
    if (nfoName) {
      try {
        const xml = await fs.readFile(path.join(dir, nfoName), 'utf8');
        const info = parseNfoStreamInfo(xml);
        if (!resolution && info.resolution) resolution = info.resolution;
        if (!audioCodec && info.audioCodec) audioCodec = info.audioCodec;
      } catch {
        // ignore
      }
    }
  }
  if (!resolution || !audioCodec) {
    try {
      const media = await probeMedia(path.join(dir, videoName));
      if (!resolution && media.resolution) resolution = media.resolution.toLowerCase();
      if (!audioCodec && media.audioCodec) audioCodec = normalizeAudioCodec(media.audioCodec);
    } catch {
      // ignore
    }
  }
  return { resolution, audioCodec };
}

interface ScrapeWriter {
  writeText(dest: string, content: string): Promise<void>;
  downloadImage(tmdb: TmdbClient, url: string, dest: string, relName: string): Promise<boolean>;
  addRenameStep(src: string, dst: string): void;
  finish(): void;
  nfoPaths: string[];
  downloaded: string[];
}

function createScrapeWriter(cfg: ManageConfig, db: AppDb, rowId: number): ScrapeWriter {
  let opId: string | null = null;
  let successCount = 0;
  const nfoPaths: string[] = [];
  const downloaded: string[] = [];
  const ensure = (): string => {
    if (!opId) {
      opId = shortId('op');
      db.createOperation(opId, 'manual-scrape-tv', 'pending:' + rowId);
    }
    return opId;
  };
  const backupFile = async (dest: string): Promise<string | null> => {
    if (!(await pathExists(dest))) return null;
    const id = ensure();
    const backupDir = path.join(cfg.dataDir, 'backups', id);
    await ensureDir(backupDir);
    const bp = path.join(backupDir, timestamp() + '-' + path.basename(dest));
    await copyFileAtomic(dest, bp);
    db.addBackup(id, dest, bp);
    return bp;
  };
  return {
    nfoPaths,
    downloaded,
    async writeText(dest: string, content: string): Promise<void> {
      const id = ensure();
      const bp = await backupFile(dest);
      await writeFileAtomic(dest, content);
      db.addStep(id, 'write', null, dest, bp);
      nfoPaths.push(dest);
      successCount++;
    },
    async downloadImage(tmdb: TmdbClient, url: string, dest: string, relName: string): Promise<boolean> {
      const id = ensure();
      await ensureDir(path.dirname(dest));
      const bp = await backupFile(dest);
      try {
        await tmdb.downloadImage(url, dest);
        db.addStep(id, 'write', null, dest, bp);
        downloaded.push(relName);
        successCount++;
        return true;
      } catch {
        return false;
      }
    },
    addRenameStep(src: string, dst: string): void {
      const id = ensure();
      db.addStep(id, 'rename', src, dst);
      successCount++;
    },
    finish(): void {
      if (opId) db.setOperationStatus(opId, successCount > 0 ? 'done' : 'failed');
    },
  };
}

async function hasEpisodeImage(dirAbs: string, stem: string): Promise<boolean> {
  try {
    const files = (await fs.readdir(dirAbs)).map((f) => f.toLowerCase());
    const s = stem.toLowerCase();
    for (const ext of ['jpg', 'jpeg', 'png', 'webp']) {
      if (files.includes(s + '-thumb.' + ext) || files.includes(s + '.' + ext)) return true;
    }
  } catch {
    // ignore
  }
  return false;
}

function episodeStem(showTitle: string, season: number, episode: number, epTitle: string, resolution: string): string {
  const code = 'S' + String(season).padStart(2, '0') + 'E' + String(episode).padStart(2, '0');
  const parts = [showTitle, code];
  if (epTitle && epTitle !== code && epTitle !== showTitle) parts.push(epTitle);
  if (resolution) parts.push(resolution);
  return parts.join(' - ');
}

/** 待整理项为剧集单集文件：区分「已有剧集新增季」（case 2）与「已有剧集季中新增集」（case 3），仅处理新增部分 */
async function handleScrapeEpisodePending(
  cfg: ManageConfig,
  db: AppDb,
  row: PendingRow,
  tmdb: TmdbClient,
  tmdbId: number,
): Promise<ManageResult> {
  const rp = await resolvePendingPath(cfg, row);
  if (rp.kind !== 'file') throw new ManageError('待整理单集路径不是文件', 'not_file');
  const tvRootReal = await findTvRootFor(cfg, rp.path);
  if (!tvRootReal) throw new ManageError('未配置电视剧根目录', 'no_tv_root');
  const relFromRoot = path.relative(tvRootReal, rp.path);
  if (relFromRoot === '' || relFromRoot.startsWith('..') || path.isAbsolute(relFromRoot)) {
    throw new ManageError('单集路径不在电视剧根目录内', 'outside_root');
  }
  const rootSegs = relFromRoot.split(path.sep);
  if (rootSegs.length < 2) throw new ManageError('无法定位所属电视剧目录', 'bad_path');
  const showDirName = rootSegs[0];
  const showDir = path.join(tvRootReal, showDirName);
  const episodeFileName = path.basename(rp.path);
  const epCode = parseEpisodeCodeFromName(episodeFileName);
  const parentDirName = path.basename(path.dirname(rp.path));
  const seasonFromDir = parseSeasonDirName(parentDirName);
  const season = epCode.season ?? seasonFromDir ?? (row.season != null ? Number(row.season) : null);
  const episode = epCode.episode ?? (row.episode != null ? Number(row.episode) : null);
  if (season == null || episode == null) throw new ManageError('无法从文件名/路径识别季集号，无法刮削分集', 'no_episode_code');

  let showFiles: string[] = [];
  try {
    showFiles = (await fs.readdir(showDir, { withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name);
  } catch {
    showFiles = [];
  }
  const tvshowNfoName = showFiles.find((f) => f.toLowerCase() === 'tvshow.nfo');
  let parsedShow: ReturnType<typeof parseShowNfo> | null = null;
  if (tvshowNfoName) {
    try {
      parsedShow = parseShowNfo(await fs.readFile(path.join(showDir, tvshowNfoName), 'utf8'));
    } catch {
      parsedShow = null;
    }
  }
  const showRow = db.raw.prepare("SELECT id, title, year, tmdb_id FROM items WHERE type = 'tv' AND folder_path = ? LIMIT 1").get(showDir) as
    | { id: string; title: string | null; year: number | null; tmdb_id: string | null }
    | undefined;
  if (!showRow && !tvshowNfoName) {
    throw new ManageError('未找到所属电视剧信息（无 tvshow.nfo 且未索引），请直接对电视剧目录执行刮削', 'show_not_found');
  }
  const existingTmdb = String(showRow?.tmdb_id || parsedShow?.tmdb_id || '').trim();
  if (existingTmdb !== '' && Number(existingTmdb) !== tmdbId) {
    throw new ManageError('所选 TMDB 电视剧（' + tmdbId + '）与现有电视剧（' + existingTmdb + '）不一致', 'tmdb_mismatch');
  }
  const showTitleRaw = String(showRow?.title || parsedShow?.title || row.show_hint || showDirName).trim();
  const showTitle = safeNamePart(showTitleRaw);
  const showYear = showRow?.year ?? parsedShow?.year ?? row.year ?? null;
  const tmdbSummary = {
    id: tmdbId,
    title: showTitleRaw,
    originalTitle: parsedShow?.original_title || '',
    year: showYear,
    mediaType: 'tv' as const,
  };

  let existingOkCount = 0;
  if (showRow) {
    const cnt = db.raw
      .prepare("SELECT COUNT(*) AS c FROM episodes WHERE show_id = ? AND season = ? AND state = 'ok' AND video_path <> ?")
      .get(showRow.id, season, rp.path) as { c: number };
    existingOkCount = Number(cnt?.c || 0);
  }
  const tvCase: 2 | 3 = existingOkCount > 0 ? 3 : 2;
  const writer = createScrapeWriter(cfg, db, row.id);
  const auxRenames: Array<{ from: string; to: string }> = [];
  let finalEpisodePath = rp.path;
  let nfoPath = '';
  const stillUrlFor = (still: string | null | undefined): string => (still ? tmdbImageUrl('w780', still) : '');

  if (tvCase === 3) {
    // case 3：已有季中缺失 NFO 的分集（含单集/同季多集）——
    // 仅处理本季目录中缺失 NFO 的分集文件，已有分集 NFO/其他季/tvshow.nfo 均不修改；
    // 若季目录命名不规范（如 season3 / S03），一并规范为 Season N
    let seasonDir3 = path.dirname(rp.path);
    const seasonDetails3 = await tmdb.getTvSeason(tmdbId, season);
    const seasonEpisodes3 = new Map<number, import('./tmdb').TmdbTvSeasonEpisode>();
    for (const e of seasonDetails3.episodes || []) {
      if (typeof e.episode_number === 'number') seasonEpisodes3.set(e.episode_number, e);
    }
    const inSeasonSubdir3 = path.dirname(seasonDir3) === showDir;
    const desiredSeasonDirName3 = 'Season ' + season;
    if (inSeasonSubdir3 && path.basename(seasonDir3) !== desiredSeasonDirName3) {
      const oldSeasonDir = seasonDir3;
      const newSeasonDirPath = path.join(showDir, desiredSeasonDirName3);
      try {
        await fs.lstat(newSeasonDirPath);
        const sameCase = path.resolve(oldSeasonDir).toLowerCase() === path.resolve(newSeasonDirPath).toLowerCase();
        if (!sameCase && path.basename(oldSeasonDir) !== desiredSeasonDirName3) {
          throw new ManageError('目标季目录已存在：' + desiredSeasonDirName3, 'target_exists');
        }
      } catch (e) {
        if (e instanceof ManageError) throw e;
      }
      await fs.rename(oldSeasonDir, newSeasonDirPath);
      writer.addRenameStep(oldSeasonDir, newSeasonDirPath);
      const nowRename = nowIso();
      const pendingRows = db.raw
        .prepare("SELECT id, source_path FROM pending_items WHERE source_path LIKE ? ESCAPE '\\'")
        .all(likePrefix(oldSeasonDir)) as Array<{ id: number; source_path: string }>;
      for (const pr of pendingRows) {
        const np = newSeasonDirPath + pr.source_path.slice(oldSeasonDir.length);
        db.raw.prepare('UPDATE pending_items SET source_path = ?, updated_at = ? WHERE id = ?').run(np, nowRename, pr.id);
      }
      seasonDir3 = newSeasonDirPath;
    }
    let seasonFiles3: string[] = [];
    try {
      seasonFiles3 = (await fs.readdir(seasonDir3, { withFileTypes: true }))
        .filter((e) => e.isFile() && !isSkippedName(e.name))
        .map((e) => e.name);
    } catch {
      seasonFiles3 = [];
    }
    const hasValidEpisodeNfo = async (fileName: string): Promise<boolean> => {
      const ext = path.extname(fileName);
      const stem = ext ? fileName.slice(0, -ext.length) : fileName;
      const nfoName = seasonFiles3.find((sf) => sf.toLowerCase() === (stem + '.nfo').toLowerCase());
      if (!nfoName) return false;
      try {
        const parsed = parseEpisodeNfo(await fs.readFile(path.join(seasonDir3, nfoName), 'utf8'));
        return parsed.ok;
      } catch {
        return false;
      }
    };
    const targetFiles3: string[] = [];
    for (const f of seasonFiles3) {
      if (!VIDEO_EXTS.has(path.extname(f).toLowerCase())) continue;
      const code = parseEpisodeCodeFromName(f);
      if (code.season != null && code.season !== season) continue;
      if (f === episodeFileName || !(await hasValidEpisodeNfo(f))) targetFiles3.push(f);
    }
    if (targetFiles3.length === 0) throw new ManageError('没有可刮削的待整理分集', 'no_episode_files');
    interface SeasonWriteTask3 {
      oldFile: string;
      newStem: string;
      episode: number;
      epData: import('./tmdb').TmdbTvSeasonEpisode | null;
      epTitle: string;
    }
    const tasks3: SeasonWriteTask3[] = [];
    for (const f of targetFiles3) {
      const ext = path.extname(f);
      const oldStem = f.slice(0, -ext.length);
      const code = parseEpisodeCodeFromName(f);
      const epNum = code.episode ?? (f === episodeFileName ? episode : null);
      if (epNum == null) continue;
      let epData = seasonEpisodes3.get(epNum) || null;
      if (!epData) {
        try {
          epData = await tmdb.getTvEpisode(tmdbId, season, epNum);
        } catch {
          epData = null;
        }
      }
      let epTitle = String(epData?.name || epData?.original_name || '').trim();
      if (!epTitle) {
        try {
          const parsedOld = parseEpisodeNfo(await fs.readFile(path.join(seasonDir3, oldStem + '.nfo'), 'utf8'));
          if (parsedOld.ok) epTitle = parsedOld.title;
        } catch {
          // ignore
        }
      }
      if (!epTitle) epTitle = titleFromEpisodeName(f);
      epTitle = epTitle ? safeNamePart(epTitle) : '';
      const resMatch = /(?:^|[ .\-_])(\d{3,4}p)(?=[ .\-_]|$)/i.exec(oldStem) || /(?:^|[ .\-_])(\d{3,4}p)/i.exec(oldStem);
      const resolution = resMatch ? resMatch[1].toLowerCase() : '';
      const newStem = episodeStem(showTitle, season, epNum, epTitle, resolution);
      const oldStemLower = oldStem.toLowerCase();
      for (const sf of seasonFiles3) {
        const fLower = sf.toLowerCase();
        if (sf === f) {
          const target = newStem + ext;
          if (target !== sf) auxRenames.push({ from: sf, to: target });
        } else if (fLower.startsWith(oldStemLower) && (fLower.length === oldStemLower.length || fLower[oldStemLower.length] === '.' || fLower[oldStemLower.length] === '-')) {
          const target = newStem + sf.slice(oldStem.length);
          if (target !== sf) auxRenames.push({ from: sf, to: target });
        }
      }
      tasks3.push({ oldFile: f, newStem, episode: epNum, epData, epTitle });
    }
    if (tasks3.length === 0) throw new ManageError('没有可刮削的待整理分集', 'no_episode_files');
    // 同季多集时去重重命名源（避免不同目标重复加入）
    const seenRenameFrom = new Set<string>();
    const renameList3 = auxRenames.filter((r) => {
      if (seenRenameFrom.has(r.from)) return false;
      seenRenameFrom.add(r.from);
      return true;
    });
    let renameResult3: ManageResult | null = null;
    if (renameList3.length > 0) {
      renameResult3 = await handleRename({ ...cfg, pendingId: row.id, dirName: undefined, renames: renameList3, deletes: undefined, tmdbId }, db);
    }
    for (const task of tasks3) {
      const epData = task.epData;
      const nfoXml = buildEpisodeNfo({
        showTitle: showTitleRaw,
        season,
        episode: task.episode,
        title: String(epData?.name || task.epTitle || 'Episode ' + task.episode),
        originalTitle: epData?.original_name || undefined,
        overview: epData?.overview || '',
        airDate: epData?.air_date || undefined,
        rating: epData?.vote_average ?? null,
        votes: epData?.vote_count ?? null,
        runtime: epData?.runtime ?? null,
        stillPath: epData?.still_path || null,
      });
      await writer.writeText(path.join(seasonDir3, task.newStem + '.nfo'), nfoXml);
      if (epData?.still_path && !(await hasEpisodeImage(seasonDir3, task.newStem))) {
        const relImg = path.posix.join(path.basename(seasonDir3), task.newStem + '-thumb.jpg');
        await writer.downloadImage(tmdb, stillUrlFor(epData.still_path), path.join(seasonDir3, task.newStem + '-thumb.jpg'), relImg);
      }
    }
    writer.finish();
    return {
      ok: true,
      action: 'scrape_rename',
      tvCase: 3,
      tvCaseLabel: '已有电视剧本季缺失分集（仅处理待整理 ' + tasks3.length + ' 集）',
      operationId: renameResult3?.operationId || null,
      sourcePath: showDir,
      newRoot: showDir,
      dirName: path.basename(showDir),
      previousPath: row.source_path,
      renamed: renameResult3?.renamed || [],
      tmdb: tmdbSummary,
      nfoRebuild: { ok: true, episodeNfos: writer.nfoPaths.length, existingShowNfo: true },
      episodeNfos: writer.nfoPaths,
      handledEpisodes: tasks3.length,
      images: { downloaded: writer.downloaded },
    };
  }

  // case 2：已有剧集新增季 —— 只请求该季 TMDB 数据，只处理该季目录，不动已有季与 tvshow.nfo
  const seasonDetails = await tmdb.getTvSeason(tmdbId, season);
  const seasonEpisodes = new Map<number, import('./tmdb').TmdbTvSeasonEpisode>();
  for (const e of seasonDetails.episodes || []) {
    if (typeof e.episode_number === 'number') seasonEpisodes.set(e.episode_number, e);
  }
  let seasonDir = path.dirname(rp.path);
  const inSeasonSubdir = path.dirname(seasonDir) === showDir;
  const desiredSeasonDirName = 'Season ' + season;
  if (!inSeasonSubdir) seasonDir = showDir;
  if (inSeasonSubdir && path.basename(seasonDir) !== desiredSeasonDirName) {
    const oldSeasonDir = seasonDir;
    const collides = showFiles.some((f) => f.toLowerCase() === desiredSeasonDirName.toLowerCase() && f !== path.basename(oldSeasonDir));
    if (collides) throw new ManageError('目标季目录已存在：' + desiredSeasonDirName, 'target_exists');
    const newSeasonDirPath = path.join(showDir, desiredSeasonDirName);
    try {
      await fs.lstat(newSeasonDirPath);
      if (path.basename(oldSeasonDir) !== desiredSeasonDirName) {
        const sameCase = path.resolve(oldSeasonDir).toLowerCase() === path.resolve(newSeasonDirPath).toLowerCase();
        if (!sameCase) throw new ManageError('目标季目录已存在：' + desiredSeasonDirName, 'target_exists');
      }
    } catch (e) {
      if (e instanceof ManageError) throw e;
    }
    await fs.rename(oldSeasonDir, newSeasonDirPath);
    writer.addRenameStep(oldSeasonDir, newSeasonDirPath);
    // 更新该季下待整理项路径（含当前项）
    const now = nowIso();
    const rows = db.raw.prepare("SELECT id, source_path FROM pending_items WHERE source_path LIKE ? ESCAPE '\\'").all(likePrefix(oldSeasonDir)) as Array<{ id: number; source_path: string }>;
    for (const pr of rows) {
      const np = newSeasonDirPath + pr.source_path.slice(oldSeasonDir.length);
      db.raw.prepare('UPDATE pending_items SET source_path = ?, updated_at = ? WHERE id = ?').run(np, now, pr.id);
    }
    seasonDir = newSeasonDirPath;
    finalEpisodePath = newSeasonDirPath + rp.path.slice(oldSeasonDir.length);
  }
  let seasonFiles: string[] = [];
  try {
    seasonFiles = (await fs.readdir(seasonDir, { withFileTypes: true })).filter((e) => e.isFile() && !isSkippedName(e.name)).map((e) => e.name);
  } catch {
    seasonFiles = [];
  }
  interface SeasonWriteTask { newStem: string; episode: number; epData: import('./tmdb').TmdbTvSeasonEpisode | null; epTitle: string; }
  const tasks: SeasonWriteTask[] = [];
  for (const f of seasonFiles) {
    const ext = path.extname(f);
    if (!VIDEO_EXTS.has(ext.toLowerCase())) continue;
    const code = parseEpisodeCodeFromName(f);
    if (code.episode == null) continue;
    const epNum = code.episode;
    const epData = seasonEpisodes.get(epNum) || null;
    const oldStem = f.slice(0, -ext.length);
    let epTitle = String(epData?.name || epData?.original_name || '').trim();
    if (!epTitle) {
      try {
        const parsedOld = parseEpisodeNfo(await fs.readFile(path.join(seasonDir, oldStem + '.nfo'), 'utf8'));
        if (parsedOld.ok) epTitle = parsedOld.title;
      } catch {
        // ignore
      }
    }
    if (!epTitle) epTitle = titleFromEpisodeName(f);
    epTitle = epTitle ? safeNamePart(epTitle) : '';
    const resMatch = /(?:^|[ .\-_])(\d{3,4}p)(?=[ .\-_]|$)/i.exec(oldStem) || /(?:^|[ .\-_])(\d{3,4}p)/i.exec(oldStem);
    const resolution = resMatch ? resMatch[1].toLowerCase() : '';
    const newStem = episodeStem(showTitle, season, epNum, epTitle, resolution);
    const oldStemLower = oldStem.toLowerCase();
    for (const sf of seasonFiles) {
      const fLower = sf.toLowerCase();
      if (sf === f) {
        const target = newStem + ext;
        if (target !== sf) auxRenames.push({ from: sf, to: target });
      } else if (fLower.startsWith(oldStemLower) && (fLower.length === oldStemLower.length || fLower[oldStemLower.length] === '.' || fLower[oldStemLower.length] === '-')) {
        const target = newStem + sf.slice(oldStem.length);
        if (target !== sf) auxRenames.push({ from: sf, to: target });
      }
    }
    tasks.push({ newStem, episode: epNum, epData, epTitle });
  }
  let renameResult2: ManageResult | null = null;
  if (auxRenames.length > 0) {
    renameResult2 = await handleRename({ ...cfg, pendingId: row.id, dirName: undefined, renames: auxRenames, deletes: undefined, tmdbId }, db);
  }
  for (const task of tasks) {
    const epData = task.epData;
    const nfoXml = buildEpisodeNfo({
      showTitle: showTitleRaw,
      season,
      episode: task.episode,
      title: String(epData?.name || task.epTitle || 'Episode ' + task.episode),
      originalTitle: epData?.original_name || undefined,
      overview: epData?.overview || '',
      airDate: epData?.air_date || undefined,
      rating: epData?.vote_average ?? null,
      votes: epData?.vote_count ?? null,
      runtime: epData?.runtime ?? null,
      stillPath: epData?.still_path || null,
    });
    await writer.writeText(path.join(seasonDir, task.newStem + '.nfo'), nfoXml);
    if (epData?.still_path && !(await hasEpisodeImage(seasonDir, task.newStem))) {
      const relImg = path.posix.join(path.basename(seasonDir), task.newStem + '-thumb.jpg');
      await writer.downloadImage(tmdb, stillUrlFor(epData.still_path), path.join(seasonDir, task.newStem + '-thumb.jpg'), relImg);
    }
  }
  if (seasonDetails.poster_path) {
    const posterName = season === 0 ? 'season-specials-poster.jpg' : 'season' + String(season).padStart(2, '0') + '-poster.jpg';
    await writer.downloadImage(tmdb, tmdbImageUrl('w500', seasonDetails.poster_path), path.join(showDir, posterName), posterName);
  }
  writer.finish();
  return {
    ok: true,
    action: 'scrape_rename',
    tvCase: 2,
    tvCaseLabel: '已有电视剧新增季（仅处理新增季）',
    operationId: renameResult2?.operationId || null,
    sourcePath: showDir,
    newRoot: showDir,
    dirName: path.basename(showDir),
    previousPath: row.source_path,
    renamed: renameResult2?.renamed || [],
    tmdb: tmdbSummary,
    nfoRebuild: { ok: true, episodeNfos: writer.nfoPaths.length, existingShowNfo: true },
    episodeNfos: writer.nfoPaths,
    images: { downloaded: writer.downloaded },
  };
}

/** 根据选定 TMDB 元数据刮削并自动重命名（电影/剧集） */
async function handleScrapeRename(cfg: ManageConfig, db: AppDb): Promise<ManageResult> {
  const row = pendingRow(db, cfg.pendingId);
  const guessed = String(row.guessed_type || '');
  if (guessed !== 'movie' && guessed !== 'tv' && guessed !== 'episode') throw new ManageError('仅支持对待整理电影 / 电视剧执行刮削', 'unsupported_type');
  const key = String(cfg.tmdbKey || '').trim();
  if (!key) throw new ManageError('未配置 TMDB API Key，请在设置页配置后重试', 'no_tmdb_key');
  const rawId = Number(cfg.tmdbId);
  if (!Number.isFinite(rawId) || rawId <= 0 || Math.trunc(rawId) !== rawId) throw new ManageError('缺少有效的 TMDB ID', 'bad_tmdb_id');
  const tmdbId = Math.trunc(rawId);
  const tmdb = new TmdbClient(key, cfg.language || 'zh-CN');
  if (guessed === 'episode') {
    return await handleScrapeEpisodePending(cfg, db, row, tmdb, tmdbId);
  }
  const rp = await resolvePendingPath(cfg, row);
  if (rp.kind !== 'dir') throw new ManageError('仅支持对待整理影视目录执行刮削', 'not_dir');
  const dir = rp.path;
  const originalDirName = path.basename(dir);
  // 同 TMDB 已入库时默认阻止（排除待整理项自身目录）；需显式传入 allowExisting: true 才能作为单独条目继续
  const existingLibraryItems = findExistingLibraryItems(db, guessed === 'tv' ? 'tv' : 'movie', tmdbId, dir);
  if (existingLibraryItems.length > 0 && cfg.allowExisting !== true) {
    const first = existingLibraryItems[0];
    const label = (first.title || 'TMDB ' + tmdbId) + (first.year ? ' (' + first.year + ')' : '');
    const extra = existingLibraryItems.length > 1 ? ' 等 ' + existingLibraryItems.length + ' 条' : '';
    throw new ManageError(
      '该 TMDB 已在库中：' + label + '（目录：' + first.folder_path + extra + '），如仍要作为单独条目刮削请明确确认',
      'already_in_library',
    );
  }
  const renames: Array<{ from: string; to: string }> = [];
  let newDirName = originalDirName;
  let tmdbSummary: { id: number; title: string; originalTitle: string; year: number | null; mediaType: 'movie' | 'tv' };
  let companyData: { productionCompanies: string[]; networks: string[] } = { productionCompanies: [], networks: [] };
  let expectedSeasons: ExpectedSeason[] | null = null;
  let posterPath: string | null = null;
  let backdropPath: string | null = null;
  let seasonPosters: Array<{ season: number; posterPath: string }> = [];
  const tvEpisodeTasks: Array<{
    dirRel: string;
    newStem: string;
    season: number;
    episode: number;
    epData: import('./tmdb').TmdbTvSeasonEpisode | null;
    epTitle: string;
  }> = [];

  if (guessed === 'movie') {
    const details = await tmdb.getMovie(tmdbId);
    companyData = { productionCompanies: uniqueNames(details.production_companies), networks: [] };
    const title = safeNamePart(details.title || details.original_title || row.title || 'Untitled');
    const year = details.release_date ? Number(details.release_date.slice(0, 4)) || null : null;
    if (!year) throw new ManageError('TMDB 电影条目缺少上映年份，无法按规范重命名', 'no_year');
    newDirName = title + ' (' + year + ')';
    posterPath = details.poster_path || null;
    backdropPath = details.backdrop_path || null;
    tmdbSummary = { id: details.id, title: details.title || title, originalTitle: details.original_title || '', year, mediaType: 'movie' };
    const ents = await fs.readdir(dir, { withFileTypes: true });
    const topFiles = ents.filter((e) => e.isFile() && !isSkippedName(e.name)).map((e) => e.name);
    const videos = topFiles.filter((f) => VIDEO_EXTS.has(path.extname(f).toLowerCase())).sort((a, b) => a.localeCompare(b));
    if (videos.length === 0) throw new ManageError('目录内没有视频文件，无法自动重命名', 'no_video');
    if (videos.length > 1) throw new ManageError('目录内存在多个视频文件，无法自动确定主视频，请先手工重命名', 'multiple_videos');
    const video = videos[0];
    const ext = path.extname(video);
    const oldStem = ext ? video.slice(0, -ext.length) : video;
    const enc = await detectMovieEncoding(dir, topFiles, video);
    const newStem = [newDirName, enc.resolution, enc.audioCodec].filter(Boolean).join(' ');
    if (newStem + ext !== video) renames.push({ from: video, to: newStem + ext });
    const oldStemLower = oldStem.toLowerCase();
    for (const f of topFiles) {
      if (f === video) continue;
      const fLower = f.toLowerCase();
      if (fLower === oldStemLower + '.nfo') {
        const target = newStem + '.nfo';
        if (target !== f) renames.push({ from: f, to: target });
      } else if (fLower.startsWith(oldStemLower + '.') && /\.(srt|ass|ssa|sub|vtt)$/i.test(f)) {
        const target = newStem + f.slice(oldStem.length);
        if (target !== f) renames.push({ from: f, to: target });
      }
    }
  } else {
    const details = await tmdb.getTv(tmdbId);
    companyData = { productionCompanies: uniqueNames(details.production_companies), networks: uniqueNames(details.networks) };
    expectedSeasons = normalizeExpectedSeasons(details.seasons);
    const showTitle = safeNamePart(details.name || details.original_name || row.title || 'Untitled');
    const year = details.first_air_date ? Number(details.first_air_date.slice(0, 4)) || null : null;
    if (!year) throw new ManageError('TMDB 电视剧条目缺少首播年份，无法按规范重命名', 'no_year');
    newDirName = showTitle + ' (' + year + ')';
    posterPath = details.poster_path || null;
    backdropPath = details.backdrop_path || null;
    seasonPosters = (details.seasons || [])
      .filter((s) => s && s.poster_path && typeof s.season_number === 'number')
      .map((s) => ({ season: Number(s.season_number), posterPath: String(s.poster_path) }));
    tmdbSummary = { id: details.id, title: details.name || showTitle, originalTitle: details.original_name || '', year, mediaType: 'tv' };

    const ents = await fs.readdir(dir, { withFileTypes: true });
    const subdirs = ents.filter((e) => e.isDirectory() && !isSkippedName(e.name)).map((e) => e.name);
    const seasonDirs: Array<{ oldName: string; season: number; newName: string }> = [];
    const seasonDirMap = new Map<string, string>();
    for (const d of subdirs) {
      const sn = parseSeasonDirName(d);
      if (sn == null) continue;
      seasonDirs.push({ oldName: d, season: sn, newName: 'Season ' + sn });
      seasonDirMap.set(d, 'Season ' + sn);
      if (d !== 'Season ' + sn) renames.push({ from: d, to: 'Season ' + sn });
    }
    interface EpFile { rel: string; dirRel: string; season: number | null; episode: number | null; fileName: string; }
    const epFiles: EpFile[] = [];
    const rootFiles = ents.filter((e) => e.isFile() && !isSkippedName(e.name)).map((e) => e.name);
    for (const f of rootFiles) {
      if (!VIDEO_EXTS.has(path.extname(f).toLowerCase())) continue;
      const code = parseEpisodeCodeFromName(f);
      epFiles.push({ rel: f, dirRel: '', season: code.season, episode: code.episode, fileName: f });
    }
    for (const sd of seasonDirs) {
      let sents: Array<import('node:fs').Dirent> = [];
      try {
        sents = await fs.readdir(path.join(dir, sd.oldName), { withFileTypes: true });
      } catch {
        sents = [];
      }
      for (const e of sents) {
        if (!e.isFile() || isSkippedName(e.name)) continue;
        if (!VIDEO_EXTS.has(path.extname(e.name).toLowerCase())) continue;
        const code = parseEpisodeCodeFromName(e.name);
        epFiles.push({ rel: sd.oldName + '/' + e.name, dirRel: sd.oldName, season: code.season ?? sd.season, episode: code.episode, fileName: e.name });
      }
    }
    const neededSeasons = new Set<number>();
    for (const ep of epFiles) if (ep.season != null) neededSeasons.add(ep.season);
    const epMeta = new Map<string, import('./tmdb').TmdbTvSeasonEpisode>();
    for (const sn of neededSeasons) {
      try {
        const sd = await tmdb.getTvSeason(tmdbId, sn);
        for (const e of sd.episodes || []) {
          if (typeof e.episode_number === 'number') {
            epMeta.set(sn + ':' + e.episode_number, e);
          }
        }
      } catch {
        // 季元数据可选
      }
    }
    for (const ep of epFiles) {
      if (ep.episode == null) continue;
      const season = ep.season;
      const epData = season != null ? epMeta.get(season + ':' + ep.episode) || null : null;
      let epTitle = String(epData?.name || epData?.original_name || '');
      const ext = path.extname(ep.fileName);
      const oldStem = ext ? ep.fileName.slice(0, -ext.length) : ep.fileName;
      if (!epTitle) {
        const nfoRel = ep.dirRel ? ep.dirRel + '/' + oldStem + '.nfo' : oldStem + '.nfo';
        try {
          const xml = await fs.readFile(path.join(dir, nfoRel), 'utf8');
          const parsed = parseEpisodeNfo(xml);
          if (parsed.ok && parsed.title) epTitle = parsed.title;
        } catch {
          // ignore
        }
      }
      if (!epTitle) epTitle = titleFromEpisodeName(ep.fileName);
      epTitle = epTitle ? safeNamePart(epTitle) : '';
      const resMatch = /(?:^|[ .\-_])(\d{3,4}p)(?=[ .\-_]|$)/i.exec(oldStem) || /(?:^|[ .\-_])(\d{3,4}p)/i.exec(oldStem);
      const resolution = resMatch ? resMatch[1].toLowerCase() : '';
      const newStem = episodeStem(showTitle, season ?? 0, ep.episode, epTitle, resolution);
      tvEpisodeTasks.push({
        dirRel: ep.dirRel ? seasonDirMap.get(ep.dirRel) || ep.dirRel : '',
        newStem,
        season: season ?? 0,
        episode: ep.episode,
        epData,
        epTitle,
      });
      const oldStemLower = oldStem.toLowerCase();
      const dirPrefix = ep.dirRel;
      let siblings: string[] = [];
      try {
        siblings = (await fs.readdir(path.join(dir, ep.dirRel), { withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name);
      } catch {
        siblings = [];
      }
      for (const f of siblings) {
        const fLower = f.toLowerCase();
        if (f === ep.fileName) {
          const target = newStem + ext;
          if (target !== f) renames.push({ from: dirPrefix ? dirPrefix + '/' + f : f, to: target });
        } else if (fLower.startsWith(oldStemLower) && (fLower.length === oldStemLower.length || fLower[oldStemLower.length] === '.' || fLower[oldStemLower.length] === '-')) {
          const target = newStem + f.slice(oldStem.length);
          if (target !== f) renames.push({ from: dirPrefix ? dirPrefix + '/' + f : f, to: target });
        }
      }
    }
  }

  const dirChanged = newDirName !== originalDirName;
  let renameResult: ManageResult | null = null;
  if (dirChanged || renames.length > 0) {
    renameResult = await handleRename({ ...cfg, dirName: dirChanged ? newDirName : undefined, renames, deletes: undefined, tmdbId }, db);
  }
  const finalDir = renameResult && typeof renameResult.newRoot === 'string' ? renameResult.newRoot : dir;
  const sourcePath = renameResult && typeof renameResult.sourcePath === 'string' ? renameResult.sourcePath : String(row.source_path);

  let nfoRebuild: Record<string, unknown> | null = null;
  const autoNfo = renameResult && renameResult.nfoRebuild && typeof renameResult.nfoRebuild === 'object' ? (renameResult.nfoRebuild as Record<string, unknown>) : null;
  if (autoNfo && autoNfo.ok === true) {
    nfoRebuild = autoNfo;
  } else {
    try {
      const rebuilt = await handleRebuildNfo({ ...cfg, tmdbId }, db);
      nfoRebuild = { ok: true, operationId: rebuilt.operationId, nfoPath: rebuilt.nfoPath, backupPath: rebuilt.backupPath, tmdb: rebuilt.tmdb };
    } catch (e) {
      nfoRebuild = { ok: false, error: errMsg(e), ...(e instanceof ManageError ? { code: e.code } : {}) };
    }
  }

  const downloaded: string[] = [];
  let imgOpId: string | null = null;
  const saveImage = async (url: string, fileName: string): Promise<void> => {
    if (!imgOpId) {
      imgOpId = shortId('op');
      db.createOperation(imgOpId, 'manual-scrape-images', 'pending:' + row.id);
    }
    const dest = path.join(finalDir, fileName);
    let backupPath: string | null = null;
    if (await pathExists(dest)) {
      const backupDir = path.join(cfg.dataDir, 'backups', imgOpId);
      await ensureDir(backupDir);
      backupPath = path.join(backupDir, timestamp() + '-' + fileName);
      await copyFileAtomic(dest, backupPath);
      db.addBackup(imgOpId, dest, backupPath);
    }
    try {
      await tmdb.downloadImage(url, dest);
      db.addStep(imgOpId, 'write', null, dest, backupPath);
      downloaded.push(fileName);
    } catch {
      // 单张图片失败不阻断刮削
    }
  };
  if (posterPath) await saveImage(tmdbImageUrl('w500', posterPath), 'poster.jpg');
  if (backdropPath) await saveImage(tmdbImageUrl('original', backdropPath), 'fanart.jpg');
  if (guessed === 'tv') {
    for (const sp of seasonPosters) {
      const name = sp.season === 0 ? 'season-specials-poster.jpg' : 'season' + String(sp.season).padStart(2, '0') + '-poster.jpg';
      await saveImage(tmdbImageUrl('w500', sp.posterPath), name);
    }
  }
  if (imgOpId) db.setOperationStatus(imgOpId, downloaded.length > 0 ? 'done' : 'failed');

  // 全新剧集：为所有分集生成 NFO（并按需下载剧照），避免刷新后分集因缺 NFO 再次进入待整理
  let episodeNfos: string[] = [];
  if (guessed === 'tv' && tvEpisodeTasks.length > 0) {
    const writer = createScrapeWriter(cfg, db, row.id);
    for (const task of tvEpisodeTasks) {
      const epDirAbs = task.dirRel ? path.join(finalDir, task.dirRel) : finalDir;
      const epData = task.epData;
      const nfoXml = buildEpisodeNfo({
        showTitle: tmdbSummary.title,
        season: task.season,
        episode: task.episode,
        title: String(epData?.name || task.epTitle || 'Episode ' + task.episode),
        originalTitle: epData?.original_name || undefined,
        overview: epData?.overview || '',
        airDate: epData?.air_date || undefined,
        rating: epData?.vote_average ?? null,
        votes: epData?.vote_count ?? null,
        runtime: epData?.runtime ?? null,
        stillPath: epData?.still_path || null,
      });
      await writer.writeText(path.join(epDirAbs, task.newStem + '.nfo'), nfoXml);
      if (epData?.still_path && !(await hasEpisodeImage(epDirAbs, task.newStem))) {
        const relImg = (task.dirRel ? task.dirRel + '/' : '') + task.newStem + '-thumb.jpg';
        await writer.downloadImage(tmdb, tmdbImageUrl('w780', epData.still_path), path.join(epDirAbs, task.newStem + '-thumb.jpg'), relImg);
      }
    }
    writer.finish();
    episodeNfos = writer.nfoPaths;
    downloaded.push(...writer.downloaded);
  }

  updateItemCompaniesByDir(db, finalDir, guessed === 'tv' ? 'tv' : 'movie', companyData.productionCompanies, companyData.networks);
  if (guessed === 'tv' && expectedSeasons) writeExpectedSeasonsByDir(db, finalDir, expectedSeasons);
  return {
    ok: true,
    action: 'scrape_rename',
    ...(guessed === 'tv' ? { tvCase: 1, tvCaseLabel: '全新电视剧（完整刮削与整理）', episodeNfos } : {}),
    operationId: renameResult?.operationId || null,
    sourcePath,
    newRoot: finalDir,
    dirName: path.basename(finalDir),
    previousPath: row.source_path,
    renamed: renameResult?.renamed || [],
    tmdb: tmdbSummary,
    nfoRebuild,
    images: { downloaded },
    productionCompanies: companyData.productionCompanies,
    networks: companyData.networks,
    ...(expectedSeasons ? { expectedSeasons } : {}),
  };
}

interface TmdbCandidateImage {
  file_path: string;
  width: number | null;
  height: number | null;
  aspect_ratio: number | null;
  language: string;
  vote_average: number;
}

type ImageKind = 'poster' | 'fanart' | 'season_poster' | 'episode_image';

function normalizeImageKind(raw: unknown): ImageKind {
  const k = typeof raw === 'string' ? raw.trim() : '';
  if (k === 'poster' || k === 'fanart' || k === 'season_poster' || k === 'episode_image') return k;
  throw new ManageError('缺少或无效的图片类型（poster / fanart / season_poster / episode_image）', 'bad_kind');
}

function normalizeImageCandidates(
  list: Array<{ file_path?: string; width?: number; height?: number; aspect_ratio?: number; iso_639_1?: string | null; vote_average?: number }> | undefined,
  kind: ImageKind,
): Array<TmdbCandidateImage & { preview_url: string }> {
  const seen = new Set<string>();
  const rank = (lang: string): number => {
    const l = lang.toLowerCase();
    if (l.startsWith('zh')) return 0;
    if (l === '') return 1;
    return 2;
  };
  const items: TmdbCandidateImage[] = [];
  for (const raw of list || []) {
    const fp = typeof raw.file_path === 'string' ? raw.file_path.trim() : '';
    if (!fp || !/^\/[A-Za-z0-9_.-]+\.(?:jpg|jpeg|png|webp)$/i.test(fp)) continue;
    if (seen.has(fp)) continue;
    seen.add(fp);
    items.push({
      file_path: fp,
      width: typeof raw.width === 'number' ? raw.width : null,
      height: typeof raw.height === 'number' ? raw.height : null,
      aspect_ratio: typeof raw.aspect_ratio === 'number' ? raw.aspect_ratio : null,
      language: typeof raw.iso_639_1 === 'string' ? raw.iso_639_1 : '',
      vote_average: typeof raw.vote_average === 'number' ? raw.vote_average : 0,
    });
  }
  items.sort((a, b) => rank(a.language) - rank(b.language) || b.vote_average - a.vote_average || (b.width || 0) - (a.width || 0));
  const previewSize = kind === 'poster' || kind === 'season_poster' ? 'w342' : 'w780';
  return items.map((x) => ({ ...x, preview_url: tmdbImageUrl(previewSize, x.file_path) }));
}

async function listJpegCandidates(dir: string): Promise<Array<{ name: string; path: string; size: number }>> {
  const out: Array<{ name: string; path: string; size: number }> = [];
  try {
    const ents = await fs.readdir(dir, { withFileTypes: true });
    for (const ent of ents) {
      if (!ent.isFile() || isSkippedName(ent.name)) continue;
      const ext = path.extname(ent.name).toLowerCase();
      if (ext !== '.jpg' && ext !== '.jpeg') continue;
      const full = path.join(dir, ent.name);
      let size = 0;
      try {
        size = (await fs.stat(full)).size;
      } catch {
        size = 0;
      }
      out.push({ name: ent.name, path: full, size });
    }
  } catch {
    // ignore
  }
  const rank = (name: string): number => {
    const n = name.toLowerCase();
    if (n === 'poster.jpg' || n === 'poster.jpeg') return 0;
    if (n === 'fanart.jpg' || n === 'fanart.jpeg') return 1;
    if (/^season(?:-specials|\d+)-poster\.jpe?g$/.test(n)) return 2;
    return 3;
  };
  out.sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name, 'zh-CN'));
  return out;
}

async function handleImageCandidates(cfg: ManageConfig, db: AppDb): Promise<ManageResult> {
  const { row, dir } = await itemContext(cfg, db, cfg.itemId);
  const kind = normalizeImageKind(cfg.kind);
  let season: number | null = null;
  let episodeRow: EpisodeCtxRow | null = null;
  let localDir = dir;
  let destName = '';
  let currentPath: string | null = null;
  if (kind === 'poster' || kind === 'fanart') {
    destName = kind === 'poster' ? 'poster.jpg' : 'fanart.jpg';
    currentPath = kind === 'poster' ? row.poster_path || null : row.fanart_path || null;
  } else if (kind === 'season_poster') {
    if (row.type !== 'tv') throw new ManageError('仅电视剧支持选择季海报', 'unsupported_type');
    const sn = Number(cfg.season);
    if (!Number.isFinite(sn) || Math.trunc(sn) !== sn || sn < 0) throw new ManageError('缺少有效的季号', 'bad_season');
    season = Math.trunc(sn);
    destName = season === 0 ? 'season-specials-poster.jpg' : 'season' + String(season).padStart(2, '0') + '-poster.jpg';
    const dest = path.join(dir, destName);
    currentPath = (await pathExists(dest)) ? dest : null;
  } else {
    if (row.type !== 'tv') throw new ManageError('仅电视剧支持选择分集缩略图', 'unsupported_type');
    episodeRow = episodeContext(db, row.id, cfg.episodeId);
    const destInfo = await resolveEpisodeThumbDest(dir, episodeRow);
    localDir = destInfo.localDir;
    destName = destInfo.destName;
    currentPath = (await pathExists(destInfo.dest)) ? destInfo.dest : episodeRow.image_path || null;
  }
  const tmdbId = String(row.tmdb_id || '').trim();
  const key = String(cfg.tmdbKey || '').trim();
  let candidates: Array<TmdbCandidateImage & { preview_url: string }> = [];
  let warning = '';
  let canQueryTmdb = true;
  if (kind === 'episode_image' && episodeRow) {
    if (episodeRow.season == null || episodeRow.episode == null) {
      canQueryTmdb = false;
      warning = '当前分集缺少季/集号，无法查询 TMDB 剧照，仅显示目录内本地图片';
    }
  }
  if (!tmdbId) {
    canQueryTmdb = false;
    warning = '当前条目缺少 TMDB ID，仅显示目录内本地图片';
  } else if (!key) {
    canQueryTmdb = false;
    warning = '未配置 TMDB API Key，仅显示目录内本地图片';
  }
  if (canQueryTmdb && tmdbId && key) {
    try {
      const tmdb = new TmdbClient(key, cfg.language || 'zh-CN');
      let images: { posters?: Array<any>; backdrops?: Array<any>; stills?: Array<any> };
      if (kind === 'poster' || kind === 'fanart') {
        images = row.type === 'tv' ? await tmdb.getTvImages(Number(tmdbId)) : await tmdb.getMovieImages(Number(tmdbId));
        candidates = normalizeImageCandidates(kind === 'poster' ? images.posters : images.backdrops, kind);
      } else if (kind === 'season_poster') {
        images = await tmdb.getTvSeasonImages(Number(tmdbId), season as number);
        candidates = normalizeImageCandidates(images.posters, kind);
      } else if (episodeRow) {
        images = await tmdb.getTvEpisodeImages(Number(tmdbId), Number(episodeRow.season), Number(episodeRow.episode));
        candidates = normalizeImageCandidates(images.stills, kind);
      }
    } catch (e) {
      warning = '获取 TMDB 图片失败，仅显示目录内本地图片：' + errMsg(e);
    }
  }
  const local = await listJpegCandidates(localDir);
  return {
    ok: true,
    action: 'image_candidates',
    itemId: row.id,
    mediaType: row.type,
    kind,
    tmdbId: tmdbId || null,
    title: row.title || '',
    season: season != null ? season : undefined,
    episodeId: episodeRow ? episodeRow.id : undefined,
    episodeNumber: episodeRow && episodeRow.episode != null ? Number(episodeRow.episode) : undefined,
    destName,
    currentPath: currentPath || null,
    candidates,
    local,
    warning: warning || undefined,
  };
}

async function handleItemSetImage(cfg: ManageConfig, db: AppDb): Promise<ManageResult> {
  const { row, dir } = await itemContext(cfg, db, cfg.itemId);
  const kind = normalizeImageKind(cfg.kind);
  let season: number | null = null;
  let episodeRow: EpisodeCtxRow | null = null;
  let localDir = dir;
  let dest: string;
  let destName: string;
  let downloadSize: string;
  if (kind === 'poster' || kind === 'fanart') {
    destName = kind === 'poster' ? 'poster.jpg' : 'fanart.jpg';
    dest = path.join(dir, destName);
    downloadSize = kind === 'poster' ? 'w500' : 'original';
  } else if (kind === 'season_poster') {
    if (row.type !== 'tv') throw new ManageError('仅电视剧支持选择季海报', 'unsupported_type');
    const sn = Number(cfg.season);
    if (!Number.isFinite(sn) || Math.trunc(sn) !== sn || sn < 0) throw new ManageError('缺少有效的季号', 'bad_season');
    season = Math.trunc(sn);
    destName = season === 0 ? 'season-specials-poster.jpg' : 'season' + String(season).padStart(2, '0') + '-poster.jpg';
    dest = path.join(dir, destName);
    downloadSize = 'w500';
  } else {
    if (row.type !== 'tv') throw new ManageError('仅电视剧支持选择分集缩略图', 'unsupported_type');
    episodeRow = episodeContext(db, row.id, cfg.episodeId);
    const destInfo = await resolveEpisodeThumbDest(dir, episodeRow);
    localDir = destInfo.localDir;
    dest = destInfo.dest;
    destName = destInfo.destName;
    downloadSize = 'w780';
  }
  if (!isStrictlyInside(dir, dest)) throw new ManageError('图片目标路径越界', 'outside_root');
  const tmdbPath = typeof cfg.tmdbPath === 'string' ? cfg.tmdbPath.trim() : '';
  const localName = typeof cfg.localName === 'string' ? cfg.localName.trim() : '';
  const uploadPath = typeof cfg.uploadPath === 'string' ? cfg.uploadPath.trim() : '';
  const sourceCount = [tmdbPath !== '', localName !== '', uploadPath !== ''].filter(Boolean).length;
  if (sourceCount !== 1) throw new ManageError('请选择一张 TMDB 图片、目录内本地图片或上传本地图片', 'bad_source');
  let localSource: string | null = null;
  let uploadSource: string | null = null;
  const kindLabel = kind === 'poster' ? '封面' : kind === 'fanart' ? '同人画' : kind === 'season_poster' ? '季海报' : '缩略图';
  if (uploadPath !== '') {
    let st;
    try {
      st = await fs.lstat(uploadPath);
    } catch {
      throw new ManageError('上传的图片临时文件不存在，请重新选择图片', 'upload_missing');
    }
    if (st.isSymbolicLink() || !st.isFile()) throw new ManageError('无效的上传图片', 'bad_upload');
    if (st.size <= 0) throw new ManageError('上传图片为空', 'bad_upload');
    if (st.size > 20 * 1024 * 1024) throw new ManageError('上传图片过大（最大 20MB）', 'upload_too_large');
    let fh;
    try {
      fh = await fs.open(uploadPath, 'r');
      const head = Buffer.alloc(3);
      const { bytesRead } = await fh.read(head, 0, 3, 0);
      if (bytesRead < 3 || head[0] !== 0xff || head[1] !== 0xd8 || head[2] !== 0xff) {
        throw new ManageError('仅支持 JPG/JPEG 图片（浏览器会自动将其他格式转换为 JPG）', 'bad_image');
      }
    } finally {
      if (fh) await fh.close();
    }
    uploadSource = uploadPath;
  } else if (localName !== '') {
    if (localName !== path.basename(localName) || localName.startsWith('.') || localName.includes('/') || localName.includes('\\')) {
      throw new ManageError('无效的本地图片名', 'bad_name');
    }
    if (localName.toLowerCase() === destName.toLowerCase()) {
      throw new ManageError('该图片已是当前' + kindLabel, 'same_image');
    }
    const src = path.join(localDir, localName);
    const ext = path.extname(localName).toLowerCase();
    if (ext !== '.jpg' && ext !== '.jpeg') throw new ManageError('本地图片仅支持 JPG/JPEG 格式', 'bad_image');
    let st;
    try {
      st = await fs.stat(src);
    } catch {
      throw new ManageError('本地图片不存在：' + localName, 'not_found');
    }
    if (!st.isFile()) throw new ManageError('本地图片不存在：' + localName, 'not_found');
    const realSrc = await fs.realpath(src);
    if (!isStrictlyInside(dir, realSrc)) throw new ManageError('本地图片路径越界', 'outside_root');
    localSource = realSrc;
  } else {
    if (!/^\/[A-Za-z0-9_.-]+\.(?:jpg|jpeg|png|webp)$/i.test(tmdbPath)) throw new ManageError('无效的 TMDB 图片路径', 'bad_path');
    if (!String(cfg.tmdbKey || '').trim()) throw new ManageError('未配置 TMDB API Key，无法下载 TMDB 图片', 'no_tmdb_key');
  }
  const opId = shortId('op');
  db.createOperation(opId, 'manual-set-image', row.id);
  let backupPath: string | null = null;
  try {
    if (await pathExists(dest)) {
      const backupDir = path.join(cfg.dataDir, 'backups', opId);
      await ensureDir(backupDir);
      backupPath = path.join(backupDir, timestamp() + '-' + destName);
      await copyFileAtomic(dest, backupPath);
      db.addBackup(opId, dest, backupPath);
    }
    if (uploadSource) {
      await copyFileAtomic(uploadSource, dest);
    } else if (localSource) {
      await copyFileAtomic(localSource, dest);
    } else {
      const tmdb = new TmdbClient(String(cfg.tmdbKey || ''), cfg.language || 'zh-CN');
      await tmdb.downloadImage(tmdbImageUrl(downloadSize, tmdbPath), dest);
    }
    db.addStep(opId, 'write', null, dest, backupPath);
    db.setOperationStatus(opId, 'done');
  } catch (e) {
    db.setOperationStatus(opId, 'failed');
    if (e instanceof ManageError) throw e;
    throw new ManageError('保存图片失败：' + errMsg(e), 'image_failed');
  }
  return {
    ok: true,
    action: 'item_set_image',
    sourcePath: dir,
    mediaType: row.type,
    kind,
    season: season != null ? season : undefined,
    episodeId: episodeRow ? episodeRow.id : undefined,
    destName,
    imagePath: dest,
    backupPath,
    operationId: opId,
    image: uploadPath ? 'upload:' + (typeof cfg.uploadName === 'string' && cfg.uploadName.trim() ? cfg.uploadName.trim() : 'local') : localName || tmdbPath,
    source: uploadPath ? 'upload' : localName ? 'local' : 'tmdb',
  };
}

async function handleItemRescrape(cfg: ManageConfig, db: AppDb): Promise<ManageResult> {
  const { row, dir } = await itemContext(cfg, db, cfg.itemId);
  const key = String(cfg.tmdbKey || '').trim();
  if (!key) throw new ManageError('未配置 TMDB API Key，请在设置页配置后重试', 'no_tmdb_key');
  const rawId = Number(cfg.tmdbId);
  if (!Number.isFinite(rawId) || rawId <= 0 || Math.trunc(rawId) !== rawId) throw new ManageError('缺少有效的 TMDB ID', 'bad_tmdb_id');
  const tmdbId = Math.trunc(rawId);
  const tmdb = new TmdbClient(key, cfg.language || 'zh-CN');
  const genreMap = loadGenreMap(db.raw);
  const mediaType: 'movie' | 'tv' = row.type === 'tv' ? 'tv' : 'movie';
  const parts = resolveRescrapeParts(cfg.parts, mediaType);
  const writeNfo = Array.from(parts).some((p) => !RESCRAPE_IMAGE_PARTS.has(p));
  const nfoPathCheck = row.nfo_path ? path.resolve(String(row.nfo_path)) : '';
  const imagesToDownload: Array<{ name: string; url: string }> = [];
  const missingImages: string[] = [];
  let nfoPath = '';
  let oldXml = '';
  let oldParsed: ReturnType<typeof parseShowNfo> | null = null;
  let xml = '';
  let expectedRoot: 'movie' | 'tvshow' = 'movie';
  let companyData: { productionCompanies: string[]; networks: string[] } = { productionCompanies: [], networks: [] };
  let expectedSeasons: ExpectedSeason[] | null = null;
  let info: { id: number; title: string; originalTitle: string; year: number | null; mediaType: 'movie' | 'tv' };
  if (mediaType === 'movie') {
    const ents = await fs.readdir(dir, { withFileTypes: true });
    const files = ents.filter((e) => e.isFile() && !isSkippedName(e.name)).map((e) => e.name);
    const videos = files.filter((f) => VIDEO_EXTS.has(path.extname(f).toLowerCase())).sort((a, b) => a.localeCompare(b));
    if (videos.length === 0) throw new ManageError('目录内没有视频文件，无法重选刮削', 'no_video');
    const videoBase = row.video_path ? path.basename(String(row.video_path)) : '';
    const primary = videos.includes(videoBase) ? videoBase : videos[0];
    let nfoName = '';
    if (nfoPathCheck && path.dirname(nfoPathCheck) === dir && path.extname(nfoPathCheck).toLowerCase() === '.nfo') {
      const base = path.basename(nfoPathCheck);
      if (files.some((f) => f.toLowerCase() === base.toLowerCase())) nfoName = files.find((f) => f.toLowerCase() === base.toLowerCase()) || base;
    }
    if (!nfoName) {
      const expectedBase = primary.slice(0, primary.length - path.extname(primary).length) + '.nfo';
      const existing = files.find((f) => f.toLowerCase() === expectedBase.toLowerCase());
      if (existing) nfoName = existing;
      else {
        const nfos = files.filter((f) => path.extname(f).toLowerCase() === '.nfo');
        nfoName = nfos.length === 1 ? nfos[0] : expectedBase;
      }
    }
    nfoPath = path.join(dir, nfoName);
    if (await pathExists(nfoPath)) {
      try {
        oldXml = await fs.readFile(nfoPath, 'utf8');
        const parsed = parseMovieNfo(oldXml);
        if (parsed.ok) oldParsed = parsed;
      } catch {
        oldXml = '';
      }
    }
    const details = await tmdb.getMovie(tmdbId);
    if (parts.has('companies')) {
      companyData = { productionCompanies: uniqueNames(details.production_companies), networks: [] };
    }
    const newPosterUrl = details.poster_path ? tmdbImageUrl('w500', details.poster_path) : '';
    const newFanartUrl = details.backdrop_path ? tmdbImageUrl('original', details.backdrop_path) : '';
    const posterUrl = parts.has('poster') && newPosterUrl ? newPosterUrl : extractNfoPosterUrl(oldXml);
    const fanartUrl = parts.has('fanart') && newFanartUrl ? newFanartUrl : extractNfoFanartUrl(oldXml);
    if (writeNfo) {
      let probed: import('./media').MediaInfo | null = null;
      try {
        probed = await probeMedia(path.join(dir, primary));
      } catch {
        probed = null;
      }
      xml = buildMovieNfo(details, posterUrl, fanartUrl, probed, genreMap, {
        oldNfo: oldParsed,
        selectedFields: parts,
        imdbRating: row.imdb_rating ?? oldParsed?.imdb_rating ?? null,
        imdbVotes: row.imdb_votes ?? oldParsed?.imdb_votes ?? null,
      });
      expectedRoot = 'movie';
      if (oldXml) {
        try {
          const fileInfo = extractFileInfo(oldXml);
          if (fileInfo && !xml.includes('<fileinfo>')) xml = injectFileInfo(xml, fileInfo, expectedRoot);
        } catch {
          // ignore
        }
      }
    }
    if (parts.has('poster')) {
      if (details.poster_path) imagesToDownload.push({ name: 'poster.jpg', url: tmdbImageUrl('w500', details.poster_path) });
      else missingImages.push('海报');
    }
    if (parts.has('fanart')) {
      if (details.backdrop_path) imagesToDownload.push({ name: 'fanart.jpg', url: tmdbImageUrl('original', details.backdrop_path) });
      else missingImages.push('同人画');
    }
    info = {
      id: details.id,
      title: details.title || details.original_title || '',
      originalTitle: details.original_title || '',
      year: details.release_date ? Number(details.release_date.slice(0, 4)) || null : null,
      mediaType: 'movie',
    };
  } else {
    const ents = await fs.readdir(dir, { withFileTypes: true });
    const files = ents.filter((e) => e.isFile()).map((e) => e.name);
    const existing = files.find((f) => f.toLowerCase() === 'tvshow.nfo');
    nfoPath = path.join(dir, existing || 'tvshow.nfo');
    if (await pathExists(nfoPath)) {
      try {
        oldXml = await fs.readFile(nfoPath, 'utf8');
        const parsed = parseShowNfo(oldXml);
        if (parsed.ok) oldParsed = parsed;
      } catch {
        oldXml = '';
      }
    }
    const details = await tmdb.getTv(tmdbId);
    const existingTmdbId = String(row.tmdb_id || '').trim();
    // 只有在本次刮削实际沿用/更新为所选 TMDB ID 时才同步预期季，避免仅更新其他字段时误写另一部剧的季信息
    if (parts.has('ids') || existingTmdbId === '' || existingTmdbId === String(tmdbId)) {
      expectedSeasons = normalizeExpectedSeasons(details.seasons);
    }
    if (parts.has('companies')) {
      companyData = { productionCompanies: uniqueNames(details.production_companies), networks: uniqueNames(details.networks) };
    }
    const newPosterUrl = details.poster_path ? tmdbImageUrl('w500', details.poster_path) : '';
    const newFanartUrl = details.backdrop_path ? tmdbImageUrl('original', details.backdrop_path) : '';
    const posterUrl = parts.has('poster') && newPosterUrl ? newPosterUrl : extractNfoPosterUrl(oldXml);
    const fanartUrl = parts.has('fanart') && newFanartUrl ? newFanartUrl : extractNfoFanartUrl(oldXml);
    if (writeNfo) {
      xml = buildTvShowNfo(details, posterUrl, fanartUrl, genreMap, {
        oldNfo: oldParsed,
        selectedFields: parts,
        imdbRating: row.imdb_rating ?? oldParsed?.imdb_rating ?? null,
        imdbVotes: row.imdb_votes ?? oldParsed?.imdb_votes ?? null,
      });
      expectedRoot = 'tvshow';
      if (oldXml) {
        try {
          const fileInfo = extractFileInfo(oldXml);
          if (fileInfo) xml = injectFileInfo(xml, fileInfo, expectedRoot);
        } catch {
          // ignore
        }
      }
    }
    if (parts.has('poster')) {
      if (details.poster_path) imagesToDownload.push({ name: 'poster.jpg', url: tmdbImageUrl('w500', details.poster_path) });
      else missingImages.push('海报');
    }
    if (parts.has('fanart')) {
      if (details.backdrop_path) imagesToDownload.push({ name: 'fanart.jpg', url: tmdbImageUrl('original', details.backdrop_path) });
      else missingImages.push('同人画');
    }
    if (parts.has('seasonPosters')) {
      let seasonPosterCount = 0;
      for (const s of details.seasons || []) {
        if (!s || !s.poster_path || typeof s.season_number !== 'number') continue;
        const name = s.season_number === 0 ? 'season-specials-poster.jpg' : 'season' + String(s.season_number).padStart(2, '0') + '-poster.jpg';
        imagesToDownload.push({ name, url: tmdbImageUrl('w500', s.poster_path) });
        seasonPosterCount++;
      }
      if (seasonPosterCount === 0) missingImages.push('季海报');
    }
    info = {
      id: details.id,
      title: details.name || details.original_name || '',
      originalTitle: details.original_name || '',
      year: details.first_air_date ? Number(details.first_air_date.slice(0, 4)) || null : null,
      mediaType: 'tv',
    };
  }
  if (writeNfo) {
    if (!isStrictlyInside(dir, nfoPath)) throw new ManageError('NFO 目标路径越界：' + nfoPath, 'outside_root');
    const val = validateNfoXml(xml, expectedRoot);
    if (!val.ok) throw new ManageError('生成的 NFO 校验失败：' + (val.error || '未知错误'), 'bad_nfo');
  }
  const opId = shortId('op');
  db.createOperation(opId, 'manual-rescrape-item', row.id);
  let backupPath: string | null = null;
  const downloaded: string[] = [];
  const failed: string[] = [];
  try {
    if (writeNfo) {
      if (await pathExists(nfoPath)) {
        const backupDir = path.join(cfg.dataDir, 'backups', opId);
        await ensureDir(backupDir);
        backupPath = path.join(backupDir, timestamp() + '-' + path.basename(nfoPath));
        await copyFileAtomic(nfoPath, backupPath);
        db.addBackup(opId, nfoPath, backupPath);
      }
      await writeFileAtomic(nfoPath, xml);
      const written = await fs.readFile(nfoPath, 'utf8');
      const check = validateNfoXml(written, expectedRoot);
      if (!check.ok) throw new ManageError('写入后 NFO 校验失败：' + (check.error || '未知错误'), 'bad_nfo');
      db.addStep(opId, 'write', null, nfoPath, backupPath);
    }
    for (const img of imagesToDownload) {
      const dest = path.join(dir, img.name);
      if (!isStrictlyInside(dir, dest)) continue;
      let imgBackup: string | null = null;
      try {
        if (await pathExists(dest)) {
          const backupDir = path.join(cfg.dataDir, 'backups', opId);
          await ensureDir(backupDir);
          imgBackup = path.join(backupDir, timestamp() + '-' + img.name);
          await copyFileAtomic(dest, imgBackup);
          db.addBackup(opId, dest, imgBackup);
        }
        await tmdb.downloadImage(img.url, dest);
        db.addStep(opId, 'write', null, dest, imgBackup);
        downloaded.push(img.name);
      } catch {
        failed.push(img.name);
      }
    }
    db.setOperationStatus(opId, 'done');
  } catch (e) {
    db.setOperationStatus(opId, 'failed');
    if (e instanceof ManageError) throw e;
    throw new ManageError('重选刮削写入失败：' + errMsg(e), 'write_failed');
  }
  if (parts.has('companies')) updateItemCompaniesById(db, row.id, companyData.productionCompanies, companyData.networks);
  if (row.type === 'tv' && expectedSeasons) writeExpectedSeasonsById(db, row.id, expectedSeasons);
  return {
    ok: true,
    action: 'item_rescrape',
    sourcePath: dir,
    operationId: opId,
    nfoPath: writeNfo ? nfoPath : null,
    nfoUpdated: writeNfo,
    backupPath,
    mediaType: info.mediaType,
    tmdb: info,
    updatedParts: Array.from(parts),
    missingImages,
    images: { downloaded, failed },
    ...(parts.has('companies') ? { productionCompanies: companyData.productionCompanies, networks: companyData.networks } : {}),
    ...(expectedSeasons ? { expectedSeasons } : {}),
  };
}

interface PlannedFileDelete {
  rel: string;
  abs: string;
  size: number;
}

async function resolveDeleteTargetDir(itemDir: string, rawDir: unknown): Promise<{ root: string; rel: string }> {
  const raw = typeof rawDir === 'string' ? rawDir.trim() : '';
  if (raw === '') return { root: itemDir, rel: '' };
  const rel = raw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (rel === '' || rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) {
    throw new ManageError('无效的子目录路径：' + raw, 'bad_path');
  }
  const segs = rel.split('/');
  if (segs.some((x) => x === '' || x === '.' || x === '..')) {
    throw new ManageError('子目录路径包含非法片段：' + raw, 'bad_path');
  }
  if (segs.some((x) => isSkippedName(x))) {
    throw new ManageError('不允许操作跳过/隐藏目录：' + raw, 'bad_path');
  }
  let cur = itemDir;
  for (const seg of segs) {
    cur = path.join(cur, seg);
    let lst;
    try {
      lst = await fs.lstat(cur);
    } catch {
      throw new ManageError('子目录不存在：' + raw, 'not_found');
    }
    if (lst.isSymbolicLink()) throw new ManageError('拒绝通过符号链接目录操作：' + raw, 'unsafe_path');
    if (!lst.isDirectory()) throw new ManageError('指定路径不是目录：' + raw, 'not_dir');
  }
  const real = await fs.realpath(cur);
  if (!isStrictlyInside(itemDir, real)) throw new ManageError('子目录不在条目目录内：' + raw, 'outside_root');
  return { root: real, rel };
}

async function validateFileDeleteRel(
  targetRoot: string,
  raw: unknown,
  seen: Set<string>,
): Promise<PlannedFileDelete> {
  const rawStr = typeof raw === 'string' ? raw : '';
  const rel = rawStr.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (rel === '' || rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) {
    throw new ManageError('无效的相对路径：' + rawStr, 'bad_path');
  }
  const segs = rel.split('/');
  if (segs.some((x) => x === '' || x === '.' || x === '..')) {
    throw new ManageError('路径包含非法片段：' + rawStr, 'bad_path');
  }
  if (segs.some((x) => isSkippedName(x))) {
    throw new ManageError('不允许删除跳过/隐藏项：' + rawStr, 'bad_path');
  }
  if (seen.has(rel)) throw new ManageError('重复的删除路径：' + rawStr, 'bad_request');
  seen.add(rel);
  const absRaw = path.resolve(targetRoot, rel);
  if (!isStrictlyInside(targetRoot, absRaw)) throw new ManageError('删除路径越界：' + rawStr, 'outside_root');
  let cur = targetRoot;
  for (let i = 0; i < segs.length; i++) {
    cur = path.join(cur, segs[i]);
    let lst;
    try {
      lst = await fs.lstat(cur);
    } catch {
      throw new ManageError('要删除的文件不存在：' + rawStr, 'not_found');
    }
    if (lst.isSymbolicLink()) throw new ManageError('拒绝通过符号链接操作：' + rawStr, 'unsafe_path');
    if (i < segs.length - 1) {
      if (!lst.isDirectory()) throw new ManageError('要删除的文件路径无效：' + rawStr, 'not_found');
      continue;
    }
    if (!lst.isFile()) throw new ManageError('只能删除普通文件：' + rawStr, 'not_file');
    const real = await fs.realpath(cur);
    if (!isStrictlyInside(targetRoot, real)) throw new ManageError('删除路径越界：' + rawStr, 'outside_root');
    if (isWhitelistedFile(path.basename(real))) {
      throw new ManageError('白名单内文件不允许删除：' + path.basename(real), 'protected_file');
    }
    return { rel, abs: real, size: lst.size };
  }
  throw new ManageError('无效的相对路径：' + rawStr, 'bad_path');
}

/**
 * 删除影视目录 / 季目录（文件列表弹窗）内的白名单之外普通文件。
 * 仅允许删除普通文件，隐藏/跳过项、符号链接、白名单内文件一律拒绝；永久删除并写审计。
 */
async function handleItemDeleteFiles(cfg: ManageConfig, db: AppDb): Promise<ManageResult> {
  const { row, dir: itemDir } = await itemContext(cfg, db, cfg.itemId);
  const target = await resolveDeleteTargetDir(itemDir, cfg.dir);
  const rawDeletes = cfg.deletes;
  if (!Array.isArray(rawDeletes) || rawDeletes.length === 0) {
    throw new ManageError('请先选择要删除的文件', 'bad_request');
  }
  if (rawDeletes.length > 500) throw new ManageError('一次最多删除 500 个文件', 'too_many_files');
  const seen = new Set<string>();
  const planned: PlannedFileDelete[] = [];
  for (const raw of rawDeletes) {
    planned.push(await validateFileDeleteRel(target.root, raw, seen));
  }
  const opId = shortId('op');
  db.createOperation(opId, 'manual-delete-files', 'item:' + row.id);
  const deleted: Array<{ rel: string; path: string; size: number }> = [];
  try {
    for (const f of planned) {
      let cur;
      try {
        cur = await fs.lstat(f.abs);
      } catch {
        throw new ManageError('要删除的文件不存在：' + f.rel, 'not_found');
      }
      if (!cur.isFile() || cur.isSymbolicLink()) throw new ManageError('只能删除普通文件：' + f.rel, 'not_file');
      if (isWhitelistedFile(path.basename(f.abs))) {
        throw new ManageError('白名单内文件不允许删除：' + path.basename(f.abs), 'protected_file');
      }
      await fs.unlink(f.abs);
      db.addStep(opId, 'delete', f.abs, null);
      deleted.push({ rel: f.rel, path: f.abs, size: f.size });
    }
    db.setOperationStatus(opId, 'done');
  } catch (e) {
    db.setOperationStatus(opId, 'failed');
    throw e;
  }
  return {
    ok: true,
    action: 'item_delete_files',
    operationId: opId,
    sourcePath: itemDir,
    targetDir: target.root,
    dir: target.rel,
    deleted,
    deletedCount: deleted.length,
  };
}

async function handleDeleteDir(cfg: ManageConfig, db: AppDb): Promise<ManageResult> {
  const row = pendingRow(db, cfg.pendingId);
  const guessed = String(row.guessed_type || '');
  if (guessed !== 'movie' && guessed !== 'tv') {
    throw new ManageError('仅支持删除电影 / 电视剧目录（不支持删除单集所在目录）', 'unsupported_type');
  }
  const rp = await resolvePendingPath(cfg, row);
  if (rp.kind !== 'dir') throw new ManageError('该项不是目录，拒绝删除', 'not_dir');
  const dir = rp.path;
  if (path.dirname(dir) !== rp.root) {
    throw new ManageError('仅允许删除媒体根目录下的单个顶层影视目录：' + dir, 'not_top_level');
  }
  const indexed = countIndexedDir(db, dir);
  if (indexed > 0) {
    throw new ManageError('该目录包含已索引的条目（' + indexed + '），拒绝直接删除；请先确认是否为规范影视目录', 'indexed_dir');
  }
  const base = path.basename(dir);
  const confirm = typeof cfg.confirm === 'string' ? cfg.confirm : '';
  if (confirm !== base) {
    throw new ManageError('确认名称不匹配：请输入目录名「' + base + '」以确认删除', 'confirm_mismatch');
  }
  const opId = shortId('op');
  db.createOperation(opId, 'manual-delete', 'pending:' + row.id);
  db.addStep(opId, 'delete', dir, null);
  try {
    await fs.rm(dir, { recursive: true, force: false, maxRetries: 2, retryDelay: 200 });
    db.setOperationStatus(opId, 'done');
    db.raw.prepare('DELETE FROM pending_items WHERE id = ?').run(row.id);
    try {
      await pruneCollectionsByLibrary(db, cfg.dataDir);
    } catch {
      // 系列清理失败不影响目录删除结果
    }
  } catch (e) {
    db.setOperationStatus(opId, 'failed');
    throw e;
  }
  return { ok: true, action: 'delete_dir', operationId: opId, deletedPath: dir, dirName: base };
}

interface ItemDeleteTarget {
  row: ItemCtxRow;
  dir: string;
  rawDir: string;
  root: RootInfo;
  base: string;
  topLevel: boolean;
  rootKindMatches: boolean;
  others: Array<{ id: string; type: string; title: string | null }>;
}

async function resolveItemDeleteTarget(cfg: ManageConfig, db: AppDb, rawItemId: unknown): Promise<ItemDeleteTarget> {
  const ctx = await itemContext(cfg, db, rawItemId);
  const rawDir = String(ctx.row.folder_path || '').trim();
  let lst;
  try {
    lst = await fs.lstat(rawDir);
  } catch {
    throw new ManageError('条目目录不存在或无法访问：' + rawDir, 'not_found');
  }
  if (lst.isSymbolicLink()) throw new ManageError('拒绝操作符号链接目录：' + rawDir, 'unsafe_path');
  if (!lst.isDirectory()) throw new ManageError('条目路径不是目录：' + rawDir, 'bad_path');
  const like = likePrefix(ctx.dir);
  const others = db.raw
    .prepare(
      "SELECT id, type, title FROM items WHERE id <> ? AND (folder_path = ? OR folder_path LIKE ? ESCAPE '\\' OR video_path LIKE ? ESCAPE '\\')",
    )
    .all(ctx.row.id, ctx.dir, like, like) as Array<{ id: string; type: string; title: string | null }>;
  return {
    row: ctx.row,
    dir: ctx.dir,
    rawDir,
    root: ctx.root,
    base: path.basename(ctx.dir),
    topLevel: path.dirname(ctx.dir) === ctx.root.root,
    rootKindMatches: ctx.root.kind === ctx.row.type,
    others,
  };
}

async function handleItemDeleteInfo(cfg: ManageConfig, db: AppDb): Promise<ManageResult> {
  const target = await resolveItemDeleteTarget(cfg, db, cfg.itemId);
  const tree = await listTree(target.dir);
  let canDelete = true;
  let reason = '';
  if (!target.rootKindMatches) {
    canDelete = false;
    reason = '条目目录不在对应的媒体根目录内';
  } else if (!target.topLevel) {
    canDelete = false;
    reason = '仅允许删除媒体根目录下的单个电影 / 电视剧目录';
  } else if (target.others.length > 0) {
    canDelete = false;
    reason = '该目录内还包含其他已索引条目，拒绝删除';
  }
  const countOf = (sql: string, ...args: Array<string | number>): number => {
    const row = db.raw.prepare(sql).get(...args) as { c?: unknown } | undefined;
    return Number(row?.c || 0);
  };
  const episodes = target.row.type === 'tv' ? countOf('SELECT COUNT(*) AS c FROM episodes WHERE show_id = ?', target.row.id) : 0;
  const people = countOf('SELECT COUNT(*) AS c FROM item_people WHERE item_id = ?', target.row.id);
  const genres = countOf('SELECT COUNT(*) AS c FROM item_genres WHERE item_id = ?', target.row.id);
  let collection: { id: number; name: string } | null = null;
  if (target.row.type === 'movie') {
    const tid = String(target.row.tmdb_id || '').trim();
    if (tid !== '') {
      const cr = db.raw
        .prepare(
          'SELECT c.tmdb_id, c.name FROM collection_parts cp JOIN collections c ON c.tmdb_id = cp.collection_id WHERE cp.tmdb_movie_id = ? LIMIT 1',
        )
        .get(tid) as { tmdb_id?: unknown; name?: unknown } | undefined;
      if (cr) collection = { id: Number(cr.tmdb_id), name: String(cr.name || '') };
    }
  }
  return {
    ok: true,
    action: 'item_delete_info',
    item: { id: target.row.id, type: target.row.type, title: target.row.title || '', year: target.row.year ?? null },
    dir: target.dir,
    root: target.root.root,
    dirName: target.base,
    expectedConfirm: target.base,
    canDelete,
    reason: reason || null,
    counts: {
      files: tree.totals.files,
      dirs: tree.totals.dirs,
      size: tree.totals.size,
      episodes,
      people,
      genres,
    },
    collection,
    hasVideo: tree.hasVideo,
    truncated: tree.truncated,
  };
}

/**
 * 删除电影 / 电视剧详情条目：先校验目录在对应媒体根目录顶层且不包含其他已索引条目，
 * 要求输入目录名强确认；删除整个条目目录（视频 / NFO / 字幕 / 图片 / 主题曲等全部文件），
 * 再在同一数据库事务中清理 items、episodes、item_people、item_genres、search_fts、pending_items 等关联，
 * 清理孤立 people / genres，并剪除已无库内电影的系列信息与缓存；写审计日志。
 */
async function handleItemDelete(cfg: ManageConfig, db: AppDb): Promise<ManageResult> {
  const target = await resolveItemDeleteTarget(cfg, db, cfg.itemId);
  if (!target.rootKindMatches) throw new ManageError('条目目录不在对应的媒体根目录内', 'outside_root');
  if (!target.topLevel) throw new ManageError('仅允许删除媒体根目录下的单个电影 / 电视剧目录', 'not_top_level');
  if (target.others.length > 0) throw new ManageError('该目录内还包含其他已索引条目，拒绝删除', 'contains_other_items');
  const confirm = typeof cfg.confirm === 'string' ? cfg.confirm : '';
  if (confirm !== target.base || target.base === '') {
    throw new ManageError('确认名称不匹配：请输入目录名「' + target.base + '」以确认删除', 'confirm_mismatch');
  }
  const row = target.row;
  const countOf = (sql: string, ...args: Array<string | number>): number => {
    const r = db.raw.prepare(sql).get(...args) as { c?: unknown } | undefined;
    return Number(r?.c || 0);
  };
  const episodesDeleted = row.type === 'tv' ? countOf('SELECT COUNT(*) AS c FROM episodes WHERE show_id = ?', row.id) : 0;
  const opId = shortId('op');
  db.createOperation(opId, 'manual-delete-item', row.id);
  db.addStep(opId, 'delete', target.dir, null);
  try {
    await fs.rm(target.dir, { recursive: true, force: false, maxRetries: 2, retryDelay: 200 });
  } catch (e) {
    db.setOperationStatus(opId, 'failed');
    throw e;
  }
  try {
    db.raw.exec('BEGIN IMMEDIATE');
    db.raw.prepare('DELETE FROM episodes WHERE show_id = ?').run(row.id);
    db.raw.prepare('DELETE FROM item_people WHERE item_id = ?').run(row.id);
    db.raw.prepare('DELETE FROM item_genres WHERE item_id = ?').run(row.id);
    db.raw.prepare('DELETE FROM search_fts WHERE doc_id = ? OR parent_id = ?').run(row.id, row.id);
    const likeDir = likePrefix(target.dir);
    const likeRaw = likePrefix(target.rawDir);
    db.raw
      .prepare(
        "DELETE FROM pending_items WHERE source_path = ? OR source_path LIKE ? ESCAPE '\\' OR source_path = ? OR source_path LIKE ? ESCAPE '\\'",
      )
      .run(target.dir, likeDir, target.rawDir, likeRaw);
    db.raw.prepare('DELETE FROM items WHERE id = ?').run(row.id);
    db.raw.prepare('DELETE FROM people WHERE id NOT IN (SELECT DISTINCT person_id FROM item_people)').run();
    db.raw.prepare('DELETE FROM genres WHERE id NOT IN (SELECT DISTINCT genre_id FROM item_genres)').run();
    db.raw.exec('COMMIT');
  } catch (e) {
    try {
      db.raw.exec('ROLLBACK');
    } catch {
      // ignore
    }
    db.setOperationStatus(opId, 'failed');
    throw new ManageError('文件已删除，但数据库清理失败：' + errMsg(e), 'db_cleanup_failed');
  }
  let prunedCollections = 0;
  try {
    const pruned = await pruneCollectionsByLibrary(db, cfg.dataDir);
    prunedCollections = pruned.prunedCollections;
  } catch (e) {
    process.stderr.write('manage: 删除条目后清理系列失败：' + errMsg(e) + '\n');
  }
  db.setOperationStatus(opId, 'done');
  return {
    ok: true,
    action: 'item_delete',
    operationId: opId,
    itemId: row.id,
    itemType: row.type,
    title: row.title || '',
    year: row.year ?? null,
    deletedPath: target.dir,
    dirName: target.base,
    sourcePath: target.dir,
    episodesDeleted,
    prunedCollections,
  };
}

function seasonLabelOf(season: number): string {
  return season === 0 ? '特别篇' : '第 ' + season + ' 季';
}

interface SeasonDeleteTarget {
  row: ItemCtxRow;
  showDir: string;
  root: RootInfo;
  season: number;
  seasonDir: string;
  seasonDirName: string;
  episodeIds: string[];
}

/**
 * 解析“删除当前季”的目标季目录：仅允许电视剧目录下、名称可识别为该季的单个直接子目录，
 * 且当前季全部已索引分集视频都位于该目录内（散落在剧集根目录或跨目录时拒绝）。
 */
async function resolveSeasonDeleteTarget(cfg: ManageConfig, db: AppDb, rawItemId: unknown, rawSeason: unknown): Promise<SeasonDeleteTarget> {
  const ctx = await itemContext(cfg, db, rawItemId);
  const row = ctx.row;
  if (row.type !== 'tv') throw new ManageError('仅电视剧支持按季删除', 'unsupported_type');
  if (ctx.root.kind !== 'tv') throw new ManageError('电视剧目录不在电视剧根目录内', 'outside_root');
  if (path.dirname(ctx.dir) !== ctx.root.root) throw new ManageError('仅允许删除电视剧根目录下电视剧的季目录', 'not_top_level');
  const seasonRaw = typeof rawSeason === 'number' ? rawSeason : Number(typeof rawSeason === 'string' ? rawSeason.trim() : '');
  if (!Number.isInteger(seasonRaw) || seasonRaw < 0 || seasonRaw > 99) {
    throw new ManageError('缺少有效的季号（0–99 的整数）', 'bad_season');
  }
  const seasonNum = seasonRaw;
  const dirs = new Set<string>();
  const extraRow = db.raw.prepare('SELECT extra_json FROM items WHERE id = ?').get(row.id) as { extra_json?: unknown } | undefined;
  try {
    const ex = JSON.parse(String(extraRow?.extra_json ?? '{}')) as { seasons?: Array<{ season?: unknown; dir?: unknown }> };
    for (const s of Array.isArray(ex.seasons) ? ex.seasons : []) {
      if (s && Number(s.season) === seasonNum) {
        const d = String(s.dir ?? '').trim();
        if (d) dirs.add(d);
      }
    }
  } catch {
    // ignore malformed extra_json
  }
  const epRows = db.raw
    .prepare('SELECT id, video_path, extra_json FROM episodes WHERE show_id = ? AND season = ?')
    .all(row.id, seasonNum) as Array<{ id?: unknown; video_path?: unknown; extra_json?: unknown }>;
  const episodeIds = epRows.map((e) => String(e.id ?? '')).filter(Boolean);
  for (const ep of epRows) {
    let sd = '';
    try {
      const ex = JSON.parse(String(ep.extra_json ?? '{}')) as { season_dir?: unknown };
      sd = String(ex.season_dir ?? '').trim();
    } catch {
      sd = '';
    }
    if (!sd) throw new ManageError('该季存在散落在电视剧根目录的分集，无法按季安全删除', 'loose_episodes');
    dirs.add(sd);
  }
  if (dirs.size === 0) throw new ManageError('当前季没有可删除的季目录或分集', 'not_found');
  if (dirs.size > 1) {
    throw new ManageError('当前季对应多个目录，无法确定删除目标：' + Array.from(dirs).join('、'), 'ambiguous_season_dir');
  }
  const seasonDirName = Array.from(dirs)[0];
  if (
    seasonDirName === '.' ||
    seasonDirName === '..' ||
    seasonDirName.startsWith('.') ||
    seasonDirName.includes('/') ||
    seasonDirName.includes('\\') ||
    isSkippedName(seasonDirName) ||
    parseSeasonDirName(seasonDirName) !== seasonNum
  ) {
    throw new ManageError('季目录名称无法识别或指向不安全路径：' + seasonDirName, 'bad_path');
  }
  const resolved = path.resolve(ctx.dir, seasonDirName);
  if (path.dirname(resolved) !== ctx.dir) throw new ManageError('季目录不在电视剧目录内：' + seasonDirName, 'outside_root');
  let lst;
  try {
    lst = await fs.lstat(resolved);
  } catch {
    throw new ManageError('季目录不存在或无法访问：' + resolved, 'not_found');
  }
  if (lst.isSymbolicLink()) throw new ManageError('拒绝操作符号链接季目录：' + seasonDirName, 'unsafe_path');
  if (!lst.isDirectory()) throw new ManageError('季路径不是目录：' + seasonDirName, 'not_dir');
  const realSeasonDir = await fs.realpath(resolved);
  if (path.dirname(realSeasonDir) !== ctx.dir || !isStrictlyInside(ctx.dir, realSeasonDir)) {
    throw new ManageError('季目录越界：' + seasonDirName, 'outside_root');
  }
  for (const ep of epRows) {
    const vp = String(ep.video_path ?? '').trim();
    if (!vp) continue;
    if (!isStrictlyInside(realSeasonDir, path.resolve(vp))) {
      throw new ManageError('当前季存在不在季目录内的分集视频，无法按季安全删除', 'episode_outside_season_dir');
    }
  }
  const like = likePrefix(realSeasonDir);
  const others = db.raw
    .prepare(
      "SELECT id, type, title FROM items WHERE id <> ? AND (folder_path = ? OR folder_path LIKE ? ESCAPE '\\' OR video_path = ? OR video_path LIKE ? ESCAPE '\\')",
    )
    .all(row.id, realSeasonDir, like, realSeasonDir, like) as Array<{ id: string; type: string; title: string | null }>;
  if (others.length > 0) throw new ManageError('该季目录内还包含其他已索引条目，拒绝删除', 'contains_other_items');
  return { row, showDir: ctx.dir, root: ctx.root, season: seasonNum, seasonDir: realSeasonDir, seasonDirName, episodeIds };
}

async function handleSeasonDeleteInfo(cfg: ManageConfig, db: AppDb): Promise<ManageResult> {
  const target = await resolveSeasonDeleteTarget(cfg, db, cfg.itemId, cfg.season);
  const tree = await listTree(target.seasonDir);
  const countOf = (sql: string, ...args: Array<string | number>): number => {
    const r = db.raw.prepare(sql).get(...args) as { c?: unknown } | undefined;
    return Number(r?.c || 0);
  };
  const pending = countOf(
    "SELECT COUNT(*) AS c FROM pending_items WHERE source_path = ? OR source_path LIKE ? ESCAPE '\\'",
    target.seasonDir,
    likePrefix(target.seasonDir),
  );
  let media = 0;
  if (target.episodeIds.length > 0) {
    const ph = target.episodeIds.map(() => '?').join(',');
    media = countOf('SELECT COUNT(*) AS c FROM episode_media WHERE episode_id IN (' + ph + ')', ...target.episodeIds);
  }
  return {
    ok: true,
    action: 'season_delete_info',
    item: { id: target.row.id, type: target.row.type, title: target.row.title || '', year: target.row.year ?? null },
    season: target.season,
    seasonLabel: seasonLabelOf(target.season),
    dir: target.seasonDir,
    showDir: target.showDir,
    dirName: target.seasonDirName,
    expectedConfirm: target.seasonDirName,
    canDelete: true,
    reason: null,
    counts: {
      files: tree.totals.files,
      dirs: tree.totals.dirs,
      size: tree.totals.size,
      episodes: target.episodeIds.length,
      pending,
      media,
    },
    hasVideo: tree.hasVideo,
    truncated: tree.truncated,
  };
}

/**
 * 删除电视剧当前季：要求输入季目录名强确认，永久删除该季目录及全部文件（视频/NFO/字幕/图片等），
 * 并在同一数据库事务中清理该季分集、分集视频信息缓存、搜索索引与该季目录下的待整理记录；
 * 电视剧条目、其他季、剧集根目录文件与 tvshow.nfo 保持不变；写审计日志。
 * 返回 sourcePath=电视剧目录，由 PHP 触发定向 refresh 刷新整部剧的索引与统计。
 */
async function handleItemDeleteSeason(cfg: ManageConfig, db: AppDb): Promise<ManageResult> {
  const target = await resolveSeasonDeleteTarget(cfg, db, cfg.itemId, cfg.season);
  const confirm = typeof cfg.confirm === 'string' ? cfg.confirm : '';
  if (confirm !== target.seasonDirName || target.seasonDirName === '') {
    throw new ManageError('确认名称不匹配：请输入季目录名「' + target.seasonDirName + '」以确认删除', 'confirm_mismatch');
  }
  const countOf = (sql: string, ...args: Array<string | number>): number => {
    const r = db.raw.prepare(sql).get(...args) as { c?: unknown } | undefined;
    return Number(r?.c || 0);
  };
  const opId = shortId('op');
  db.createOperation(opId, 'manual-delete-season', target.row.id);
  db.addStep(opId, 'delete', target.seasonDir, null);
  try {
    await fs.rm(target.seasonDir, { recursive: true, force: false, maxRetries: 2, retryDelay: 200 });
  } catch (e) {
    db.setOperationStatus(opId, 'failed');
    throw e;
  }
  const now = new Date().toISOString();
  let episodesDeleted = 0;
  let pendingDeleted = 0;
  try {
    db.raw.exec('BEGIN IMMEDIATE');
    db.raw
      .prepare('DELETE FROM episode_media WHERE episode_id IN (SELECT id FROM episodes WHERE show_id = ? AND season = ?)')
      .run(target.row.id, target.season);
    db.raw
      .prepare('DELETE FROM search_fts WHERE doc_id IN (SELECT id FROM episodes WHERE show_id = ? AND season = ?)')
      .run(target.row.id, target.season);
    const delEp = db.raw.prepare('DELETE FROM episodes WHERE show_id = ? AND season = ?').run(target.row.id, target.season);
    episodesDeleted = Number(delEp.changes || 0);
    const delPending = db.raw
      .prepare("DELETE FROM pending_items WHERE source_path = ? OR source_path LIKE ? ESCAPE '\\'")
      .run(target.seasonDir, likePrefix(target.seasonDir));
    pendingDeleted = Number(delPending.changes || 0);
    // 同步条目统计与 extra_json.seasons（避免整剧重扫；仅剩该季时保留电视剧条目并标记缺失季）
    const remainingEpisodes = countOf('SELECT COUNT(*) AS c FROM episodes WHERE show_id = ?', target.row.id);
    const remainingSeasons = countOf('SELECT COUNT(DISTINCT season) AS c FROM episodes WHERE show_id = ?', target.row.id);
    const remainingPending = countOf("SELECT COUNT(*) AS c FROM episodes WHERE show_id = ? AND state = 'pending'", target.row.id);
    const extraRow = db.raw.prepare('SELECT extra_json FROM items WHERE id = ?').get(target.row.id) as
      | { extra_json?: unknown }
      | undefined;
    let extraObj: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(String(extraRow?.extra_json ?? '{}')) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) extraObj = parsed as Record<string, unknown>;
    } catch {
      extraObj = {};
    }
    if (Array.isArray(extraObj.seasons)) {
      extraObj.seasons = (extraObj.seasons as Array<{ season?: unknown }>).filter(
        (s) => !s || Number(s.season) !== target.season,
      );
    }
    if (Array.isArray(extraObj.warnings)) {
      extraObj.warnings = (extraObj.warnings as unknown[]).filter(
        (w) => !(typeof w === 'string' && w === '季目录命名不规范：' + target.seasonDirName),
      );
    }
    db.raw
      .prepare(
        'UPDATE items SET episode_count = ?, season_count = ?, episode_pending = ?, extra_json = ?, updated_at = ? WHERE id = ?',
      )
      .run(remainingEpisodes, remainingSeasons, remainingPending, JSON.stringify(extraObj), now, target.row.id);
    db.raw.exec('COMMIT');
  } catch (e) {
    try {
      db.raw.exec('ROLLBACK');
    } catch {
      // ignore
    }
    db.setOperationStatus(opId, 'failed');
    throw new ManageError('文件已删除，但数据库清理失败：' + errMsg(e), 'db_cleanup_failed');
  }
  db.setOperationStatus(opId, 'done');
  return {
    ok: true,
    action: 'item_delete_season',
    operationId: opId,
    itemId: target.row.id,
    itemType: target.row.type,
    title: target.row.title || '',
    season: target.season,
    seasonLabel: seasonLabelOf(target.season),
    seasonDirName: target.seasonDirName,
    deletedPath: target.seasonDir,
    episodesDeleted,
    pendingDeleted,
  };
}

async function handleEpisodeCandidates(cfg: ManageConfig, db: AppDb): Promise<ManageResult> {
  const { row } = await itemContext(cfg, db, cfg.itemId);
  if (row.type !== 'tv') throw new ManageError('仅电视剧支持选择单集', 'unsupported_type');
  const key = String(cfg.tmdbKey || '').trim();
  if (!key) throw new ManageError('未配置 TMDB API Key，请在设置页配置后重试', 'no_tmdb_key');
  const tmdbRaw = String(row.tmdb_id || '').trim();
  if (!/^\d+$/.test(tmdbRaw)) throw new ManageError('当前电视剧缺少 TMDB ID，请先重选刮削电视剧', 'no_tmdb_id');
  const tmdbId = Number(tmdbRaw);
  const tmdb = new TmdbClient(key, cfg.language || 'zh-CN');
  let show;
  try {
    show = await tmdb.getTv(tmdbId);
  } catch (e) {
    throw new ManageError('获取 TMDB 电视剧信息失败：' + errMsg(e), 'tmdb_failed');
  }
  const seasonList = (show.seasons || [])
    .filter((s) => s && typeof s.season_number === 'number' && s.season_number >= 0)
    .filter((s) => {
      const ec = (s as unknown as { episode_count?: unknown }).episode_count;
      return ec == null || Number(ec) > 0;
    })
    .sort((a, b) => Number(a.season_number) - Number(b.season_number));
  const episodes: Array<{
    season: number;
    episode: number;
    name: string;
    original_name: string;
    air_date: string;
    overview: string;
    runtime: number | null;
    rating: number | null;
    votes: number | null;
  }> = [];
  const warnings: string[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (true) {
      const i = next++;
      if (i >= seasonList.length) return;
      const sn = Number(seasonList[i].season_number);
      try {
        const sd = await tmdb.getTvSeason(tmdbId, sn);
        for (const e of sd.episodes || []) {
          if (!e || typeof e.episode_number !== 'number') continue;
          const epNo = Number(e.episode_number);
          episodes.push({
            season: sn,
            episode: epNo,
            name: String(e.name || e.original_name || 'Episode ' + epNo),
            original_name: String(e.original_name || ''),
            air_date: String(e.air_date || ''),
            overview: String(e.overview || ''),
            runtime: e.runtime != null && Number.isFinite(Number(e.runtime)) ? Number(e.runtime) : null,
            rating: e.vote_average != null && Number.isFinite(Number(e.vote_average)) ? Number(e.vote_average) : null,
            votes: e.vote_count != null && Number.isFinite(Number(e.vote_count)) ? Number(e.vote_count) : null,
          });
        }
      } catch (e) {
        warnings.push('第 ' + sn + ' 季获取失败：' + errMsg(e));
      }
    }
  };
  const concurrency = Math.max(1, Math.min(3, seasonList.length || 1));
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  episodes.sort((a, b) => a.season - b.season || a.episode - b.episode);
  if (episodes.length === 0 && warnings.length > 0) {
    throw new ManageError('获取 TMDB 单集列表失败：' + warnings[0], 'tmdb_failed');
  }
  return {
    ok: true,
    action: 'episode_candidates',
    itemId: row.id,
    tmdbId: String(tmdbId),
    showTitle: row.title || show.name || '',
    seasonCount: seasonList.length,
    episodes,
    warnings,
  };
}

/**
 * 重新刮削单个分集：从当前电视剧的 TMDB 单集中选择目标单集，使用其元数据覆盖当前分集 NFO 与缩略图。
 * 本地视频文件与 SxxEyy 编号保持不变；覆盖前备份旧 NFO / 缩略图并写审计，保留旧 NFO 的 fileinfo 与观看状态。
 */
async function handleItemEpisodeRescrape(cfg: ManageConfig, db: AppDb): Promise<ManageResult> {
  const { row, dir } = await itemContext(cfg, db, cfg.itemId);
  if (row.type !== 'tv') throw new ManageError('仅电视剧支持重新刮削单集', 'unsupported_type');
  const key = String(cfg.tmdbKey || '').trim();
  if (!key) throw new ManageError('未配置 TMDB API Key，请在设置页配置后重试', 'no_tmdb_key');
  const tmdbRaw = String(row.tmdb_id || '').trim();
  if (!/^\d+$/.test(tmdbRaw)) throw new ManageError('当前电视剧缺少 TMDB ID，请先重选刮削电视剧', 'no_tmdb_id');
  const tmdbId = Number(tmdbRaw);
  const tsRaw = Number(cfg.tmdbSeason);
  const teRaw = Number(cfg.tmdbEpisode);
  if (!Number.isFinite(tsRaw) || Math.trunc(tsRaw) !== tsRaw || tsRaw < 0 || !Number.isFinite(teRaw) || Math.trunc(teRaw) !== teRaw || teRaw < 1) {
    throw new ManageError('缺少有效的目标季/集号', 'bad_episode_target');
  }
  const targetSeason = Math.trunc(tsRaw);
  const targetEpisode = Math.trunc(teRaw);
  const ep = episodeContext(db, row.id, cfg.episodeId);
  const destInfo = await resolveEpisodeThumbDest(dir, ep);
  const videoPath = destInfo.videoPath;
  const epDir = destInfo.localDir;
  const stem = path.basename(videoPath, path.extname(videoPath));
  let nfoPath = path.join(epDir, stem + '.nfo');
  const existingNfo = String(ep.nfo_path || '').trim();
  if (existingNfo) {
    try {
      const realNfo = await fs.realpath(existingNfo);
      if (path.dirname(realNfo) === epDir && path.extname(realNfo).toLowerCase() === '.nfo' && isStrictlyInside(dir, realNfo)) {
        nfoPath = realNfo;
      }
    } catch {
      // 旧 NFO 不存在时使用默认路径
    }
  }
  if (!isStrictlyInside(dir, nfoPath)) throw new ManageError('单集 NFO 路径越界：' + nfoPath, 'outside_root');
  const tmdb = new TmdbClient(key, cfg.language || 'zh-CN');
  let epData;
  try {
    epData = await tmdb.getTvEpisode(tmdbId, targetSeason, targetEpisode);
  } catch (e) {
    throw new ManageError('获取 TMDB 单集信息失败：' + errMsg(e), 'tmdb_failed');
  }
  const localSeason = ep.season != null ? Number(ep.season) : targetSeason;
  const localEpisode = ep.episode != null ? Number(ep.episode) : targetEpisode;
  const title = String(epData.name || epData.original_name || '').trim() || 'Episode ' + targetEpisode;
  const oldXml = await fs.readFile(nfoPath, 'utf8').catch(() => '');
  const oldParsed = oldXml ? parseEpisodeNfo(oldXml) : null;
  let xml = buildEpisodeNfo({
    showTitle: String(row.title || ''),
    season: localSeason,
    episode: localEpisode,
    title,
    originalTitle: epData.original_name || undefined,
    overview: epData.overview || '',
    airDate: epData.air_date || undefined,
    rating: epData.vote_average ?? null,
    votes: epData.vote_count ?? null,
    imdbRating: (oldParsed && oldParsed.ok ? oldParsed.imdb_rating : null) ?? ep.imdb_rating ?? null,
    imdbVotes: (oldParsed && oldParsed.ok ? oldParsed.imdb_votes : null) ?? ep.imdb_votes ?? null,
    imdbId: (oldParsed && oldParsed.ok ? oldParsed.imdb_id : '') || ep.imdb_id || null,
    runtime: epData.runtime ?? null,
    stillPath: epData.still_path || null,
    tmdbId: typeof epData.id === 'number' && Number.isFinite(epData.id) ? epData.id : null,
    watched: !!(oldParsed && oldParsed.ok && oldParsed.watched),
    playCount: oldParsed && oldParsed.ok ? oldParsed.play_count : 0,
  });
  const fileInfo = oldXml ? extractFileInfo(oldXml) : '';
  if (fileInfo && !xml.includes('<fileinfo>')) xml = injectFileInfo(xml, fileInfo, 'episodedetails');
  const val = validateNfoXml(xml, 'episodedetails');
  if (!val.ok) throw new ManageError('生成的 NFO 校验失败：' + (val.error || '未知错误'), 'bad_nfo');

  const opId = shortId('op');
  db.createOperation(opId, 'manual-rescrape-episode', ep.id);
  let backupPath: string | null = null;
  const backupDir = path.join(cfg.dataDir, 'backups', opId);
  try {
    if (await pathExists(nfoPath)) {
      await ensureDir(backupDir);
      backupPath = path.join(backupDir, timestamp() + '-' + path.basename(nfoPath));
      await copyFileAtomic(nfoPath, backupPath);
      db.addBackup(opId, nfoPath, backupPath);
    }
    await writeFileAtomic(nfoPath, xml);
    const written = await fs.readFile(nfoPath, 'utf8');
    const check = validateNfoXml(written, 'episodedetails');
    if (!check.ok) throw new ManageError('写入后 NFO 校验失败：' + (check.error || '未知错误'), 'bad_nfo');
    db.addStep(opId, 'write', null, nfoPath, backupPath);
  } catch (e) {
    db.setOperationStatus(opId, 'failed');
    if (e instanceof ManageError) throw e;
    throw new ManageError('写入单集 NFO 失败：' + errMsg(e), 'write_failed');
  }
  const downloaded: string[] = [];
  const failed: string[] = [];
  if (epData.still_path && destInfo.dest && isStrictlyInside(dir, destInfo.dest)) {
    let imgBackup: string | null = null;
    try {
      if (await pathExists(destInfo.dest)) {
        await ensureDir(backupDir);
        imgBackup = path.join(backupDir, timestamp() + '-' + destInfo.destName);
        await copyFileAtomic(destInfo.dest, imgBackup);
        db.addBackup(opId, destInfo.dest, imgBackup);
      }
      await tmdb.downloadImage(tmdbImageUrl('w780', epData.still_path), destInfo.dest);
      db.addStep(opId, 'write', null, destInfo.dest, imgBackup);
      downloaded.push(destInfo.destName);
    } catch {
      failed.push(destInfo.destName);
    }
  }
  db.setOperationStatus(opId, 'done');
  return {
    ok: true,
    action: 'item_episode_rescrape',
    operationId: opId,
    sourcePath: dir,
    episodeId: ep.id,
    localSeason,
    localEpisode,
    targetSeason,
    targetEpisode,
    title,
    originalTitle: epData.original_name || '',
    nfoPath,
    backupPath,
    tmdb: { id: tmdbId, title: row.title || '', season: targetSeason, episode: targetEpisode },
    images: { downloaded, failed },
  };
}

const THEME_FILE_RE = /^theme\.(mp3|flac|m4a|aac|ogg|opus|wav)$/i;

function detectThemeExt(buf: Uint8Array, nameHint: string): string | null {
  const allowed = ['mp3', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'wav'];
  const ascii = (start: number, len: number): string => {
    let out = '';
    const end = Math.min(buf.length, start + len);
    for (let i = start; i < end; i++) out += String.fromCharCode(buf[i]);
    return out;
  };
  const hintRaw = nameHint.split(/[?#]/)[0] || '';
  const extHint = path.extname(hintRaw).slice(1).toLowerCase();
  if (buf.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WAVE') return 'wav';
  if (buf.length >= 4 && ascii(0, 4) === 'fLaC') return 'flac';
  if (buf.length >= 4 && ascii(0, 4) === 'OggS') {
    return extHint === 'opus' || ascii(0, 128).includes('OpusHead') ? 'opus' : 'ogg';
  }
  if (buf.length >= 12 && ascii(4, 4) === 'ftyp') return extHint === 'aac' ? 'aac' : 'm4a';
  if (buf.length >= 3 && ascii(0, 3) === 'ID3') return 'mp3';
  if (buf.length >= 2 && buf[0] === 0xff) {
    const b1 = buf[1];
    if (b1 === 0xfb || b1 === 0xf3 || b1 === 0xf2 || b1 === 0xfa) return 'mp3';
    if (b1 === 0xf1 || b1 === 0xf9) return 'aac';
  }
  if (allowed.includes(extHint)) return extHint;
  return null;
}

function isDisallowedThemeHost(hostname: string): boolean {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.localhost')) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) {
    const p = h.split('.').map(Number);
    if (p.some((n) => n < 0 || n > 255)) return true;
    if (p[0] === 0 || p[0] === 10 || p[0] === 127) return true;
    if (p[0] === 169 && p[1] === 254) return true;
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
    if (p[0] === 192 && p[1] === 168) return true;
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true;
    return false;
  }
  if (h === '::1' || h === '::' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80')) return true;
  return false;
}

/**
 * 手动刮削/设置电视剧主题曲：支持 Plex 主题曲库（按 TVDB ID）、音频 URL 下载或本地上传（三选一）。
 * 仅电视剧支持；保存为剧集目录下 theme.<mp3|flac|m4a|aac|ogg|opus|wav>，覆盖前备份旧主题曲，写审计。
 */
async function handleItemSetTheme(cfg: ManageConfig, db: AppDb): Promise<ManageResult> {
  const { row, dir } = await itemContext(cfg, db, cfg.itemId);
  if (row.type !== 'tv') throw new ManageError('仅电视剧支持主题曲', 'unsupported_type');
  const isPlex = typeof cfg.source === 'string' && cfg.source.trim().toLowerCase() === 'plex';
  const uploadPath = isPlex || typeof cfg.uploadPath !== 'string' ? '' : cfg.uploadPath.trim();
  const urlRaw = isPlex || typeof cfg.url !== 'string' ? '' : cfg.url.trim();
  const sourceCount = [uploadPath !== '', urlRaw !== ''].filter(Boolean).length;
  if (isPlex) {
    if (sourceCount > 0) throw new ManageError('Plex 主题曲库下载不能同时提供音频链接或上传文件', 'bad_source');
  } else if (sourceCount !== 1) {
    throw new ManageError('请提供主题曲下载链接或上传本地音频文件（二选一）', 'bad_source');
  }
  const maxBytes = 50 * 1024 * 1024;
  let buf: Uint8Array;
  let nameHint = '';
  let source: 'upload' | 'url' | 'plex' = 'upload';
  let tvdbId: string | null = null;
  if (isPlex) {
    source = 'plex';
    tvdbId = String(row.tvdb_id || '').trim();
    if (!/^\d+$/.test(tvdbId)) {
      const tmdbRaw = String(row.tmdb_id || '').trim();
      if (!/^\d+$/.test(tmdbRaw)) throw new ManageError('当前电视剧缺少 TMDB ID，无法获取 TVDB ID', 'no_tvdb_id');
      const key = String(cfg.tmdbKey || '').trim();
      if (!key) throw new ManageError('当前电视剧缺少 TVDB ID，且未配置 TMDB API Key，无法自动补全', 'no_tvdb_id');
      const tmdb = new TmdbClient(key, cfg.language || 'zh-CN');
      let tv;
      try {
        tv = await tmdb.getTv(Number(tmdbRaw));
      } catch (e) {
        throw new ManageError('获取 TVDB ID 失败：' + errMsg(e), 'tmdb_failed');
      }
      const found = tv.external_ids?.tvdb_id != null ? String(tv.external_ids.tvdb_id).trim() : '';
      if (!/^\d+$/.test(found)) throw new ManageError('未能从 TMDB 获取该电视剧的 TVDB ID', 'no_tvdb_id');
      tvdbId = found;
      try {
        db.raw.prepare('UPDATE items SET tvdb_id = ? WHERE id = ?').run(tvdbId, row.id);
      } catch {
        // 回写失败不影响本次下载
      }
    }
    const plexUrl = 'https://tvthemes.plexapp.com/' + tvdbId + '.mp3';
    let res: Response;
    try {
      res = await fetch(plexUrl, {
        redirect: 'follow',
        signal: AbortSignal.timeout(30000),
        headers: { 'User-Agent': 'myMediaManager/1.0', Accept: 'audio/mpeg,audio/*;q=0.9,*/*;q=0.1' },
      });
    } catch (e) {
      throw new ManageError('连接 Plex 主题曲库失败：' + errMsg(e), 'download_failed');
    }
    if (res.status === 404) throw new ManageError('Plex 主题曲库没有该电视剧的主题曲', 'plex_no_theme');
    if (res.status === 403) {
      throw new ManageError('Plex 主题曲库拒绝访问（HTTP 403，可能被 Cloudflare 拦截或该剧没有主题曲）', 'plex_blocked');
    }
    if (!res.ok) throw new ManageError('Plex 主题曲库下载失败：HTTP ' + res.status, 'download_failed');
    const ct = String(res.headers.get('content-type') || '').toLowerCase();
    if (ct && !ct.startsWith('audio/') && !ct.startsWith('application/octet-stream')) {
      throw new ManageError('Plex 主题曲库没有返回有效音频（可能没有该剧主题曲，或请求被 Cloudflare 拦截）', 'plex_no_theme');
    }
    const lenHeader = Number(res.headers.get('content-length') || '');
    if (Number.isFinite(lenHeader) && lenHeader > maxBytes) throw new ManageError('主题曲文件过大（最大 50MB）', 'too_large');
    let arrBuf: ArrayBuffer;
    try {
      arrBuf = await res.arrayBuffer();
    } catch (e) {
      throw new ManageError('读取 Plex 主题曲内容失败：' + errMsg(e), 'download_failed');
    }
    if (arrBuf.byteLength <= 0) throw new ManageError('Plex 主题曲库返回了空文件', 'plex_no_theme');
    if (arrBuf.byteLength > maxBytes) throw new ManageError('主题曲文件过大（最大 50MB）', 'too_large');
    buf = new Uint8Array(arrBuf);
    nameHint = plexUrl;
  } else if (uploadPath !== '') {
    let st;
    try {
      st = await fs.lstat(uploadPath);
    } catch {
      throw new ManageError('上传的音频临时文件不存在，请重新选择', 'upload_missing');
    }
    if (st.isSymbolicLink() || !st.isFile()) throw new ManageError('无效的上传音频', 'bad_upload');
    if (st.size <= 0) throw new ManageError('上传的音频文件为空', 'bad_upload');
    if (st.size > maxBytes) throw new ManageError('上传音频过大（最大 50MB）', 'upload_too_large');
    buf = new Uint8Array(await fs.readFile(uploadPath));
    nameHint = typeof cfg.uploadName === 'string' ? cfg.uploadName : path.basename(uploadPath);
  } else {
    source = 'url';
    let url: URL;
    try {
      url = new URL(urlRaw);
    } catch {
      throw new ManageError('无效的下载链接', 'bad_url');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ManageError('仅支持 http/https 下载链接', 'bad_url');
    if (isDisallowedThemeHost(url.hostname)) throw new ManageError('不允许下载本地或内网地址', 'bad_url');
    let res: Response;
    try {
      res = await fetch(url.toString(), {
        redirect: 'follow',
        signal: AbortSignal.timeout(30000),
        headers: { 'User-Agent': 'myMediaManager/1.0' },
      });
    } catch (e) {
      throw new ManageError('下载主题曲失败：' + errMsg(e), 'download_failed');
    }
    if (!res.ok) throw new ManageError('下载主题曲失败：HTTP ' + res.status, 'download_failed');
    const lenHeader = Number(res.headers.get('content-length') || '');
    if (Number.isFinite(lenHeader) && lenHeader > maxBytes) throw new ManageError('主题曲文件过大（最大 50MB）', 'too_large');
    let arrBuf: ArrayBuffer;
    try {
      arrBuf = await res.arrayBuffer();
    } catch (e) {
      throw new ManageError('读取下载内容失败：' + errMsg(e), 'download_failed');
    }
    if (arrBuf.byteLength <= 0) throw new ManageError('下载的音频文件为空', 'bad_audio');
    if (arrBuf.byteLength > maxBytes) throw new ManageError('主题曲文件过大（最大 50MB）', 'too_large');
    buf = new Uint8Array(arrBuf);
    nameHint = url.pathname;
  }
  if (buf.length < 16) {
    if (isPlex) throw new ManageError('Plex 主题曲库返回的内容不是有效音频（可能没有该剧主题曲，或请求被 Cloudflare 拦截）', 'plex_no_theme');
    throw new ManageError('音频文件内容无效', 'bad_audio');
  }
  const ext = detectThemeExt(buf, nameHint);
  if (!ext) {
    if (isPlex) throw new ManageError('Plex 主题曲库返回的内容不是有效音频（可能没有该剧主题曲，或请求被 Cloudflare 拦截）', 'plex_no_theme');
    throw new ManageError('仅支持 MP3 / FLAC / M4A / AAC / OGG / OPUS / WAV 音频文件', 'bad_audio');
  }
  const destName = 'theme.' + ext;
  const dest = path.join(dir, destName);
  if (!isStrictlyInside(dir, dest)) throw new ManageError('主题曲目标路径越界', 'outside_root');
  const opId = shortId('op');
  db.createOperation(opId, 'manual-set-theme', row.id);
  const backupDir = path.join(cfg.dataDir, 'backups', opId);
  let entries: string[] = [];
  try {
    entries = (await fs.readdir(dir)).filter((f) => THEME_FILE_RE.test(f));
  } catch {
    entries = [];
  }
  let backupPath: string | null = null;
  try {
    for (const f of entries) {
      const existing = path.join(dir, f);
      if (!(await pathExists(existing))) continue;
      await ensureDir(backupDir);
      const bp = path.join(backupDir, timestamp() + '-' + f);
      await copyFileAtomic(existing, bp);
      db.addBackup(opId, existing, bp);
      if (f.toLowerCase() === destName.toLowerCase()) backupPath = bp;
    }
    await writeFileAtomic(dest, buf);
    db.addStep(opId, 'write', null, dest, backupPath);
    for (const f of entries) {
      const existing = path.join(dir, f);
      if (existing === dest) continue;
      try {
        await fs.unlink(existing);
        db.addStep(opId, 'delete', existing, null);
      } catch {
        // 忽略清理旧主题曲扩展名失败
      }
    }
    db.setOperationStatus(opId, 'done');
  } catch (e) {
    db.setOperationStatus(opId, 'failed');
    throw new ManageError('保存主题曲失败：' + errMsg(e), 'write_failed');
  }
  return {
    ok: true,
    action: 'item_set_theme',
    operationId: opId,
    sourcePath: dir,
    themePath: dest,
    themeName: destName,
    source,
    ...(tvdbId ? { tvdbId } : {}),
    backupPath,
  };
}

export async function manageCommand(cfg: ManageConfig): Promise<ManageResult> {
  const action = String(cfg?.action || '');
  const db = cfg && cfg.dataDir ? new AppDb(cfg.dataDir) : null;
  try {
    if (!db) throw new ManageError('缺少 dataDir', 'config');
    if (action === 'inspect') return await handleInspect(cfg, db);
    if (action === 'rename') return await handleRename(cfg, db);
    if (action === 'tmdb_search') return await handleTmdbSearch(cfg, db);
    if (action === 'rebuild_nfo') return await handleRebuildNfo(cfg, db);
    if (action === 'scrape_rename') return await handleScrapeRename(cfg, db);
    if (action === 'delete_dir') return await handleDeleteDir(cfg, db);
    if (action === 'image_candidates') return await handleImageCandidates(cfg, db);
    if (action === 'item_rescrape') return await handleItemRescrape(cfg, db);
    if (action === 'item_set_image') return await handleItemSetImage(cfg, db);
    if (action === 'item_delete_files') return await handleItemDeleteFiles(cfg, db);
    if (action === 'item_delete_info') return await handleItemDeleteInfo(cfg, db);
    if (action === 'item_delete') return await handleItemDelete(cfg, db);
    if (action === 'season_delete_info') return await handleSeasonDeleteInfo(cfg, db);
    if (action === 'item_delete_season') return await handleItemDeleteSeason(cfg, db);
    if (action === 'episode_candidates') return await handleEpisodeCandidates(cfg, db);
    if (action === 'item_episode_rescrape') return await handleItemEpisodeRescrape(cfg, db);
    if (action === 'item_set_theme') return await handleItemSetTheme(cfg, db);
    throw new ManageError('未知管理操作：' + action, 'bad_action');
  } catch (e) {
    return {
      ok: false,
      action,
      error: errMsg(e),
      ...(e instanceof ManageError ? { code: e.code } : {}),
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
