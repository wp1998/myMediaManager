export type CheckStatus = 'pass' | 'fail' | 'warn' | 'skip';

export interface Check {
  id: string;
  group: string;
  name: string;
  status: CheckStatus;
  detail: string;
}

export type GenreMappingSource = 'builtin' | 'overridden' | 'custom';

export interface GenreMappingItem {
  original: string;
  name: string;
  defaultName: string | null;
  source: GenreMappingSource;
  updatedAt: string | null;
}

export interface GenreLibraryItem {
  name: string;
  count: number;
  movieCount: number;
  tvCount: number;
}

export interface GenreManageStats {
  mappingCount: number;
  defaultCount: number;
  builtinCount: number;
  overriddenCount: number;
  customCount: number;
  mappedNameCount: number;
  libraryTypeCount: number;
}

export interface GenreManageData {
  ok: boolean;
  action?: string;
  initialized?: boolean;
  error?: string;
  code?: string;
  mappings?: GenreMappingItem[];
  genres?: GenreLibraryItem[];
  stats?: GenreManageStats;
}

export interface DatabaseColumnInfo {
  name: string;
  type: string;
  notnull: boolean;
  default: string | null;
  pk: boolean;
}

export interface DatabaseTableInfo {
  name: string;
  row_count: number;
  columns: DatabaseColumnInfo[];
}

export interface DatabaseMigration {
  version: number;
  name: string;
  applied_at: string | null;
}

export interface DatabaseBackupInfo {
  name: string;
  size: number;
  mtime: string | null;
}

export interface DatabaseInfoData {
  ok: boolean;
  initialized?: boolean;
  exists?: boolean;
  path?: string;
  size?: number;
  wal_size?: number;
  total_size?: number;
  sqlite_version?: string | null;
  schema_version?: number | null;
  schema_name?: string | null;
  migrations?: DatabaseMigration[];
  tables?: DatabaseTableInfo[];
  backups?: DatabaseBackupInfo[];
  backup_dir?: string | null;
  error?: string;
  code?: string;
}

export interface DatabaseBackupResponse {
  ok: boolean;
  backup?: { name: string; size: number; created_at?: string };
  download_url?: string;
  error?: string;
  code?: string;
}

export interface CacheInfo {
  dir: string;
  exists: boolean;
  files: number;
  size: number;
}

export interface SiteInfo {
  title: string;
  subtitle: string;
  intro: string;
  footer: string;
}

export interface SiteResponse {
  ok: boolean;
  site?: SiteInfo;
}

export interface SettingsResponse {
  ok: boolean;
  settings: SettingsInfo;
  cache?: CacheInfo;
  site?: SiteInfo;
}

export interface SettingsInfo {
  tmdb_key_set: boolean;
  tmdb_key_len: number;
  omdb_key_set: boolean;
  omdb_key_len: number;
  jellyfin_url: string;
  jellyfin_key_set: boolean;
  roots: { movie: string; tv: string };
  media_roots?: { movie: string[]; tv: string[] };
  node_bin: string;
  probe_file: string;
  site_title?: string;
  site_subtitle?: string;
  site_intro?: string;
  site_footer?: string;
}

export interface ProbeData {
  ok: boolean;
  error?: string;
  checks?: Check[];
  summary?: Record<string, number>;
  php?: Record<string, unknown>;
  engine?: Record<string, unknown> | null;
  settings?: SettingsInfo;
}

export type MediaType = 'movie' | 'tv';
export type ItemState = 'ok' | 'missing_artwork';

export interface Credit {
  name: string;
  role?: string;
  tmdbid?: string;
  thumb?: string;
}

export interface PersonCredit {
  person_id: string;
  name: string;
  role: 'actor' | 'director' | 'writer' | string;
  character?: string | null;
  tmdb_id?: string | null;
  photo_url?: string | null;
}

export interface PersonRole {
  role: string;
  character?: string | null;
}

