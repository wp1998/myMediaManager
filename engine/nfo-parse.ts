import { XMLParser } from 'fast-xml-parser';

export interface ParsedCredit {
  name: string;
  role?: string;
  tmdbid?: string;
  thumb?: string;
}

export interface ParsedNfo {
  ok: boolean;
  title: string;
  original_title: string;
  sort_title: string;
  year: number | null;
  rating: number | null;
  votes: number | null;
  tmdb_rating: number | null;
  tmdb_votes: number | null;
  imdb_rating: number | null;
  imdb_votes: number | null;
  runtime: number | null;
  overview: string;
  tagline: string;
  mpaa: string;
  premiered: string;
  status: string;
  watched: number;
  play_count: number;
  tmdb_id: string;
  imdb_id: string;
  tvdb_id: string;
  genres: string[];
  countries: string[];
  studios: string[];
  tags: string[];
  cast: ParsedCredit[];
  directors: string[];
  writers: string[];
  director_credits: ParsedCredit[];
  writer_credits: ParsedCredit[];
  set_name: string;
  season: number | null;
  episode: number | null;
}

const ARRAY_TAGS = ['genre', 'country', 'studio', 'tag', 'actor', 'director', 'credits', 'uniqueid', 'rating', 'thumb', 'namedseason'];

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  processEntities: true,
  isArray: (name) => ARRAY_TAGS.includes(name),
});

function emptyNfo(): ParsedNfo {
  return {
    ok: false,
    title: '',
    original_title: '',
    sort_title: '',
    year: null,
    rating: null,
    votes: null,
    tmdb_rating: null,
    tmdb_votes: null,
    imdb_rating: null,
    imdb_votes: null,
    runtime: null,
    overview: '',
    tagline: '',
    mpaa: '',
    premiered: '',
    status: '',
    watched: 0,
    play_count: 0,
    tmdb_id: '',
    imdb_id: '',
    tvdb_id: '',
    genres: [],
    countries: [],
    studios: [],
    tags: [],
    cast: [],
    directors: [],
    writers: [],
    director_credits: [],
    writer_credits: [],
    set_name: '',
    season: null,
    episode: null,
  };
}

type AnyRec = Record<string, unknown>;

function text(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (typeof v === 'object') {
    const o = v as AnyRec;
    if ('#text' in o) return text(o['#text']);
  }
  return '';
}

function list(v: unknown): unknown[] {
  if (v == null || v === '') return [];
  return Array.isArray(v) ? v : [v];
}

function attr(v: unknown, name: string): string {
  if (v == null || typeof v !== 'object') return '';
  const o = v as AnyRec;
  const val = o['@_' + name];
  return val == null ? '' : String(val).trim();
}

function toInt(v: unknown): number | null {
  const s = text(v).replace(/[^0-9-]/g, '');
  if (s === '' || s === '-') return null;
  const n = Number.parseInt(s, 10);
  return Number.isFinite(n) ? n : null;
}

function toFloat(v: unknown): number | null {
  const s = text(v).replace(/[^0-9.\-]/g, '');
  if (s === '' || s === '.' || s === '-') return null;
  const n = Number.parseFloat(s);
  return Number.isFinite(n) ? n : null;
}

function asRec(v: unknown): AnyRec {
  return v && typeof v === 'object' ? (v as AnyRec) : {};
}

