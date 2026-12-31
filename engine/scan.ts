import { promises as fs } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { AppDb } from './db';
import { parseMovieNfo, parseShowNfo, parseEpisodeNfo } from './nfo-parse';
import type { ParsedNfo } from './nfo-parse';
import { tokenizeField } from './search';
import { loadGenreMap, translateGenres } from './genres';
import type { GenreMap } from './genres';
import { pruneCollectionsByLibrary, refreshMovieCollection } from './collections';
import type { MovieCollectionRefreshResult } from './collections';
import { expectedSeasonsJson } from './tvSeasons';
import type { ExpectedSeason } from './tvSeasons';
import { errMsg } from './util';
import { parseSeasonDirName } from './seasonDir';
import { invalidateAllMediaProbe, invalidateMediaProbeUnderDir } from './mediaProbe';

/**
 * P1 全量扫描：只读访问媒体根目录。
 * 仅读取目录、NFO、文件大小；不会创建、改名、删除媒体目录中的任何文件。
 */

const VIDEO_EXTS = new Set(['.mkv', '.mp4', '.avi', '.ts', '.m2ts', '.mov', '.wmv', '.flv', '.webm', '.rmvb', '.rm']);
const SKIP_DIRS = new Set(['@eaDir', '#recycle', '$RECYCLE.BIN', 'System Volume Information', '__mm_p0_test__']);
const RES_RE = /(?:^|[ .\-_])(\d{3,4}p)(?=[ .\-_]|$)/i;
const THEME_FILE_RE = /^theme\.(mp3|flac|m4a|aac|ogg|opus|wav)$/i;

function findThemeFile(files: string[]): string | null {
  const matched = files.filter((f) => THEME_FILE_RE.test(f));
  if (matched.length === 0) return null;
  const mp3 = matched.find((f) => f.toLowerCase() === 'theme.mp3');
  if (mp3) return mp3;
  matched.sort((a, b) => a.localeCompare(b));
  return matched[0];
}
const AUDIO_RE = /(?:^|[ .\-_])(AAC|AC3|EAC3|DTS|TrueHD|FLAC|Opus|MP3|Vorbis)(?=[ .\-_]|$)/i;
const DIR_YEAR_RE = /^(.*\S)\s*\((\d{4})\)$/;

export interface ScanConfig {
  dataDir: string;
  jobId?: string;
  roots: { movie?: string; tv?: string };
  mediaRoots?: { movie?: string[]; tv?: string[] };
}

export interface ScanSummary {
  ok: boolean;
  jobId: string;
  durationMs: number;
  movies: { total: number; ok: number; missing_artwork: number; pending: number; anomaly: number; unchanged: number };
  tv: { shows: number; ok: number; missing_artwork: number; episodes: number; episodes_pending: number; pending: number; anomaly: number; unchanged: number };
  pending: number;
  anomalies: number;
  genres: number;
  fts: number;
  error?: string;
}

interface ItemRec {
  id: string;
  type: 'movie' | 'tv';
  title: string;
  original_title: string;
  sort_title: string;
  year: number | null;
  tmdb_id: string | null;
  imdb_id: string | null;
  tvdb_id: string | null;
  rating: number | null;
  votes: number | null;
  tmdb_rating: number | null;
  tmdb_votes: number | null;
  imdb_rating: number | null;
  imdb_votes: number | null;
  imdb_checked_at: string | null;
  runtime: number | null;
  overview: string;
  tagline: string;
  mpaa: string;
  premiered: string;
  status: string;
  watched: number;
  play_count: number;
  set_id: string | null;
  folder_path: string;
  nfo_path: string | null;
  nfo_hash: string | null;
  nfo_mtime: number | null;
  state: 'ok' | 'missing_artwork';
  extra_json: string;
  poster_path: string | null;
  fanart_path: string | null;
  video_path: string | null;
  video_size: number | null;
  resolution: string | null;
  audio_codec: string | null;
  video_codec: string | null;
  theme_path: string | null;
  episode_count: number;
  season_count: number;
  episode_pending: number;
  reason: string | null;
  folder_created_at: string;
  video_updated_at: string;
  production_companies: string | null;
  networks: string | null;
  scan_fingerprint: string | null;
}

interface EpRec {
  id: string;
  show_id: string;
  season: number | null;
  episode: number | null;
  title: string;
  original_title: string;
  overview: string;
  air_date: string;
  runtime: number | null;
  rating: number | null;
  imdb_id: string | null;
  tmdb_rating: number | null;
  tmdb_votes: number | null;
  imdb_rating: number | null;
  imdb_votes: number | null;
  imdb_checked_at: string | null;
  tmdb_id: string | null;
  watched: number;
  play_count: number;
  nfo_path: string | null;
  nfo_hash: string | null;
  nfo_mtime: number | null;
  state: 'ok' | 'pending';
  video_path: string | null;
  video_size: number | null;
  resolution: string | null;
  audio_codec: string | null;
  image_path: string | null;
  extra_json: string;
}

interface PendingRec {
  source_path: string;
  guessed_type: 'movie' | 'tv' | 'episode';
  title: string;
  year: number | null;
  season: number | null;
  episode: number | null;
  show_hint: string;
  confidence: number;
  reason: string;
  status: 'pending' | 'anomaly';
}

interface FtsDoc {
  doc_id: string;
  doc_type: 'item' | 'episode';
  parent_id: string | null;
  title: string;
  original_title: string;
  overview: string;
  cast_text: string;
  meta_text: string;
}

interface CreditRec {
  name: string;
  role: 'actor' | 'director' | 'writer';
  character?: string;
  tmdb_id?: string;
  photo_url?: string;
}

interface ExistingItemRatings {
  rating: number | null;
  votes: number | null;
  tmdb_rating: number | null;
  tmdb_votes: number | null;
  imdb_rating: number | null;
  imdb_votes: number | null;
  imdb_checked_at: string | null;
}

interface ExistingEpisodeRatings extends ExistingItemRatings {
  imdb_id: string | null;
}

function loadExistingItemRatings(db: AppDb): Map<string, ExistingItemRatings> {
  const map = new Map<string, ExistingItemRatings>();
  const rows = db.raw
    .prepare('SELECT id, rating, votes, tmdb_rating, tmdb_votes, imdb_rating, imdb_votes, imdb_checked_at FROM items')
    .all() as Array<Record<string, unknown>>;
  for (const r of rows) {
    const id = String(r.id ?? '');
    if (!id) continue;
    const numOrNull = (v: unknown): number | null => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
    map.set(id, {
      rating: numOrNull(r.rating),
      votes: numOrNull(r.votes),
      tmdb_rating: numOrNull(r.tmdb_rating),
      tmdb_votes: numOrNull(r.tmdb_votes),
      imdb_rating: numOrNull(r.imdb_rating),
      imdb_votes: numOrNull(r.imdb_votes),
      imdb_checked_at: r.imdb_checked_at != null ? String(r.imdb_checked_at) : null,
    });
  }
  return map;
}

function loadExistingEpisodeRatings(db: AppDb): Map<string, ExistingEpisodeRatings> {
  const map = new Map<string, ExistingEpisodeRatings>();
  const rows = db.raw
    .prepare('SELECT id, rating, tmdb_rating, tmdb_votes, imdb_id, imdb_rating, imdb_votes, imdb_checked_at FROM episodes')
    .all() as Array<Record<string, unknown>>;
  for (const r of rows) {
    const id = String(r.id ?? '');
    if (!id) continue;
    const numOrNull = (v: unknown): number | null => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
    map.set(id, {
      rating: numOrNull(r.rating),
      votes: null,
      tmdb_rating: numOrNull(r.tmdb_rating),
      tmdb_votes: numOrNull(r.tmdb_votes),
      imdb_rating: numOrNull(r.imdb_rating),
      imdb_votes: numOrNull(r.imdb_votes),
      imdb_checked_at: r.imdb_checked_at != null ? String(r.imdb_checked_at) : null,
      imdb_id: r.imdb_id != null && String(r.imdb_id) !== '' ? String(r.imdb_id) : null,
    });
  }
  return map;
}

/** 重扫/定向刷新时合并已有评分：NFO 提供了新值则更新；NFO 缺失时保留数据库中由 OMDb 等来源保存的值 */
function mergeItemRatings(it: ItemRec, old: ExistingItemRatings | undefined): void {
  if (old) {
    if (it.tmdb_rating == null && old.tmdb_rating != null) {
      it.tmdb_rating = old.tmdb_rating;
      it.tmdb_votes = old.tmdb_votes;
    }
    if (it.imdb_rating == null && old.imdb_rating != null) {
      it.imdb_rating = old.imdb_rating;
      it.imdb_votes = old.imdb_votes;
    }
    if (it.imdb_checked_at == null) it.imdb_checked_at = old.imdb_checked_at;
  }
  if (it.imdb_rating != null) {
    it.rating = it.imdb_rating;
    it.votes = it.imdb_votes;
  } else if (it.tmdb_rating != null) {
    it.rating = it.tmdb_rating;
    it.votes = it.tmdb_votes;
  } else if (old && it.rating == null && old.rating != null) {
    it.rating = old.rating;
    it.votes = old.votes;
  }
}

function mergeEpisodeRatings(e: EpRec, old: ExistingEpisodeRatings | undefined): void {
  if (old) {
    if (!e.imdb_id && old.imdb_id) e.imdb_id = old.imdb_id;
    if (e.tmdb_rating == null && old.tmdb_rating != null) {
      e.tmdb_rating = old.tmdb_rating;
      e.tmdb_votes = old.tmdb_votes;
    }
    if (e.imdb_rating == null && old.imdb_rating != null) {
      e.imdb_rating = old.imdb_rating;
      e.imdb_votes = old.imdb_votes;
    }
    if (e.imdb_checked_at == null) e.imdb_checked_at = old.imdb_checked_at;
  }
  if (e.imdb_rating != null) e.rating = e.imdb_rating;
  else if (e.tmdb_rating != null) e.rating = e.tmdb_rating;
  else if (old && e.rating == null && old.rating != null) e.rating = old.rating;
}

interface ScanData {
  items: ItemRec[];
  episodes: EpRec[];
  genres: Map<string, string[]>;
  pending: PendingRec[];
  fts: FtsDoc[];
  credits: Map<string, CreditRec[]>;
  genreMap: GenreMap;
}

function buildCreditsFromNfo(nfo: ParsedNfo): CreditRec[] {
  const map = new Map<string, CreditRec>();
  const add = (c: CreditRec): void => {
    const name = c.name.trim();
    if (!name) return;
    const key = c.role + '|' + name.toLowerCase().replace(/\s+/g, ' ');
    const prev = map.get(key);
    if (!prev) {
      map.set(key, { ...c, name });
      return;
    }
    if (!prev.tmdb_id && c.tmdb_id) prev.tmdb_id = c.tmdb_id;
    if (!prev.character && c.character) prev.character = c.character;
    if (!prev.photo_url && c.photo_url) prev.photo_url = c.photo_url;
  };
  for (const a of nfo.cast || []) {
    add({ name: a.name, role: 'actor', character: a.role || undefined, tmdb_id: a.tmdbid || undefined, photo_url: a.thumb || undefined });
  }
  const directors: Array<{ name: string; tmdbid?: string }> = nfo.director_credits && nfo.director_credits.length > 0
    ? nfo.director_credits
    : (nfo.directors || []).map((name) => ({ name }));
  for (const d of directors) add({ name: d.name, role: 'director', tmdb_id: d.tmdbid || undefined });
  const writers: Array<{ name: string; tmdbid?: string }> = nfo.writer_credits && nfo.writer_credits.length > 0
    ? nfo.writer_credits
    : (nfo.writers || []).map((name) => ({ name }));
  for (const w of writers) add({ name: w.name, role: 'writer', tmdb_id: w.tmdbid || undefined });
  return Array.from(map.values());
}

const nowIso = (): string => new Date().toISOString();
const hash16 = (s: string): string => crypto.createHash('sha1').update(s, 'utf8').digest('hex').slice(0, 16);
const isVideo = (name: string): boolean => VIDEO_EXTS.has(path.extname(name).toLowerCase());
const isHidden = (name: string): boolean => name.startsWith('.') || name.startsWith('@') || SKIP_DIRS.has(name);