export interface PersonCreditItem {
  id: string;
  type: MediaType;
  title: string;
  original_title?: string | null;
  year?: number | null;
  rating?: number | null;
  votes?: number | null;
  tmdb_rating?: number | null;
  tmdb_votes?: number | null;
  imdb_rating?: number | null;
  imdb_votes?: number | null;
  watched?: number;
  state: ItemState;
  has_poster: boolean;
  poster_path?: string | null;
  episode_count?: number;
  season_count?: number;
  resolution?: string | null;
  roles: PersonRole[];
}

export interface PersonData {
  ok: boolean;
  person: {
    id: string;
    name: string;
    tmdb_id?: string | null;
    photo_url?: string | null;
    movie_count: number;
    tv_count: number;
    biography?: string | null;
    birthday?: string | null;
    deathday?: string | null;
    place_of_birth?: string | null;
    gender?: number | null;
    known_for_department?: string | null;
    also_known_as?: string[];
    homepage?: string | null;
    imdb_id?: string | null;
    popularity?: number | null;
    details_updated_at?: string | null;
  };
  movies: PersonCreditItem[];
  tv: PersonCreditItem[];
}

export interface SeasonInfo {
  season: number;
  dir: string;
  episodes: number;
  poster_path?: string | null;
  file_count?: number;
  video_size?: number;
  total_size?: number;
  files?: FileInfo[];
}

export interface FileInfo {
  name: string;
  size: number;
}

export interface ItemExtra {
  cast?: Credit[];
  directors?: string[];
  writers?: string[];
  countries?: string[];
  studios?: string[];
  tags?: string[];
  set_name?: string;
  seasons?: SeasonInfo[];
  files?: Array<FileInfo | string>;
  warnings?: string[];
}

export interface ItemSummary {
  id: string;
  type: MediaType;
  title: string;
  original_title?: string | null;
  year?: number | null;
  rating?: number | null;
  votes?: number | null;
  tmdb_rating?: number | null;
  tmdb_votes?: number | null;
  imdb_rating?: number | null;
  imdb_votes?: number | null;
  expected_season_count?: number;
  missing_season_count?: number;
  state: ItemState;
  has_poster: boolean;
  poster_path?: string | null;
  episode_count?: number;
  season_count?: number;
  episode_pending?: number;
  resolution?: string | null;
  video_size?: number | null;
  folder_path?: string;
  watched?: number;
  created_at?: string;
  updated_at?: string;
  folder_created_at?: string | null;
  video_updated_at?: string | null;
  genres: string[];
}

export interface MediaInfo {
  resolution: string | null;
  aspect: string | null;
  video_codec: string | null;
  audio_codec: string | null;
  channels: number | null;
}

export interface ItemCollectionInfo {
  id: number;
  name: string;
  total_parts: number;
  missing_parts: number;
}

export interface ExpectedSeason {
  season: number;
  name: string;
  episode_count: number | null;
  air_date: string | null;
}

export interface ItemDetail extends ItemSummary {
  sort_title?: string | null;
  collection?: ItemCollectionInfo | null;
  expected_seasons?: ExpectedSeason[];
  missing_seasons?: ExpectedSeason[];
  missing_season_count?: number;
  tmdb_id?: string | null;
  imdb_id?: string | null;
  tvdb_id?: string | null;
  runtime?: number | null;
  overview?: string | null;
  tagline?: string | null;
  mpaa?: string | null;
  premiered?: string | null;
  status?: string | null;
  play_count?: number;
  set_id?: string | null;
  nfo_path?: string | null;
  nfo_mtime?: number | null;
  fanart_path?: string | null;
  has_fanart: boolean;
  video_path?: string | null;
  audio_codec?: string | null;
  video_codec?: string | null;
  theme_path?: string | null;
  reason?: string | null;
  media_info?: MediaInfo | null;
  credits?: PersonCredit[];
  production_companies?: string[];
  networks?: string[];
  extra: ItemExtra;
}

