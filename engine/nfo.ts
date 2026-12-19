import { XMLParser, XMLValidator } from 'fast-xml-parser';
import type { TmdbMovieDetails, TmdbTvDetails } from './tmdb';
import type { MediaInfo } from './media';
import { translateGenres } from './genres';
import type { GenreMap } from './genres';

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

export function buildMovieNfo(m: TmdbMovieDetails, posterUrl: string, fanartUrl: string, media?: MediaInfo | null, genreMap?: GenreMap | null): string {
  const year = m.release_date ? Number(m.release_date.slice(0, 4)) : 0;
  const title = m.title || m.original_title || 'Untitled';
  const original = m.original_title || title;
  const directors = (m.credits?.crew || []).filter((c) => c.job === 'Director');
  const writers = (m.credits?.crew || []).filter((c) => c.job === 'Writer' || c.job === 'Screenplay' || c.job === 'Story');
  const actors = (m.credits?.cast || []).slice(0, 15);
  const lines: string[] = [];
  lines.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>');
  lines.push('<!--created by myMediaManager P0 - TMDB-->');
  lines.push('<movie>');
  lines.push('  <lockdata>true</lockdata>');
  lines.push(tag('title', title));
  lines.push(tag('originaltitle', original));
  lines.push(tag('sorttitle', original));
  lines.push(tag('year', year || ''));
  lines.push('  <ratings>');
  lines.push('    <rating default="true" max="10" name="themoviedb">');
  lines.push(tag('value', m.vote_average ?? '', '      '));
  lines.push(tag('votes', m.vote_count ?? '', '      '));
  lines.push('    </rating>');
  lines.push('  </ratings>');
  lines.push(tag('userrating', '0.0'));
  lines.push(tag('plot', m.overview || ''));
  lines.push(tag('outline', m.overview || ''));
  lines.push(tag('tagline', m.tagline || ''));
  lines.push(tag('runtime', m.runtime ?? ''));
  if (posterUrl) lines.push('  <thumb aspect="poster">' + esc(posterUrl) + '</thumb>');
  if (fanartUrl) {
    lines.push('  <fanart>');
    lines.push('    <thumb>' + esc(fanartUrl) + '</thumb>');
    lines.push('  </fanart>');
  }
  lines.push(tag('id', m.imdb_id || ''));
  lines.push(tag('tmdbid', m.id));
  lines.push('  <uniqueid default="false" type="tmdb">' + esc(m.id) + '</uniqueid>');
  if (m.imdb_id) lines.push('  <uniqueid default="true" type="imdb">' + esc(m.imdb_id) + '</uniqueid>');
  for (const c of m.production_countries || []) lines.push(tag('country', c.name));
  if (m.status) lines.push(tag('status', m.status));
  if (m.release_date) lines.push(tag('premiered', m.release_date));
  lines.push(tag('watched', 'false'));
  lines.push(tag('playcount', '0'));
  for (const g of translateGenres((m.genres || []).map((x) => x.name), genreMap)) lines.push(tag('genre', g));
  for (const s of m.production_companies || []) lines.push(tag('studio', s.name));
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


export function buildTvShowNfo(tv: TmdbTvDetails, posterUrl: string, fanartUrl: string, genreMap?: GenreMap | null): string {
  const year = tv.first_air_date ? Number(tv.first_air_date.slice(0, 4)) || 0 : 0;
  const title = tv.name || tv.original_name || 'Untitled';
  const original = tv.original_name || title;
  const mpaa = (tv.content_ratings?.results || []).find((r) => r.iso_3166_1 === 'US')?.rating || '';
  const imdb = tv.external_ids?.imdb_id || '';
  const tvdb = tv.external_ids?.tvdb_id != null ? String(tv.external_ids.tvdb_id) : '';
  const actors = (tv.credits?.cast || []).slice(0, 15);
  const lines: string[] = [];
  lines.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>');
  lines.push('<!--created by myMediaManager - TMDB-->');
  lines.push('<tvshow>');
  lines.push('  <lockdata>true</lockdata>');
  lines.push(tag('title', title));
  lines.push(tag('originaltitle', original));
  lines.push(tag('sorttitle', original));
  lines.push(tag('year', year || ''));
  lines.push('  <ratings>');
  lines.push('    <rating default="true" max="10" name="themoviedb">');
  lines.push(tag('value', tv.vote_average ?? '', '      '));
  lines.push(tag('votes', tv.vote_count ?? '', '      '));
  lines.push('    </rating>');
  lines.push('  </ratings>');
  lines.push(tag('userrating', '0.0'));
  lines.push(tag('plot', tv.overview || ''));
  lines.push(tag('outline', tv.overview || ''));
  lines.push(tag('tagline', tv.tagline || ''));
  if (posterUrl) lines.push('  <thumb aspect="poster">' + esc(posterUrl) + '</thumb>');
  if (fanartUrl) {
    lines.push('  <fanart>');
    lines.push('    <thumb>' + esc(fanartUrl) + '</thumb>');
    lines.push('  </fanart>');
  }
  if (imdb) lines.push('  <imdbid>' + esc(imdb) + '</imdbid>');
  if (tvdb) lines.push('  <tvdbid>' + esc(tvdb) + '</tvdbid>');
  lines.push('  <tmdbid>' + esc(tv.id) + '</tmdbid>');
  lines.push('  <uniqueid default="false" type="tmdb">' + esc(tv.id) + '</uniqueid>');
  if (imdb) lines.push('  <uniqueid default="false" type="imdb">' + esc(imdb) + '</uniqueid>');
  if (tvdb) lines.push('  <uniqueid default="false" type="tvdb">' + esc(tvdb) + '</uniqueid>');
  for (const c of tv.production_countries || []) lines.push(tag('country', c.name));
  if (tv.status) lines.push(tag('status', tv.status));
  if (tv.first_air_date) lines.push(tag('premiered', tv.first_air_date));
  if (mpaa) lines.push(tag('mpaa', mpaa));
  lines.push(tag('watched', 'false'));
  lines.push(tag('playcount', '0'));
  for (const g of translateGenres((tv.genres || []).map((x) => x.name), genreMap)) lines.push(tag('genre', g));
  for (const s of tv.networks || []) lines.push(tag('studio', s.name));
  for (const s of tv.production_companies || []) lines.push(tag('studio', s.name));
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
  rating?: number | null;
  votes?: number | null;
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
  if (ep.rating != null) {
    lines.push('  <ratings>');
    lines.push('    <rating default="true" max="10" name="themoviedb">');
    lines.push(tag('value', ep.rating, '      '));
    if (ep.votes != null) lines.push(tag('votes', ep.votes, '      '));
    lines.push('    </rating>');
    lines.push('  </ratings>');
  }
  if (ep.runtime != null) lines.push(tag('runtime', ep.runtime));
  if (ep.stillPath) {
    lines.push('  <thumb>https://image.tmdb.org/t/p/original' + esc(ep.stillPath) + '</thumb>');
  }
  if (ep.tmdbId != null && Number.isFinite(Number(ep.tmdbId))) {
    lines.push(tag('tmdbid', ep.tmdbId));
    lines.push('  <uniqueid default="true" type="tmdb">' + esc(ep.tmdbId) + '</uniqueid>');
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
