import { XMLParser, XMLValidator } from 'fast-xml-parser';
import type { TmdbMovieDetails, TmdbTvDetails } from './tmdb';
import type { MediaInfo } from './media';
import { translateGenres } from './genres';
import type { GenreMap } from './genres';
import type { ParsedNfo } from './nfo-parse';

export interface NfoBuildOptions {
  /** 重选刮削时的旧 NFO 解析结果；未选字段沿用旧值，watched/playcount 始终保留 */
  oldNfo?: ParsedNfo | null;
  /**
   * 本次要使用 TMDB 新值的字段集合（元数据字段与 credits）；
   * 不传表示全部使用新值；旧 NFO 缺失或校验无效时始终全部使用新值。
   */
  selectedFields?: ReadonlySet<string> | null;
  /** 数据库中已保存的 IMDb 评分（OMDb / 旧 NFO）；重写 NFO 时写入 imdb 评分块并设为默认 */
  imdbRating?: number | null;
  imdbVotes?: number | null;
}

function hasRating(v: number | string | null | undefined): boolean {
  if (v == null || v === '') return false;
  const n = Number(v);
  return Number.isFinite(n);
}

function buildRatingsLines(
  tmdbValue: number | string | null | undefined,
  tmdbVotes: number | string | null | undefined,
  imdbValue: number | string | null | undefined,
  imdbVotes: number | string | null | undefined,
): string[] {
  const hasImdb = hasRating(imdbValue);
  const lines: string[] = [];
  lines.push('  <ratings>');
  if (hasImdb) {
    lines.push('    <rating default="true" max="10" name="imdb">');
    lines.push(tag('value', imdbValue, '      '));
    lines.push(tag('votes', imdbVotes ?? '', '      '));
    lines.push('    </rating>');
  }
  lines.push('    <rating default="' + (hasImdb ? 'false' : 'true') + '" max="10" name="themoviedb">');
  lines.push(tag('value', tmdbValue ?? '', '      '));
  lines.push(tag('votes', tmdbVotes ?? '', '      '));
  lines.push('    </rating>');
  lines.push('  </ratings>');
  return lines;
}

function pickNfoValue<T>(
  old: ParsedNfo | null,
  selected: ReadonlySet<string> | null,
  field: string,
  fresh: () => T,
  fromOld: (o: ParsedNfo) => T,
): T {
  if (old && selected && !selected.has(field)) return fromOld(old);
  return fresh();
}