function parseResolution(name: string): string | null {
  const m = RES_RE.exec(name);
  return m ? m[1].toLowerCase() : null;
}
function parseAudio(name: string): string | null {
  const m = AUDIO_RE.exec(name);
  return m ? m[1].toUpperCase() : null;
}
function parseDirName(name: string): { title: string; year: number } | null {
  const m = DIR_YEAR_RE.exec(name);
  if (!m) return null;
  return { title: m[1].trim(), year: Number(m[2]) };
}
function guessFromFilename(file: string): { title: string; year: number | null } {
  const base = file.slice(0, file.length - path.extname(file).length);
  const cleaned = base.replace(/\[[^\]]*\]/g, ' ');
  const tokens = cleaned.split(/[ ._]+/).filter(Boolean);
  const idx = tokens.findIndex((t) => /^(19|20)\d{2}$/.test(t));
  const year = idx >= 0 ? Number(tokens[idx]) : null;
  const title = (idx >= 0 ? tokens.slice(0, idx) : tokens).join(' ').trim();
  return { title: title || base.trim(), year };
}
function imagePick(files: string[], kind: 'poster' | 'fanart'): string | null {
  const lower = new Map<string, string>();
  for (const f of files) lower.set(f.toLowerCase(), f);
  const candidates =
    kind === 'poster'
      ? ['poster.jpg', 'poster.jpeg', 'poster.png', 'poster.webp', 'folder.jpg', 'folder.png', '海报.jpg']
      : ['fanart.jpg', 'fanart.jpeg', 'fanart.png', 'fanart.webp', 'backdrop.jpg', 'backdrop.png', 'backdrop1.jpg', 'background.jpg'];
  for (const c of candidates) {
    const hit = lower.get(c);
    if (hit) return hit;
  }
  const suffix = kind === 'poster' ? /-poster\.(jpg|jpeg|png|webp)$/i : /-fanart\.(jpg|jpeg|png|webp)$/i;
  const hits = files.filter((f) => suffix.test(f) && !/^season/i.test(f) && !/^movieset/i.test(f));
  return hits.length > 0 ? hits[0] : null;
}
function episodeCode(season: number | null, episode: number | null): string {
  const s = season == null ? '??' : String(season).padStart(2, '0');
  const e = episode == null ? '??' : String(episode).padStart(2, '0');
  return 'S' + s + 'E' + e;
}
function parseSeasonDir(name: string): number | null {
  return parseSeasonDirName(name);
}
function parseEpisodeFromName(name: string): { season: number | null; episode: number | null; multi: boolean } {
  const m = /(?:^|[^a-z0-9])s(\d{1,2})e(\d{1,3})(?:-?e?(\d{1,3}))?/i.exec(name);
  if (m) {
    return {
      season: Number(m[1]),
      episode: Number(m[2]),
      multi: m[3] != null && Number(m[3]) !== Number(m[2]),
    };
  }
  const x = /(?:^|[^0-9])(\d{1,2})x(\d{1,3})(?:[^0-9]|$)/i.exec(name);
  if (x) return { season: Number(x[1]), episode: Number(x[2]), multi: false };
  const cn = /第\s*(\d{1,2})\s*季[^0-9]*第\s*(\d{1,3})\s*集/.exec(name);
  if (cn) return { season: Number(cn[1]), episode: Number(cn[2]), multi: false };
  const eOnly = /(?:^|[^a-z0-9])e(\d{1,3})(?:[^0-9]|$)/i.exec(name);
  if (eOnly) return { season: null, episode: Number(eOnly[1]), multi: false };
  return { season: null, episode: null, multi: false };
}
function episodeTitleFromName(file: string): string {
  const b = file.slice(0, file.length - path.extname(file).length);
  const parts = b.split(/\s+-\s+/);
  const idx = parts.findIndex((p) => /^s\d{1,2}e\d{1,3}/i.test(p));
  if (idx >= 0 && parts.length > idx + 1) {
    const rest = parts.slice(idx + 1).filter((p) => !RES_RE.test(p));
    return rest.join(' - ').trim();
  }
  return '';
}

async function readDirSafe(dir: string): Promise<import('node:fs').Dirent[] | null> {
  try {
    return await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return null;
  }
}

// ============ 增量扫描指纹：目录内文件清单 + 大小/时间 ============

const FINGERPRINT_VERSION = 'v2';
const compareNames = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

interface FingerprintFile {
  n: string;
  s: number | null;
  m: number | null;
  c: number | null;
}

async function fingerprintFile(dir: string, name: string): Promise<FingerprintFile> {
  const st = await fileStat(path.join(dir, name));
  return {
    n: name,
    s: st ? st.size : null,
    m: st ? Math.round(Number(st.mtimeMs) || 0) : null,
    c: st ? Math.round(Number(st.ctimeMs) || 0) : null,
  };
}

const fingerprintTuple = (f: FingerprintFile): Array<string | number | null> => [f.n, f.s, f.m, f.c];

function fingerprintHash(payload: unknown): string {
  const json = JSON.stringify(payload);
  return FINGERPRINT_VERSION + ':' + crypto.createHash('sha1').update(json, 'utf8').digest('hex');
}

async function computeMovieFingerprint(dir: string): Promise<string | null> {
  const ents = await readDirSafe(dir);
  if (!ents) return null;
  const files = ents
    .filter((e) => e.isFile())
    .map((e) => e.name)
    .filter((n) => !n.startsWith('.'))
    .sort(compareNames);
  const entries = await Promise.all(files.map((f) => fingerprintFile(dir, f)));
  return fingerprintHash({ kind: 'movie', files: entries.map(fingerprintTuple) });
}

async function computeTvFingerprint(dir: string): Promise<string | null> {
  const ents = await readDirSafe(dir);
  if (!ents) return null;
  const files = ents
    .filter((e) => e.isFile())
    .map((e) => e.name)
    .filter((n) => !n.startsWith('.'))
    .sort(compareNames);
  const subdirs = ents
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .filter((n) => !isHidden(n))
    .sort(compareNames);
  const seasons: Array<{ name: string; season: number }> = [];
  const others: string[] = [];
  for (const d of subdirs) {
    const s = parseSeasonDir(d);
    if (s == null) others.push(d);
    else seasons.push({ name: d, season: s });
  }
  seasons.sort((a, b) => a.season - b.season || compareNames(a.name, b.name));
  const rootEntries = await Promise.all(files.map((f) => fingerprintFile(dir, f)));
  const seasonEntries: Array<[string, Array<Array<string | number | null>> | null]> = [];
  for (const s of seasons) {
    const sd = path.join(dir, s.name);
    const sent = await readDirSafe(sd);
    if (!sent) {
      seasonEntries.push([s.name, null]);
      continue;
    }
    const sfiles = sent
      .filter((e) => e.isFile())
      .map((e) => e.name)
      .filter((n) => !n.startsWith('.'))
      .sort(compareNames);
    const entries = await Promise.all(sfiles.map((f) => fingerprintFile(sd, f)));
    seasonEntries.push([s.name, entries.map(fingerprintTuple)]);
  }
  return fingerprintHash({
    kind: 'tv',
    files: rootEntries.map(fingerprintTuple),
    seasons: seasonEntries,
    others,
  });
}

async function computeDirFingerprint(kind: 'movie' | 'tv', dir: string): Promise<string | null> {
  return kind === 'movie' ? computeMovieFingerprint(dir) : computeTvFingerprint(dir);
}

interface ExistingItemRow {
  id: string;
  type: 'movie' | 'tv';
  folder_path: string;
  scan_fingerprint: string | null;
}

const itemFolderKey = (type: 'movie' | 'tv', dir: string): string => type + '|' + path.resolve(dir);

interface StatTimes {
  birthtimeMs: number;
  ctimeMs: number;
  mtimeMs: number;
}

const EPOCH_2000_MS = Date.UTC(2000, 0, 1);

/** 文件夹创建时间：优先文件系统 birthtime，不支持时退回 ctime */
function folderCreatedMs(st: StatTimes | null): number {
  if (!st) return Date.now();
  const b = Number(st.birthtimeMs) || 0;
  if (b >= EPOCH_2000_MS) return b;
  const c = Number(st.ctimeMs) || 0;
  if (c > 0) return c;
  const m = Number(st.mtimeMs) || 0;
  return m > 0 ? m : Date.now();
}

/** 视频文件最近变动时间：创建(birthtime)、重命名/元数据(ctime)、内容修改(mtime) 取最新 */
function latestVideoChangeMs(st: StatTimes): number {
  return Math.max(Number(st.birthtimeMs) || 0, Number(st.ctimeMs) || 0, Number(st.mtimeMs) || 0);
}

const isoFromMs = (ms: number): string => new Date(ms).toISOString();

async function fileStat(file: string): Promise<StatTimes & { size: number } | null> {
  try {
    return await fs.stat(file);
  } catch {
    return null;
  }
}

async function fileSize(file: string): Promise<number | null> {
  const st = await fileStat(file);
  return st ? st.size : null;
}

/**
 * NAS（Linux 4.4）上 Node fs.stat 的 birthtime 退回为 ctime，无法得到真实文件夹创建时间。
 * 通过本机只读 smbclient allinfo 批量读取共享文件夹的 create_time（与 Windows 资源管理器一致）；
 * 不可用时返回空表，由调用方退回 stat。
 */
async function collectSmbCreateTimes(root: string, dirNames: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (process.platform !== 'linux' || dirNames.length === 0) return out;
  try {
    await fs.access('/usr/local/bin/smbclient');
  } catch {
    return out;
  }
  const share = path.basename(root);
  const usable = dirNames.filter((n) => !/["\r\n]/.test(n));
  const CHUNK = 250;
  const months: Record<string, number> = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
  const re = /create_time:\s+[A-Za-z]{3}\s+([A-Za-z]{3})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})/g;
  for (let i = 0; i < usable.length; i += CHUNK) {
    const chunk = usable.slice(i, i + CHUNK);
    const stdout = await new Promise<string>((resolve) => {
      let buf = '';
      let settled = false;
      const done = (): void => {
        if (!settled) {
          settled = true;
          resolve(buf);
        }
      };
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn('/usr/local/bin/smbclient', ['-N', '//127.0.0.1/' + share], { stdio: ['pipe', 'pipe', 'ignore'] });
      } catch {
        done();
        return;
      }
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
        done();
      }, 30000);
      child.stdout?.on('data', (d: Buffer) => {
        buf += d.toString('utf8');
      });
      child.on('error', () => {
        clearTimeout(timer);
        done();
      });
      child.on('close', () => {
        clearTimeout(timer);
        done();
      });
      child.stdin?.end(chunk.map((n) => 'allinfo "' + n + '"\n').join(''));
    });
    const times: number[] = [];
    let m: RegExpExecArray | null;
    re.lastIndex = 0;
    while ((m = re.exec(stdout)) !== null) {
      const mon = months[m[1]];
      if (mon == null) continue;
      const ms = new Date(Number(m[6]), mon, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])).getTime();
      if (Number.isFinite(ms) && ms > 0) times.push(ms);
    }
    if (times.length === chunk.length) {
      chunk.forEach((n, idx) => {
        const ms = times[idx];
        if (ms > 0) out.set(n, ms);
      });
    }
  }
  return out;
}

async function readNfo(file: string): Promise<{ xml: string; hash: string; mtime: number } | null> {
  try {
    const st = await fs.stat(file);
    const xml = await fs.readFile(file, 'utf8');
    return { xml, hash: crypto.createHash('sha1').update(xml, 'utf8').digest('hex'), mtime: Math.round(st.mtimeMs) };
  } catch {
    return null;
  }
}

function baseNfoName(file: string): string {
  return file.slice(0, file.length - path.extname(file).length) + '.nfo';
}

