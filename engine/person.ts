import { promises as fs } from 'node:fs';
import path from 'node:path';
import { AppDb } from './db';
import { TmdbClient } from './tmdb';
import type { TmdbPersonDetails } from './tmdb';
import { errMsg } from './util';

export interface PersonScrapeConfig {
  dataDir: string;
  personId: string;
  tmdbKey: string;
  language?: string;
}

export interface PersonScrapeResult {
  ok: boolean;
  personId?: string;
  tmdbId?: string;
  error?: string;
}

function clean(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function normalizeName(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** 从 TMDB 刮削单个演职人员详细资料，写入本地 SQLite people 表 */
export async function personScrapeCommand(cfg: PersonScrapeConfig): Promise<PersonScrapeResult> {
  const personId = String(cfg.personId || '').trim();
  const key = String(cfg.tmdbKey || '').trim();
  if (!/^[A-Za-z0-9_-]+$/.test(personId)) return { ok: false, error: '无效的人物 ID' };
  if (!key) return { ok: false, error: '未配置 TMDB API Key，请在设置中配置后重试' };
  const db = new AppDb(cfg.dataDir);
  try {
    const row = db.raw.prepare('SELECT id, name, tmdb_id, photo_url FROM people WHERE id = ?').get(personId) as
      | { id: string; name: string; tmdb_id: string | null; photo_url: string | null }
      | undefined;
    if (!row) return { ok: false, error: '未找到演职人员' };

    const lang = clean(cfg.language) || 'zh-CN';
    const client = new TmdbClient(key, lang);
    let tmdbId = Number(String(row.tmdb_id || '').trim());
    if (!Number.isFinite(tmdbId) || tmdbId <= 0) {
      const sr = await client.searchPerson(row.name);
      const results = sr.results || [];
      const target = normalizeName(row.name);
      const exact = results.find((r) => normalizeName(String(r.name || '')) === target);
      if (!exact) return { ok: false, error: 'TMDB 未找到匹配的人物：' + row.name };
      tmdbId = exact.id;
    }
    tmdbId = Math.trunc(tmdbId);

    let d: TmdbPersonDetails = await client.getPerson(tmdbId);
    if (!clean(d.biography)) {
      try {
        const en = await new TmdbClient(key, 'en-US').getPerson(tmdbId);
        const merged: TmdbPersonDetails = { ...d };
        if (!clean(merged.biography) && clean(en.biography)) merged.biography = en.biography;
        if (!clean(merged.birthday) && clean(en.birthday)) merged.birthday = en.birthday;
        if (!clean(merged.deathday) && clean(en.deathday)) merged.deathday = en.deathday;
        if (!clean(merged.place_of_birth) && clean(en.place_of_birth)) merged.place_of_birth = en.place_of_birth;
        if (!clean(merged.known_for_department) && clean(en.known_for_department)) merged.known_for_department = en.known_for_department;
        if ((!merged.also_known_as || merged.also_known_as.length === 0) && en.also_known_as && en.also_known_as.length > 0) {
          merged.also_known_as = en.also_known_as;
        }
        if (merged.gender == null && en.gender != null) merged.gender = en.gender;
        if (!merged.imdb_id && !merged.external_ids?.imdb_id && (en.imdb_id || en.external_ids?.imdb_id)) {
          merged.imdb_id = en.imdb_id || en.external_ids?.imdb_id || null;
        }
        d = merged;
      } catch {
        // 英文回退失败时继续使用中文结果
      }
    }

    const name = clean(d.name) || row.name;
    const profilePath = clean(d.profile_path);
    const photoUrl = profilePath
      ? 'https://image.tmdb.org/t/p/h632' + (profilePath.startsWith('/') ? profilePath : '/' + profilePath)
      : (row.photo_url || null);
    const aliases = Array.isArray(d.also_known_as)
      ? Array.from(new Set(d.also_known_as.map((x) => String(x || '').trim()).filter(Boolean)))
      : [];
    const imdbId = clean(d.imdb_id) || clean(d.external_ids?.imdb_id) || null;
    const now = new Date().toISOString();

    db.raw
      .prepare(
        `UPDATE people SET name = ?, tmdb_id = ?, photo_url = ?, biography = ?, birthday = ?, deathday = ?,
           place_of_birth = ?, gender = ?, known_for_department = ?, also_known_as = ?, homepage = ?,
           imdb_id = ?, popularity = ?, details_updated_at = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        name,
        String(tmdbId),
        photoUrl,
        clean(d.biography) || null,
        clean(d.birthday) || null,
        clean(d.deathday) || null,
        clean(d.place_of_birth) || null,
        d.gender != null && Number.isFinite(Number(d.gender)) ? Number(d.gender) : null,
        clean(d.known_for_department) || null,
        aliases.length > 0 ? JSON.stringify(aliases) : null,
        clean(d.homepage) || null,
        imdbId,
        d.popularity != null && Number.isFinite(Number(d.popularity)) ? Number(d.popularity) : null,
        now,
        now,
        personId,
      );

    if ((row.photo_url || '') !== (photoUrl || '')) {
      const dir = path.join(cfg.dataDir, 'avatars');
      for (const ext of ['jpg', 'jpeg', 'png', 'webp']) {
        try {
          await fs.unlink(path.join(dir, personId + '.' + ext));
        } catch {
          // ignore missing cache file
        }
      }
    }
    return { ok: true, personId, tmdbId: String(tmdbId) };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  } finally {
    db.close();
  }
}