export interface Episode {
  id: string;
  season: number | null;
  episode: number | null;
  title: string;
  original_title: string;
  overview: string;
  air_date: string;
  runtime: number | null;
  rating: number | null;
  imdb_id?: string | null;
  tmdb_rating?: number | null;
  tmdb_votes?: number | null;
  imdb_rating?: number | null;
  imdb_votes?: number | null;
  watched: number;
  play_count: number;
  state: 'ok' | 'pending';
  resolution: string | null;
  video_path: string | null;
  video_size: number | null;
  image_path?: string | null;
  has_image: boolean;
  media_info?: MediaInfo | null;
}

export interface EpisodeCandidate {
  season: number;
  episode: number;
  name: string;
  original_name: string;
  air_date: string;
  overview: string;
  runtime: number | null;
  rating: number | null;
  votes: number | null;
}

export interface EpisodeCandidatesData {
  ok: boolean;
  action?: string;
  itemId?: string;
  tmdbId?: string;
  showTitle?: string;
  seasonCount?: number;
  episodes?: EpisodeCandidate[];
  warnings?: string[];
  error?: string;
  code?: string;
}

export interface DirTreeFile {
  type: 'file';
  name: string;
  size: number;
}

export interface DirTreeDir {
  type: 'dir';
  name: string;
  size: number;
  files: number;
  dirs: number;
  children: Array<DirTreeDir | DirTreeFile>;
}

export interface TreeData {
  ok: boolean;
  id: string;
  folder_path: string;
  summary: { dirs: number; files: number; total_size: number };
  tree: DirTreeDir;
}

export interface NfoData {
  ok: boolean;
  id: string;
  path: string;
  size: number;
  content: string;
}


export interface PendingEpisodeGroupMember {
  id: number;
  season: number | null;
  episode: number | null;
  title: string;
  source_path: string;
}

export interface PendingItem {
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
  status: 'pending' | 'anomaly' | 'ignored';
  kind?: 'dir' | 'file' | 'missing';
  tv_show_dir?: string | null;
  tv_show_title?: string | null;
  tv_show_year?: number | null;
  tv_season?: number | null;
  tv_season_dir?: string | null;
  tv_season_ok_count?: number;
  tv_group_mode?: 'new_season' | 'existing_season' | 'episode';
  tv_group_key?: string | null;
  tv_group_count?: number;
  tv_group_members?: PendingEpisodeGroupMember[];
  created_at?: string;
  updated_at?: string;
}

export interface ScanSummary {
  ok: boolean;
  jobId: string;
  durationMs: number;
  movies: { total: number; ok: number; missing_artwork: number; pending: number; anomaly: number; unchanged?: number };
  tv: { shows: number; ok: number; missing_artwork: number; episodes: number; episodes_pending: number; pending: number; anomaly: number; unchanged?: number };
  pending: number;
  anomalies: number;
  genres: number;
  fts: number;
  error?: string;
}

export interface Job {
  id: string;
  type: string;
  status: 'running' | 'done' | 'failed' | string;
  phase: string | null;
  progress: number;
  total: number;
  error?: string | null;
  created_at: string;
  started_at?: string | null;
  finished_at?: string | null;
  result?: ScanSummary | null;
}

export interface ImdbSyncResult {
  ok: boolean;
  jobId: string;
  processed: number;
  total: number;
  updatedItems: number;
  updatedEpisodes: number;
  notFoundItems: number;
  notFoundEpisodes: number;
  failed: number;
  requestsThisRun: number;
  todayUsed: number;
  dailyLimit: number;
  quotaReached: boolean;
  stopped: boolean;
  remainingItems: number;
  remainingEpisodes: number;
  error?: string;
}

export interface ImdbSyncJob {
  id: string;
  type: string;
  status: string;
  phase: string | null;
  progress: number;
  total: number;
  error?: string | null;
  created_at: string;
  started_at?: string | null;
  finished_at?: string | null;
  result?: ImdbSyncResult | null;
}

export interface ImdbCountsGroup {
  total: number;
  imdb: number;
  tmdb: number;
  pending: number;
  no_rating: number;
  /** 仅分集：缺少季号或集号、不参与同步的条目数 */
  ineligible?: number;
}