function creditsText(nfo: ParsedNfo): string {
  return nfo.cast.map((c) => c.name).filter(Boolean).join(' ');
}
function metaText(nfo: ParsedNfo, genres?: string[]): string {
  return [...(genres ?? nfo.genres), ...nfo.countries, ...nfo.studios, ...nfo.tags, nfo.set_name, nfo.premiered, nfo.year ? String(nfo.year) : '']
    .filter(Boolean)
    .join(' ');
}

function updateJob(db: AppDb, jobId: string, phase: string, progress: number, total: number): void {
  db.raw.prepare('UPDATE jobs SET phase = ?, progress = ?, total = ? WHERE id = ?').run(phase, progress, total, jobId);
}

function beginJob(db: AppDb, jobId: string): void {
  const now = nowIso();
  db.raw
    .prepare(
      `INSERT INTO jobs(id, type, status, phase, progress, total, payload_json, created_at, started_at)
       VALUES (?, 'scan', 'running', '准备', 0, 0, NULL, ?, ?)
       ON CONFLICT(id) DO UPDATE SET status = 'running', phase = '准备', progress = 0, total = 0, error = NULL, started_at = excluded.started_at`,
    )
    .run(jobId, now, now);
}

function finishJob(db: AppDb, jobId: string, summary: ScanSummary): void {
  const total = summary.movies.total + summary.tv.shows;
  db.raw
    .prepare('UPDATE jobs SET status = ?, phase = ?, progress = ?, total = ?, finished_at = ?, result_json = ? WHERE id = ?')
    .run('done', '完成', total, total, nowIso(), JSON.stringify(summary), jobId);
}
function failJob(db: AppDb, jobId: string, message: string): void {
  db.raw
    .prepare('UPDATE jobs SET status = ?, phase = ?, finished_at = ?, error = ? WHERE id = ?')
    .run('failed', '失败', nowIso(), message, jobId);
}

async function scanMovieDir(dir: string, dirName: string, data: ScanData, counts: ScanSummary, createdHintMs?: number, fingerprint?: string | null): Promise<void> {
  const ents = await readDirSafe(dir);
  if (!ents) return;
  const files = ents.filter((e) => e.isFile()).map((e) => e.name).filter((n) => !n.startsWith('.'));
  const videos = files.filter(isVideo);
  const std = parseDirName(dirName);

  if (videos.length === 0) {
    const incomplete = files.some((f) => /\.(xltd|part|crdownload|!ut|downloading)$/i.test(f));
    data.pending.push({
      source_path: dir,
      guessed_type: 'movie',
      title: std ? std.title : dirName,
      year: std ? std.year : null,
      season: null,
      episode: null,
      show_hint: '',
      confidence: 0,
      reason: incomplete ? '存在未完成下载文件（.xltd/.part 等），暂无完整视频' : '目录内没有视频文件',
      status: 'anomaly',
    });
    counts.movies.anomaly++;
    return;
  }

  const primary = videos.slice().sort((a, b) => a.localeCompare(b))[0];
  const primaryPath = path.join(dir, primary);
  const nfoName = files.find((f) => f.toLowerCase() === baseNfoName(primary).toLowerCase());

  if (!std) {
    const guess = guessFromFilename(primary);
    data.pending.push({
      source_path: dir,
      guessed_type: 'movie',
      title: dirName,
      year: guess.year,
      season: null,
      episode: null,
      show_hint: '',
      confidence: 0.3,
      reason: '目录名不符合「片名 (年份)」规范',
      status: 'pending',
    });
    counts.movies.pending++;
    return;
  }
  if (!nfoName) {
    data.pending.push({
      source_path: dir,
      guessed_type: 'movie',
      title: std.title,
      year: std.year,
      season: null,
      episode: null,
      show_hint: '',
      confidence: 0.5,
      reason: '缺少与视频同名的 NFO',
      status: 'pending',
    });
    counts.movies.pending++;
    return;
  }

  const nfoPath = path.join(dir, nfoName);
  const nfoFile = await readNfo(nfoPath);
  if (!nfoFile) {
    data.pending.push({
      source_path: dir,
      guessed_type: 'movie',
      title: std.title,
      year: std.year,
      season: null,
      episode: null,
      show_hint: '',
      confidence: 0.2,
      reason: 'NFO 读取失败',
      status: 'anomaly',
    });
    counts.movies.anomaly++;
    return;
  }
  const nfo = parseMovieNfo(nfoFile.xml);
  if (!nfo.ok) {
    data.pending.push({
      source_path: dir,
      guessed_type: 'movie',
      title: std.title,
      year: std.year,
      season: null,
      episode: null,
      show_hint: '',
      confidence: 0.2,
      reason: 'NFO 无法解析（XML 无效或缺少 movie 根节点）',
      status: 'pending',
    });
    counts.movies.pending++;
    return;
  }

  const genres = translateGenres(nfo.genres, data.genreMap);
  const posterName = imagePick(files, 'poster');
  const fanartName = imagePick(files, 'fanart');
  const dirStat = await fileStat(dir);
  const folderCreated = isoFromMs(createdHintMs ?? folderCreatedMs(dirStat));
  const size = await fileSize(primaryPath);
  const resolution = parseResolution(primary);
  const audio = parseAudio(primary);
  const warnings: string[] = [];
  if (!resolution) warnings.push('文件名未包含分辨率后缀');
  if (videos.length > 1) warnings.push('目录内存在多个视频文件');

  const fileList: Array<{ name: string; size: number }> = [];
  let videoUpdateMs = 0;
  for (const f of files) {
    const st = await fileStat(path.join(dir, f));
    if (st == null) continue;
    fileList.push({ name: f, size: st.size });
    if (isVideo(f)) videoUpdateMs = Math.max(videoUpdateMs, latestVideoChangeMs(st));
  }
  const videoUpdated = isoFromMs(videoUpdateMs || folderCreatedMs(dirStat));

  const id = 'mv_' + hash16(dirName);
  const title = nfo.title || std.title;
  const original = nfo.original_title || title;
  const year = nfo.year ?? std.year;
  // 电影视频文件不符合命名规范（如缺少分辨率后缀、存在多个视频文件）：纳入待整理处理
  const violations: string[] = [];
  if (!resolution) violations.push('文件名未包含分辨率后缀');
  if (videos.length > 1) violations.push('目录内存在多个视频文件');
  if (violations.length > 0) {
    data.pending.push({
      source_path: dir,
      guessed_type: 'movie',
      title,
      year,
      season: null,
      episode: null,
      show_hint: '',
      confidence: 0.7,
      reason: violations.join('；') + '（不符合命名规范）',
      status: 'pending',
    });
    counts.movies.pending++;
  }
  const extra = {
    cast: nfo.cast,
    directors: nfo.directors,
    writers: nfo.writers,
    countries: nfo.countries,
    studios: nfo.studios,
    tags: nfo.tags,
    set_name: nfo.set_name,
    files: fileList,
    warnings,
  };
  const item: ItemRec = {
    id,
    type: 'movie',
    title,
    original_title: original,
    sort_title: nfo.sort_title,
    year,
    tmdb_id: nfo.tmdb_id || null,
    imdb_id: nfo.imdb_id || null,
    tvdb_id: nfo.tvdb_id || null,
    rating: nfo.rating,
    votes: nfo.votes,
    tmdb_rating: nfo.tmdb_rating,
    tmdb_votes: nfo.tmdb_votes,
    imdb_rating: nfo.imdb_rating,
    imdb_votes: nfo.imdb_votes,
    imdb_checked_at: null,
    runtime: nfo.runtime,
    overview: nfo.overview,
    tagline: nfo.tagline,
    mpaa: nfo.mpaa,
    premiered: nfo.premiered,
    status: nfo.status,
    watched: nfo.watched,
    play_count: nfo.play_count,
    set_id: null,
    folder_path: dir,
    nfo_path: nfoPath,
    nfo_hash: nfoFile.hash,
    nfo_mtime: nfoFile.mtime,
    state: posterName && fanartName ? 'ok' : 'missing_artwork',
    extra_json: JSON.stringify(extra),
    poster_path: posterName ? path.join(dir, posterName) : null,
    fanart_path: fanartName ? path.join(dir, fanartName) : null,
    video_path: primaryPath,
    video_size: size,
    resolution,
    audio_codec: audio,
    video_codec: null,
    theme_path: null,
    episode_count: 0,
    season_count: 0,
    episode_pending: 0,
    reason: null,
    folder_created_at: folderCreated,
    video_updated_at: videoUpdated,
    production_companies: JSON.stringify([...new Set(nfo.studios.map((x) => String(x ?? '').trim()).filter(Boolean))]),
    networks: '[]',
    scan_fingerprint: fingerprint ?? null,
  };
  data.items.push(item);
  data.credits.set(id, buildCreditsFromNfo(nfo));
  data.genres.set(id, genres);
  data.fts.push({
    doc_id: id,
    doc_type: 'item',
    parent_id: null,
    title: title,
    original_title: original,
    overview: nfo.overview,
    cast_text: creditsText(nfo),
    meta_text: metaText(nfo, genres),
  });
  if (item.state === 'ok') counts.movies.ok++;
  else counts.movies.missing_artwork++;
  counts.movies.total++;
}

function findEpisodeImage(seasonFiles: string[], videoFile: string): string | null {
  const base = videoFile.slice(0, videoFile.length - path.extname(videoFile).length).toLowerCase();
  const lower = new Map<string, string>();
  for (const f of seasonFiles) lower.set(f.toLowerCase(), f);
  const exts = ['jpg', 'jpeg', 'png', 'webp'];
  for (const ext of exts) {
    const hit = lower.get(base + '.' + ext);
    if (hit) return hit;
  }
  for (const ext of exts) {
    const hit = lower.get(base + '-thumb.' + ext);
    if (hit) return hit;
  }
  return null;
}

function pickSeasonPoster(showDir: string, rootFiles: string[], seasonDirFiles: string[], seasonDirName: string, season: number): string | null {
  const exts = ['jpg', 'jpeg', 'png', 'webp'];
  const rootLower = new Map(rootFiles.map((f) => [f.toLowerCase(), f]));
  const candidates: string[] = [];
  if (season === 0) {
    for (const ext of exts) candidates.push('season-specials-poster.' + ext);
  }
  const pad = String(season).padStart(2, '0');
  for (const ext of exts) candidates.push('season' + pad + '-poster.' + ext);
  for (const ext of exts) candidates.push('season' + season + '-poster.' + ext);
  for (const c of candidates) {
    const hit = rootLower.get(c);
    if (hit) return path.join(showDir, hit);
  }
  const dirLower = new Map(seasonDirFiles.map((f) => [f.toLowerCase(), f]));
  for (const ext of exts) {
    const hit = dirLower.get('poster.' + ext) || dirLower.get('season' + pad + '-poster.' + ext);
    if (hit) return path.join(showDir, seasonDirName, hit);
  }
  return null;
}

