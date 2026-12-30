import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { DEFAULT_GENRE_MAP, translateGenre } from './genres';

export interface OperationRow {
  id: string;
  type: string;
  item_id: string;
  status: string;
  created_at: string;
  undone_at: string | null;
}

export interface OperationStepRow {
  id: number;
  operation_id: string;
  action: string;
  src: string | null;
  dst: string | null;
  backup_path: string | null;
  status: string;
}

export class AppDb {
  private db: DatabaseSync;
  private dataDir: string;

  constructor(dataDir: string) {
    const file = path.join(dataDir, 'app.db');
    ensureDirSync(dataDir);
    this.dataDir = dataDir;
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode=WAL');
    this.db.exec('PRAGMA synchronous=NORMAL');
    this.db.exec('PRAGMA foreign_keys=ON');
    this.db.exec('PRAGMA busy_timeout=15000');
    this.migrate();
  }

  /** 底层连接：供扫描/搜索等模块直接执行 SQL */
  get raw(): DatabaseSync {
    return this.db;
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT,
        applied_at TEXT
      );
      CREATE TABLE IF NOT EXISTS operations (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        item_id TEXT,
        status TEXT NOT NULL DEFAULT 'running',
        created_at TEXT NOT NULL,
        undone_at TEXT
      );
      CREATE TABLE IF NOT EXISTS operation_steps (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        operation_id TEXT NOT NULL,
        action TEXT NOT NULL,
        src TEXT,
        dst TEXT,
        backup_path TEXT,
        status TEXT NOT NULL DEFAULT 'done'
      );
      CREATE TABLE IF NOT EXISTS backups (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        operation_id TEXT,
        original_path TEXT NOT NULL,
        backup_path TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_operation_steps_op ON operation_steps(operation_id);
    `);
    this.db
      .prepare('INSERT OR IGNORE INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)')
      .run(1, 'p0-minimal', new Date().toISOString());

    // ---------- migration 2: P1 媒体库索引 ----------
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS items (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        title TEXT,
        original_title TEXT,
        sort_title TEXT,
        year INTEGER,
        tmdb_id TEXT,
        imdb_id TEXT,
        tvdb_id TEXT,
        rating REAL,
        votes INTEGER,
        runtime INTEGER,
        overview TEXT,
        tagline TEXT,
        mpaa TEXT,
        premiered TEXT,
        status TEXT,
        watched INTEGER DEFAULT 0,
        play_count INTEGER DEFAULT 0,
        favorite INTEGER DEFAULT 0,
        set_id TEXT,
        folder_path TEXT,
        nfo_path TEXT,
        nfo_hash TEXT,
        nfo_mtime INTEGER,
        state TEXT DEFAULT 'ok',
        extra_json TEXT,
        poster_path TEXT,
        fanart_path TEXT,
        video_path TEXT,
        video_size INTEGER,
        resolution TEXT,
        audio_codec TEXT,
        video_codec TEXT,
        theme_path TEXT,
        episode_count INTEGER DEFAULT 0,
        season_count INTEGER DEFAULT 0,
        episode_pending INTEGER DEFAULT 0,
        reason TEXT,
        created_at TEXT,
        updated_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_items_type_year ON items(type, year);
      CREATE INDEX IF NOT EXISTS idx_items_tmdb ON items(tmdb_id);
      CREATE INDEX IF NOT EXISTS idx_items_state ON items(state);

      CREATE TABLE IF NOT EXISTS episodes (
        id TEXT PRIMARY KEY,
        show_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
        season INTEGER,
        episode INTEGER,
        title TEXT,
        original_title TEXT,
        overview TEXT,
        air_date TEXT,
        runtime INTEGER,
        rating REAL,
        tmdb_id TEXT,
        watched INTEGER DEFAULT 0,
        play_count INTEGER DEFAULT 0,
        nfo_path TEXT,
        nfo_hash TEXT,
        nfo_mtime INTEGER,
        state TEXT DEFAULT 'ok',
        video_path TEXT,
        video_size INTEGER,
        resolution TEXT,
        audio_codec TEXT,
        image_path TEXT,
        extra_json TEXT,
        updated_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_episodes_show ON episodes(show_id, season, episode);
      CREATE INDEX IF NOT EXISTS idx_episodes_state ON episodes(state);

      CREATE TABLE IF NOT EXISTS genres (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT UNIQUE
      );
      CREATE TABLE IF NOT EXISTS item_genres (
        item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
        genre_id INTEGER NOT NULL REFERENCES genres(id) ON DELETE CASCADE,
        PRIMARY KEY (item_id, genre_id)
      );

      CREATE TABLE IF NOT EXISTS pending_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_path TEXT UNIQUE NOT NULL,
        guessed_type TEXT,
        title TEXT,
        year INTEGER,
        season INTEGER,
        episode INTEGER,
        show_hint TEXT,
        confidence REAL DEFAULT 0,
        reason TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        plan_json TEXT,
        created_at TEXT,
        updated_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_pending_status ON pending_items(status);

      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        status TEXT NOT NULL,
        phase TEXT,
        progress INTEGER DEFAULT 0,
        total INTEGER DEFAULT 0,
        payload_json TEXT,
        result_json TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_jobs_type_created ON jobs(type, created_at);

      CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
        doc_id UNINDEXED,
        doc_type UNINDEXED,
        parent_id UNINDEXED,
        title,
        original_title,
        overview,
        cast_text,
        meta_text,
        tokenize='unicode61 remove_diacritics 2'
      );
    `);
    this.db
      .prepare('INSERT OR IGNORE INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)')
      .run(2, 'p1-library-index', new Date().toISOString());

