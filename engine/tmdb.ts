import path from 'node:path';
import { ensureDir, writeFileAtomic } from './util';

export interface TmdbMovieSearchItem {
  id: number;
  title?: string;
  original_title?: string;
  release_date?: string;
  vote_average?: number;
  vote_count?: number;
  overview?: string;
  poster_path?: string | null;
}

export interface TmdbTvSearchItem {
  id: number;
  name?: string;
  original_name?: string;
  first_air_date?: string;
  vote_average?: number;
  vote_count?: number;
  overview?: string;
  poster_path?: string | null;
}

export interface TmdbCollectionSummary {
  id: number;
  name?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
}

export interface TmdbCollectionPart {
  id: number;
  title?: string;
  original_title?: string;
  overview?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  release_date?: string | null;
  vote_average?: number;
  vote_count?: number;
}

export interface TmdbCollectionDetails {
  id: number;
  name?: string;
  overview?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  parts?: TmdbCollectionPart[];
}

export interface TmdbMovieDetails {
  id: number;
  title?: string;
  original_title?: string;
  belongs_to_collection?: TmdbCollectionSummary | null;
  overview?: string;
  tagline?: string;
  release_date?: string;
  runtime?: number;
  vote_average?: number;
  vote_count?: number;
  poster_path?: string | null;
  backdrop_path?: string | null;
  imdb_id?: string | null;
  status?: string;
  genres?: Array<{ id: number; name: string }>;
  production_countries?: Array<{ iso_3166_1: string; name: string }>;
  production_companies?: Array<{ id: number; name: string }>;
  spoken_languages?: Array<{ iso_639_1: string; name: string }>;
  credits?: {
    cast?: Array<{ id: number; name: string; character?: string; order?: number; profile_path?: string | null }>;
    crew?: Array<{ id: number; name: string; job?: string; department?: string }>;
  };
}

export interface TmdbTvSeasonSummary {
  season_number?: number;
  name?: string;
  episode_count?: number | null;
  air_date?: string | null;
  poster_path?: string | null;
}

export interface TmdbTvSeasonEpisode {
  id?: number;
  episode_number?: number;
  season_number?: number;
  name?: string;
  original_name?: string;
  overview?: string;
  still_path?: string | null;
  air_date?: string | null;
  vote_average?: number | null;
  vote_count?: number | null;
  runtime?: number | null;
}

export interface TmdbTvSeasonDetails {
  id?: number;
  season_number?: number;
  name?: string;
  poster_path?: string | null;
  episodes?: TmdbTvSeasonEpisode[];
}

export interface TmdbImageItem {
  aspect_ratio?: number;
  file_path?: string;
  height?: number;
  width?: number;
  iso_639_1?: string | null;
  vote_average?: number;
  vote_count?: number;
}

export interface TmdbImages {
  backdrops?: TmdbImageItem[];
  posters?: TmdbImageItem[];
  stills?: TmdbImageItem[];
}

export interface TmdbTvDetails {
  id: number;
  name?: string;
  original_name?: string;
  overview?: string;
  tagline?: string;
  first_air_date?: string;
  last_air_date?: string;
  status?: string;
  homepage?: string;
  vote_average?: number;
  vote_count?: number;
  poster_path?: string | null;
  backdrop_path?: string | null;
  genres?: Array<{ id: number; name: string }>;
  networks?: Array<{ id: number; name: string }>;
  production_companies?: Array<{ id: number; name: string }>;
  production_countries?: Array<{ iso_3166_1: string; name: string }>;
  spoken_languages?: Array<{ iso_639_1: string; name: string }>;
  original_language?: string;
  external_ids?: { imdb_id?: string | null; tvdb_id?: number | null };
  content_ratings?: { results?: Array<{ iso_3166_1: string; rating?: string }> };
  seasons?: TmdbTvSeasonSummary[];
  credits?: {
    cast?: Array<{ id: number; name: string; character?: string; order?: number; profile_path?: string | null }>;
    crew?: Array<{ id: number; name: string; job?: string; department?: string }>;
  };
}

export interface TmdbPersonSearchItem {
  id: number;
  name?: string;
  original_name?: string;
  popularity?: number;
  profile_path?: string | null;
  known_for_department?: string;
}

export interface TmdbPersonDetails {
  id: number;
  name?: string;
  biography?: string;
  birthday?: string | null;
  deathday?: string | null;
  place_of_birth?: string | null;
  gender?: number | null;
  known_for_department?: string;
  also_known_as?: string[];
  homepage?: string | null;
  popularity?: number | null;
  profile_path?: string | null;
  imdb_id?: string | null;
  external_ids?: { imdb_id?: string | null };
}

export class TmdbClient {
  private key: string;
  private language: string;

  constructor(key: string, language = 'zh-CN') {
    this.key = key.trim();
    this.language = language;
  }