async function scanShowDir(dir: string, dirName: string, data: ScanData, counts: ScanSummary, createdHintMs?: number, fingerprint?: string | null): Promise<void> {
  const ents = await readDirSafe(dir);
  if (!ents) return;
  const files = ents.filter((e) => e.isFile()).map((e) => e.name).filter((n) => !n.startsWith('.'));
  const subdirs = ents.filter((e) => e.isDirectory()).map((e) => e.name).filter((n) => !isHidden(n));
  const std = parseDirName(dirName);
  const tvshowNfoName = files.find((f) => f.toLowerCase() === 'tvshow.nfo');

  const seasons: Array<{ name: string; season: number }> = [];
  const otherDirs: string[] = [];
  for (const d of subdirs) {
    const s = parseSeasonDir(d);
    if (s == null) otherDirs.push(d);
    else seasons.push({ name: d, season: s });
  }
  seasons.sort((a, b) => a.season - b.season);

  const hasAnyVideo = files.some(isVideo) || seasons.length > 0;

  if (!std || !tvshowNfoName) {
    if (!hasAnyVideo && !files.some(isVideo)) {
      data.pending.push({
        source_path: dir,
        guessed_type: 'tv',
        title: dirName,
        year: std ? std.year : null,
        season: null,
        episode: null,
        show_hint: '',
        confidence: 0,
        reason: '电视剧目录内没有视频文件',
        status: 'anomaly',
      });
      counts.tv.anomaly++;
      return;
    }
    data.pending.push({
      source_path: dir,
      guessed_type: 'tv',
      title: std ? std.title : dirName,
      year: std ? std.year : null,
      season: null,
      episode: null,
      show_hint: '',
      confidence: 0.3,
      reason: !tvshowNfoName ? '缺少 tvshow.nfo' : '目录名不符合「剧名 (年份)」规范',
      status: 'pending',
    });
    counts.tv.pending++;
    return;
  }

  const nfoPath = path.join(dir, tvshowNfoName);
  const nfoFile = await readNfo(nfoPath);
  if (!nfoFile) {
    data.pending.push({
      source_path: dir,
      guessed_type: 'tv',
      title: std.title,
      year: std.year,
      season: null,
      episode: null,
      show_hint: '',
      confidence: 0.2,
      reason: 'tvshow.nfo 读取失败',
      status: 'anomaly',
    });
    counts.tv.anomaly++;
    return;
  }
  const nfo = parseShowNfo(nfoFile.xml);
  if (!nfo.ok) {
    data.pending.push({
      source_path: dir,
      guessed_type: 'tv',
      title: std.title,
      year: std.year,
      season: null,
      episode: null,
      show_hint: '',
      confidence: 0.2,
      reason: 'tvshow.nfo 无法解析',
      status: 'pending',
    });
    counts.tv.pending++;
    return;
  }
  const genres = translateGenres(nfo.genres, data.genreMap);

  const posterName = imagePick(files, 'poster');
  const fanartName = imagePick(files, 'fanart');
  const themeName = findThemeFile(files);
  const id = 'tv_' + hash16(dirName);
  const dirStat = await fileStat(dir);
  const folderCreated = isoFromMs(createdHintMs ?? folderCreatedMs(dirStat));
  const title = nfo.title || std.title;
  const original = nfo.original_title || title;
  const year = nfo.year ?? std.year;
  const showHash = id.slice(3);
  const warnings: string[] = [];
  if (posterName == null) warnings.push('缺少 poster');
  if (fanartName == null) warnings.push('缺少 fanart');

  const epRecs: EpRec[] = [];
  const seasonInfo: Array<{
    season: number;
    dir: string;
    episodes: number;
    poster_path: string | null;
    file_count: number;
    video_size: number;
    total_size: number;
    files: Array<{ name: string; size: number }>;
  }> = [];
  const usedEpIds = new Set<string>();
  let episodePending = 0;
  let videoUpdateMs = 0;

  const addEpisode = async (seasonDir: string | null, seasonHint: number | null, file: string): Promise<void> => {
    const full = seasonDir ? path.join(dir, seasonDir, file) : path.join(dir, file);
    const videoSt = await fileStat(full);
    if (videoSt) videoUpdateMs = Math.max(videoUpdateMs, latestVideoChangeMs(videoSt));
    const seasonFiles = seasonDir
      ? (await readDirSafe(path.join(dir, seasonDir)))?.filter((e) => e.isFile()).map((e) => e.name) ?? []
      : files;
    const nfoName = seasonFiles.find((f) => f.toLowerCase() === baseNfoName(file).toLowerCase());
    let epNfo: ParsedNfo | null = null;
    let epNfoPath: string | null = null;
    let epNfoFile: { xml: string; hash: string; mtime: number } | null = null;
    if (nfoName) {
      epNfoPath = seasonDir ? path.join(dir, seasonDir, nfoName) : path.join(dir, nfoName);
      epNfoFile = await readNfo(epNfoPath);
      if (epNfoFile) {
        const parsed = parseEpisodeNfo(epNfoFile.xml);
        if (parsed.ok) epNfo = parsed;
      }
    }
    const parsedName = parseEpisodeFromName(file);
    let season = parsedName.season ?? epNfo?.season ?? seasonHint;
    let episode = parsedName.episode ?? epNfo?.episode ?? null;
    if (episode == null) {
      data.pending.push({
        source_path: full,
        guessed_type: 'episode',
        title: file.slice(0, file.length - path.extname(file).length),
        year: null,
        season,
        episode: null,
        show_hint: title,
        confidence: 0.2,
        reason: '无法从文件名/NFO 识别集号',
        status: 'pending',
      });
      counts.tv.pending++;
      return;
    }
    const missingNfo = !nfoName || !epNfo;
    const code = episodeCode(season, episode);
    let epId = 'ep_' + showHash + '_' + code;
    let dup = 1;
    while (usedEpIds.has(epId)) {
      dup++;
      epId = 'ep_' + showHash + '_' + code + '_' + dup;
    }
    usedEpIds.add(epId);

    const size = videoSt ? videoSt.size : null;
    const resolution = parseResolution(file);
    const audio = parseAudio(file);
    const imageName = findEpisodeImage(seasonFiles, file);
    const epTitle = epNfo?.title || episodeTitleFromName(file) || code;
    const rec: EpRec = {
      id: epId,
      show_id: id,
      season,
      episode,
      title: epTitle,
      original_title: epNfo?.original_title || '',
      overview: epNfo?.overview || '',
      air_date: epNfo?.premiered || '',
      runtime: epNfo?.runtime ?? null,
      rating: epNfo?.rating ?? null,
      imdb_id: epNfo?.imdb_id || null,
      tmdb_rating: epNfo?.tmdb_rating ?? null,
      tmdb_votes: epNfo?.tmdb_votes ?? null,
      imdb_rating: epNfo?.imdb_rating ?? null,
      imdb_votes: epNfo?.imdb_votes ?? null,
      imdb_checked_at: null,
      tmdb_id: epNfo?.tmdb_id || null,
      watched: epNfo?.watched ?? 0,
      play_count: epNfo?.play_count ?? 0,
      nfo_path: epNfoPath,
      nfo_hash: epNfoFile?.hash ?? null,
      nfo_mtime: epNfoFile?.mtime ?? null,
      state: missingNfo ? 'pending' : 'ok',
      video_path: full,
      video_size: size,
      resolution,
      audio_codec: audio,
      image_path: imageName ? path.join(seasonDir ? path.join(dir, seasonDir) : dir, imageName) : null,
      extra_json: JSON.stringify({
        file,
        season_dir: seasonDir,
        multi_episode: parsedName.multi,
        warnings: parsedName.multi ? ['多集连播文件，仅记录首集'] : [],
      }),
    };
    epRecs.push(rec);
    data.fts.push({
      doc_id: epId,
      doc_type: 'episode',
      parent_id: id,
      title: epTitle,
      original_title: rec.original_title,
      overview: rec.overview,
      cast_text: title + ' ' + original + ' ' + genres.join(' '),
      meta_text: code + ' ' + (rec.air_date || '') + ' ' + (resolution || ''),
    });
    if (missingNfo) {
      episodePending++;
      counts.tv.episodes_pending++;
      data.pending.push({
        source_path: full,
        guessed_type: 'episode',
        title: epTitle,
        year: year,
        season,
        episode,
        show_hint: title,
        confidence: 0.6,
        reason: !nfoName ? '缺少与视频同名的 NFO' : 'NFO 无法解析',
        status: 'pending',
      });
      counts.tv.pending++;
    }
    counts.tv.episodes++;
  };

  for (const s of seasons) {
    const seasonDir = s.name;
    const sent = await readDirSafe(path.join(dir, seasonDir));
    if (!sent) continue;
    if (seasonDir !== 'Season ' + s.season) warnings.push('季目录命名不规范：' + seasonDir);
    const sfiles = sent.filter((e) => e.isFile()).map((e) => e.name).filter((n) => !n.startsWith('.'));
    const vids = sfiles.filter(isVideo);
    const seasonFiles: Array<{ name: string; size: number }> = [];
    let videoSize = 0;
    let totalSize = 0;
    for (const f of sfiles) {
      const st = await fileStat(path.join(dir, seasonDir, f));
      const fsize = st ? st.size : 0;
      seasonFiles.push({ name: f, size: fsize });
      totalSize += fsize;
      if (isVideo(f)) videoSize += fsize;
    }
    seasonFiles.sort((a, b) => a.name.localeCompare(b.name));
    seasonInfo.push({
      season: s.season,
      dir: seasonDir,
      episodes: vids.length,
      poster_path: pickSeasonPoster(dir, files, sfiles, seasonDir, s.season),
      file_count: seasonFiles.length,
      video_size: videoSize,
      total_size: totalSize,
      files: seasonFiles,
    });
    for (const v of vids) await addEpisode(seasonDir, s.season, v);
  }

  // 剧集根目录散落的视频
  for (const v of files.filter(isVideo)) {
    await addEpisode(null, null, v);
  }
  for (const od of otherDirs) {
    warnings.push('非季目录：' + od);
  }

  if (epRecs.length === 0) {
    data.pending.push({
      source_path: dir,
      guessed_type: 'tv',
      title: title,
      year: year,
      season: null,
      episode: null,
      show_hint: '',
      confidence: 0,
      reason: '电视剧目录内没有可识别的视频文件',
      status: 'anomaly',
    });
    counts.tv.anomaly++;
    return;
  }

  const extra = {
    cast: nfo.cast,
    directors: nfo.directors,
    writers: nfo.writers,
    countries: nfo.countries,
    studios: nfo.studios,
    tags: nfo.tags,
    seasons: seasonInfo,
    files: files,
    warnings,
  };
  const videoUpdated = isoFromMs(videoUpdateMs || folderCreatedMs(dirStat));
  const item: ItemRec = {
    id,
    type: 'tv',
    title,
    original_title: original,
    sort_title: nfo.sort_title,
    year,
    tmdb_id: nfo.tmdb_id || null,
    imdb_id: nfo.imdb_id || null,
    tvdb_id: nfo.tvdb_id || null,
    rating: nfo.rating,
    votes: nfo.votes,
    tmdb_rating: nfo.tmdb_rating,
    tmdb_votes: nfo.tmdb_votes,
    imdb_rating: nfo.imdb_rating,
    imdb_votes: nfo.imdb_votes,
    imdb_checked_at: null,
    runtime: nfo.runtime,
    overview: nfo.overview,
    tagline: nfo.tagline,
    mpaa: nfo.mpaa,
    premiered: nfo.premiered,
    status: nfo.status,
    watched: 0,
    play_count: 0,
    set_id: null,
    folder_path: dir,
    nfo_path: nfoPath,
    nfo_hash: nfoFile.hash,
    nfo_mtime: nfoFile.mtime,
    state: posterName && fanartName ? 'ok' : 'missing_artwork',
    extra_json: JSON.stringify(extra),
    poster_path: posterName ? path.join(dir, posterName) : null,
    fanart_path: fanartName ? path.join(dir, fanartName) : null,
    video_path: null,
    video_size: null,
    resolution: null,
    audio_codec: null,
    video_codec: null,
    theme_path: themeName ? path.join(dir, themeName) : null,
    episode_count: epRecs.length,
    season_count: new Set(epRecs.map((e) => e.season)).size,
    episode_pending: episodePending,
    reason: null,
    production_companies: null,
    networks: null,
    folder_created_at: folderCreated,
    video_updated_at: videoUpdated,
    scan_fingerprint: fingerprint ?? null,
  };
  data.items.push(item);
  data.episodes.push(...epRecs);
  data.credits.set(id, buildCreditsFromNfo(nfo));
  data.genres.set(id, genres);
  data.fts.push({
    doc_id: id,
    doc_type: 'item',
    parent_id: null,
    title: title,
    original_title: original,
    overview: nfo.overview,
    cast_text: creditsText(nfo),
    meta_text: metaText(nfo, genres),
  });
  if (item.state === 'ok') counts.tv.ok++;
  else counts.tv.missing_artwork++;
  counts.tv.shows++;
}

