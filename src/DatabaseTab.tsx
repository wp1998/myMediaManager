import { useMemo, useState } from 'react';
import { tr } from './i18n';
import { apiGet, apiPost, useFetch } from './api';
import { ErrorBox, Loading, formatSize, formatTime } from './components';
import type {
  DatabaseBackupResponse,
  DatabaseInfoData,
  DatabaseTableInfo,
} from './types';

const TABLE_ORDER = [
  'items',
  'episodes',
  'episode_media',
  'genres',
  'item_genres',
  'people',
  'item_people',
  'pending_items',
  'operations',
  'operation_steps',
  'backups',
  'jobs',
  'collections',
  'collection_parts',
  'movie_collection_sync',
  'genre_map',
  'search_fts',
  'schema_migrations',
];

const TABLE_DESCRIPTIONS: Record<string, string> = {
  items: "电影 / 电视剧索引主表",
  episodes: "电视剧分集索引",
  episode_media: "分集视频信息探测缓存",
  genres: "中文规范类型字典",
  item_genres: "影视条目与类型关联",
  people: "演职人员资料（演员 / 导演 / 编剧等）",
  item_people: "影视条目与演职人员关联（角色）",
  pending_items: "待整理 / 异常目录与文件记录",
  operations: "人工写操作审计主表",
  operation_steps: "操作步骤明细（文件级动作）",
  backups: "覆盖前备份记录（原路径与备份路径）",
  jobs: "后台任务（扫描、同步等）",
  collections: "电影系列（TMDB 合集）",
  collection_parts: "系列包含的全部 TMDB 电影条目",
  movie_collection_sync: "每部 TMDB 电影的系列归属同步缓存",
  genre_map: "原类型 → 中文类型映射",
  search_fts: "全文检索 FTS5 虚拟表（电影 / 电视剧 / 分集）",
  schema_migrations: "数据库结构迁移记录",
};