    // ---------- migration 3: 加入时间（文件夹创建时间）与更新时间（视频文件最近变动） ----------
    const itemCols = this.db.prepare('PRAGMA table_info(items)').all() as Array<Record<string, unknown>>;
    const itemColNames = new Set(itemCols.map((c) => String(c.name ?? '')));
    if (!itemColNames.has('folder_created_at')) {
      this.db.exec('ALTER TABLE items ADD COLUMN folder_created_at TEXT');
    }
    if (!itemColNames.has('video_updated_at')) {
      this.db.exec('ALTER TABLE items ADD COLUMN video_updated_at TEXT');
    }
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_items_folder_created ON items(folder_created_at);
      CREATE INDEX IF NOT EXISTS idx_items_video_updated ON items(video_updated_at);
    `);
    this.db
      .prepare('INSERT OR IGNORE INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)')
      .run(3, 'item-folder-video-times', new Date().toISOString());

    // ---------- migration 4: 演职人员（people）与电影/剧集关联（item_people） ----------
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS people (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        tmdb_id TEXT,
        photo_url TEXT,
        created_at TEXT,
        updated_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_people_name ON people(name);
      CREATE INDEX IF NOT EXISTS idx_people_tmdb ON people(tmdb_id);

      CREATE TABLE IF NOT EXISTS item_people (
        item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
        person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        character TEXT,
        position INTEGER DEFAULT 0,
        tmdb_id TEXT,
        PRIMARY KEY (item_id, person_id, role)
      );
      CREATE INDEX IF NOT EXISTS idx_item_people_person ON item_people(person_id);
      CREATE INDEX IF NOT EXISTS idx_item_people_item ON item_people(item_id);
    `);
    this.db
      .prepare('INSERT OR IGNORE INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)')
      .run(4, 'people-credits', new Date().toISOString());

    // ---------- migration 5: 演职人员详细资料（TMDB 刮削到本地） ----------
    const peopleCols = this.db.prepare('PRAGMA table_info(people)').all() as Array<Record<string, unknown>>;
    const peopleColNames = new Set(peopleCols.map((c) => String(c.name ?? '')));
    const peopleAdd: Array<[string, string]> = [
      ['biography', 'TEXT'],
      ['birthday', 'TEXT'],
      ['deathday', 'TEXT'],
      ['place_of_birth', 'TEXT'],
      ['gender', 'INTEGER'],
      ['known_for_department', 'TEXT'],
      ['also_known_as', 'TEXT'],
      ['homepage', 'TEXT'],
      ['imdb_id', 'TEXT'],
      ['popularity', 'REAL'],
      ['details_updated_at', 'TEXT'],
    ];
    for (const [col, type] of peopleAdd) {
      if (!peopleColNames.has(col)) {
        this.db.exec('ALTER TABLE people ADD COLUMN ' + col + ' ' + type);
      }
    }
    this.db
      .prepare('INSERT OR IGNORE INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)')
      .run(5, 'people-details', new Date().toISOString());

    const genreMigrationDone = this.db.prepare('SELECT 1 FROM schema_migrations WHERE version = 6').get() as { 1?: number } | undefined;
    if (!genreMigrationDone) {
      // ---------- migration 6: 类型中文化 + 中文/原类型映射 ----------
      const now = new Date().toISOString();
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS genre_map (
          original_name TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          updated_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_genre_map_name ON genre_map(name);
      `);
      const insMap = this.db.prepare('INSERT OR IGNORE INTO genre_map(original_name, name, updated_at) VALUES (?, ?, ?)');
      for (const [original, zh] of Object.entries(DEFAULT_GENRE_MAP)) {
        insMap.run(original, zh, now);
      }
      const mapRows = this.db.prepare('SELECT original_name, name FROM genre_map').all() as Array<{ original_name?: unknown; name?: unknown }>;
      const genreLookup = new Map<string, string>();
      for (const [original, zh] of Object.entries(DEFAULT_GENRE_MAP)) genreLookup.set(original.toLowerCase(), zh);
      for (const row of mapRows) {
        const original = String(row.original_name ?? '').trim();
        const zh = String(row.name ?? '').trim();
        if (original && zh) genreLookup.set(original.toLowerCase(), zh);
      }
      const genreRows = this.db.prepare('SELECT id, name FROM genres').all() as Array<{ id: number; name: string }>;
      const getGenre = this.db.prepare('SELECT id FROM genres WHERE name = ?');
      const mergeGenres = this.db.prepare(
        'INSERT OR IGNORE INTO item_genres(item_id, genre_id) SELECT item_id, ? FROM item_genres WHERE genre_id = ?',
      );
      const delItemGenre = this.db.prepare('DELETE FROM item_genres WHERE genre_id = ?');
      const delGenre = this.db.prepare('DELETE FROM genres WHERE id = ?');
      const renameGenre = this.db.prepare('UPDATE genres SET name = ? WHERE id = ?');
      for (const row of genreRows) {
        const rawName = String(row.name ?? '').trim();
        if (!rawName) continue;
        const target = translateGenre(rawName, genreLookup);
        if (!target || target === rawName) continue;
        const existing = getGenre.get(target) as { id?: number } | undefined;
        if (existing && existing.id != null) {
          mergeGenres.run(existing.id, row.id);
          delItemGenre.run(row.id);
          delGenre.run(row.id);
        } else {
          renameGenre.run(target, row.id);
        }
      }
      this.db.exec('DELETE FROM genres WHERE id NOT IN (SELECT DISTINCT genre_id FROM item_genres)');
      // 重建/补全 FTS 中的中文类型词元（逐字空格以兼容 unicode61）
      const tokenizeZh = (input: string): string => {
        const norm = input.normalize('NFKC').toLowerCase();
        let out = '';
        for (const ch of norm) {
          if (/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/.test(ch)) out += ' ' + ch + ' ';
          else out += ch;
        }
        return out.replace(/\s+/g, ' ').trim();
      };
      const itemGenreNames = new Map<string, string[]>();
      for (const row of this.db
        .prepare(
          'SELECT ig.item_id AS item_id, g.name AS name FROM item_genres ig JOIN genres g ON g.id = ig.genre_id ORDER BY ig.item_id, g.name',
        )
        .all() as Array<{ item_id?: unknown; name?: unknown }>) {
        const iid = String(row.item_id ?? '');
        const name = String(row.name ?? '').trim();
        if (!iid || !name) continue;
        const list = itemGenreNames.get(iid) || [];
        list.push(name);
        itemGenreNames.set(iid, list);
      }
      const ftsRows = this.db.prepare('SELECT rowid AS rid, doc_id, doc_type, parent_id, meta_text FROM search_fts').all() as Array<{
        rid: number;
        doc_id?: unknown;
        doc_type?: unknown;
        parent_id?: unknown;
        meta_text?: unknown;
      }>;
      const updFts = this.db.prepare('UPDATE search_fts SET meta_text = ? WHERE rowid = ?');
      for (const row of ftsRows) {
        const docType = String(row.doc_type ?? '');
        const itemId = docType === 'item' ? String(row.doc_id ?? '') : String(row.parent_id ?? '');
        const names = itemGenreNames.get(itemId);
        if (!names || names.length === 0) continue;
        let meta = String(row.meta_text ?? '');
        let changed = false;
        for (const name of names) {
          const tok = tokenizeZh(name);
          if (!tok || meta.includes(tok)) continue;
          meta = meta ? meta + ' ' + tok : tok;
          changed = true;
        }
        if (changed) updFts.run(meta, row.rid);
      }
      this.db
        .prepare('INSERT OR IGNORE INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)')
        .run(6, 'genre-zh-mapping', now);
    }

    const collectionMigrationDone = this.db.prepare('SELECT 1 FROM schema_migrations WHERE version = 7').get() as { 1?: number } | undefined;
    if (!collectionMigrationDone) {
      // ---------- migration 7: 电影系列（TMDB collections）与缺失追踪 ----------
      const now = new Date().toISOString();
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS collections (
          tmdb_id INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          overview TEXT,
          poster_path TEXT,
          fanart_path TEXT,
          part_count INTEGER DEFAULT 0,
          updated_at TEXT,
          synced_at TEXT
        );
        CREATE TABLE IF NOT EXISTS collection_parts (
          collection_id INTEGER NOT NULL REFERENCES collections(tmdb_id) ON DELETE CASCADE,
          tmdb_movie_id TEXT NOT NULL,
          title TEXT,
          original_title TEXT,
          release_date TEXT,
          year INTEGER,
          overview TEXT,
          poster_path TEXT,
          sort_order INTEGER DEFAULT 0,
          PRIMARY KEY (collection_id, tmdb_movie_id)
        );
        CREATE INDEX IF NOT EXISTS idx_collection_parts_movie ON collection_parts(tmdb_movie_id);
        CREATE TABLE IF NOT EXISTS movie_collection_sync (
          tmdb_movie_id TEXT PRIMARY KEY,
          collection_id INTEGER,
          status TEXT NOT NULL DEFAULT 'ok',
          error TEXT,
          checked_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_movie_collection_sync_collection ON movie_collection_sync(collection_id);
      `);
      this.db
        .prepare('INSERT OR IGNORE INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)')
        .run(7, 'movie-collections', now);
    }

    const episodeMediaMigrationDone = this.db.prepare('SELECT 1 FROM schema_migrations WHERE version = 8').get() as { 1?: number } | undefined;
    if (!episodeMediaMigrationDone) {
      // ---------- migration 8: 分集视频信息探测缓存 ----------
      const now = new Date().toISOString();
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS episode_media (
          episode_id TEXT PRIMARY KEY,
          show_id TEXT NOT NULL,
          video_path TEXT,
          video_size INTEGER,
          video_mtime INTEGER,
          media_json TEXT,
          probed_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_episode_media_show ON episode_media(show_id);
      `);
      this.db
        .prepare('INSERT OR IGNORE INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)')
        .run(8, 'episode-media-cache', now);
    }

    const companyMigrationDone = this.db.prepare('SELECT 1 FROM schema_migrations WHERE version = 9').get() as { 1?: number } | undefined;
    if (!companyMigrationDone) {
      // ---------- migration 9: 制作公司（TMDB production_companies）与播放平台（TMDB networks，仅电视剧） ----------
      const now = new Date().toISOString();
      const cols = this.db.prepare('PRAGMA table_info(items)').all() as Array<Record<string, unknown>>;
      const colNames = new Set(cols.map((c) => String(c.name ?? '')));
      if (!colNames.has('production_companies')) this.db.exec('ALTER TABLE items ADD COLUMN production_companies TEXT');
      if (!colNames.has('networks')) this.db.exec('ALTER TABLE items ADD COLUMN networks TEXT');
      // 电影：NFO <studio> 即制作公司，直接迁移；电视剧旧 <studio> 是合并数据，留待 TMDB 回填
      const movieRows = this.db.prepare("SELECT id, extra_json FROM items WHERE type = 'movie'").all() as Array<{ id?: unknown; extra_json?: unknown }>;
      const updMovie = this.db.prepare('UPDATE items SET production_companies = ?, networks = ? WHERE id = ?');
      for (const row of movieRows) {
        const id = String(row.id ?? '');
        if (!id) continue;
        let studios: string[] = [];
        try {
          const extra = JSON.parse(String(row.extra_json ?? '{}')) as { studios?: unknown };
          if (Array.isArray(extra.studios)) {
            studios = [...new Set(extra.studios.map((x) => String(x ?? '').trim()).filter(Boolean))];
          }
        } catch {
          studios = [];
        }
        updMovie.run(JSON.stringify(studios), '[]', id);
      }
      this.db
        .prepare('INSERT OR IGNORE INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)')
        .run(9, 'item-companies-networks', now);
    }

    const fingerprintMigrationDone = this.db.prepare('SELECT 1 FROM schema_migrations WHERE version = 10').get() as { 1?: number } | undefined;
    if (!fingerprintMigrationDone) {
      // ---------- migration 10: 目录扫描指纹（增量扫描跳过未变动目录） ----------
      const now = new Date().toISOString();
      const cols = this.db.prepare('PRAGMA table_info(items)').all() as Array<Record<string, unknown>>;
      const colNames = new Set(cols.map((c) => String(c.name ?? '')));
      if (!colNames.has('scan_fingerprint')) this.db.exec('ALTER TABLE items ADD COLUMN scan_fingerprint TEXT');
      this.db
        .prepare('INSERT OR IGNORE INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)')
        .run(10, 'item-scan-fingerprint', now);
    }

    const ratingSourcesMigrationDone = this.db.prepare('SELECT 1 FROM schema_migrations WHERE version = 11').get() as { 1?: number } | undefined;
    if (!ratingSourcesMigrationDone) {
      // ---------- migration 11: 独立保存 TMDB / IMDb 评分，分集补 IMDb ID，OMDb 日额度计数 ----------
      const now = new Date().toISOString();
      const itemCols = this.db.prepare('PRAGMA table_info(items)').all() as Array<Record<string, unknown>>;
      const itemColNames = new Set(itemCols.map((c) => String(c.name ?? '')));
      const itemAdd: Array<[string, string]> = [
        ['tmdb_rating', 'REAL'],
        ['tmdb_votes', 'INTEGER'],
        ['imdb_rating', 'REAL'],
        ['imdb_votes', 'INTEGER'],
        ['imdb_checked_at', 'TEXT'],
      ];
      for (const [col, type] of itemAdd) {
        if (!itemColNames.has(col)) this.db.exec('ALTER TABLE items ADD COLUMN ' + col + ' ' + type);
      }
      const epCols = this.db.prepare('PRAGMA table_info(episodes)').all() as Array<Record<string, unknown>>;
      const epColNames = new Set(epCols.map((c) => String(c.name ?? '')));
      const epAdd: Array<[string, string]> = [
        ['imdb_id', 'TEXT'],
        ['tmdb_rating', 'REAL'],
        ['tmdb_votes', 'INTEGER'],
        ['imdb_rating', 'REAL'],
        ['imdb_votes', 'INTEGER'],
        ['imdb_checked_at', 'TEXT'],
      ];
      for (const [col, type] of epAdd) {
        if (!epColNames.has(col)) this.db.exec('ALTER TABLE episodes ADD COLUMN ' + col + ' ' + type);
      }
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS api_usage (
          provider TEXT NOT NULL,
          day TEXT NOT NULL,
          requests INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (provider, day)
        );
      `);
      this.db
        .prepare('INSERT OR IGNORE INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)')
        .run(11, 'rating-sources', now);
    }

    const tvExpectedSeasonsMigrationDone = this.db.prepare('SELECT 1 FROM schema_migrations WHERE version = 12').get() as { 1?: number } | undefined;
    if (!tvExpectedSeasonsMigrationDone) {
      // ---------- migration 12: 电视剧 TMDB 预期季列表（用于标记缺失季） ----------
      const now = new Date().toISOString();
      const cols = this.db.prepare('PRAGMA table_info(items)').all() as Array<Record<string, unknown>>;
      const colNames = new Set(cols.map((c) => String(c.name ?? '')));
      if (!colNames.has('expected_seasons_json')) this.db.exec('ALTER TABLE items ADD COLUMN expected_seasons_json TEXT');
      this.db
        .prepare('INSERT OR IGNORE INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)')
        .run(12, 'tv-expected-seasons', now);
    }

    const clientAuthMigrationDone = this.db.prepare('SELECT 1 FROM schema_migrations WHERE version = 13').get() as { 1?: number } | undefined;
    if (!clientAuthMigrationDone) {
      // ---------- migration 13: 客户端用户 / API Key / 媒体探测缓存 ----------
      const now = new Date().toISOString();
      this.backupBeforeMigration('13');
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS users (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          username TEXT NOT NULL UNIQUE,
          display_name TEXT NOT NULL DEFAULT '',
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'member',
          disabled INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          last_login_at TEXT
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_nocase ON users(username COLLATE NOCASE);
        CREATE TABLE IF NOT EXISTS api_keys (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          prefix TEXT NOT NULL,
          suffix TEXT NOT NULL,
          key_hash TEXT NOT NULL UNIQUE,
          scopes TEXT NOT NULL,
          expires_at TEXT,
          created_at TEXT NOT NULL,
          last_used_at TEXT,
          revoked_at TEXT,
          disabled INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_api_keys_user ON api_keys(user_id);
        CREATE INDEX IF NOT EXISTS idx_api_keys_hash ON api_keys(key_hash);
        CREATE TABLE IF NOT EXISTS media_probe (
          media_kind TEXT NOT NULL,
          media_id TEXT NOT NULL,
          file_path TEXT NOT NULL,
          file_size INTEGER,
          file_mtime INTEGER,
          probe_json TEXT NOT NULL,
          probed_at TEXT NOT NULL,
          PRIMARY KEY (media_kind, media_id)
        );
        CREATE INDEX IF NOT EXISTS idx_media_probe_path ON media_probe(file_path);
      `);
      this.db
        .prepare('INSERT OR IGNORE INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)')
        .run(13, 'client-auth-api-keys-media-probe', now);
    }

    const mediaProbeMigrationDone = this.db.prepare('SELECT 1 FROM schema_migrations WHERE version = 14').get() as { 1?: number } | undefined;
    if (!mediaProbeMigrationDone) {
      const now = new Date().toISOString();
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS media_probe (
          media_kind TEXT NOT NULL,
          media_id TEXT NOT NULL,
          file_path TEXT NOT NULL,
          file_size INTEGER,
          file_mtime INTEGER,
          probe_json TEXT NOT NULL,
          probed_at TEXT NOT NULL,
          PRIMARY KEY (media_kind, media_id)
        );
        CREATE INDEX IF NOT EXISTS idx_media_probe_path ON media_probe(file_path);
      `);
      this.db
        .prepare('INSERT OR IGNORE INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)')
        .run(14, 'media-probe-cache', now);
    }

    const personalDataMigrationDone = this.db.prepare('SELECT 1 FROM schema_migrations WHERE version = 15').get() as { 1?: number } | undefined;
    if (!personalDataMigrationDone) {
      const now = new Date().toISOString();
      this.backupBeforeMigration('15');
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS playback_progress (
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          media_kind TEXT NOT NULL,
          media_id TEXT NOT NULL,
          item_id TEXT NOT NULL,
          episode_id TEXT NOT NULL DEFAULT '',
          position_ms INTEGER NOT NULL DEFAULT 0,
          duration_ms INTEGER NOT NULL DEFAULT 0,
          playing INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (user_id, media_kind, media_id)
        );
        CREATE INDEX IF NOT EXISTS idx_playback_progress_user_updated ON playback_progress(user_id, updated_at DESC);
        CREATE TABLE IF NOT EXISTS user_media_favorites (
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          media_kind TEXT NOT NULL CHECK (media_kind IN ('movie', 'tv')),
          media_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
          created_at TEXT NOT NULL,
          PRIMARY KEY (user_id, media_kind, media_id)
        );
        CREATE INDEX IF NOT EXISTS idx_user_media_favorites_user_kind_created
          ON user_media_favorites(user_id, media_kind, created_at DESC);
      `);
      this.db
        .prepare('INSERT OR IGNORE INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)')
        .run(15, 'user-media-favorites-personal-scopes', now);
    }
  }

  /** 迁移前备份数据库（VACUUM INTO 一致快照），失败时抛出以阻止在未备份情况下迁移 */
  private backupBeforeMigration(label: string): void {
    try {
      const backupDir = path.join(this.dataDir, 'backups', 'db');
      ensureDirSync(backupDir);
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
      let name = 'app-pre-migration' + label + '-' + stamp + '.db';
      let i = 1;
      while (existsSync(path.join(backupDir, name))) {
        name = 'app-pre-migration' + label + '-' + stamp + '-' + i + '.db';
        i++;
      }
      const dest = path.join(backupDir, name);
      this.db.exec("VACUUM INTO '" + dest.replace(/'/g, "''") + "'");
    } catch (e) {
      // 备份失败时不阻断已有迁移机制？此处明确抛出，避免无备份迁移
      throw new Error('迁移前数据库备份失败：' + (e instanceof Error ? e.message : String(e)));
    }
  }

  createOperation(id: string, type: string, itemId: string): void {
    this.db
      .prepare('INSERT INTO operations(id, type, item_id, status, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, type, itemId, 'running', new Date().toISOString());
  }

  setOperationStatus(id: string, status: string, undone = false): void {
    if (undone) {
      this.db
        .prepare('UPDATE operations SET status = ?, undone_at = ? WHERE id = ?')
        .run(status, new Date().toISOString(), id);
    } else {
      this.db.prepare('UPDATE operations SET status = ? WHERE id = ?').run(status, id);
    }
  }

  addStep(operationId: string, action: string, src: string | null, dst: string | null, backupPath: string | null = null): number {
    const info = this.db
      .prepare('INSERT INTO operation_steps(operation_id, action, src, dst, backup_path, status) VALUES (?, ?, ?, ?, ?, ?)')
      .run(operationId, action, src, dst, backupPath, 'done');
    return Number(info.lastInsertRowid);
  }

  markStepUndone(id: number): void {
    this.db.prepare("UPDATE operation_steps SET status = 'undone' WHERE id = ?").run(id);
  }

  addBackup(operationId: string, originalPath: string, backupPath: string): void {
    this.db
      .prepare('INSERT INTO backups(operation_id, original_path, backup_path, created_at) VALUES (?, ?, ?, ?)')
      .run(operationId, originalPath, backupPath, new Date().toISOString());
  }

  supersedeRunning(itemId: string): void {
    this.db
      .prepare("UPDATE operations SET status = 'superseded' WHERE item_id = ? AND status = 'running'")
      .run(itemId);
  }

  latestOperation(itemId: string): OperationRow | null {
    const row = this.db
      .prepare('SELECT * FROM operations WHERE item_id = ? AND undone_at IS NULL ORDER BY created_at DESC LIMIT 1')
      .get(itemId) as OperationRow | undefined;
    return row ?? null;
  }

  steps(operationId: string): OperationStepRow[] {
    return this.db
      .prepare('SELECT * FROM operation_steps WHERE operation_id = ? ORDER BY id ASC')
      .all(operationId) as unknown as OperationStepRow[];
  }

  counts(): { operations: number; steps: number; backups: number } {
    const op = this.db.prepare('SELECT COUNT(*) AS c FROM operations').get() as { c: number };
    const st = this.db.prepare('SELECT COUNT(*) AS c FROM operation_steps').get() as { c: number };
    const bk = this.db.prepare('SELECT COUNT(*) AS c FROM backups').get() as { c: number };
    return { operations: op.c, steps: st.c, backups: bk.c };
  }

  close(): void {
    this.db.close();
  }
}

function ensureDirSync(dir: string): void {
  mkdirSync(dir, { recursive: true });
}