function addLooseVideoPending(root: string, file: string, kind: 'movie' | 'tv', data: ScanData, counts: ScanSummary): void {
  const guess = guessFromFilename(file);
  const full = path.join(root, file);
  if (kind === 'movie') {
    data.pending.push({
      source_path: full,
      guessed_type: 'movie',
      title: guess.title,
      year: guess.year,
      season: null,
      episode: null,
      show_hint: '',
      confidence: 0.4,
      reason: '视频文件散落在电影根目录',
      status: 'pending',
    });
    counts.movies.pending++;
    return;
  }
  const parsed = parseEpisodeFromName(file);
  data.pending.push({
    source_path: full,
    guessed_type: 'episode',
    title: guess.title,
    year: guess.year,
    season: parsed.season,
    episode: parsed.episode,
    show_hint: '',
    confidence: 0.3,
    reason: '视频文件散落在电视剧根目录',
    status: 'pending',
  });
  counts.tv.pending++;
}

export async function runScan(cfg: ScanConfig): Promise<ScanSummary> {
  const started = Date.now();
  const jobId = cfg.jobId || 'scan_' + Date.now().toString(36);
  const summary: ScanSummary = {
    ok: false,
    jobId,
    durationMs: 0,
    movies: { total: 0, ok: 0, missing_artwork: 0, pending: 0, anomaly: 0, unchanged: 0 },
    tv: { shows: 0, ok: 0, missing_artwork: 0, episodes: 0, episodes_pending: 0, pending: 0, anomaly: 0, unchanged: 0 },
    pending: 0,
    anomalies: 0,
    genres: 0,
    fts: 0,
  };
  const db = new AppDb(cfg.dataDir);
  const data: ScanData = { items: [], episodes: [], genres: new Map(), pending: [], fts: [], credits: new Map(), genreMap: loadGenreMap(db.raw) };
  const lockFile = path.join(cfg.dataDir, 'scan.lock');
  try {
    beginJob(db, jobId);
    const movieRoots = allRootsFor(cfg, 'movie');
    const tvRoots = allRootsFor(cfg, 'tv');
    type RootEntry = { root: string; name: string };
    const movieEntries: RootEntry[] = [];
    const movieLoose: RootEntry[] = [];
    const showEntries: RootEntry[] = [];
    const tvLoose: RootEntry[] = [];

    for (const movieRoot of movieRoots) {
      const ents = (await readDirSafe(movieRoot)) || [];
      for (const e of ents) {
        if (e.isDirectory() && !isHidden(e.name)) movieEntries.push({ root: movieRoot, name: e.name });
        else if (e.isFile() && !isHidden(e.name)) movieLoose.push({ root: movieRoot, name: e.name });
      }
    }
    for (const tvRoot of tvRoots) {
      const ents = (await readDirSafe(tvRoot)) || [];
      for (const e of ents) {
        if (e.isDirectory() && !isHidden(e.name)) showEntries.push({ root: tvRoot, name: e.name });
        else if (e.isFile() && !isHidden(e.name)) tvLoose.push({ root: tvRoot, name: e.name });
      }
    }

    const existingRows = db.raw
      .prepare('SELECT id, type, folder_path, scan_fingerprint FROM items')
      .all() as Array<{ id?: unknown; type?: unknown; folder_path?: unknown; scan_fingerprint?: unknown }>;
    const existingByKey = new Map<string, ExistingItemRow>();
    for (const row of existingRows) {
      if ((row.type !== 'movie' && row.type !== 'tv') || !row.folder_path) continue;
      const type = row.type;
      const folderPath = String(row.folder_path);
      existingByKey.set(itemFolderKey(type, folderPath), {
        id: String(row.id ?? ''),
        type,
        folder_path: folderPath,
        scan_fingerprint: typeof row.scan_fingerprint === 'string' ? row.scan_fingerprint : null,
      });
    }

    type TodoDir = { kind: 'movie' | 'tv'; dirName: string; dir: string; fingerprint: string | null };
    const movieTodo: TodoDir[] = [];
    const tvTodo: TodoDir[] = [];
    const currentKeys = new Set<string>();
    const todoKeys = new Set<string>();
    const total = movieEntries.length + showEntries.length;
    let checked = 0;
    updateJob(db, jobId, '检查目录变动', 0, total);
    for (const entry of movieEntries.slice().sort((a, b) => (a.root + '/' + a.name).localeCompare(b.root + '/' + b.name))) {
      const d = entry.name;
      const dir = path.join(entry.root, d);
      const key = itemFolderKey('movie', dir);
      currentKeys.add(key);
      const fp = await computeDirFingerprint('movie', dir);
      const ex = existingByKey.get(key);
      if (fp && ex && ex.scan_fingerprint === fp) {
        summary.movies.unchanged++;
      } else {
        movieTodo.push({ kind: 'movie', dirName: d, dir, fingerprint: fp });
        todoKeys.add(key);
      }
      checked++;
      if (checked % 20 === 0) updateJob(db, jobId, '检查目录变动', checked, total);
    }
    for (const entry of showEntries.slice().sort((a, b) => (a.root + '/' + a.name).localeCompare(b.root + '/' + b.name))) {
      const d = entry.name;
      const dir = path.join(entry.root, d);
      const key = itemFolderKey('tv', dir);
      currentKeys.add(key);
      const fp = await computeDirFingerprint('tv', dir);
      const ex = existingByKey.get(key);
      if (fp && ex && ex.scan_fingerprint === fp) {
        summary.tv.unchanged++;
      } else {
        tvTodo.push({ kind: 'tv', dirName: d, dir, fingerprint: fp });
        todoKeys.add(key);
      }
      checked++;
      if (checked % 10 === 0) updateJob(db, jobId, '检查目录变动', checked, total);
    }

    let movieCreatedTimes = new Map<string, number>();
    let tvCreatedTimes = new Map<string, number>();
    const todoTotal = movieTodo.length + tvTodo.length;
    if (todoTotal > 0) {
      updateJob(db, jobId, '读取文件夹创建时间', 0, todoTotal);
      const collectFor = async (roots: string[], todos: TodoDir[], target: Map<string, number>): Promise<void> => {
        for (const root of roots) {
          const inRoot = todos.filter((t) => path.dirname(t.dir) === path.resolve(root));
          if (inRoot.length === 0) continue;
          const m = await collectSmbCreateTimes(root, inRoot.map((t) => t.dirName));
          for (const t of inRoot) {
            const ms = m.get(t.dirName);
            if (ms != null) target.set(t.dir, ms);
          }
        }
      };
      if (movieTodo.length > 0) await collectFor(movieRoots, movieTodo, movieCreatedTimes);
      if (tvTodo.length > 0) await collectFor(tvRoots, tvTodo, tvCreatedTimes);
    }
    updateJob(db, jobId, '解析变动目录', 0, todoTotal);

    let done = 0;
    for (const t of movieTodo) {
      try {
        const createdHint = (await existingCreatedMs(db, t.dir)) ?? movieCreatedTimes.get(t.dir);
        await scanMovieDir(t.dir, t.dirName, data, summary, createdHint, t.fingerprint);
      } catch (e) {
        data.pending.push({
          source_path: t.dir,
          guessed_type: 'movie',
          title: t.dirName,
          year: null,
          season: null,
          episode: null,
          show_hint: '',
          confidence: 0,
          reason: '扫描异常：' + errMsg(e),
          status: 'anomaly',
        });
      }
      done++;
      if (done % 20 === 0 || done === todoTotal) updateJob(db, jobId, '解析变动目录', done, todoTotal);
    }
    for (const t of tvTodo) {
      try {
        const createdHint = (await existingCreatedMs(db, t.dir)) ?? tvCreatedTimes.get(t.dir);
        await scanShowDir(t.dir, t.dirName, data, summary, createdHint, t.fingerprint);
      } catch (e) {
        data.pending.push({
          source_path: t.dir,
          guessed_type: 'tv',
          title: t.dirName,
          year: null,
          season: null,
          episode: null,
          show_hint: '',
          confidence: 0,
          reason: '扫描异常：' + errMsg(e),
          status: 'anomaly',
        });
      }
      done++;
      if (done % 10 === 0 || done === todoTotal) updateJob(db, jobId, '解析变动目录', done, todoTotal);
    }
    for (const e of movieLoose) {
      if (isVideo(e.name)) addLooseVideoPending(e.root, e.name, 'movie', data, summary);
    }
    for (const e of tvLoose) {
      if (isVideo(e.name)) addLooseVideoPending(e.root, e.name, 'tv', data, summary);
    }

    const parsedItemKeys = new Set<string>();
    for (const it of data.items) parsedItemKeys.add(itemFolderKey(it.type, it.folder_path));
    const removedRows: ExistingItemRow[] = [];
    for (const row of existingByKey.values()) {
      const key = itemFolderKey(row.type, row.folder_path);
      if (!currentKeys.has(key)) {
        removedRows.push(row);
      } else if (todoKeys.has(key) && !parsedItemKeys.has(key)) {
        removedRows.push(row);
      }
    }
    const affectedItemIds = Array.from(new Set([...data.items.map((it) => it.id), ...removedRows.map((r) => r.id)]));

    // 清理磁盘上已不存在的待整理项（未变动目录的 pending 保留，已删除目录/散落视频的 pending 移除）
    const existingPendingRows = db.raw
      .prepare("SELECT id, source_path FROM pending_items WHERE status IN ('pending','anomaly')")
      .all() as Array<{ id?: unknown; source_path?: unknown }>;
    const stalePendingIds: number[] = [];
    await Promise.all(
      existingPendingRows.map(async (row) => {
        const sp = String(row.source_path ?? '');
        if (!sp) return;
        try {
          await fs.access(sp);
        } catch {
          stalePendingIds.push(Number(row.id));
        }
      }),
    );

    updateJob(db, jobId, '写入数据库', todoTotal, todoTotal);
    const now = nowIso();
    const oldItemRatings = loadExistingItemRatings(db);
    const oldEpisodeRatings = loadExistingEpisodeRatings(db);
    for (const it of data.items) mergeItemRatings(it, oldItemRatings.get(it.id));
    for (const ep of data.episodes) mergeEpisodeRatings(ep, oldEpisodeRatings.get(ep.id));
    db.raw.exec('BEGIN IMMEDIATE');
    try {
      const itemCols = [
        'id', 'type', 'title', 'original_title', 'sort_title', 'year', 'tmdb_id', 'imdb_id', 'tvdb_id',
        'rating', 'votes', 'tmdb_rating', 'tmdb_votes', 'imdb_rating', 'imdb_votes', 'imdb_checked_at',
        'runtime', 'overview', 'tagline', 'mpaa', 'premiered', 'status', 'watched',
        'play_count', 'favorite', 'set_id', 'folder_path', 'nfo_path', 'nfo_hash', 'nfo_mtime', 'state',
        'extra_json', 'poster_path', 'fanart_path', 'video_path', 'video_size', 'resolution', 'audio_codec',
        'video_codec', 'theme_path', 'episode_count', 'season_count', 'episode_pending', 'reason',
        'created_at', 'updated_at', 'folder_created_at', 'video_updated_at',
        'production_companies', 'networks', 'scan_fingerprint',
      ];
      const itemUpdate = itemCols.filter((c) => !['id', 'created_at', 'favorite'].includes(c)).map((c) => {
        if (c === 'production_companies' || c === 'networks') {
          // 电视剧旧 NFO 的 studio 是合并数据：重扫时保留数据库已有分离字段（新刮削/回填写入）
          return c + " = CASE WHEN excluded.type = 'tv' THEN COALESCE(items." + c + ", excluded." + c + ') ELSE excluded.' + c + ' END';
        }
        return c + ' = excluded.' + c;
      });
      const itemStmt = db.raw.prepare(
        'INSERT INTO items (' + itemCols.join(',') + ') VALUES (' + itemCols.map(() => '?').join(',') + ') ON CONFLICT(id) DO UPDATE SET ' + itemUpdate.join(', '),
      );
      const itemValues = (it: ItemRec): Array<string | number | null> => [
        it.id, it.type, it.title, it.original_title, it.sort_title, it.year, it.tmdb_id, it.imdb_id, it.tvdb_id,
        it.rating, it.votes, it.tmdb_rating, it.tmdb_votes, it.imdb_rating, it.imdb_votes, it.imdb_checked_at,
        it.runtime, it.overview, it.tagline, it.mpaa, it.premiered, it.status, it.watched,
        it.play_count, 0, it.set_id, it.folder_path, it.nfo_path, it.nfo_hash, it.nfo_mtime, it.state,
        it.extra_json, it.poster_path, it.fanart_path, it.video_path, it.video_size, it.resolution, it.audio_codec,
        it.video_codec, it.theme_path, it.episode_count, it.season_count, it.episode_pending, it.reason,
        now, now, it.folder_created_at, it.video_updated_at,
        it.production_companies, it.networks, it.scan_fingerprint,
      ];

      const epCols = [
        'id', 'show_id', 'season', 'episode', 'title', 'original_title', 'overview', 'air_date', 'runtime',
        'rating', 'imdb_id', 'tmdb_rating', 'tmdb_votes', 'imdb_rating', 'imdb_votes', 'imdb_checked_at',
        'tmdb_id', 'watched', 'play_count', 'nfo_path', 'nfo_hash', 'nfo_mtime', 'state',
        'video_path', 'video_size', 'resolution', 'audio_codec', 'image_path', 'extra_json', 'updated_at',
      ];
      const epUpdate = epCols.filter((c) => c !== 'id').map((c) => c + ' = excluded.' + c);
      const epStmt = db.raw.prepare(
        'INSERT INTO episodes (' + epCols.join(',') + ') VALUES (' + epCols.map(() => '?').join(',') + ') ON CONFLICT(id) DO UPDATE SET ' + epUpdate.join(', '),
      );
      const epValues = (e: EpRec): Array<string | number | null> => [
        e.id, e.show_id, e.season, e.episode, e.title, e.original_title, e.overview, e.air_date, e.runtime,
        e.rating, e.imdb_id, e.tmdb_rating, e.tmdb_votes, e.imdb_rating, e.imdb_votes, e.imdb_checked_at,
        e.tmdb_id, e.watched, e.play_count, e.nfo_path, e.nfo_hash, e.nfo_mtime, e.state,
        e.video_path, e.video_size, e.resolution, e.audio_codec, e.image_path, e.extra_json, now,
      ];

      // 1) 删除已消失/不再合规的条目及分集
      const delEpisodesByShow = db.raw.prepare('DELETE FROM episodes WHERE show_id = ?');
      const delItem = db.raw.prepare('DELETE FROM items WHERE id = ?');
      for (const r of removedRows) {
        delEpisodesByShow.run(r.id);
        delItem.run(r.id);
      }

      // 2) 仅写入新增/变动的条目与分集
      for (const it of data.items) itemStmt.run(...itemValues(it));
      for (const it of data.items) {
        if (it.type === 'tv') delEpisodesByShow.run(it.id);
      }
      for (const ep of data.episodes) epStmt.run(...epValues(ep));

      // 3) 演职人员：仅重建受影响条目
      const delItemPeople = db.raw.prepare('DELETE FROM item_people WHERE item_id = ?');
      for (const iid of affectedItemIds) delItemPeople.run(iid);
      const nameToTmdb = new Map<string, string>();
      for (const list of data.credits.values()) {
        for (const c of list) {
          const t = (c.tmdb_id || '').trim();
          if (!t) continue;
          const k = c.name.trim().toLowerCase().replace(/\s+/g, ' ');
          if (!nameToTmdb.has(k)) nameToTmdb.set(k, t);
        }
      }
      const personIdOf = (name: string, tmdb: string | null): string => {
        const n = name.trim().toLowerCase().replace(/\s+/g, ' ');
        return 'p_' + (tmdb ? hash16('tmdb:' + tmdb) : hash16('name:' + n));
      };
      const upsertPerson = db.raw.prepare(
        `INSERT INTO people(id, name, tmdb_id, photo_url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name,
           tmdb_id = COALESCE(excluded.tmdb_id, people.tmdb_id),
           photo_url = COALESCE(excluded.photo_url, people.photo_url),
           updated_at = excluded.updated_at`,
      );
      const insertItemPerson = db.raw.prepare(
        'INSERT OR IGNORE INTO item_people(item_id, person_id, role, character, position, tmdb_id) VALUES (?, ?, ?, ?, ?, ?)',
      );
      for (const [itemId, list] of data.credits) {
        const posByRole = new Map<string, number>();
        for (const c of list) {
          const name = c.name.trim();
          if (!name) continue;
          const keyName = name.toLowerCase().replace(/\s+/g, ' ');
          const tmdb = (c.tmdb_id || nameToTmdb.get(keyName) || '').trim() || null;
          const pid = personIdOf(name, tmdb);
          upsertPerson.run(pid, name, tmdb, c.photo_url || null, now, now);
          const pos = posByRole.get(c.role) ?? 0;
          posByRole.set(c.role, pos + 1);
          insertItemPerson.run(itemId, pid, c.role, c.character || null, pos, tmdb);
        }
      }
      db.raw.exec('DELETE FROM people WHERE id NOT IN (SELECT DISTINCT person_id FROM item_people)');

      // 4) 类型：仅重建受影响条目
      const delItemGenres = db.raw.prepare('DELETE FROM item_genres WHERE item_id = ?');
      for (const iid of affectedItemIds) delItemGenres.run(iid);
      const genreMap = new Map<string, number>();
      for (const row of db.raw.prepare('SELECT id, name FROM genres').all() as Array<{ id: number; name: string }>) {
        genreMap.set(row.name, row.id);
      }
      const insGenre = db.raw.prepare('INSERT OR IGNORE INTO genres(name) VALUES (?)');
      const getGenre = db.raw.prepare('SELECT id FROM genres WHERE name = ?');
      const insItemGenre = db.raw.prepare('INSERT OR IGNORE INTO item_genres(item_id, genre_id) VALUES (?, ?)');
      for (const [itemId, genres] of data.genres) {
        for (const g of [...new Set(genres.map((x) => x.trim()).filter(Boolean))]) {
          let gid = genreMap.get(g);
          if (gid == null) {
            insGenre.run(g);
            const row = getGenre.get(g) as { id: number } | undefined;
            if (!row) continue;
            gid = row.id;
            genreMap.set(g, gid);
          }
          insItemGenre.run(itemId, gid);
        }
      }
      db.raw.exec('DELETE FROM genres WHERE id NOT IN (SELECT DISTINCT genre_id FROM item_genres)');

      // 5) 搜索索引：仅重建受影响条目及其分集
      const delFts = db.raw.prepare('DELETE FROM search_fts WHERE doc_id = ? OR parent_id = ?');
      for (const iid of affectedItemIds) delFts.run(iid, iid);
      const ftsStmt = db.raw.prepare(
        'INSERT INTO search_fts(doc_id, doc_type, parent_id, title, original_title, overview, cast_text, meta_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      );
      for (const d of data.fts) {
        ftsStmt.run(
          d.doc_id,
          d.doc_type,
          d.parent_id,
          tokenizeField(d.title),
          tokenizeField(d.original_title),
          tokenizeField(d.overview),
          tokenizeField(d.cast_text),
          tokenizeField(d.meta_text),
        );
      }

      // 6) 待整理项：仅重建受影响目录与根目录散落视频
      const pendingDirs: Array<{ kind: 'movie' | 'tv'; dir: string }> = [];
      for (const t of movieTodo) pendingDirs.push({ kind: 'movie', dir: t.dir });
      for (const t of tvTodo) pendingDirs.push({ kind: 'tv', dir: t.dir });
      for (const r of removedRows) pendingDirs.push({ kind: r.type, dir: r.folder_path });
      const delPendMovie = db.raw.prepare("DELETE FROM pending_items WHERE status IN ('pending','anomaly') AND source_path = ?");
      const delPendTv = db.raw.prepare(
        "DELETE FROM pending_items WHERE status IN ('pending','anomaly') AND (source_path = ? OR source_path LIKE ? ESCAPE '\\')",
      );
      for (const a of pendingDirs) {
        if (a.kind === 'movie') delPendMovie.run(a.dir);
        else delPendTv.run(a.dir, likePrefix(a.dir));
      }
      const delPendId = db.raw.prepare('DELETE FROM pending_items WHERE id = ?');
      for (const id of stalePendingIds) delPendId.run(id);
      const rootDirs = [...movieRoots, ...tvRoots].filter((r) => r !== '').map((r) => path.resolve(r));
      if (rootDirs.length > 0) {
        const loosePending = db.raw
          .prepare("SELECT id, source_path FROM pending_items WHERE status IN ('pending','anomaly')")
          .all() as Array<{ id?: unknown; source_path?: unknown }>;
        for (const row of loosePending) {
          const sp = String(row.source_path ?? '');
          if (!sp) continue;
          // 仅清理根目录下散落视频文件的 pending，保留根目录下目录本身的 pending（尤其未变动目录）
          if (rootDirs.includes(path.dirname(path.resolve(sp))) && isVideo(sp)) delPendId.run(Number(row.id));
        }
      }
      const pendStmt = db.raw.prepare(
        `INSERT INTO pending_items(source_path, guessed_type, title, year, season, episode, show_hint, confidence, reason, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(source_path) DO UPDATE SET guessed_type = excluded.guessed_type, title = excluded.title,
           year = excluded.year, season = excluded.season, episode = excluded.episode, show_hint = excluded.show_hint,
           confidence = excluded.confidence, reason = excluded.reason, status = excluded.status, updated_at = excluded.updated_at
         WHERE pending_items.status != 'ignored'`,
      );
      for (const p of data.pending) {
        pendStmt.run(p.source_path, p.guessed_type, p.title, p.year, p.season, p.episode, p.show_hint, p.confidence, p.reason, p.status, now, now);
      }
      db.raw.exec('COMMIT');
    } catch (e) {
      db.raw.exec('ROLLBACK');
      throw e;
    }

    // 已删除目录对应的电影索引清理后，同步剪除已无库内电影的系列及缓存
    try {
      await pruneCollectionsByLibrary(db, cfg.dataDir);
    } catch (e) {
      process.stderr.write('scan: 清理空系列失败：' + errMsg(e) + '\n');
    }

    // 汇总数字从最终数据库读取（增量跳过未变动目录时也能保持与全量扫描一致）
    summary.movies = { total: 0, ok: 0, missing_artwork: 0, pending: 0, anomaly: 0, unchanged: summary.movies.unchanged };
    summary.tv = { shows: 0, ok: 0, missing_artwork: 0, episodes: 0, episodes_pending: 0, pending: 0, anomaly: 0, unchanged: summary.tv.unchanged };
    const itemStateRows = db.raw
      .prepare('SELECT type, state, COUNT(*) AS c FROM items GROUP BY type, state')
      .all() as Array<{ type?: unknown; state?: unknown; c?: unknown }>;
    for (const row of itemStateRows) {
      const c = Number(row.c) || 0;
      if (row.type === 'movie') {
        summary.movies.total += c;
        if (row.state === 'missing_artwork') summary.movies.missing_artwork += c;
        else summary.movies.ok += c;
      } else if (row.type === 'tv') {
        summary.tv.shows += c;
        if (row.state === 'missing_artwork') summary.tv.missing_artwork += c;
        else summary.tv.ok += c;
      }
    }
    const epRow = db.raw
      .prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN state = 'pending' THEN 1 ELSE 0 END) AS pending FROM episodes")
      .get() as { total?: unknown; pending?: unknown } | undefined;
    summary.tv.episodes = Number(epRow?.total) || 0;
    summary.tv.episodes_pending = Number(epRow?.pending) || 0;
    const pendingRows = db.raw
      .prepare("SELECT guessed_type, status, COUNT(*) AS c FROM pending_items WHERE status IN ('pending','anomaly') GROUP BY guessed_type, status")
      .all() as Array<{ guessed_type?: unknown; status?: unknown; c?: unknown }>;
    let pendingTotal = 0;
    let anomalyTotal = 0;
    for (const row of pendingRows) {
      const c = Number(row.c) || 0;
      const gt = String(row.guessed_type || '');
      if (row.status === 'pending') {
        pendingTotal += c;
        if (gt === 'movie') summary.movies.pending += c;
        else if (gt === 'tv' || gt === 'episode') summary.tv.pending += c;
      } else if (row.status === 'anomaly') {
        anomalyTotal += c;
        if (gt === 'movie') summary.movies.anomaly += c;
        else if (gt === 'tv') summary.tv.anomaly += c;
      }
    }
    summary.pending = pendingTotal;
    summary.anomalies = anomalyTotal;
    summary.genres = Number((db.raw.prepare('SELECT COUNT(*) AS c FROM genres').get() as { c?: unknown } | undefined)?.c) || 0;
    summary.fts = Number((db.raw.prepare('SELECT COUNT(*) AS c FROM search_fts').get() as { c?: unknown } | undefined)?.c) || 0;
    summary.ok = true;
    summary.durationMs = Date.now() - started;
    // 重新扫描后清空媒体探测缓存，下次播放重新探测实际文件
    invalidateAllMediaProbe(db);
    finishJob(db, jobId, summary);
    return summary;
  } catch (e) {
    summary.durationMs = Date.now() - started;
    summary.error = errMsg(e);
    try {
      failJob(db, jobId, summary.error);
    } catch {
      // ignore
    }
    return summary;
  } finally {
    try {
      await fs.unlink(lockFile);
    } catch {
      // ignore
    }
    db.close();
  }
}