const COLUMN_DESCRIPTIONS: Record<string, Record<string, string>> = {
  schema_migrations: {
    version: "迁移版本号",
    name: "迁移名称",
    applied_at: "应用时间",
  },
  items: {
    id: "条目主键（mv_ / tv_ 前缀）",
    type: "类型：movie / tv",
    title: "标题（中文优先）",
    original_title: "原始标题",
    sort_title: "排序标题",
    year: "年份",
    tmdb_id: 'TMDB ID',
    imdb_id: 'IMDb ID',
    tvdb_id: "TVDB ID（电视剧）",
    rating: "评分（0–10）",
    votes: "评分人数",
    runtime: "时长（分钟）",
    overview: "剧情简介",
    tagline: "宣传语",
    mpaa: "分级",
    premiered: "首映 / 首播日期",
    status: "上映 / 连载状态",
    watched: "是否已看（0 / 1）",
    play_count: "播放次数",
    favorite: "是否收藏（0 / 1）",
    set_id: "旧版合集字段（保留，当前未使用）",
    folder_path: "影视目录绝对路径",
    nfo_path: "NFO 文件路径",
    nfo_hash: "NFO 内容哈希（检测变更）",
    nfo_mtime: "NFO 修改时间戳（秒）",
    state: "状态：ok / missing_artwork / pending / anomaly / ignored",
    extra_json: "扩展元数据 JSON（演员、国家、制片公司、标签、季信息等）",
    poster_path: "封面本地路径",
    fanart_path: "同人画 / 背景图本地路径",
    video_path: "主视频本地路径",
    video_size: "主视频大小（字节）",
    resolution: "分辨率（如 1080p）",
    audio_codec: "音频编码",
    video_codec: "视频编码",
    theme_path: "主题曲本地路径（仅电视剧）",
    episode_count: "分集数量（电视剧）",
    season_count: "季数量（电视剧）",
    episode_pending: "待整理分集数量",
    reason: "待整理 / 异常原因",
    created_at: "首次入库时间",
    updated_at: "最近更新时间",
    folder_created_at: "目录创建时间",
    video_updated_at: "视频文件最近变动时间",
    production_companies: "制作公司名称列表 JSON（TMDB production_companies）",
    networks: "播放平台名称列表 JSON（TMDB networks，仅电视剧）",
  },
  episodes: {
    id: "分集主键（ep_...）",
    show_id: "所属电视剧 items.id",
    season: "季号",
    episode: "集号",
    title: "分集标题",
    original_title: "分集原始标题",
    overview: "分集简介",
    air_date: "播出日期",
    runtime: "时长（分钟）",
    rating: "评分",
    tmdb_id: "TMDB 分集 ID",
    watched: "是否已看（0 / 1）",
    play_count: "播放次数",
    nfo_path: "分集 NFO 路径",
    nfo_hash: "分集 NFO 哈希",
    nfo_mtime: "分集 NFO 修改时间",
    state: "状态：ok / pending",
    video_path: "分集视频路径",
    video_size: "分集视频大小（字节）",
    resolution: "分辨率",
    audio_codec: "音频编码",
    image_path: "分集缩略图路径",
    extra_json: "扩展信息 JSON",
    updated_at: "更新时间",
  },
  episode_media: {
    episode_id: "分集 ID（episodes.id，主键）",
    show_id: "所属电视剧 ID",
    video_path: "探测时的视频路径",
    video_size: "探测时视频大小（字节，校验缓存用）",
    video_mtime: "探测时视频修改时间（毫秒时间戳）",
    media_json: "探测得到的视频信息 JSON（分辨率 / 宽高比 / 编码 / 声道）",
    probed_at: "探测时间",
  },
  genres: {
    id: "类型主键（自增）",
    name: "中文规范类型名（唯一）",
  },
  item_genres: {
    item_id: "影视条目 ID（items.id）",
    genre_id: "类型 ID（genres.id）",
  },
  genre_map: {
    original_name: "原始类型名（主键，如 Drama）",
    name: "中文类型名",
    updated_at: "更新时间",
  },
  people: {
    id: "人物主键（p_...）",
    name: "姓名",
    tmdb_id: "TMDB 人物 ID",
    photo_url: "原始头像 URL（本地缓存于 data/avatars）",
    created_at: "创建时间",
    updated_at: "更新时间",
    biography: "人物简介",
    birthday: "生日",
    deathday: "逝世日期",
    place_of_birth: "出生地",
    gender: "性别代码（TMDB）",
    known_for_department: "知名领域（如 Acting / Directing）",
    also_known_as: "别名列表（JSON）",
    homepage: "个人主页",
    imdb_id: "IMDb 人物 ID",
    popularity: "热度",
    details_updated_at: "详细资料刮削时间",
  },
  item_people: {
    item_id: "影视条目 ID（items.id）",
    person_id: "人物 ID（people.id）",
    role: "角色：actor / director / writer",
    character: "饰演角色名",
    position: "排序位置",
    tmdb_id: "TMDB 人物 ID",
  },
  pending_items: {
    id: "自增主键",
    source_path: "待整理目录 / 文件路径（唯一）",
    guessed_type: "推测类型：movie / tv / episode",
    title: "推测标题",
    year: "推测年份",
    season: "推测季号",
    episode: "推测集号",
    show_hint: "剧名提示",
    confidence: "匹配置信度（0–1）",
    reason: "进入待整理 / 异常的原因",
    status: "状态：pending / anomaly / ignored",
    plan_json: "整理方案 JSON（预留）",
    created_at: "创建时间",
    updated_at: "更新时间",
  },
  jobs: {
    id: "任务 ID",
    type: "任务类型：scan / collections 等",
    status: "状态：running / done / failed",
    phase: "当前阶段说明",
    progress: "当前进度",
    total: "进度总数",
    payload_json: "任务参数 JSON",
    result_json: "任务结果摘要 JSON",
    error: "失败错误信息",
    created_at: "创建时间",
    started_at: "开始时间",
    finished_at: "结束时间",
  },
  operations: {
    id: "操作 ID",
    type: "操作类型（如 manual-rename / manual-rescrape-item / manual-delete）",
    item_id: "关联条目或待整理项标识",
    status: "状态：running / done / failed / superseded",
    created_at: "创建时间",
    undone_at: "撤销时间",
  },
  operation_steps: {
    id: "自增主键",
    operation_id: "所属操作 ID（operations.id）",
    action: "步骤动作（rename / write / delete / backup 等）",
    src: "源路径",
    dst: "目标路径",
    backup_path: "备份路径",
    status: "步骤状态（done / undone）",
  },
  backups: {
    id: "自增主键",
    operation_id: "所属操作 ID（operations.id）",
    original_path: "原始文件路径",
    backup_path: "备份文件路径",
    created_at: "备份时间",
  },
  collections: {
    tmdb_id: "TMDB 合集 ID（主键）",
    name: "系列中文名称",
    overview: "系列简介",
    poster_path: "系列海报本地缓存路径",
    fanart_path: "系列背景图本地缓存路径",
    part_count: "系列包含影片总数",
    updated_at: "更新时间",
    synced_at: "最近同步时间",
  },
  collection_parts: {
    collection_id: "所属系列 ID（collections.tmdb_id）",
    tmdb_movie_id: "该条目 TMDB 电影 ID",
    title: "条目标题",
    original_title: "原始标题",
    release_date: "上映日期",
    year: "上映年份",
    overview: "条目简介",
    poster_path: "条目海报本地缓存路径",
    sort_order: "TMDB 返回顺序",
  },
  movie_collection_sync: {
    tmdb_movie_id: "TMDB 电影 ID（主键）",
    collection_id: "所属系列 ID（可为空）",
    status: "检查状态：ok / no_collection / error",
    error: "最近一次检查错误",
    checked_at: "最近检查时间",
  },
  search_fts: {
    doc_id: "文档 ID（条目 / 分集）",
    doc_type: "文档类型：item / episode",
    parent_id: "所属影视条目 ID",
    title: "标题分词文本",
    original_title: "原始标题分词文本",
    overview: "简介分词文本",
    cast_text: "演职人员分词文本",
    meta_text: "类型 / 国家 / 制片公司 / 标签等元数据分词文本",
  },
};