export function parseNfo(xml: string, expectedRoot: 'movie' | 'tvshow' | 'episodedetails'): ParsedNfo {
  const out = emptyNfo();
  let parsed: AnyRec;
  try {
    const cleaned = xml.replace(/^\uFEFF/, '').trim();
    if (cleaned === '') return out;
    parsed = parser.parse(cleaned) as AnyRec;
  } catch {
    return out;
  }
  const root = parsed[expectedRoot];
  if (!root || typeof root !== 'object') return out;
  const r = root as AnyRec;
  out.ok = true;

  out.title = text(r.title);
  out.original_title = text(r.originaltitle) || text(r.original_title);
  if (!out.original_title && expectedRoot === 'episodedetails') out.original_title = text(r.originaltitle);
  out.sort_title = text(r.sorttitle);
  out.year = toInt(r.year);
  out.runtime = toInt(r.runtime);
  out.overview = text(r.plot) || text(r.outline);
  out.tagline = text(r.tagline);
  out.mpaa = text(r.mpaa);
  out.premiered = text(r.premiered) || text(r.aired) || text(r.releasedate);
  out.status = text(r.status);
  out.watched = text(r.watched).toLowerCase() === 'true' ? 1 : 0;
  out.play_count = toInt(r.playcount) ?? 0;

  // 评分：按 name 分别解析 TMDB / IMDb，主评分 = IMDb 优先，缺失回退 TMDB，再回退其他/旧格式
  const ratings = list(r.ratings).flatMap((x) => list(asRec(x).rating));
  if (ratings.length > 0) {
    const entries = ratings.map((x) => {
      const e = asRec(x);
      return {
        name: text(e['@_name']).toLowerCase(),
        def: text(e['@_default']).toLowerCase() === 'true',
        value: toFloat(e.value),
        votes: toInt(e.votes),
      };
    });
    const tmdbEntry = entries.find((e) => (e.name === 'themoviedb' || e.name === 'tmdb') && e.value != null);
    if (tmdbEntry) {
      out.tmdb_rating = tmdbEntry.value;
      out.tmdb_votes = tmdbEntry.votes;
    }
    const imdbEntry = entries.find((e) => e.name === 'imdb' && e.value != null);
    if (imdbEntry) {
      out.imdb_rating = imdbEntry.value;
      out.imdb_votes = imdbEntry.votes;
    }
    const fallback =
      entries.find((e) => e.def && e.value != null) ||
      entries.find((e) => e.name === 'themoviedb' && e.value != null) ||
      entries.find((e) => e.value != null);
    if (out.imdb_rating != null) {
      out.rating = out.imdb_rating;
      out.votes = out.imdb_votes;
    } else if (out.tmdb_rating != null) {
      out.rating = out.tmdb_rating;
      out.votes = out.tmdb_votes;
    } else if (fallback) {
      out.rating = fallback.value;
      out.votes = fallback.votes;
    }
  } else if (r.rating != null && typeof r.rating !== 'object') {
    out.rating = toFloat(r.rating);
    out.votes = toInt(r.votes);
  }

  // uniqueid
  for (const u of list(r.uniqueid)) {
    const o = asRec(u);
    const type = text(o['@_type']).toLowerCase();
    const value = text(u);
    if (!value) continue;
    if (type === 'tmdb' && !out.tmdb_id) out.tmdb_id = value;
    else if (type === 'imdb' && !out.imdb_id) out.imdb_id = value;
    else if (type === 'tvdb' && !out.tvdb_id) out.tvdb_id = value;
  }
  if (!out.tmdb_id) out.tmdb_id = text(r.tmdbid);
  if (!out.imdb_id) {
    const id = text(r.imdbid) || (text(r.id).startsWith('tt') ? text(r.id) : '');
    out.imdb_id = id;
  }
  if (!out.tvdb_id) out.tvdb_id = text(r.tvdbid);

  out.genres = list(r.genre).map(text).filter(Boolean);
  out.countries = list(r.country).map(text).filter(Boolean);
  out.studios = list(r.studio).map(text).filter(Boolean);
  out.tags = list(r.tag).map(text).filter(Boolean);
  out.directors = [];
  out.director_credits = [];
  for (const d of list(r.director)) {
    const name = text(d);
    if (!name) continue;
    if (!out.directors.includes(name)) out.directors.push(name);
    out.director_credits.push({ name, tmdbid: attr(d, 'tmdbid') || undefined });
  }
  out.writers = [];
  out.writer_credits = [];
  for (const c of list(r.credits)) {
    // movie / tvshow 的 credits 写法：<credits tmdbid="...">Name</credits>
    const n = text(c);
    if (!n) continue;
    if (!out.writers.includes(n)) out.writers.push(n);
    out.writer_credits.push({ name: n, tmdbid: attr(c, 'tmdbid') || undefined });
  }
  for (const a of list(r.actor)) {
    const o = asRec(a);
    const name = text(o.name);
    if (!name) continue;
    const thumbList = list(o.thumb).map((t) => text(t)).filter(Boolean);
    out.cast.push({
      name,
      role: text(o.role) || undefined,
      tmdbid: text(o.tmdbid) || undefined,
      thumb: thumbList[0] || undefined,
    });
  }
  const setVal = r.set;
  if (setVal && typeof setVal === 'object') {
    out.set_name = text((setVal as AnyRec).name);
  } else {
    out.set_name = text(setVal);
  }
  if (expectedRoot === 'episodedetails') {
    out.season = toInt(r.season);
    out.episode = toInt(r.episode);
  }
  return out;
}

export function parseMovieNfo(xml: string): ParsedNfo {
  return parseNfo(xml, 'movie');
}
export function parseShowNfo(xml: string): ParsedNfo {
  return parseNfo(xml, 'tvshow');
}
export function parseEpisodeNfo(xml: string): ParsedNfo {
  return parseNfo(xml, 'episodedetails');
}