// ============ 定向刷新单个影视（人工重命名 / 重建 NFO 后使用，不触发全库扫描） ============

export interface RefreshConfig {
  dataDir: string;
  roots: { movie?: string; tv?: string };
  mediaRoots?: { movie?: string[]; tv?: string[] };
  targets?: string[];
  oldPaths?: string[];
  /** 电影削刮（scrape_rename / item_rescrape）后自动刷新该电影所属系列 */
  collectionRefresh?: boolean;
  tmdbKey?: string;
  language?: string;
  /** 电影/电视剧刮削或重建 NFO 时的 TMDB 制作公司与播放平台（名称数组） */
  companyData?: { productionCompanies?: string[]; networks?: string[] };
  /** 电视剧刮削/重建 NFO 时的 TMDB 预期季列表（用于标记缺失季） */
  expectedSeasons?: ExpectedSeason[];
}

export interface RefreshSummary {
  ok: boolean;
  refreshed: Array<{ path: string; kind: 'movie' | 'tv'; itemId: string | null }>;
  collections?: MovieCollectionRefreshResult[];
  error?: string;
}

function normRoot(p: string): string {
  return path.resolve(String(p || ''));
}

function relativeInside(root: string, child: string): string | null {
  const rel = path.relative(root, child);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return rel === '' ? '' : null;
  return rel;
}