function bytesLabel(n?: number | null): string {
  if (n == null) return '—';
  if (n === 0) return '0 B';
  return formatSize(n);
}

function backupDownloadUrl(name: string): string {
  return new URL('api/database.php?action=download&name=' + encodeURIComponent(name), document.baseURI).toString();
}

export function DatabaseTab() {
  const dataQuery = useFetch(() => apiGet<DatabaseInfoData>('database.php', { action: 'info' }), []);
  const d = dataQuery.data;
  const [tableFilter, setTableFilter] = useState('');
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupError, setBackupError] = useState('');
  const [backupNotice, setBackupNotice] = useState('');

  const tables = useMemo<DatabaseTableInfo[]>(() => {
    const list = [...(d?.tables || [])];
    const rank = (name: string): number => {
      const i = TABLE_ORDER.indexOf(name);
      return i < 0 ? 999 : i;
    };
    list.sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
    return list;
  }, [d]);

  const filteredTables = useMemo(() => {
    const q = tableFilter.trim().toLowerCase();
    if (!q) return tables;
    return tables.filter((t) => {
      if (t.name.toLowerCase().includes(q)) return true;
      if ((TABLE_DESCRIPTIONS[t.name] || '').toLowerCase().includes(q)) return true;
      return t.columns.some(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          (c.type || '').toLowerCase().includes(q) ||
          (COLUMN_DESCRIPTIONS[t.name]?.[c.name] || '').toLowerCase().includes(q),
      );
    });
  }, [tables, tableFilter]);

  const totalRows = useMemo(() => tables.reduce((sum, t) => sum + (Number(t.row_count) || 0), 0), [tables]);
  const backups = d?.backups || [];
  const migrations = d?.migrations || [];
  const schemaLabel = d?.schema_version != null
    ? 'v' + d.schema_version + (d.schema_name ? ' · ' + d.schema_name : '')
    : '—';

  async function createBackup(): Promise<void> {
    if (backupBusy) return;
    setBackupBusy(true);
    setBackupError('');
    setBackupNotice('');
    try {
      const r = await apiPost<DatabaseBackupResponse>('database.php', {}, { action: 'backup' });
      if (!r.ok || !r.backup || !r.download_url) {
        throw new Error(r.error || tr("数据库备份失败"));
      }
      const href = new URL(r.download_url, document.baseURI).toString();
      setBackupNotice(tr("备份已创建：") + r.backup.name + '（' + bytesLabel(r.backup.size) + tr("），已开始下载。"));
      const a = document.createElement('a');
      a.href = href;
      a.download = r.backup.name;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      dataQuery.reload();
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : String(err));
    } finally {
      setBackupBusy(false);
    }
  }

  if (dataQuery.loading && !d) return <Loading />;
  if (dataQuery.error && !d) return <ErrorBox message={dataQuery.error} onRetry={dataQuery.reload} />;

  return (
    <div className="db-tab">
      <section className="panel">
        <div className="panel-head">
          <h2>{tr("基本信息")}</h2>
          <button type="button" className="btn small" onClick={() => dataQuery.reload()} disabled={dataQuery.loading}>
            {dataQuery.loading ? tr("刷新中...") : tr("刷新")}
          </button>
        </div>
        <dl className="kv db-kv">
          <dt>{tr("数据库版本")}</dt>
          <dd>
            <strong className="db-version">{schemaLabel}</strong>
            {d?.sqlite_version ? <span className="hint"> · SQLite {d.sqlite_version}</span> : null}
            {migrations.length > 0 ? (
              <div className="db-migrations">
                {migrations.map((m) => (
                  <span className="db-migration" key={m.version} title={m.applied_at ? tr("应用时间：") + formatTime(m.applied_at) : ''}>
                    v{m.version} {m.name}
                  </span>
                ))}
              </div>
            ) : null}
          </dd>
          <dt>{tr("路径")}</dt>
          <dd><code>{d?.path || '—'}</code></dd>
          <dt>{tr("大小")}</dt>
          <dd>
            {d && d.size != null ? (
              <>
                <strong>{bytesLabel(d.size)}</strong>
                <span className="hint">（{Number(d.size).toLocaleString()}{tr(" 字节）")}</span>
                {d.wal_size && d.wal_size > 0 ? <span className="hint">{tr(" · WAL 日志 ")}{bytesLabel(d.wal_size)}</span> : null}
              </>
            ) : '—'}
          </dd>
        </dl>
        {d && !d.exists ? <div className="warn-box">{tr("数据库文件尚未生成，请先运行一次扫描。")}</div> : null}
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>{tr("数据表")}</h2>
          <span className="hint">{tr("共 ")}{tables.length}{tr(" 张表 · ")}{totalRows.toLocaleString()}{tr(" 行")}</span>
        </div>
        <div className="db-toolbar">
          <input
            className="input db-search"
            type="search"
            placeholder={tr("搜索表名、字段名或说明")}
            value={tableFilter}
            onChange={(e) => setTableFilter(e.target.value)}
          />
          {tableFilter ? (
            <button type="button" className="btn ghost small" onClick={() => setTableFilter('')}>{tr("清除")}</button>
          ) : null}
        </div>
        {tables.length === 0 ? (
          <div className="hint">{tr("暂无数据表信息。")}</div>
        ) : filteredTables.length === 0 ? (
          <div className="hint">{tr("没有符合条件的表。")}</div>
        ) : (
          <div className="db-table-list">
            {filteredTables.map((t) => (
              <details className="db-table-card" key={t.name}>
                <summary className="db-table-summary">
                  <span className="db-table-name">{t.name}</span>
                  <span className="db-table-desc">{TABLE_DESCRIPTIONS[t.name] ? tr(TABLE_DESCRIPTIONS[t.name]) : '—'}</span>
                  <span className="db-table-meta">{Number(t.row_count).toLocaleString()}{tr(" 行 · ")}{t.columns.length}{tr(" 字段")}</span>
                </summary>
                <div className="db-columns-wrap">
                  <table className="db-columns">
                    <thead>
                      <tr>
                        <th>{tr("字段")}</th>
                        <th>{tr("类型")}</th>
                        <th>{tr("约束")}</th>
                        <th>{tr("说明")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {t.columns.map((c) => {
                        const cons: string[] = [];
                        if (c.pk) cons.push(tr("主键"));
                        if (c.notnull) cons.push('NOT NULL');
                        if (c.default != null) cons.push(tr("默认 ") + c.default);
                        return (
                          <tr key={c.name}>
                            <td><code>{c.name}</code></td>
                            <td>{c.type || '—'}</td>
                            <td>{cons.join(' · ') || '—'}</td>
                            <td>{COLUMN_DESCRIPTIONS[t.name]?.[c.name] ? tr(COLUMN_DESCRIPTIONS[t.name][c.name]) : '—'}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </details>
            ))}
          </div>
        )}
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>{tr("备份")}</h2>
          <span className="hint">{tr("SQLite 一致性快照（VACUUM INTO），不包含媒体文件")}</span>
        </div>
        <div className="db-backup-head">
          <div className="hint">{tr("手动创建 app.db 的备份并下载到本地；备份保存在数据目录 backups/db 下，不影响正在运行的服务与媒体文件。")}</div>
          <button type="button" className="btn primary" onClick={() => void createBackup()} disabled={backupBusy}>
            {backupBusy ? tr("备份中...") : tr("立即备份并下载")}
          </button>
        </div>
        {backupError ? <div className="error-text">{backupError}</div> : null}
        {backupNotice ? (
          <div className="notice-box">
            <span>{backupNotice}</span>
            <button type="button" className="btn ghost small" onClick={() => setBackupNotice('')}>{tr("关闭")}</button>
          </div>
        ) : null}
        {d?.backup_dir ? (
          <div className="hint db-backup-dir">{tr("备份目录：")}<code>{d.backup_dir}</code></div>
        ) : null}
        {backups.length === 0 ? (
          <div className="hint">{tr("暂无备份文件。")}</div>
        ) : (
          <div className="db-backup-list-wrap">
            <table className="db-backup-table">
              <thead>
                <tr>
                  <th>{tr("文件名")}</th>
                  <th>{tr("大小")}</th>
                  <th>{tr("备份时间")}</th>
                  <th>{tr("操作")}</th>
                </tr>
              </thead>
              <tbody>
                {backups.map((b) => (
                  <tr key={b.name}>
                    <td><code>{b.name}</code></td>
                    <td>{bytesLabel(b.size)}</td>
                    <td>{b.mtime ? formatTime(b.mtime) : '—'}</td>
                    <td>
                      <a className="btn small" href={backupDownloadUrl(b.name)} download={b.name}>{tr("下载")}</a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