export interface ImdbSummaryResponse {
  ok: boolean;
  has_key: boolean;
  daily_limit: number;
  today_used: number;
  remaining_today: number;
  counts: {
    movies: ImdbCountsGroup;
    tv: ImdbCountsGroup;
    episodes: ImdbCountsGroup;
    items_pending: number;
    total_pending: number;
  } | null;
  job: ImdbSyncJob | null;
  running: boolean;
}

export interface ImdbTestResponse {
  ok: boolean;
  result?: {
    title: string;
    year: string;
    imdb_id: string;
    rating: string;
    votes: string;
  };
}

export interface CollectionStats {
  collections: number;
  incomplete: number;
  complete: number;
  missingParts: number;
  missingUnreleased: number;
  classifiedMovies: number;
  moviesTotal: number;
  unclassifiedMovies: number;
  moviesWithoutTmdb: number;
}

export interface CollectionSummary {
  id: number;
  name: string;
  overview?: string | null;
  poster_path?: string | null;
  fanart_path?: string | null;
  total_parts: number;
  present_count: number;
  missing_count: number;
  missing_unreleased: number;
  first_year?: number | null;
  last_year?: number | null;
  updated_at?: string | null;
  synced_at?: string | null;
}

export interface CollectionListData {
  ok: boolean;
  initialized?: boolean;
  synced?: boolean;
  last_sync_at?: string | null;
  stats?: CollectionStats;
  q?: string;
  filter?: string;
  collections?: CollectionSummary[];
  error?: string;
}

export interface CollectionPart {
  tmdb_movie_id: number;
  title: string;
  original_title?: string | null;
  release_date?: string | null;
  year?: number | null;
  overview?: string | null;
  poster_path?: string | null;
  in_library: boolean;
  missing: boolean;
  unreleased: boolean;
  item_id?: string | null;
  item_count?: number;
  item_state?: string | null;
  item_resolution?: string | null;
  item_watched?: number;
  library_title?: string | null;
}

export interface CollectionDetailData {
  ok: boolean;
  collection?: CollectionSummary;
  parts?: CollectionPart[];
  error?: string;
  code?: string;
}

export interface StatsData {
  ok: boolean;
  initialized?: boolean;
  movies?: { total: number; ok: number; missing_artwork: number; size: number };
  tv?: { shows: number; ok: number; missing_artwork: number; episodes: number; episodes_pending: number; size: number };
  pending?: { pending: number; anomaly: number; ignored: number };
  pending_by_type?: Record<string, Record<string, number>>;
  recent?: ItemSummary[];
  genres?: Array<{ name: string; count: number }>;
  lastScan?: Job | null;
}

export interface ListData {
  ok: boolean;
  initialized?: boolean;
  total: number;
  page: number;
  pageSize: number;
  items: ItemSummary[];
}

export interface FacetsData {
  ok: boolean;
  initialized?: boolean;
  genres: Array<{ name: string; count: number }>;
  years: Array<{ year: number; count: number }>;
  states: Record<string, number>;
  orgs: Array<{ name: string; count: number }>;
  seasonFilters?: { missing: number; complete: number; unknown: number };
}

export interface ItemData {
  ok: boolean;
  item: ItemDetail;
  episodes: Episode[];
}

export interface PendingData {
  ok: boolean;
  initialized?: boolean;
  total: number;
  items: PendingItem[];
  summary: { pending: number; anomaly: number };
}

export interface SuggestItem {
  id: string;
  type: 'movie' | 'tv';
  title: string;
  original_title?: string | null;
  year?: number | null;
  poster_path?: string | null;
  resolution?: string | null;
  state?: string;
  folder_name?: string;
}

export interface SuggestData {
  ok: boolean;
  items: SuggestItem[];
}