/** 某类型的全部根目录（mediaRoots 多目录优先，回退单根 roots），去重保序 */
function allRootsFor(cfg: { roots?: { movie?: string; tv?: string }; mediaRoots?: { movie?: string[]; tv?: string[] } }, kind: 'movie' | 'tv'): string[] {
  const list = cfg.mediaRoots?.[kind];
  const raw = Array.isArray(list) && list.length > 0 ? list : cfg.roots?.[kind] ? [cfg.roots[kind] as string] : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    const t = String(r || '').trim();
    if (!t) continue;
    const resolved = path.resolve(t);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    out.push(t);
  }
  return out;
}

function classifyMediaPath(p: string, cfg: { roots: { movie?: string; tv?: string }; mediaRoots?: { movie?: string[]; tv?: string[] } }): { kind: 'movie' | 'tv'; root: string; dir: string } | null {
  const abs = path.resolve(p);
  for (const raw of allRootsFor(cfg, 'movie')) {
    const movieRoot = normRoot(raw);
    const rel = relativeInside(movieRoot, abs);
    if (rel) {
      const top = rel.split(/[\\/]/)[0];
      const topPath = path.join(movieRoot, top);
      const segs = rel.split(/[\\/]/);
      // 电影目录：文件则在顶层目录内；目录直接取顶层目录
      if (segs.length >= 1) return { kind: 'movie', root: movieRoot, dir: topPath };
    }
  }
  for (const raw of allRootsFor(cfg, 'tv')) {
    const tvRoot = normRoot(raw);
    const rel = relativeInside(tvRoot, abs);
    if (rel) {
      const segs = rel.split(/[\\/]/);
      // 若传入的是季目录或季目录内文件，统一归属到顶层剧集目录
      const showDir = path.join(tvRoot, segs[0]);
      return { kind: 'tv', root: tvRoot, dir: showDir };
    }
  }
  return null;
}

function emptyScanCounts(): ScanSummary {
  return {
    ok: true,
    jobId: 'refresh',
    durationMs: 0,
    movies: { total: 0, ok: 0, missing_artwork: 0, pending: 0, anomaly: 0, unchanged: 0 },
    tv: { shows: 0, ok: 0, missing_artwork: 0, episodes: 0, episodes_pending: 0, pending: 0, anomaly: 0, unchanged: 0 },
    pending: 0,
    anomalies: 0,
    genres: 0,
    fts: 0,
  };
}

function likePrefix(dir: string): string {
  return (dir + path.sep).replace(/[\\%_]/g, '\\$&') + '%';
}

async function existingCreatedMs(db: AppDb, dirPath: string): Promise<number | null> {
  try {
    const row = db.raw
      .prepare('SELECT folder_created_at FROM items WHERE folder_path = ? AND folder_created_at IS NOT NULL LIMIT 1')
      .get(dirPath) as { folder_created_at?: string } | undefined;
    if (row && row.folder_created_at) {
      const ms = Date.parse(row.folder_created_at);
      if (Number.isFinite(ms)) return ms;
    }
  } catch {
    // ignore
  }
  return null;
}