function esc(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function tag(name: string, value: unknown, indent = '  '): string {
  const v = String(value ?? '');
  if (v === '') return indent + '<' + name + '/>';
  return indent + '<' + name + '>' + esc(v) + '</' + name + '>';
}

export function buildMovieNfo(
  m: TmdbMovieDetails,
  posterUrl: string,
  fanartUrl: string,
  media?: MediaInfo | null,
  genreMap?: GenreMap | null,
  options?: NfoBuildOptions,
): string {
  const old = options?.oldNfo && options.oldNfo.ok ? options.oldNfo : null;
  const selected = options?.selectedFields || null;
  const keepCredits = old && selected && !selected.has('credits') ? old : null;
  const year = pickNfoValue(old, selected, 'year', () => (m.release_date ? Number(m.release_date.slice(0, 4)) : 0), (o) => o.year ?? 0);
  const title = pickNfoValue(old, selected, 'title', () => m.title || m.original_title || 'Untitled', (o) => o.title);
  const original = pickNfoValue(old, selected, 'title', () => m.original_title || title, (o) => o.original_title);
  const sortTitle = pickNfoValue(old, selected, 'title', () => original, (o) => o.sort_title);
  const oldTmdbRating = old ? (old.tmdb_rating ?? (old.imdb_rating == null ? old.rating : null)) : null;
  const oldTmdbVotes = old ? (old.tmdb_votes ?? (old.imdb_rating == null ? old.votes : null)) : null;
  const tmdbRating: number | string = pickNfoValue(old, selected, 'rating', () => m.vote_average ?? '', () => oldTmdbRating ?? '');
  const tmdbVotes: number | string = pickNfoValue(old, selected, 'rating', () => m.vote_count ?? '', () => oldTmdbVotes ?? '');
  const imdbRating: number | null = options?.imdbRating != null ? options.imdbRating : (old?.imdb_rating ?? null);
  const imdbVotes: number | null = options?.imdbVotes != null ? options.imdbVotes : (old?.imdb_votes ?? null);
  const overview = pickNfoValue(old, selected, 'plot', () => m.overview || '', (o) => o.overview);
  const tagline = pickNfoValue(old, selected, 'tagline', () => m.tagline || '', (o) => o.tagline);
  const runtime: number | string = pickNfoValue(old, selected, 'runtime', () => m.runtime ?? '', (o) => o.runtime ?? '');
  const imdbId = pickNfoValue(old, selected, 'ids', () => m.imdb_id || '', (o) => o.imdb_id);
  const tmdbId = pickNfoValue(old, selected, 'ids', () => String(m.id), (o) => o.tmdb_id);
  const countries = pickNfoValue(old, selected, 'countries', () => (m.production_countries || []).map((c) => c.name), (o) => o.countries);
  const status = pickNfoValue(old, selected, 'status', () => m.status || '', (o) => o.status);
  const premiered = pickNfoValue(old, selected, 'year', () => m.release_date || '', (o) => o.premiered);
  const genres = pickNfoValue(old, selected, 'genres', () => translateGenres((m.genres || []).map((x) => x.name), genreMap), (o) => o.genres);
  const studios = pickNfoValue(old, selected, 'companies', () => (m.production_companies || []).map((s) => s.name), (o) => o.studios);
  const watched = old ? old.watched !== 0 : false;
  const playCount = old ? old.play_count : 0;
  const lines: string[] = [];
  lines.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>');
  lines.push('<!--created by myMediaManager P0 - TMDB-->');
  lines.push('<movie>');
  lines.push('  <lockdata>true</lockdata>');
  lines.push(tag('title', title));
  lines.push(tag('originaltitle', original));
  lines.push(tag('sorttitle', sortTitle));
  lines.push(tag('year', year || ''));
  lines.push(...buildRatingsLines(tmdbRating, tmdbVotes, imdbRating, imdbVotes));
  lines.push(tag('userrating', '0.0'));
  lines.push(tag('plot', overview));
  lines.push(tag('outline', overview));
  lines.push(tag('tagline', tagline));
  lines.push(tag('runtime', runtime));
  if (posterUrl) lines.push('  <thumb aspect="poster">' + esc(posterUrl) + '</thumb>');
  if (fanartUrl) {
    lines.push('  <fanart>');
    lines.push('    <thumb>' + esc(fanartUrl) + '</thumb>');
    lines.push('  </fanart>');
  }
  lines.push(tag('id', imdbId));
  lines.push(tag('tmdbid', tmdbId));
  if (tmdbId) lines.push('  <uniqueid default="false" type="tmdb">' + esc(tmdbId) + '</uniqueid>');
  if (imdbId) lines.push('  <uniqueid default="true" type="imdb">' + esc(imdbId) + '</uniqueid>');
  for (const c of countries) lines.push(tag('country', c));
  if (status) lines.push(tag('status', status));
  if (premiered) lines.push(tag('premiered', premiered));
  lines.push(tag('watched', watched ? 'true' : 'false'));
  lines.push(tag('playcount', playCount));
  for (const g of genres) lines.push(tag('genre', g));
  for (const s of studios) lines.push(tag('studio', s));
  if (keepCredits) {
    const oldWriters: Array<{ name: string; tmdbid?: string }> =
      keepCredits.writer_credits && keepCredits.writer_credits.length > 0
        ? keepCredits.writer_credits
        : (keepCredits.writers || []).map((name) => ({ name }));
    for (const c of oldWriters) {
      lines.push('  <credits' + (c.tmdbid ? ' tmdbid="' + esc(c.tmdbid) + '"' : '') + '>' + esc(c.name) + '</credits>');
    }
    const oldDirectors: Array<{ name: string; tmdbid?: string }> =
      keepCredits.director_credits && keepCredits.director_credits.length > 0
        ? keepCredits.director_credits
        : (keepCredits.directors || []).map((name) => ({ name }));
    for (const d of oldDirectors) {
      lines.push('  <director' + (d.tmdbid ? ' tmdbid="' + esc(d.tmdbid) + '"' : '') + '>' + esc(d.name) + '</director>');
    }
    for (const a of keepCredits.cast || []) {
      lines.push('  <actor>');
      lines.push(tag('name', a.name, '    '));
      if (a.role) lines.push(tag('role', a.role, '    '));
      if (a.thumb) lines.push('    <thumb>' + esc(a.thumb) + '</thumb>');
      if (a.tmdbid) {
        lines.push('    <profile>https://www.themoviedb.org/person/' + esc(a.tmdbid) + '</profile>');
        lines.push(tag('tmdbid', a.tmdbid, '    '));
      }
      lines.push('  </actor>');
    }
  } else {
    const directors = (m.credits?.crew || []).filter((c) => c.job === 'Director');
    const writers = (m.credits?.crew || []).filter((c) => c.job === 'Writer' || c.job === 'Screenplay' || c.job === 'Story');
    const actors = (m.credits?.cast || []).slice(0, 15);
    for (const c of writers) {
      lines.push('  <credits tmdbid="' + esc(c.id) + '">' + esc(c.name) + '</credits>');
    }
    for (const d of directors) {
      lines.push('  <director tmdbid="' + esc(d.id) + '">' + esc(d.name) + '</director>');
    }
    for (const a of actors) {
      lines.push('  <actor>');
      lines.push(tag('name', a.name, '    '));
      if (a.character) lines.push(tag('role', a.character, '    '));
      if (a.profile_path) {
        lines.push('    <thumb>https://image.tmdb.org/t/p/h632' + esc(a.profile_path) + '</thumb>');
      }
      lines.push('    <profile>https://www.themoviedb.org/person/' + esc(a.id) + '</profile>');
      lines.push(tag('tmdbid', a.id, '    '));
      lines.push('  </actor>');
    }
  }
  if (media && (media.videoCodec || media.resolution || media.aspect || media.audioCodec || media.channels != null || media.durationSeconds != null)) {
    lines.push('  <fileinfo>');
    lines.push('    <streamdetails>');
    lines.push('      <video>');
    if (media.videoCodec) lines.push(tag('codec', media.videoCodec.toLowerCase(), '        '));
    if (media.aspect) lines.push(tag('aspect', media.aspect, '        '));
    if (media.width) lines.push(tag('width', media.width, '        '));
    if (media.height) lines.push(tag('height', media.height, '        '));
    if (media.resolution) {
      const num = media.resolution.replace(/p$/i, '');
      if (/^\d+$/.test(num)) lines.push(tag('resolution', num, '        '));
    }
    if (media.durationSeconds != null && media.durationSeconds > 0) lines.push(tag('durationinseconds', Math.round(media.durationSeconds), '        '));
    lines.push('      </video>');
    if (media.audioCodec || media.channels != null) {
      lines.push('      <audio>');
      if (media.audioCodec) lines.push(tag('codec', media.audioCodec.toLowerCase(), '        '));
      lines.push('        <language/>');
      if (media.channels != null) lines.push(tag('channels', media.channels, '        '));
      lines.push('      </audio>');
    }
    lines.push('    </streamdetails>');
    lines.push('  </fileinfo>');
  }
  lines.push('</movie>');
  return lines.join('\n') + '\n';
}


export function buildTvShowNfo(
  tv: TmdbTvDetails,
  posterUrl: string,
  fanartUrl: string,
  genreMap?: GenreMap | null,
  options?: NfoBuildOptions,
): string {
  const old = options?.oldNfo && options.oldNfo.ok ? options.oldNfo : null;
  const selected = options?.selectedFields || null;
  const keepCredits = old && selected && !selected.has('credits') ? old : null;
  const year = pickNfoValue(old, selected, 'year', () => (tv.first_air_date ? Number(tv.first_air_date.slice(0, 4)) || 0 : 0), (o) => o.year ?? 0);
  const title = pickNfoValue(old, selected, 'title', () => tv.name || tv.original_name || 'Untitled', (o) => o.title);
  const original = pickNfoValue(old, selected, 'title', () => tv.original_name || title, (o) => o.original_title);
  const sortTitle = pickNfoValue(old, selected, 'title', () => original, (o) => o.sort_title);
  const oldTmdbRating = old ? (old.tmdb_rating ?? (old.imdb_rating == null ? old.rating : null)) : null;
  const oldTmdbVotes = old ? (old.tmdb_votes ?? (old.imdb_rating == null ? old.votes : null)) : null;
  const tmdbRating: number | string = pickNfoValue(old, selected, 'rating', () => tv.vote_average ?? '', () => oldTmdbRating ?? '');
  const tmdbVotes: number | string = pickNfoValue(old, selected, 'rating', () => tv.vote_count ?? '', () => oldTmdbVotes ?? '');
  const imdbRating: number | null = options?.imdbRating != null ? options.imdbRating : (old?.imdb_rating ?? null);
  const imdbVotes: number | null = options?.imdbVotes != null ? options.imdbVotes : (old?.imdb_votes ?? null);
  const overview = pickNfoValue(old, selected, 'plot', () => tv.overview || '', (o) => o.overview);
  const tagline = pickNfoValue(old, selected, 'tagline', () => tv.tagline || '', (o) => o.tagline);
  const mpaa = pickNfoValue(old, selected, 'mpaa', () => (tv.content_ratings?.results || []).find((r) => r.iso_3166_1 === 'US')?.rating || '', (o) => o.mpaa);
  const imdb = pickNfoValue(old, selected, 'ids', () => tv.external_ids?.imdb_id || '', (o) => o.imdb_id);
  const tvdb = pickNfoValue(old, selected, 'ids', () => (tv.external_ids?.tvdb_id != null ? String(tv.external_ids.tvdb_id) : ''), (o) => o.tvdb_id);
  const tmdbId = pickNfoValue(old, selected, 'ids', () => String(tv.id), (o) => o.tmdb_id);
  const countries = pickNfoValue(old, selected, 'countries', () => (tv.production_countries || []).map((c) => c.name), (o) => o.countries);
  const status = pickNfoValue(old, selected, 'status', () => tv.status || '', (o) => o.status);
  const premiered = pickNfoValue(old, selected, 'year', () => tv.first_air_date || '', (o) => o.premiered);
  const genres = pickNfoValue(old, selected, 'genres', () => translateGenres((tv.genres || []).map((x) => x.name), genreMap), (o) => o.genres);
  const studios = pickNfoValue(
    old,
    selected,
    'companies',
    () => [...(tv.networks || []).map((s) => s.name), ...(tv.production_companies || []).map((s) => s.name)],
    (o) => o.studios,
  );
  const watched = old ? old.watched !== 0 : false;
  const playCount = old ? old.play_count : 0;
  const lines: string[] = [];
  lines.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>');
  lines.push('<!--created by myMediaManager - TMDB-->');
  lines.push('<tvshow>');
  lines.push('  <lockdata>true</lockdata>');
  lines.push(tag('title', title));
  lines.push(tag('originaltitle', original));
  lines.push(tag('sorttitle', sortTitle));
  lines.push(tag('year', year || ''));
  lines.push(...buildRatingsLines(tmdbRating, tmdbVotes, imdbRating, imdbVotes));
  lines.push(tag('userrating', '0.0'));
  lines.push(tag('plot', overview));
  lines.push(tag('outline', overview));
  lines.push(tag('tagline', tagline));
  if (posterUrl) lines.push('  <thumb aspect="poster">' + esc(posterUrl) + '</thumb>');
  if (fanartUrl) {
    lines.push('  <fanart>');
    lines.push('    <thumb>' + esc(fanartUrl) + '</thumb>');
    lines.push('  </fanart>');
  }
  if (imdb) lines.push('  <imdbid>' + esc(imdb) + '</imdbid>');
  if (tvdb) lines.push('  <tvdbid>' + esc(tvdb) + '</tvdbid>');
  if (tmdbId) {
    lines.push('  <tmdbid>' + esc(tmdbId) + '</tmdbid>');
    lines.push('  <uniqueid default="false" type="tmdb">' + esc(tmdbId) + '</uniqueid>');
  }
  if (imdb) lines.push('  <uniqueid default="false" type="imdb">' + esc(imdb) + '</uniqueid>');
  if (tvdb) lines.push('  <uniqueid default="false" type="tvdb">' + esc(tvdb) + '</uniqueid>');
  for (const c of countries) lines.push(tag('country', c));
  if (status) lines.push(tag('status', status));
  if (premiered) lines.push(tag('premiered', premiered));
  if (mpaa) lines.push(tag('mpaa', mpaa));
  lines.push(tag('watched', watched ? 'true' : 'false'));
  lines.push(tag('playcount', playCount));
  for (const g of genres) lines.push(tag('genre', g));
  for (const s of studios) lines.push(tag('studio', s));
  if (keepCredits) {
    for (const a of keepCredits.cast || []) {
      lines.push('  <actor>');
      lines.push(tag('name', a.name, '    '));
      if (a.role) lines.push(tag('role', a.role, '    '));
      if (a.thumb) lines.push('    <thumb>' + esc(a.thumb) + '</thumb>');
      if (a.tmdbid) lines.push(tag('tmdbid', a.tmdbid, '    '));
      lines.push('  </actor>');
    }
  } else {
    const actors = (tv.credits?.cast || []).slice(0, 15);
    for (const a of actors) {
      lines.push('  <actor>');
      lines.push(tag('name', a.name, '    '));
      if (a.character) lines.push(tag('role', a.character, '    '));
      if (a.profile_path) {
        lines.push('    <thumb>https://image.tmdb.org/t/p/h632' + esc(a.profile_path) + '</thumb>');
      }
      lines.push(tag('tmdbid', a.id, '    '));
      lines.push('  </actor>');
    }
  }
  lines.push('</tvshow>');
  return lines.join('\n') + '\n';
}

export function validateNfoXml(xml: string, expectedRoot: 'movie' | 'tvshow' | 'episodedetails' = 'movie'): { ok: boolean; error?: string; title?: string } {
  const result = XMLValidator.validate(xml, { allowBooleanAttributes: true });
  if (result !== true) {
    return { ok: false, error: result.err ? result.err.msg + ' (line ' + result.err.line + ')' : 'XML 校验失败' };
  }
  try {
    const parser = new XMLParser({ ignoreAttributes: false });
    const parsed = parser.parse(xml) as Record<string, { title?: unknown } | undefined>;
    const root = parsed[expectedRoot];
    if (!root || typeof root !== 'object') return { ok: false, error: '缺少 <' + expectedRoot + '> 根节点' };
    return { ok: true, title: root.title != null ? String(root.title) : '' };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export interface EpisodeNfoInput {
  showTitle: string;
  season: number;
  episode: number;
  title: string;
  originalTitle?: string;
  overview?: string;
  airDate?: string;
  /** TMDB 评分与票数 */
  rating?: number | null;
  votes?: number | null;
  /** 独立 IMDb 评分与票数（存在时 NFO 中默认评分项为 imdb） */
  imdbRating?: number | null;
  imdbVotes?: number | null;
  imdbId?: string | null;
  runtime?: number | null;
  stillPath?: string | null;
  tmdbId?: number | null;
  watched?: boolean;
  playCount?: number;
}

export function buildEpisodeNfo(ep: EpisodeNfoInput): string {
  const lines: string[] = [];
  lines.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>');
  lines.push('<!--created by myMediaManager - TMDB-->');
  lines.push('<episodedetails>');
  const title = ep.title || 'Episode ' + ep.episode;
  lines.push(tag('title', title));
  lines.push(tag('originaltitle', ep.originalTitle || title));
  lines.push(tag('showtitle', ep.showTitle || ''));
  lines.push(tag('season', ep.season));
  lines.push(tag('episode', ep.episode));
  lines.push(tag('plot', ep.overview || ''));
  lines.push(tag('outline', ep.overview || ''));
  if (ep.airDate) {
    lines.push(tag('aired', ep.airDate));
    lines.push(tag('premiered', ep.airDate));
  }
  if (ep.rating != null || hasRating(ep.imdbRating)) {
    lines.push(...buildRatingsLines(ep.rating ?? '', ep.votes ?? '', ep.imdbRating ?? '', ep.imdbVotes ?? ''));
  }
  if (ep.runtime != null) lines.push(tag('runtime', ep.runtime));
  if (ep.stillPath) {
    lines.push('  <thumb>https://image.tmdb.org/t/p/original' + esc(ep.stillPath) + '</thumb>');
  }
  if (ep.tmdbId != null && Number.isFinite(Number(ep.tmdbId))) {
    lines.push(tag('tmdbid', ep.tmdbId));
    lines.push('  <uniqueid default="false" type="tmdb">' + esc(ep.tmdbId) + '</uniqueid>');
  }
  if (ep.imdbId) {
    lines.push(tag('imdbid', ep.imdbId));
    lines.push('  <uniqueid default="' + (ep.tmdbId != null && Number.isFinite(Number(ep.tmdbId)) ? 'false' : 'true') + '" type="imdb">' + esc(ep.imdbId) + '</uniqueid>');
  }
  lines.push(tag('watched', ep.watched ? 'true' : 'false'));
  lines.push(tag('playcount', ep.playCount != null ? ep.playCount : 0));
  lines.push('</episodedetails>');
  return lines.join('\n') + '\n';
}

export function validateNfo(xml: string): { ok: boolean; error?: string; title?: string } {
  return validateNfoXml(xml, 'movie');
}

export function extractFileInfo(xml: string): string {
  const m = xml.match(/<fileinfo>[\s\S]*?<\/fileinfo>/i);
  return m ? m[0] : '';
}

export function injectFileInfo(xml: string, fileInfo: string, root: 'movie' | 'tvshow' | 'episodedetails'): string {
  if (!fileInfo) return xml;
  const close = '</' + root + '>';
  const idx = xml.lastIndexOf(close);
  if (idx < 0) return xml;
  return xml.slice(0, idx) + '  ' + fileInfo.trim() + '\n' + xml.slice(idx);
}