export interface SearchEpisode {
  id: string;
  show_id: string;
  show_title: string;
  show_year: number | null;
  show_has_poster: boolean;
  season: number | null;
  episode: number | null;
  title: string;
  original_title: string;
  air_date: string;
  runtime: number | null;
  rating: number | null;
  tmdb_rating?: number | null;
  tmdb_votes?: number | null;
  imdb_rating?: number | null;
  imdb_votes?: number | null;
  state: string;
  resolution: string | null;
  has_image: boolean;
  overview: string;
}

export interface SearchData {
  ok: boolean;
  initialized?: boolean;
  query: string;
  match: string;
  total: number;
  items: ItemSummary[];
  episodes: SearchEpisode[];
  error?: string;
}

export type ManagedEntryKind = 'file' | 'dir' | 'other';

export interface ManagedEntry {
  rel: string;
  name: string;
  parent: string;
  kind: ManagedEntryKind;
  size: number;
  editable: boolean;
  deletable?: boolean;
}

export interface PendingInspectData {
  ok: boolean;
  action?: string;
  error?: string;
  code?: string;
  item?: PendingItem;
  targetKind?: 'dir' | 'file';
  rootKind?: 'movie' | 'tv';
  rootDirName?: string;
  canRenameDir?: boolean;
  canRebuildNfo?: boolean;
  canDeleteDir?: boolean;
  indexedInDir?: number;
  entries?: ManagedEntry[];
  totals?: { files: number; dirs: number; size: number };
  hasVideo?: boolean;
  truncated?: boolean;
  suggestedDirName?: string;
  suggestedNames?: Record<string, string>;
  suggestedResolution?: string | null;
  suggestedAudioCodec?: string | null;
  suggestionError?: string;
}

export interface ItemDeleteInfoData {
  ok: boolean;
  action?: string;
  error?: string;
  code?: string;
  item?: { id: string; type: 'movie' | 'tv'; title: string; year: number | null };
  dir?: string;
  root?: string;
  dirName?: string;
  expectedConfirm?: string;
  canDelete?: boolean;
  reason?: string | null;
  counts?: { files: number; dirs: number; size: number; episodes: number; people: number; genres: number };
  collection?: { id: number; name: string } | null;
  hasVideo?: boolean;
  truncated?: boolean;
}

export interface SeasonDeleteInfoData {
  ok: boolean;
  action?: string;
  error?: string;
  code?: string;
  item?: { id: string; type: 'movie' | 'tv'; title: string; year: number | null };
  season?: number;
  seasonLabel?: string;
  dir?: string;
  showDir?: string;
  dirName?: string;
  expectedConfirm?: string;
  canDelete?: boolean;
  reason?: string | null;
  counts?: { files: number; dirs: number; size: number; episodes: number; pending: number; media: number };
  hasVideo?: boolean;
  truncated?: boolean;
}

export interface ImageCandidate {
  file_path: string;
  preview_url: string;
  width?: number | null;
  height?: number | null;
  aspect_ratio?: number | null;
  language?: string;
  vote_average?: number;
}

export interface LocalImageCandidate {
  name: string;
  path: string;
  size: number;
}

export interface ImageCandidatesData {
  ok: boolean;
  action?: string;
  itemId?: string;
  mediaType?: 'movie' | 'tv';
  kind?: 'poster' | 'fanart' | 'season_poster' | 'episode_image';
  tmdbId?: string | null;
  title?: string;
  season?: number;
  episodeId?: string;
  episodeNumber?: number;
  destName?: string;
  currentPath?: string | null;
  candidates: ImageCandidate[];
  local: LocalImageCandidate[];
  warning?: string;
  error?: string;
  code?: string;
}

export interface ExistingLibraryItem {
  id: string;
  title: string | null;
  year: number | null;
  folder_path: string;
  resolution?: string | null;
  state?: string | null;
}

export interface TmdbCandidate {
  id: number;
  title: string;
  original_title: string;
  year: number | null;
  overview?: string;
  vote_average?: number | null;
  poster_path?: string | null;
  score?: number;
  in_library?: boolean;
  existing_items?: ExistingLibraryItem[];
}