export async function refreshPaths(cfg: RefreshConfig): Promise<RefreshSummary> {
  const result: RefreshSummary = { ok: false, refreshed: [] };
  const targets = Array.isArray(cfg.targets) ? cfg.targets.filter((x) => typeof x === 'string' && x.trim() !== '') : [];
  if (targets.length === 0) return { ok: true, refreshed: [] };
  const db = new AppDb(cfg.dataDir);
  try {
    const movieDirs = new Set<string>();
    const tvDirs = new Set<string>();
    for (const t of targets) {
      const c = classifyMediaPath(t, cfg);
      if (!c) continue;
      try {
        const st = await fs.stat(c.dir);
        if (!st.isDirectory()) continue;
      } catch {
        continue;
      }
      if (c.kind === 'movie') movieDirs.add(c.dir);
      else tvDirs.add(c.dir);
    }
    if (movieDirs.size === 0 && tvDirs.size === 0) return { ok: true, refreshed: [] };

    const smbMovie = new Map<string, number>();
    const smbTv = new Map<string, number>();
    const collectDirTimes = async (roots: string[], dirs: Set<string>, target: Map<string, number>): Promise<void> => {
      for (const rawRoot of roots) {
        const root = normRoot(rawRoot);
        const names = Array.from(dirs).filter((d) => path.dirname(d) === root).map((d) => path.basename(d));
        if (names.length === 0) continue;
        const m = await collectSmbCreateTimes(root, names);
        for (const d of dirs) {
          if (path.dirname(d) !== root) continue;
          const ms = m.get(path.basename(d));
          if (ms != null) target.set(d, ms);
        }
      }
    };
    await collectDirTimes(allRootsFor(cfg, 'movie'), movieDirs, smbMovie);
    await collectDirTimes(allRootsFor(cfg, 'tv'), tvDirs, smbTv);

    const data: ScanData = { items: [], episodes: [], genres: new Map(), pending: [], fts: [], credits: new Map(), genreMap: loadGenreMap(db.raw) };
    const counts = emptyScanCounts();
    const refreshed: RefreshSummary['refreshed'] = [];
    const affectedDirs: Array<{ kind: 'movie' | 'tv'; dir: string }> = [];

    for (const dir of movieDirs) {
      const dirName = path.basename(dir);
      const existing = await existingCreatedMs(db, dir);
      const createdHint = existing ?? smbMovie.get(dir);
      const fingerprint = await computeDirFingerprint('movie', dir);
      await scanMovieDir(dir, dirName, data, counts, createdHint, fingerprint);
      affectedDirs.push({ kind: 'movie', dir });
      const item = data.items.find((it) => it.type === 'movie' && it.folder_path === dir);
      refreshed.push({ path: dir, kind: 'movie', itemId: item ? item.id : null });
    }
    for (const dir of tvDirs) {
      const dirName = path.basename(dir);
      const existing = await existingCreatedMs(db, dir);
      const createdHint = existing ?? smbTv.get(dir);
      const fingerprint = await computeDirFingerprint('tv', dir);
      await scanShowDir(dir, dirName, data, counts, createdHint, fingerprint);
      affectedDirs.push({ kind: 'tv', dir });
      const item = data.items.find((it) => it.type === 'tv' && it.folder_path === dir);
      refreshed.push({ path: dir, kind: 'tv', itemId: item ? item.id : null });
    }

    const oldDirs: Array<{ kind: 'movie' | 'tv'; dir: string }> = [];
    for (const op of cfg.oldPaths || []) {
      if (typeof op !== 'string' || !op.trim()) continue;
      const c = classifyMediaPath(op, cfg);
      if (c) oldDirs.push({ kind: c.kind, dir: c.dir });
    }

    const now = nowIso();
    const affectedItemIds = data.items.map((it) => it.id);
    const oldItemRatings = loadExistingItemRatings(db);
    const oldEpisodeRatings = loadExistingEpisodeRatings(db);
    for (const it of data.items) mergeItemRatings(it, oldItemRatings.get(it.id));
    for (const ep of data.episodes) mergeEpisodeRatings(ep, oldEpisodeRatings.get(ep.id));
    db.raw.exec('BEGIN IMMEDIATE');
    try {
      // 1) items / episodes
      const itemCols = [
        'id', 'type', 'title', 'original_title', 'sort_title', 'year', 'tmdb_id', 'imdb_id', 'tvdb_id',
        'rating', 'votes', 'tmdb_rating', 'tmdb_votes', 'imdb_rating', 'imdb_votes', 'imdb_checked_at',
        'runtime', 'overview', 'tagline', 'mpaa', 'premiered', 'status', 'watched',
        'play_count', 'favorite', 'set_id', 'folder_path', 'nfo_path', 'nfo_hash', 'nfo_mtime', 'state',
        'extra_json', 'poster_path', 'fanart_path', 'video_path', 'video_size', 'resolution', 'audio_codec',
        'video_codec', 'theme_path', 'episode_count', 'season_count', 'episode_pending', 'reason',
        'created_at', 'updated_at', 'folder_created_at', 'video_updated_at',
        'production_companies', 'networks', 'scan_fingerprint',
      ];
      const itemUpdate = itemCols.filter((c) => !['id', 'created_at', 'favorite'].includes(c)).map((c) => {
        if (c === 'production_companies' || c === 'networks') {
          // 电视剧旧 NFO 的 studio 是合并数据：重扫时保留数据库已有分离字段（新刮削/回填写入）
          return c + " = CASE WHEN excluded.type = 'tv' THEN COALESCE(items." + c + ", excluded." + c + ') ELSE excluded.' + c + ' END';
        }
        return c + ' = excluded.' + c;
      });
      const itemStmt = db.raw.prepare(
        'INSERT INTO items (' + itemCols.join(',') + ') VALUES (' + itemCols.map(() => '?').join(',') + ') ON CONFLICT(id) DO UPDATE SET ' + itemUpdate.join(', '),
      );
      const itemValues = (it: ItemRec): Array<string | number | null> => [
        it.id, it.type, it.title, it.original_title, it.sort_title, it.year, it.tmdb_id, it.imdb_id, it.tvdb_id,
        it.rating, it.votes, it.tmdb_rating, it.tmdb_votes, it.imdb_rating, it.imdb_votes, it.imdb_checked_at,
        it.runtime, it.overview, it.tagline, it.mpaa, it.premiered, it.status, it.watched,
        it.play_count, 0, it.set_id, it.folder_path, it.nfo_path, it.nfo_hash, it.nfo_mtime, it.state,
        it.extra_json, it.poster_path, it.fanart_path, it.video_path, it.video_size, it.resolution, it.audio_codec,
        it.video_codec, it.theme_path, it.episode_count, it.season_count, it.episode_pending, it.reason,
        now, now, it.folder_created_at, it.video_updated_at,
        it.production_companies, it.networks, it.scan_fingerprint,
      ];
      const epCols = [
        'id', 'show_id', 'season', 'episode', 'title', 'original_title', 'overview', 'air_date', 'runtime',
        'rating', 'imdb_id', 'tmdb_rating', 'tmdb_votes', 'imdb_rating', 'imdb_votes', 'imdb_checked_at',
        'tmdb_id', 'watched', 'play_count', 'nfo_path', 'nfo_hash', 'nfo_mtime', 'state',
        'video_path', 'video_size', 'resolution', 'audio_codec', 'image_path', 'extra_json', 'updated_at',
      ];
      const epUpdate = epCols.filter((c) => c !== 'id').map((c) => c + ' = excluded.' + c);
      const epStmt = db.raw.prepare(
        'INSERT INTO episodes (' + epCols.join(',') + ') VALUES (' + epCols.map(() => '?').join(',') + ') ON CONFLICT(id) DO UPDATE SET ' + epUpdate.join(', '),
      );
      const epValues = (e: EpRec): Array<string | number | null> => [
        e.id, e.show_id, e.season, e.episode, e.title, e.original_title, e.overview, e.air_date, e.runtime,
        e.rating, e.imdb_id, e.tmdb_rating, e.tmdb_votes, e.imdb_rating, e.imdb_votes, e.imdb_checked_at,
        e.tmdb_id, e.watched, e.play_count, e.nfo_path, e.nfo_hash, e.nfo_mtime, e.state,
        e.video_path, e.video_size, e.resolution, e.audio_codec, e.image_path, e.extra_json, now,
      ];

      // 清理旧路径（如目录改名）留下的旧索引行
      for (const od of oldDirs) {
        const stillSame = affectedDirs.some((a) => a.kind === od.kind && a.dir === od.dir);
        if (!stillSame) db.raw.prepare('DELETE FROM items WHERE type = ? AND folder_path = ?').run(od.kind, od.dir);
      }
      // 目标目录若本次扫描不再合规（未生成条目），删除其旧索引，避免保留过期 item
      for (const ad of affectedDirs) {
        const hasItem = data.items.some((it) => it.type === ad.kind && it.folder_path === ad.dir);
        if (!hasItem) db.raw.prepare('DELETE FROM items WHERE type = ? AND folder_path = ?').run(ad.kind, ad.dir);
      }

      for (const it of data.items) itemStmt.run(...itemValues(it));
      for (const show of data.items.filter((it) => it.type === 'tv')) {
        db.raw.prepare('DELETE FROM episodes WHERE show_id = ?').run(show.id);
      }
      for (const ep of data.episodes) epStmt.run(...epValues(ep));

      const placeholders = (arr: unknown[]): string => arr.map(() => '?').join(',');

      // 2) 演职人员
      if (affectedItemIds.length > 0) {
        db.raw.prepare('DELETE FROM item_people WHERE item_id IN (' + placeholders(affectedItemIds) + ')').run(...affectedItemIds);
        const nameToTmdb = new Map<string, string>();
        for (const list of data.credits.values()) {
          for (const c of list) {
            const t = (c.tmdb_id || '').trim();
            if (!t) continue;
            const k = c.name.trim().toLowerCase().replace(/\s+/g, ' ');
            if (!nameToTmdb.has(k)) nameToTmdb.set(k, t);
          }
        }
        const personIdOf = (name: string, tmdb: string | null): string => {
          const n = name.trim().toLowerCase().replace(/\s+/g, ' ');
          return 'p_' + (tmdb ? hash16('tmdb:' + tmdb) : hash16('name:' + n));
        };
        const upsertPerson = db.raw.prepare(
          `INSERT INTO people(id, name, tmdb_id, photo_url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET name = excluded.name,
             tmdb_id = COALESCE(excluded.tmdb_id, people.tmdb_id),
             photo_url = COALESCE(excluded.photo_url, people.photo_url),
             updated_at = excluded.updated_at`,
        );
        const insertItemPerson = db.raw.prepare(
          'INSERT OR IGNORE INTO item_people(item_id, person_id, role, character, position, tmdb_id) VALUES (?, ?, ?, ?, ?, ?)',
        );
        for (const [itemId, list] of data.credits) {
          if (!affectedItemIds.includes(itemId)) continue;
          const posByRole = new Map<string, number>();
          for (const c of list) {
            const name = c.name.trim();
            if (!name) continue;
            const keyName = name.toLowerCase().replace(/\s+/g, ' ');
            const tmdb = (c.tmdb_id || nameToTmdb.get(keyName) || '').trim() || null;
            const pid = personIdOf(name, tmdb);
            upsertPerson.run(pid, name, tmdb, c.photo_url || null, now, now);
            const pos = posByRole.get(c.role) ?? 0;
            posByRole.set(c.role, pos + 1);
            insertItemPerson.run(itemId, pid, c.role, c.character || null, pos, tmdb);
          }
        }
        db.raw.exec('DELETE FROM people WHERE id NOT IN (SELECT DISTINCT person_id FROM item_people)');

        // 3) 类型
        db.raw.prepare('DELETE FROM item_genres WHERE item_id IN (' + placeholders(affectedItemIds) + ')').run(...affectedItemIds);
        const genreMap = new Map<string, number>();
        for (const row of db.raw.prepare('SELECT id, name FROM genres').all() as Array<{ id: number; name: string }>) {
          genreMap.set(row.name, row.id);
        }
        const insGenre = db.raw.prepare('INSERT OR IGNORE INTO genres(name) VALUES (?)');
        const getGenre = db.raw.prepare('SELECT id FROM genres WHERE name = ?');
        const insItemGenre = db.raw.prepare('INSERT OR IGNORE INTO item_genres(item_id, genre_id) VALUES (?, ?)');
        for (const [itemId, genres] of data.genres) {
          if (!affectedItemIds.includes(itemId)) continue;
          for (const g of [...new Set(genres.map((x) => x.trim()).filter(Boolean))]) {
            let gid = genreMap.get(g);
            if (gid == null) {
              insGenre.run(g);
              const row = getGenre.get(g) as { id: number } | undefined;
              if (!row) continue;
              gid = row.id;
              genreMap.set(g, gid);
            }
            insItemGenre.run(itemId, gid);
          }
        }
        db.raw.exec('DELETE FROM genres WHERE id NOT IN (SELECT DISTINCT genre_id FROM item_genres)');

        // 4) 搜索索引
        const delFts = db.raw.prepare('DELETE FROM search_fts WHERE doc_id = ? OR parent_id = ?');
        for (const iid of affectedItemIds) delFts.run(iid, iid);
        const ftsStmt = db.raw.prepare(
          'INSERT INTO search_fts(doc_id, doc_type, parent_id, title, original_title, overview, cast_text, meta_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        );
        for (const d of data.fts) {
          ftsStmt.run(
            d.doc_id,
            d.doc_type,
            d.parent_id,
            tokenizeField(d.title),
            tokenizeField(d.original_title),
            tokenizeField(d.overview),
            tokenizeField(d.cast_text),
            tokenizeField(d.meta_text),
          );
        }
      }

      // 5) 待整理项：仅移除并重建受影响目录的 pending 记录
      for (const ad of affectedDirs) {
        if (ad.kind === 'movie') {
          db.raw.prepare('DELETE FROM pending_items WHERE source_path = ?').run(ad.dir);
        } else {
          db.raw.prepare("DELETE FROM pending_items WHERE source_path = ? OR source_path LIKE ? ESCAPE '\\'").run(ad.dir, likePrefix(ad.dir));
        }
      }
      for (const od of oldDirs) {
        if (od.kind === 'movie') db.raw.prepare('DELETE FROM pending_items WHERE source_path = ?').run(od.dir);
        else db.raw.prepare("DELETE FROM pending_items WHERE source_path = ? OR source_path LIKE ? ESCAPE '\\'").run(od.dir, likePrefix(od.dir));
      }
      const pendStmt = db.raw.prepare(
        `INSERT INTO pending_items(source_path, guessed_type, title, year, season, episode, show_hint, confidence, reason, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(source_path) DO UPDATE SET guessed_type = excluded.guessed_type, title = excluded.title,
           year = excluded.year, season = excluded.season, episode = excluded.episode, show_hint = excluded.show_hint,
           confidence = excluded.confidence, reason = excluded.reason, status = excluded.status, updated_at = excluded.updated_at`,
      );
      for (const p of data.pending) {
        pendStmt.run(p.source_path, p.guessed_type, p.title, p.year, p.season, p.episode, p.show_hint, p.confidence, p.reason, p.status, now, now);
      }
      db.raw.exec('COMMIT');
    } catch (e) {
      db.raw.exec('ROLLBACK');
      throw e;
    }

    // 刮削/重建 NFO 时写入 TMDB 制作公司与播放平台（新剧尚未入库时在此一并写入）
    if (cfg.companyData && (Array.isArray(cfg.companyData.productionCompanies) || Array.isArray(cfg.companyData.networks))) {
      const companiesJson = JSON.stringify(Array.isArray(cfg.companyData.productionCompanies) ? cfg.companyData.productionCompanies : []);
      const networksJson = JSON.stringify(Array.isArray(cfg.companyData.networks) ? cfg.companyData.networks : []);
      const updCompany = db.raw.prepare('UPDATE items SET production_companies = ?, networks = ? WHERE id = ?');
      for (const it of data.items) {
        try {
          updCompany.run(companiesJson, it.type === 'movie' ? '[]' : networksJson, it.id);
        } catch {
          // ignore
        }
      }
    }

    // 刮削/重建 NFO 时写入 TMDB 预期季列表（用于标记缺失季；新剧尚未入库时在此一并写入）
    if (Array.isArray(cfg.expectedSeasons)) {
      const seasonsJson = expectedSeasonsJson(cfg.expectedSeasons);
      const updSeasons = db.raw.prepare("UPDATE items SET expected_seasons_json = ? WHERE id = ? AND type = 'tv'");
      for (const it of data.items) {
        if (it.type !== 'tv') continue;
        try {
          updSeasons.run(seasonsJson, it.id);
        } catch {
          // ignore
        }
      }
    }

    // 索引更新后先按库内电影剪除不再有影片的系列（如目录删除 / 改名 / 换 TMDB ID）
    try {
      await pruneCollectionsByLibrary(db, cfg.dataDir);
    } catch (e) {
      process.stderr.write('refresh: 清理空系列失败：' + errMsg(e) + '\n');
    }

    // 电影削刮后的系列自动刷新：索引已更新为新 TMDB ID 后，刷新该电影所属系列并清理旧系列引用
    if (cfg.collectionRefresh && String(cfg.tmdbKey || '').trim() !== '') {
      const tmdbKey = String(cfg.tmdbKey || '').trim();
      const seen = new Set<string>();
      const collectionResults: MovieCollectionRefreshResult[] = [];
      for (const it of data.items) {
        if (it.type !== 'movie') continue;
        const tid = String(it.tmdb_id || '').trim();
        if (!/^\d+$/.test(tid) || seen.has(tid)) continue;
        seen.add(tid);
        try {
          collectionResults.push(
            await refreshMovieCollection(db, { dataDir: cfg.dataDir, tmdbKey, language: cfg.language || 'zh-CN' }, tid),
          );
        } catch (e) {
          collectionResults.push({ ok: false, tmdbMovieId: tid, collectionId: null, error: errMsg(e) });
        }
      }
      if (collectionResults.length > 0) result.collections = collectionResults;
    }

    // 定向刷新涉及目录时清空对应媒体探测缓存
    for (const t of targets) {
      try {
        const c = classifyMediaPath(t, cfg);
        if (c) invalidateMediaProbeUnderDir(db, c.dir);
      } catch {
        // ignore
      }
    }
    result.ok = true;
    result.refreshed = refreshed;
    return result;
  } catch (e) {
    return { ok: false, refreshed: [], error: errMsg(e) };
  } finally {
    try {
      db.close();
    } catch {
      // ignore
    }
  }
}