  private url(pathname: string, params: Record<string, string> = {}): string {
    const u = new URL('https://api.tmdb.org/3' + pathname);
    u.searchParams.set('language', this.language);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    if (!this.key.startsWith('eyJ')) u.searchParams.set('api_key', this.key);
    return u.toString();
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { accept: 'application/json' };
    if (this.key.startsWith('eyJ')) h.Authorization = 'Bearer ' + this.key;
    return h;
  }

  private async request<T>(pathname: string, params: Record<string, string> = {}, attempts = 3): Promise<T> {
    let lastError = '';
    for (let i = 0; i < attempts; i++) {
      try {
        const res = await fetch(this.url(pathname, params), {
          headers: this.headers(),
          signal: AbortSignal.timeout(20000),
        });
        if (res.ok) return (await res.json()) as T;
        lastError = 'HTTP ' + res.status + ' ' + (await res.text()).slice(0, 200);
        if (res.status === 401 || res.status === 404) break;
      } catch (e) {
        lastError = e instanceof Error ? e.message : String(e);
      }
      if (i < attempts - 1) await sleep(600 * (i + 1));
    }
    throw new Error('TMDB 请求失败：' + lastError);
  }

  searchMovie(query: string, year?: number): Promise<{ results?: TmdbMovieSearchItem[] }> {
    const params: Record<string, string> = { query, include_adult: 'false' };
    if (year) params.year = String(year);
    return this.request('/search/movie', params);
  }

  getMovie(id: number): Promise<TmdbMovieDetails> {
    return this.request('/movie/' + id, { append_to_response: 'credits' });
  }

  getCollection(id: number): Promise<TmdbCollectionDetails> {
    return this.request('/collection/' + id);
  }

  searchTv(query: string, year?: number): Promise<{ results?: TmdbTvSearchItem[] }> {
    const params: Record<string, string> = { query, include_adult: 'false' };
    if (year) params.first_air_date_year = String(year);
    return this.request('/search/tv', params);
  }

  getTv(id: number): Promise<TmdbTvDetails> {
    return this.request('/tv/' + id, { append_to_response: 'credits,external_ids,content_ratings' });
  }

  getMovieImages(id: number): Promise<TmdbImages> {
    return this.request('/movie/' + id + '/images', { include_image_language: 'zh,en,null' });
  }

  getTvImages(id: number): Promise<TmdbImages> {
    return this.request('/tv/' + id + '/images', { include_image_language: 'zh,en,null' });
  }

  getTvSeasonImages(id: number, seasonNumber: number): Promise<TmdbImages> {
    return this.request('/tv/' + id + '/season/' + seasonNumber + '/images', { include_image_language: 'zh,en,null' });
  }

  getTvEpisodeImages(id: number, seasonNumber: number, episodeNumber: number): Promise<TmdbImages> {
    return this.request('/tv/' + id + '/season/' + seasonNumber + '/episode/' + episodeNumber + '/images', { include_image_language: 'zh,en,null' });
  }

  searchPerson(query: string): Promise<{ results?: TmdbPersonSearchItem[] }> {
    return this.request('/search/person', { query, include_adult: 'false' });
  }

  getPerson(id: number): Promise<TmdbPersonDetails> {
    return this.request('/person/' + id, { append_to_response: 'external_ids' });
  }

  findByImdb(imdbId: string): Promise<{ movie_results?: TmdbMovieSearchItem[]; tv_results?: TmdbTvSearchItem[] }> {
    return this.request('/find/' + encodeURIComponent(imdbId), { external_source: 'imdb_id' });
  }

  getTvSeason(id: number, seasonNumber: number): Promise<TmdbTvSeasonDetails> {
    return this.request('/tv/' + id + '/season/' + seasonNumber);
  }

  getTvEpisode(id: number, seasonNumber: number, episodeNumber: number): Promise<TmdbTvSeasonEpisode> {
    return this.request('/tv/' + id + '/season/' + seasonNumber + '/episode/' + episodeNumber);
  }

  async downloadImage(url: string, dest: string, attempts = 3): Promise<{ bytes: number; contentType: string }> {
    let res: Response | null = null;
    let lastError = '';
    for (let i = 0; i < attempts; i++) {
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(30000) });
        if (r.ok) {
          res = r;
          break;
        }
        lastError = 'HTTP ' + r.status;
        if (r.status === 404) break;
      } catch (e) {
        lastError = e instanceof Error ? e.message : String(e);
      }
      if (i < attempts - 1) await sleep(800 * (i + 1));
    }
    if (!res) throw new Error('图片下载失败 ' + lastError + ' ' + url);
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length < 100) throw new Error('图片文件过小：' + url);
    const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    if (!isJpeg && !isPng) throw new Error('图片格式校验失败：' + url);
    await ensureDir(path.dirname(dest));
    await writeFileAtomic(dest, buf);
    return { bytes: buf.length, contentType: res.headers.get('content-type') || '' };
  }
}

export function tmdbImageUrl(size: string, imagePath: string): string {
  return 'https://image.tmdb.org/t/p/' + size + (imagePath.startsWith('/') ? imagePath : '/' + imagePath);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