export interface TmdbSearchData {
  ok: boolean;
  action?: string;
  error?: string;
  code?: string;
  mediaType?: 'movie' | 'tv';
  query?: string;
  year?: number | null;
  candidates?: TmdbCandidate[];
}

export interface ManageResult {
  ok: boolean;
  action?: string;
  error?: string;
  code?: string;
  operationId?: string;
  sourcePath?: string;
  newRoot?: string;
  dirName?: string;
  nfoPath?: string | null;
  nfoUpdated?: boolean;
  backupPath?: string | null;
  updatedParts?: string[];
  missingImages?: string[];
  deletedPath?: string;
  themePath?: string;
  themeName?: string;
  tvdbId?: string;
  itemId?: string;
  itemType?: string;
  title?: string;
  episodesDeleted?: number;
  pendingDeleted?: number;
  season?: number;
  seasonLabel?: string;
  seasonDirName?: string;
  prunedCollections?: number;
  source?: string;
  mediaType?: 'movie' | 'tv';
  tmdb?: { id: number; title: string; originalTitle?: string; year: number | null; mediaType?: string };
  renamed?: Array<{ from: string; to: string }>;
  deleted?: Array<{ rel: string; path: string }>;
  refresh?: { ok?: boolean; error?: string; refreshed?: Array<{ path: string; kind: string; itemId: string | null }> };
  nfoRebuild?: { ok?: boolean; error?: string; code?: string; nfoPath?: string; tmdb?: { id: number; title: string } };
  images?: { downloaded?: string[]; failed?: string[] };
  tvCase?: number;
  tvCaseLabel?: string;
  episodeNfos?: string[];
}

export type LogCategory = 'add' | 'modify' | 'delete';

export interface LogEntry {
  id: number;
  operation_id: string;
  operation_type: string;
  operation_type_label: string;
  operation_status: string;
  undone_at?: string | null;
  item_id?: string | null;
  action: string;
  action_label: string;
  category: LogCategory;
  src?: string | null;
  dst?: string | null;
  backup_path?: string | null;
  step_status: string;
  created_at: string;
}

export interface LogsData {
  ok: boolean;
  initialized?: boolean;
  total: number;
  page: number;
  pageSize: number;
  pages: number;
  counts: { all: number; add: number; modify: number; delete: number };
  items: LogEntry[];
}

export type UserRole = 'admin' | 'member';

export interface AccountUser {
  id: number;
  username: string;
  display_name: string;
  role: UserRole | string;
  disabled?: boolean;
  created_at?: string;
  updated_at?: string;
  last_login_at?: string | null;
  key_count?: number;
  active_key_count?: number;
}

export interface ApiKeyRecord {
  id: number;
  user_id: number;
  name: string;
  prefix: string;
  suffix: string;
  masked: string;
  scopes: string[];
  expires_at: string | null;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  disabled: boolean;
  status: 'active' | 'expired' | 'revoked' | 'disabled' | 'user_disabled' | string;
  username?: string;
  display_name?: string;
  user_role?: string;
  user_disabled?: boolean;
}

export interface AccountOverview {
  ok: boolean;
  user: AccountUser;
  keys: ApiKeyRecord[];
  scopes: Record<string, string>;
}

export interface PlaybackProgressItem {
  kind: 'movie' | 'tv' | string;
  media_id: string;
  item_id: string;
  episode_id?: string;
  title: string;
  episode_title?: string;
  season?: number;
  episode?: number;
  poster_path?: string;
  fanart_path?: string;
  year?: number;
  runtime?: number;
  image_path?: string;
  position_ms: number;
  duration_ms: number;
  playing: boolean;
  updated_at: string;
}

export interface MediaFavoriteItem {
  id: string;
  type: 'movie' | 'tv' | string;
  title: string;
  original_title?: string;
  year?: number | null;
  rating?: number | null;
  poster_path?: string;
  favorite: boolean;
  created_at: string;
}

export interface UsersAdminData {
  ok: boolean;
  users: AccountUser[];
  keys: ApiKeyRecord[];
  scopes: Record<string, string>;
  current_user_id: number;
}
