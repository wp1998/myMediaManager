import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ApiError, apiGet, apiPost, apiUpload, imageUrl, useFetch, videoUrl } from './api';
import { EmptyState, ErrorBox, Loading, episodeCode, formatRating, formatSize } from './components';
import { FileTypeIcon, FolderTypeIcon } from './DetailShared';
import { parseSeasonDirName } from './seasonDir';
import type {
  Episode,
  EpisodeCandidate,
  EpisodeCandidatesData,
  ImageCandidatesData,
  ItemDeleteInfoData,
  ManageResult,
  ManagedEntry,
  PendingInspectData,
  PendingItem,
  SeasonDeleteInfoData,
  TmdbCandidate,
  TmdbSearchData,
} from './types';

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function Modal({
  title,
  subtitle,
  onClose,
  children,
  wide,
  bodyClass,
  closeDisabled,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
  wide?: boolean;
  bodyClass?: string;
  closeDisabled?: boolean;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !closeDisabled) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, closeDisabled]);
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !closeDisabled) onClose();
      }}
    >
      <div className={'modal' + (wide ? ' wide' : '')} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <div className="modal-head-text">
            <h2>{title}</h2>
            {subtitle ? <div className="modal-sub">{subtitle}</div> : null}
          </div>
          <button className="btn ghost modal-close" onClick={onClose} aria-label="关闭" disabled={closeDisabled}>✕</button>
        </div>
        <div className={'modal-body' + (bodyClass ? ' ' + bodyClass : '')}>{children}</div>
      </div>
    </div>
  );
}

export function VideoPlayerDialog({ id, episodeId, title, onClose }: { id: string; episodeId?: string; title: string; onClose: () => void }) {
  const [error, setError] = useState('');
  return (
    <Modal title={'在线播放 · ' + title} onClose={onClose} wide bodyClass="video-modal-body">
      <div className="video-player-wrap">
        <video
          className="video-player"
          controls
          autoPlay
          playsInline
          preload="metadata"
          src={videoUrl(id, episodeId)}
          onError={() => setError('视频无法播放：文件可能不存在，或浏览器不支持该视频/音频编码。')}
        >
          当前浏览器不支持 HTML5 视频播放。
        </video>
      </div>
      {error ? (
        <div className="error-text">{error}</div>
      ) : (
        <div className="hint video-player-hint">在线播放仅对登录用户开放；AC3 / DTS 等浏览器不支持的音频会自动转为 AAC 播放，视频编码不兼容时可能无法播放。</div>
      )}
    </Modal>
  );
}

function extOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i) : '';
}

export function RenameDialog({
  item,
  onClose,
  onDone,
}: {
  item: PendingItem;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const inspect = useFetch(
    () => apiGet<PendingInspectData>('manage.php', { action: 'inspect', id: item.id }),
    [item.id],
  );
  const data = inspect.data;
  const entries = data?.entries || [];
  const [dirName, setDirName] = useState('');
  const [names, setNames] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [deletes, setDeletes] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (!data) return;
    setDirName(data.rootDirName || '');
    const m: Record<string, string> = {};
    for (const e of data.entries || []) m[e.rel] = e.name;
    setNames(m);
    setDeletes(new Set());
    setError('');
  }, [data]);

  const groups = useMemo(() => {
    const map = new Map<string, ManagedEntry[]>();
    for (const e of entries) {
      const k = e.parent || '';
      const arr = map.get(k) || [];
      arr.push(e);
      map.set(k, arr);
    }
    return Array.from(map.entries());
  }, [entries]);

  const changedEntries = entries.filter((e) => e.editable && !deletes.has(e.rel) && (names[e.rel] ?? e.name) !== e.name);
  const dirChanged = !!(data?.canRenameDir && data.rootDirName !== undefined && dirName !== data.rootDirName);
  const dirty = changedEntries.length > 0 || dirChanged || deletes.size > 0;

  function toggleDelete(rel: string): void {
    setError('');
    setDeletes((prev) => {
      const next = new Set(prev);
      if (next.has(rel)) {
        next.delete(rel);
      } else {
        next.add(rel);
      }
      return next;
    });
  }

  function applySuggestion() {
    if (!data) return;
    const title = (item.title || '').trim();
    const year = item.year || null;
    if (!title || !year) {
      setError('缺少片名或年份，无法自动填充，请手动输入。');
      return;
    }
    const base = title + ' (' + year + ')';
    const nextDir = data.suggestedDirName || base;
    if (data.canRenameDir) setDirName(nextDir);
    if (item.guessed_type !== 'movie') {
      setError('');
      return;
    }
    const suggested = data.suggestedNames || {};
    const keys = Object.keys(suggested);
    if (keys.length === 0) {
      setError(data.suggestionError || '无法自动生成电影视频规范文件名，请手动填写。');
      return;
    }
    let changed = false;
    for (const k of keys) {
      if ((names[k] ?? '') !== suggested[k]) changed = true;
    }
    const dirWillChange = !!(data.canRenameDir && data.rootDirName !== undefined && nextDir !== data.rootDirName);
    setNames((prev) => ({ ...prev, ...suggested }));
    if (!changed && !dirWillChange) {
      setError(data.suggestionError || '当前名称已符合规范，无需修改。');
    } else {
      setError('');
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!dirty || busy) return;
    for (const en of changedEntries) {
      const v = names[en.rel] ?? en.name;
      if (v.trim() === '' || /[\\/]/.test(v)) {
        setError('新名称不能为空，且不能包含路径分隔符：' + en.name);
        return;
      }
    }
    if (dirChanged && (dirName.trim() === '' || /[\\/]/.test(dirName))) {
      setError('目录名不能为空，且不能包含路径分隔符');
      return;
    }
    if (deletes.size > 0) {
      const ok = window.confirm(
        '将永久删除以下 ' + deletes.size + ' 个白名单之外的文件（不可恢复，操作会记录到系统日志）：\n' +
          Array.from(deletes).join('\n') +
          '\n\n确认继续？',
      );
      if (!ok) return;
    }
    setBusy(true);
    setError('');
    try {
      const body: Record<string, unknown> = { action: 'rename', id: item.id };
      if (dirChanged) body.dirName = dirName;
      if (changedEntries.length > 0) {
        body.renames = changedEntries.map((en) => ({ from: en.rel, to: names[en.rel] }));
      }
      if (deletes.size > 0) body.deletes = Array.from(deletes);
      const r = await apiPost<ManageResult>('manage.php', body);
      const count = (r.renamed || []).length;
      const deletedCount = (r.deleted || []).length;
      const parts: string[] = [];
      if (count > 0) parts.push('已重命名 ' + count + ' 项');
      if (deletedCount > 0) parts.push('已删除 ' + deletedCount + ' 个白名单外文件');
      if (r.nfoRebuild?.ok) parts.push('已自动重建 NFO');
      else if (r.nfoRebuild && r.nfoRebuild.ok === false) parts.push('自动重建 NFO 失败：' + (r.nfoRebuild.error || '未知错误'));
      if (parts.length === 0) parts.push('操作已完成');
      onDone(parts.join('，') + (r.sourcePath ? '，当前路径：' + r.sourcePath : ''));
    } catch (err) {
      setError(msg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="重命名目录与文件" subtitle={item.source_path} onClose={onClose} wide>
      {inspect.error && !data ? <ErrorBox message={inspect.error} onRetry={inspect.reload} /> : null}
      {inspect.loading && !data ? <Loading text="读取目录内容..." /> : null}
      {data ? (
        <form className="manage-form" onSubmit={submit}>
          {data.truncated ? (
            <div className="warn-box">目录条目较多，仅列出前 {entries.length} 项；仍可重命名目录本身或已列出的条目。</div>
          ) : null}
          <div className="rename-section">
            <div className="rename-section-head">
              <div>
                <strong>目录</strong>
                <span className="hint">
                  {' '}· {data.rootKind === 'movie' ? '电影库' : '电视剧库'} · {data.totals?.files || 0} 个文件 · {formatSize(data.totals?.size)}
                </span>
              </div>
              {data.canRenameDir && (item.guessed_type === 'movie' || item.guessed_type === 'tv') ? (
                <button type="button" className="btn small" onClick={applySuggestion} disabled={busy}>
                  {item.guessed_type === 'movie' ? '按规范填充建议' : '按「剧名 (年份)」填充'}
                </button>
              ) : null}
            </div>
            {data.canRenameDir ? (
              <label className="rename-root-row">
                <span className="field-label">目录名</span>
                <input
                  className="input"
                  value={dirName}
                  onChange={(e) => setDirName(e.target.value)}
                  disabled={busy}
                  spellCheck={false}
                />
              </label>
            ) : (
              <div className="hint">待整理项是文件，不能重命名所在目录「{data.rootDirName}」。</div>
            )}
            {dirChanged ? <div className="hint">原目录名：{data.rootDirName}</div> : null}
          </div>

          {groups.length > 0 ? (
            <div className="rename-list">
              {groups.map(([parent, list]) => (
                <div className="rename-group" key={parent || '__root__'}>
                  <div className="rename-group-head">
                    {parent === '' ? (data.targetKind === 'file' ? '同目录文件' : '目录内文件 / 子目录') : parent + '/'}
                  </div>
                  {list.map((en) => {
                    const val = names[en.rel] ?? en.name;
                    const markedDelete = deletes.has(en.rel);
                    const changed = !markedDelete && val !== en.name;
                    const canDelete = en.kind === 'file' && !!en.deletable;
                    return (
                      <div className={'rename-row' + (changed ? ' changed' : '') + (markedDelete ? ' deleting' : '')} key={en.rel}>
                        <span className="rename-kind-icon" title={en.kind === 'dir' ? '目录' : en.kind === 'file' ? '文件' : '其他'}>
                          {en.kind === 'dir' ? <FolderTypeIcon open={false} /> : <FileTypeIcon name={en.name} />}
                        </span>
                        <div className="rename-field">
                          <input
                            className="input rename-input"
                            value={val}
                            onChange={(e) => setNames((prev) => ({ ...prev, [en.rel]: e.target.value }))}
                            disabled={busy || !en.editable || markedDelete}
                            spellCheck={false}
                            aria-label={'重命名 ' + en.rel}
                          />
                          {markedDelete ? (
                            <div className="rename-origin danger-text">白名单之外的文件，将被永久删除（不可恢复）</div>
                          ) : changed ? (
                            <div className="rename-origin">原名：{en.rel}</div>
                          ) : null}
                        </div>
                        <span className="rename-meta">{en.kind === 'file' ? formatSize(en.size) : en.kind === 'dir' ? '子目录' : ''}</span>
                        <div className="rename-actions">
                          {changed ? (
                            <button
                              type="button"
                              className="btn ghost small"
                              disabled={busy}
                              onClick={() => setNames((prev) => ({ ...prev, [en.rel]: en.name }))}
                              title={'还原为 ' + en.name}
                            >
                              还原
                            </button>
                          ) : null}
                          {canDelete ? (
                            <button
                              type="button"
                              className={'btn small ' + (markedDelete ? 'ghost' : 'danger-outline')}
                              disabled={busy}
                              onClick={() => toggleDelete(en.rel)}
                              title={markedDelete ? '取消删除' : '删除该白名单之外的文件'}
                            >
                              {markedDelete ? '取消删除' : '删除'}
                            </button>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          ) : (
            <div className="hint">目录内没有可列出的文件。</div>
          )}

          {error ? <div className="error-box"><span>{error}</span></div> : null}
          <div className="modal-foot">
            <span className="hint">
              {dirty
                ? '共 ' + (changedEntries.length + (dirChanged ? 1 : 0) + deletes.size) + ' 项改动' +
                  (deletes.size > 0 ? ' · 将永久删除 ' + deletes.size + ' 个白名单外文件（不可恢复）' : '')
                : '尚未修改任何名称'}
            </span>
            <div className="modal-buttons">
              <button type="button" className="btn" onClick={onClose} disabled={busy}>取消</button>
              <button type="submit" className="btn primary" disabled={busy || !dirty}>
                {busy
                  ? '处理中...'
                  : deletes.size > 0
                    ? (changedEntries.length > 0 || dirChanged ? '应用重命名并删除' : '删除所选文件')
                    : '应用重命名'}
              </button>
            </div>
          </div>
        </form>
      ) : null}
    </Modal>
  );
}

export function ScrapeDialog({
  item,
  onClose,
  onDone,
}: {
  item: PendingItem;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const mediaType = item.guessed_type === 'tv' || item.guessed_type === 'episode' ? 'tv' : 'movie';
  const isEpisode = item.guessed_type === 'episode';
  const episodeSeason = item.tv_season ?? item.season;
  const groupCount = Math.max(item.tv_group_count || 0, (item.tv_group_members || []).length, 1);
  const isNewSeason = isEpisode && (item.tv_group_mode === 'new_season' || (item.tv_season_ok_count ?? 0) === 0);
  const isSeasonGroup = isEpisode && !!item.tv_group_key && (isNewSeason || groupCount > 1);
  const episodeShowTitle = item.tv_show_title || item.show_hint || '该剧';
  const label = isNewSeason ? '刮削新季' : isSeasonGroup ? '刮削本季' : isEpisode ? '刮削本集' : mediaType === 'tv' ? '刮削电视剧' : '刮削电影';
  const pathSegs = String(item.source_path || '').split(/[\\/]/).filter(Boolean);
  const initialQuery = (() => {
    if (item.guessed_type === 'episode') {
      if (item.show_hint && item.show_hint.trim()) return item.show_hint.trim();
      if (pathSegs.length >= 4 && parseSeasonDirName(pathSegs[pathSegs.length - 2]) != null) return pathSegs[pathSegs.length - 3];
      if (pathSegs.length >= 3) return pathSegs[pathSegs.length - 2];
      return (item.title || '').trim();
    }
    return (item.title || '').trim() || pathSegs[pathSegs.length - 1] || '';
  })();
  const [query, setQuery] = useState(initialQuery);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [candidates, setCandidates] = useState<TmdbCandidate[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [allowExisting, setAllowExisting] = useState(false);
  const [serverDupMessage, setServerDupMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const started = useRef(false);
  const inspect = useFetch(
    () => apiGet<PendingInspectData>('manage.php', { action: 'inspect', id: item.id }),
    [item.id],
  );
  const subtitlePath = (() => {
    if (isSeasonGroup) {
      const dir = item.tv_season_dir || String(item.source_path || '').replace(/[\\/][^\\/]+$/, '');
      if (dir) return dir;
    }
    if (item.guessed_type === 'movie' && item.kind === 'dir') {
      const entries = inspect.data?.entries || [];
      const videos = entries
        .filter((e) => e.parent === '' && e.kind === 'file' && /\.(mkv|mp4|avi|ts|m2ts|mov|wmv|flv|webm|rmvb|rm)$/i.test(e.name))
        .sort((a, b) => a.name.localeCompare(b.name));
      if (videos.length > 0) {
        return String(item.source_path || '').replace(/[\\/]+$/, '') + '/' + videos[0].name;
      }
    }
    return item.source_path || '';
  })();

  const runSearch = useCallback(
    async (q: string) => {
      const keyword = q.trim();
      if (!keyword) {
        setError('请输入要搜索的目录名、片名或 IMDb ID');
        return;
      }
      setSearching(true);
      setError('');
      setSearched(false);
      setCandidates([]);
      setSelectedId(null);
      setAllowExisting(false);
      setServerDupMessage('');
      try {
        const r = await apiGet<TmdbSearchData>('manage.php', {
          action: 'tmdb_search',
          id: item.id,
          q: keyword,
          year: item.year ? String(item.year) : undefined,
        });
        const list = r.candidates || [];
        setCandidates(list);
        setSelectedId(list.length > 0 ? list[0].id : null);
        setSearched(true);
      } catch (e) {
        setError(msg(e));
      } finally {
        setSearching(false);
      }
    },
    [item.id, item.year],
  );

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (initialQuery.trim() !== '') void runSearch(initialQuery);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selected = candidates.find((c) => c.id === selectedId) || null;
  const existingItems = selected?.existing_items || [];
  const isExisting = existingItems.length > 0 || selected?.in_library === true;
  const needsExistingConfirm = isExisting || serverDupMessage !== '';

  async function confirmScrape(): Promise<void> {
    if (!selected || busy || (needsExistingConfirm && !allowExisting)) return;
    setBusy(true);
    setError('');
    try {
      const r = await apiPost<ManageResult>('manage.php', {
        action: 'scrape_rename',
        id: item.id,
        tmdbId: selected.id,
        ...(needsExistingConfirm && allowExisting ? { allowExisting: true } : {}),
      });
      const info = r.tmdb;
      const tvCaseLabel = typeof r.tvCaseLabel === 'string' && r.tvCaseLabel ? '（' + r.tvCaseLabel + '）' : '';
      const parts = ['已刮削并重命名' + tvCaseLabel + (info ? '：' + info.title + (info.year ? ' (' + info.year + ')' : '') : '')];
      const nfo = r.nfoRebuild;
      if (nfo && nfo.ok) parts.push('已写入 NFO');
      else if (nfo && nfo.ok === false) parts.push('NFO 重建失败：' + (nfo.error || '未知错误'));
      const imgs = r.images?.downloaded || [];
      if (imgs.length > 0) parts.push('已下载图片 ' + imgs.length + ' 张');
      onDone(parts.join('，'));
    } catch (e) {
      if (e instanceof ApiError && e.code === 'already_in_library') {
        setAllowExisting(false);
        setServerDupMessage(e.message);
      } else {
        setError(msg(e));
      }
      setBusy(false);
    }
  }

  return (
    <Modal title={label} subtitle={subtitlePath} onClose={onClose} wide bodyClass="scrape-modal-body">
      {isSeasonGroup ? (
        <div className="hint">
          {isNewSeason
            ? `将使用 TMDB 数据整理《${episodeShowTitle}》第 ${episodeSeason ?? '?'} 季共 ${groupCount} 集（整季待整理）；不会修改已入库的其他季与 tvshow.nfo，覆盖前自动备份。`
            : `将使用 TMDB 数据仅整理《${episodeShowTitle}》第 ${episodeSeason ?? '?'} 季中待整理的 ${groupCount} 集（已有分集、其他季与 tvshow.nfo 保持不变），覆盖前自动备份。`}
        </div>
      ) : isEpisode ? (
        <div className="hint">
          仅处理当前单集 {episodeCode(item.season, item.episode)}，不改动同季其他分集；选择目标后将按 TMDB 元数据写入 NFO、下载剧照并自动重命名（覆盖前自动备份）。
        </div>
      ) : (
        <div className="hint">
          根据目录名、片名或 IMDb ID（如 tt0068646）搜索 TMDB；选择目标后将按该影视元数据写入 NFO、下载海报/背景，并按命名规范自动重命名目录与视频文件（覆盖前自动备份）。
          {mediaType === 'tv' ? ' 全新电视剧会完整刮削。' : ''}
        </div>
      )}
      <form
        className="filter-form tmdb-search-form scrape-search-form"
        onSubmit={(e) => {
          e.preventDefault();
          void runSearch(query);
        }}
      >
        <input
          className="input filter-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="目录名 / 片名 / IMDb ID（tt...）"
          aria-label="TMDB 搜索关键词"
          disabled={searching || busy}
        />
        <button className="btn primary" type="submit" disabled={searching || busy || query.trim() === ''}>
          {searching ? '搜索中...' : '搜索'}
        </button>
      </form>

      {error ? <div className="error-box"><span>{error}</span></div> : null}
      {searching ? <Loading text="正在查询 TMDB..." /> : null}
      {!searching && searched && candidates.length === 0 && !error ? (
        <EmptyState title="没有找到匹配结果" hint="可尝试输入更准确的片名、英文原名或 IMDb ID（tt...），或调整年份后重试。" />
      ) : null}
      {candidates.length > 0 ? (
        <div className="scrape-layout">
          <div className="scrape-results" role="listbox" aria-label="搜索结果">
            <div className="scrape-results-head">
              <span>名称</span>
              <span>年份</span>
              <span>TMDB ID</span>
              <span>匹配度</span>
            </div>
            {candidates.map((c) => (
              <button
                type="button"
                key={c.id}
                className={'scrape-result' + (c.id === selectedId ? ' active' : '')}
                onClick={() => {
                  setSelectedId(c.id);
                  setAllowExisting(false);
                  setServerDupMessage('');
                }}
                role="option"
                aria-selected={c.id === selectedId}
                disabled={busy}
              >
                <span className="scrape-result-title">
                  <span className="scrape-result-name">
                    <span>{c.title}</span>
                    {c.in_library || (c.existing_items && c.existing_items.length > 0) ? (
                      <span className="scrape-inlib-badge">已入库</span>
                    ) : null}
                  </span>
                  {c.original_title && c.original_title !== c.title ? <small>{c.original_title}</small> : null}
                </span>
                <span>{c.year || '—'}</span>
                <span>{c.id}</span>
                <span className="scrape-score">{c.score != null ? c.score + '%' : '—'}</span>
              </button>
            ))}
          </div>
          <div className="scrape-preview">
            {selected ? (
              <>
                {selected.poster_path ? (
                  <img
                    className="scrape-poster"
                    src={'https://image.tmdb.org/t/p/w185' + selected.poster_path}
                    alt={selected.title}
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).style.display = 'none';
                    }}
                  />
                ) : (
                  <div className="scrape-poster scrape-poster-empty">无海报</div>
                )}
                <div className="scrape-preview-body">
                  <h3>
                    {selected.title}
                    {selected.year ? ' (' + selected.year + ')' : ''}
                  </h3>
                  {selected.original_title && selected.original_title !== selected.title ? (
                    <div className="hint">{selected.original_title}</div>
                  ) : null}
                  <div className="detail-meta">
                    <span>TMDB {selected.id}</span>
                    {selected.vote_average != null ? (
                      <span className="rating-text">★ {formatRating(selected.vote_average)}</span>
                    ) : null}
                  </div>
                  {isExisting ? (
                    <div className="warn-box scrape-existing-box">
                      <strong>该 TMDB 已在库中</strong>
                      {existingItems.length > 0 ? (
                        <ul className="scrape-existing-list">
                          {existingItems.map((it) => (
                            <li key={it.id}>
                              {(it.title || '未命名') + (it.year ? ' (' + it.year + ')' : '')}
                              <span className="scrape-existing-path">{it.folder_path}</span>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <div>库内已有相同 TMDB ID 的条目，请重新搜索确认详情。</div>
                      )}
                    </div>
                  ) : null}
                  <p className="scrape-overview">{selected.overview || '暂无简介。'}</p>
                </div>
              </>
            ) : (
              <div className="hint">请选择左侧搜索结果。</div>
            )}
          </div>
        </div>
      ) : null}

      {needsExistingConfirm ? (
        <div className="warn-box scrape-existing-confirm">
          {serverDupMessage && !isExisting ? <div>{serverDupMessage}</div> : null}
          <label>
            <input
              type="checkbox"
              checked={allowExisting}
              onChange={(e) => setAllowExisting(e.target.checked)}
              disabled={busy}
            />
            <span>我已知晓该影视已在库中，仍要作为单独条目刮削</span>
          </label>
          <div className="hint">继续后不会覆盖已有目录；若目标目录同名，仍会被文件系统冲突保护阻止。</div>
        </div>
      ) : null}

      <div className="modal-foot">
        <span className="hint">
          {selected
            ? needsExistingConfirm
              ? allowExisting
                ? (isSeasonGroup
                    ? (isNewSeason
                        ? '将整理《' + episodeShowTitle + '》第 ' + (episodeSeason ?? '?') + ' 季共 ' + groupCount + ' 集'
                        : '将整理《' + episodeShowTitle + '》第 ' + (episodeSeason ?? '?') + ' 季待整理的 ' + groupCount + ' 集')
                    : isEpisode
                      ? '将刮削当前单集并重命名'
                      : '将作为单独条目刮削并重命名：「' + selected.title + (selected.year ? ' (' + selected.year + ')' : '') + '」')
                : '该 TMDB 已在库中，请先勾选确认后再继续'
              : isSeasonGroup
                ? '将按「' + selected.title + '」元数据整理《' + episodeShowTitle + '》第 ' + (episodeSeason ?? '?') + ' 季' + (isNewSeason ? '共 ' : '待整理的 ') + groupCount + ' 集'
                : isEpisode
                  ? '将按「' + selected.title + '」元数据刮削并重命名当前单集'
                  : '将按「' + selected.title + (selected.year ? ' (' + selected.year + ')' : '') + '」元数据刮削并自动重命名'
            : '请搜索并选择目标影视'}
        </span>
        <div className="modal-buttons">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>取消</button>
          <button
            type="button"
            className="btn primary"
            onClick={() => void confirmScrape()}
            disabled={!selected || busy || searching || (needsExistingConfirm && !allowExisting)}
          >
            {busy
              ? '正在刮削并重命名...'
              : needsExistingConfirm
                ? '仍要单独整理'
                : isSeasonGroup
                  ? (isNewSeason ? '刮削整季并重命名' : '刮削本季并重命名')
                  : isEpisode
                    ? '刮削本集并重命名'
                    : '刮削并重命名'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

interface BatchScrapeEntry {
  key: number;
  item: PendingItem;
  label: string;
  typeLabel: string;
  query: string;
  year: number | null;
  loading: boolean;
  error: string;
  candidates: TmdbCandidate[];
  selectedId: number | null;
  include: boolean;
  status: 'idle' | 'running' | 'success' | 'error' | 'skipped';
  message: string;
}

function candidateInLibrary(c: TmdbCandidate | null): boolean {
  return !!c && (c.in_library === true || (c.existing_items?.length ?? 0) > 0);
}

function batchPendingMeta(item: PendingItem): { label: string; typeLabel: string; query: string; year: number | null } {
  const segs = String(item.source_path || '').split(/[\\/]/).filter(Boolean);
  const isEpisode = item.guessed_type === 'episode';
  if (isEpisode) {
    const season = item.tv_season ?? item.season;
    const showTitle = item.tv_show_title || item.show_hint || item.title || '';
    const showYear = item.tv_show_year ?? item.year;
    let query = '';
    if (item.show_hint && item.show_hint.trim()) query = item.show_hint.trim();
    else if (segs.length >= 4 && parseSeasonDirName(segs[segs.length - 2]) != null) query = segs[segs.length - 3];
    else if (segs.length >= 3) query = segs[segs.length - 2];
    else query = (item.title || '').trim();
    const seasonLabel = season === 0 ? '特别篇' : '第 ' + (season ?? '?') + ' 季';
    return {
      label: (showTitle || '未命名') + (showYear ? ' (' + showYear + ')' : '') + ' · ' + seasonLabel,
      typeLabel: '电视剧',
      query,
      year: item.year,
    };
  }
  const title = (item.title || segs[segs.length - 1] || '未命名').trim();
  return {
    label: title + (item.year ? ' (' + item.year + ')' : ''),
    typeLabel: item.guessed_type === 'tv' ? '电视剧' : '电影',
    query: (item.title || '').trim() || segs[segs.length - 1] || '',
    year: item.year,
  };
}

function batchScrapeMessage(r: ManageResult): string {
  const parts: string[] = [];
  const tvCaseLabel = typeof r.tvCaseLabel === 'string' && r.tvCaseLabel ? '（' + r.tvCaseLabel + '）' : '';
  const info = r.tmdb;
  if (info) parts.push('已刮削并重命名' + tvCaseLabel + '：' + info.title + (info.year ? ' (' + info.year + ')' : ''));
  else parts.push('已刮削并重命名' + tvCaseLabel);
  const nfo = r.nfoRebuild;
  if (nfo && nfo.ok) parts.push('已写入 NFO');
  else if (nfo && nfo.ok === false) parts.push('NFO 重建失败：' + (nfo.error || '未知错误'));
  const imgs = r.images?.downloaded || [];
  if (imgs.length > 0) parts.push('已下载图片 ' + imgs.length + ' 张');
  return parts.join('，');
}

export function BatchScrapeDialog({
  items,
  onClose,
  onDone,
}: {
  items: PendingItem[];
  onClose: () => void;
  onDone: (message: string, succeeded: PendingItem[]) => void;
}) {
  const [entries, setEntries] = useState<BatchScrapeEntry[]>(() =>
    items.map((item) => {
      const meta = batchPendingMeta(item);
      return {
        key: item.id,
        item,
        label: meta.label,
        typeLabel: meta.typeLabel,
        query: meta.query,
        year: meta.year,
        loading: true,
        error: '',
        candidates: [],
        selectedId: null,
        include: false,
        status: 'idle',
        message: '',
      };
    }),
  );
  const [searchingAll, setSearchingAll] = useState(true);
  const [phase, setPhase] = useState<'review' | 'running' | 'done'>('review');
  const [doneCount, setDoneCount] = useState(0);
  const started = useRef(false);
  const succeededRef = useRef<PendingItem[]>([]);
  const countsRef = useRef({ success: 0, failed: 0, skipped: 0 });

  const patchEntry = useCallback((key: number, patch: Partial<BatchScrapeEntry>) => {
    setEntries((prev) => prev.map((e) => (e.key === key ? { ...e, ...patch } : e)));
  }, []);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const queue = entries;
    let next = 0;
    const worker = async (): Promise<void> => {
      while (true) {
        const i = next++;
        if (i >= queue.length) return;
        const e = queue[i];
        try {
          const r = await apiGet<TmdbSearchData>('manage.php', {
            action: 'tmdb_search',
            id: e.item.id,
            q: e.query || undefined,
            year: e.year != null ? e.year : undefined,
          });
          const list = r.candidates || [];
          const best = list.length > 0 ? list[0] : null;
          patchEntry(e.key, {
            loading: false,
            candidates: list,
            selectedId: best ? best.id : null,
            include: !!best && !candidateInLibrary(best),
          });
        } catch (err) {
          patchEntry(e.key, { loading: false, error: msg(err), include: false });
        }
      }
    };
    void Promise.all(Array.from({ length: Math.min(3, queue.length) }, () => worker())).then(() => setSearchingAll(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectedCandidate = (e: BatchScrapeEntry): TmdbCandidate | null =>
    e.selectedId == null ? null : e.candidates.find((c) => c.id === e.selectedId) || null;
  const included = entries.filter((e) => {
    const c = selectedCandidate(e);
    return e.include && c !== null && !candidateInLibrary(c);
  });
  const loadedCount = entries.filter((e) => !e.loading).length;

  const chooseCandidate = (e: BatchScrapeEntry, idStr: string): void => {
    const id = Number(idStr);
    const c = e.candidates.find((x) => x.id === id) || null;
    patchEntry(e.key, { selectedId: c ? c.id : null, include: !!c && !candidateInLibrary(c) });
  };

  async function startBatch(): Promise<void> {
    if (phase !== 'review' || searchingAll) return;
    const targets = entries.filter((e) => {
      const c = selectedCandidate(e);
      return e.include && !!c && !candidateInLibrary(c);
    });
    if (targets.length === 0) return;
    const targetKeys = new Set(targets.map((t) => t.key));
    setPhase('running');
    setDoneCount(0);
    setEntries((prev) =>
      prev.map((e) => {
        if (targetKeys.has(e.key)) return { ...e, status: 'idle' as const, message: '' };
        const cand = selectedCandidate(e);
        let m = '未勾选，跳过';
        if (e.error) m = '搜索失败：' + e.error;
        else if (!e.loading && e.candidates.length === 0) m = '未找到匹配，跳过';
        else if (candidateInLibrary(cand)) m = 'TMDB 已在库中，跳过';
        return { ...e, status: 'skipped' as const, message: m };
      }),
    );
    let failed = 0;
    const succeeded: PendingItem[] = [];
    for (const t of targets) {
      patchEntry(t.key, { status: 'running', message: '正在刮削并重命名...' });
      try {
        const r = await apiPost<ManageResult>('manage.php', {
          action: 'scrape_rename',
          id: t.item.id,
          tmdbId: t.selectedId,
        });
        patchEntry(t.key, { status: 'success', message: batchScrapeMessage(r) });
        succeeded.push(t.item);
      } catch (err) {
        failed++;
        const emsg = err instanceof ApiError && err.code === 'already_in_library' ? err.message : msg(err);
        patchEntry(t.key, { status: 'error', message: emsg });
      }
      setDoneCount((c) => c + 1);
    }
    succeededRef.current = succeeded;
    countsRef.current = { success: succeeded.length, failed, skipped: entries.length - targets.length };
    setPhase('done');
  }

  const finish = (): void => {
    if (phase === 'running') return;
    if (phase === 'done') {
      const c = countsRef.current;
      const parts = ['批量刮削完成：成功 ' + c.success + ' 项'];
      if (c.failed > 0) parts.push('失败 ' + c.failed + ' 项');
      if (c.skipped > 0) parts.push('跳过 ' + c.skipped + ' 项');
      onDone(parts.join('，'), succeededRef.current);
      return;
    }
    onClose();
  };

  return (
    <Modal
      title={'批量刮削（' + entries.length + ' 项）'}
      subtitle="自动匹配 TMDB 后逐个刮削并重命名；覆盖前自动备份，已在库条目跳过"
      onClose={finish}
      wide
      closeDisabled={phase === 'running'}
      bodyClass="batch-scrape-body"
    >
      {phase === 'review' ? (
        <div className="hint">
          {searchingAll
            ? '正在搜索 TMDB 候选（' + loadedCount + '/' + entries.length + '）...'
            : '已按标题/年份自动匹配 TMDB 候选（只读预览）；可逐项改选或取消勾选，确认后按顺序逐个刮削并重命名。已在库中的 TMDB 不参与批量。'}
        </div>
      ) : phase === 'running' ? (
        <div className="batch-progress-wrap">
          <div className="hint">正在批量刮削：已完成 {doneCount} / {included.length} 项；请勿关闭页面或中断操作。</div>
          <div className="batch-progress">
            <div
              className="batch-progress-inner"
              style={{ width: Math.round((doneCount / Math.max(1, included.length)) * 100) + '%' }}
            />
          </div>
        </div>
      ) : (
        <div className="hint">
          {'完成：成功 ' + countsRef.current.success + ' 项' +
            (countsRef.current.failed > 0 ? '，失败 ' + countsRef.current.failed + ' 项' : '') +
            (countsRef.current.skipped > 0 ? '，跳过 ' + countsRef.current.skipped + ' 项' : '') +
            '。成功项已写入 NFO/图片并重命名，备份与操作日志已记录；关闭后刷新列表。'}
        </div>
      )}

      <div className="batch-scrape-list">
        {entries.map((e) => {
          const cand = selectedCandidate(e);
          const lowScore = !!cand && cand.score != null && cand.score < 60;
          return (
            <div key={e.key} className={'batch-row' + (e.include ? ' included' : '') + ' status-' + e.status}>
              <label className="batch-check">
                <input
                  type="checkbox"
                  checked={e.include}
                  disabled={phase !== 'review' || e.loading || !!e.error || !cand || candidateInLibrary(cand)}
                  onChange={(ev) => patchEntry(e.key, { include: ev.target.checked })}
                  aria-label={'选择刮削 ' + e.label}
                />
              </label>
              <div className="batch-main">
                <div className="batch-title">
                  <span>{e.label}</span>
                  <span className="chip small">{e.typeLabel}</span>
                  {cand?.score != null ? <span className="hint">匹配度 {cand.score}%</span> : null}
                </div>
                <div className="pending-path">{e.item.source_path}</div>
              </div>
              <div className="batch-match">
                {e.loading ? (
                  <span className="hint">搜索 TMDB 中...</span>
                ) : e.error ? (
                  <span className="batch-error-text">搜索失败：{e.error}</span>
                ) : !cand ? (
                  <span className="hint">未找到匹配（跳过）</span>
                ) : phase === 'review' ? (
                  <>
                    <select
                      className="input select batch-candidate-select"
                      value={e.selectedId ?? ''}
                      onChange={(ev) => chooseCandidate(e, ev.target.value)}
                      disabled={searchingAll}
                      aria-label={'TMDB 候选 ' + e.label}
                    >
                      {e.candidates.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.title}{c.year ? ' (' + c.year + ')' : ''} · TMDB {c.id}{c.score != null ? ' · ' + c.score + '%' : ''}{candidateInLibrary(c) ? ' · 已入库' : ''}
                        </option>
                      ))}
                    </select>
                    {candidateInLibrary(cand) ? (
                      <span className="batch-warn-text">该 TMDB 已在库中，不参与批量（可改选其他候选）</span>
                    ) : lowScore ? (
                      <span className="batch-warn-text">匹配度较低，请确认候选是否正确</span>
                    ) : (
                      <span className="hint">将刮削：{cand.title}{cand.year ? ' (' + cand.year + ')' : ''} · TMDB {cand.id}</span>
                    )}
                  </>
                ) : (
                  <span className="hint">选定：{cand.title}{cand.year ? ' (' + cand.year + ')' : ''} · TMDB {cand.id}</span>
                )}
                {phase !== 'review' && e.status !== 'idle' ? (
                  <div className="batch-result">
                    <span
                      className={
                        'pill ' +
                        (e.status === 'success' ? 'ok' : e.status === 'error' ? 'fail' : e.status === 'running' ? 'warn' : 'skip')
                      }
                    >
                      {e.status === 'success' ? '成功' : e.status === 'error' ? '失败' : e.status === 'running' ? '处理中' : '跳过'}
                    </span>
                    {e.message ? (
                      <span className={e.status === 'error' ? 'batch-error-text' : 'hint'}>{e.message}</span>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>

      <div className="modal-foot">
        <span className="hint">
          {phase === 'review'
            ? included.length > 0
              ? '将批量刮削 ' + included.length + ' 项（逐个处理，失败项保留在待整理）'
              : searchingAll
                ? '正在匹配候选...'
                : '请至少勾选一项可刮削条目'
            : phase === 'running'
              ? '批量处理中...'
              : '已处理完成'}
        </span>
        <div className="modal-buttons">
          {phase === 'review' ? (
            <>
              <button type="button" className="btn" onClick={onClose}>
                取消
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => void startBatch()}
                disabled={searchingAll || included.length === 0}
              >
                {'开始批量刮削' + (included.length > 0 ? ' (' + included.length + ')' : '')}
              </button>
            </>
          ) : phase === 'running' ? (
            <button type="button" className="btn primary" disabled>
              处理中...
            </button>
          ) : (
            <button type="button" className="btn primary" onClick={finish}>
              关闭并刷新列表
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}

export function RebuildNfoDialog({
  item,
  onClose,
  onDone,
}: {
  item: PendingItem;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const inspect = useFetch(
    () => apiGet<PendingInspectData>('manage.php', { action: 'inspect', id: item.id }),
    [item.id],
  );
  const canRebuild = inspect.data?.canRebuildNfo === true;
  const [query, setQuery] = useState(item.title || '');
  const [year, setYear] = useState(item.year ? String(item.year) : '');
  const [mediaType, setMediaType] = useState<'movie' | 'tv'>(item.guessed_type === 'tv' ? 'tv' : 'movie');
  const [candidates, setCandidates] = useState<TmdbCandidate[]>([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState('');
  const started = useRef(false);

  const runSearch = useCallback(
    async (q: string, y: string) => {
      setSearching(true);
      setError('');
      setSearched(false);
      setCandidates([]);
      try {
        const r = await apiGet<TmdbSearchData>('manage.php', {
          action: 'tmdb_search',
          id: item.id,
          q,
          year: y.trim() === '' ? '0' : y.trim(),
        });
        setCandidates(r.candidates || []);
        if (r.mediaType) setMediaType(r.mediaType);
        if (typeof r.query === 'string') setQuery(r.query);
        if (r.year !== undefined) setYear(r.year ? String(r.year) : '');
        setSearched(true);
      } catch (e) {
        setError(msg(e));
      } finally {
        setSearching(false);
      }
    },
    [item.id],
  );

  useEffect(() => {
    if (!canRebuild || started.current) return;
    started.current = true;
    void runSearch(item.title || '', item.year ? String(item.year) : '');
  }, [canRebuild, item, runSearch]);

  async function rebuild(c: TmdbCandidate) {
    if (busyId != null) return;
    setBusyId(c.id);
    setError('');
    try {
      const r = await apiPost<ManageResult>('manage.php', { action: 'rebuild_nfo', id: item.id, tmdbId: c.id });
      const info = r.tmdb;
      onDone(
        '已重建 NFO' +
          (info ? '：' + info.title + (info.year ? ' (' + info.year + ')' : '') : '') +
          (r.backupPath ? '；原 NFO 已备份' : ''),
      );
    } catch (e) {
      setError(msg(e));
      setBusyId(null);
    }
  }

  return (
    <Modal title="重建 NFO" subtitle={item.source_path} onClose={onClose} wide>
      {inspect.error && !inspect.data ? <ErrorBox message={inspect.error} onRetry={inspect.reload} /> : null}
      {inspect.loading && !inspect.data ? <Loading text="检查目录内容..." /> : null}
      {inspect.data && !canRebuild ? (
        <div className="warn-box">
          目录内没有可识别的视频文件（或条目类型不支持），无法重建 NFO。可先使用「重命名」整理文件名，或删除空目录。
          {inspect.data.truncated ? '（目录条目较多，检查未完成）' : ''}
        </div>
      ) : null}
      {canRebuild ? (
        <>
      <div className="hint">
        从 TMDB（zh-CN）获取元数据并重写{mediaType === 'tv' ? ' tvshow.nfo' : '与视频同名的 .nfo'}；已有 NFO 会先备份到数据目录，再原子覆盖并校验 XML。
      </div>
      <form
        className="filter-form tmdb-search-form"
        onSubmit={(e) => {
          e.preventDefault();
          void runSearch(query.trim(), year.trim());
        }}
      >
        <input
          className="input filter-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="片名 / 剧名 / 英文原名"
          aria-label="TMDB 搜索关键词"
          disabled={searching || busyId != null}
        />
        <input
          className="input year-input"
          value={year}
          onChange={(e) => setYear(e.target.value)}
          placeholder="年份（留空不限）"
          aria-label="年份"
          inputMode="numeric"
          disabled={searching || busyId != null}
        />
        <button className="btn primary" type="submit" disabled={searching || busyId != null || query.trim() === ''}>
          {searching ? '搜索中...' : '搜索 TMDB'}
        </button>
      </form>

      {error ? <div className="error-box"><span>{error}</span></div> : null}
      {searching ? <Loading text="正在查询 TMDB..." /> : null}
      {!searching && searched && candidates.length === 0 && !error ? (
        <EmptyState title="没有找到匹配结果" hint="可尝试输入英文原名，或清空年份后重新搜索。" />
      ) : null}
      {candidates.length > 0 ? (
        <div className="tmdb-list">
          {candidates.map((c) => (
            <div className="tmdb-item" key={c.id}>
              <div className="tmdb-main">
                <div className="tmdb-title">
                  {c.title}
                  {c.year ? <span className="hint"> ({c.year})</span> : null}
                  {c.vote_average != null ? <span className="tmdb-rating"> ★ {formatRating(c.vote_average)}</span> : null}
                </div>
                {c.original_title && c.original_title !== c.title ? <div className="hint">{c.original_title}</div> : null}
                {c.overview ? <div className="tmdb-overview">{c.overview}</div> : null}
              </div>
              <button className="btn primary small" onClick={() => void rebuild(c)} disabled={busyId != null || searching}>
                {busyId === c.id ? '写入中...' : '用此重建 NFO'}
              </button>
            </div>
          ))}
        </div>
      ) : null}

        </>
      ) : null}

      <div className="modal-foot">
        <span className="hint">类型：{mediaType === 'tv' ? '电视剧 → tvshow.nfo' : '电影 → 视频同名 .nfo'}</span>
        <div className="modal-buttons">
          <button type="button" className="btn" onClick={onClose} disabled={busyId != null}>关闭</button>
        </div>
      </div>
    </Modal>
  );
}

export function DeleteDialog({
  item,
  onClose,
  onDone,
}: {
  item: PendingItem;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const inspect = useFetch(
    () => apiGet<PendingInspectData>('manage.php', { action: 'inspect', id: item.id }),
    [item.id],
  );
  const data = inspect.data;
  const expected = useMemo(() => {
    const raw = (item.source_path || '').replace(/[\\/]+$/, '');
    const idx = Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\'));
    return idx >= 0 ? raw.slice(idx + 1) : raw;
  }, [item.source_path]);
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const matches = confirm === expected && expected !== '';
  const allowed = !!data && data.canDeleteDir !== false;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!matches || !allowed || busy) return;
    setBusy(true);
    setError('');
    try {
      const r = await apiPost<ManageResult>('manage.php', { action: 'delete_dir', id: item.id, confirm });
      onDone('已删除目录：' + (r.dirName || expected));
    } catch (err) {
      setError(msg(err));
      setBusy(false);
    }
  }

  return (
    <Modal title="删除影视目录" subtitle={item.source_path} onClose={onClose}>
      {inspect.error && !data ? <ErrorBox message={inspect.error} onRetry={inspect.reload} /> : null}
      {inspect.loading && !data ? <Loading text="统计目录内容..." /> : null}
      {data ? (
        <form className="manage-form" onSubmit={submit}>
          <div className="danger-box">
            <strong>危险操作：将永久删除整个目录及其全部内容，不会进入备份，不可撤销。</strong>
            <div className="danger-line">目录：<code>{item.source_path}</code></div>
            <div>
              共 {data.totals?.files || 0} 个文件、{data.totals?.dirs || 0} 个子目录，合计 <strong>{formatSize(data.totals?.size)}</strong>
              {data.hasVideo ? '（包含视频文件）' : ''}。
            </div>
            {data.truncated ? <div className="hint">目录条目过多，统计仅含前 4000 条。</div> : null}
          </div>
          {!allowed ? (
            <div className="warn-box">
              {data.indexedInDir
                ? '该目录包含已索引的条目（' + data.indexedInDir + '），已拒绝直接删除。'
                : '仅允许删除媒体根目录下的单个电影 / 电视剧目录；该项不支持删除。'}
            </div>
          ) : null}
          <label className="field-label" htmlFor="delete-confirm">
            请输入目录名 <code>{expected}</code> 以确认删除：
          </label>
          <input
            id="delete-confirm"
            className="input"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            placeholder={expected}
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            autoFocus
          />
          {error ? <div className="error-box"><span>{error}</span></div> : null}
          <div className="modal-foot">
            <span className="hint">{!allowed ? '当前条件不允许删除' : matches ? '确认名称已匹配' : '名称不匹配时无法删除'}</span>
            <div className="modal-buttons">
              <button type="button" className="btn" onClick={onClose} disabled={busy}>取消</button>
              <button type="submit" className="btn danger" disabled={busy || !matches || !allowed}>{busy ? '删除中...' : '永久删除目录'}</button>
            </div>
          </div>
        </form>
      ) : null}
    </Modal>
  );
}


export function ItemDeleteDialog({
  itemId,
  mediaType,
  title,
  onClose,
  onDeleted,
}: {
  itemId: string;
  mediaType: 'movie' | 'tv';
  title: string;
  onClose: () => void;
  onDeleted: (message: string) => void;
}) {
  const typeLabel = mediaType === 'tv' ? '电视剧' : '电影';
  const inspect = useFetch(
    () => apiGet<ItemDeleteInfoData>('manage.php', { action: 'item_delete_info', itemId }),
    [itemId],
  );
  const data = inspect.data;
  const expected = data?.expectedConfirm || data?.dirName || '';
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const matches = confirm === expected && expected !== '';
  const allowed = !!data && data.canDelete !== false;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!matches || !allowed || busy) return;
    setBusy(true);
    setError('');
    try {
      const r = await apiPost<ManageResult>('manage.php', { action: 'item_delete', itemId, confirm });
      const itemTitle = r.title || data?.item?.title || title;
      onDeleted('已删除' + typeLabel + '《' + itemTitle + '》及其全部文件与数据库信息');
    } catch (err) {
      setError(msg(err));
      setBusy(false);
    }
  }

  const counts = data?.counts;
  return (
    <Modal title={'删除' + typeLabel} subtitle={data?.dir || title} onClose={onClose}>
      {inspect.error && !data ? <ErrorBox message={inspect.error} onRetry={inspect.reload} /> : null}
      {inspect.loading && !data ? <Loading text="统计目录与关联信息..." /> : null}
      {data ? (
        <form className="manage-form" onSubmit={submit}>
          <div className="danger-box">
            <strong>危险操作：将永久删除整个{typeLabel}目录及其全部文件，不会进入备份，不可撤销。</strong>
            <div className="danger-line">目录：<code>{data.dir}</code></div>
            <div>
              共 {counts?.files || 0} 个文件、{counts?.dirs || 0} 个子目录，合计 <strong>{formatSize(counts?.size)}</strong>
              {data.hasVideo ? '（包含视频文件）' : ''}。
            </div>
            <div>
              同时删除数据库中的条目{mediaType === 'tv' ? '、' + (counts?.episodes || 0) + ' 条分集' : ''}、{counts?.genres || 0} 个类型关联、{counts?.people || 0} 条演职员关联、搜索索引与相关待整理记录
              {data.collection ? '；所属系列《' + data.collection.name + '》若已无其他库内电影，也会一并清理' : ''}。
            </div>
            {data.truncated ? <div className="hint">目录条目过多，文件统计仅含前 4000 条。</div> : null}
          </div>
          {!allowed ? (
            <div className="warn-box">
              {data.reason || ('当前条件不允许删除该' + typeLabel + '。')}
            </div>
          ) : null}
          <label className="field-label" htmlFor="item-delete-confirm">
            请输入目录名 <code>{expected}</code> 以确认删除：
          </label>
          <input
            id="item-delete-confirm"
            className="input"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            placeholder={expected}
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            autoFocus
          />
          {error ? <div className="error-box"><span>{error}</span></div> : null}
          <div className="modal-foot">
            <span className="hint">{!allowed ? '当前条件不允许删除' : matches ? '确认名称已匹配' : '名称不匹配时无法删除'}</span>
            <div className="modal-buttons">
              <button type="button" className="btn" onClick={onClose} disabled={busy}>取消</button>
              <button type="submit" className="btn danger" disabled={busy || !matches || !allowed}>
                {busy ? '删除中...' : '永久删除' + typeLabel}
              </button>
            </div>
          </div>
        </form>
      ) : null}
    </Modal>
  );
}

export function SeasonDeleteDialog({
  itemId,
  title,
  season,
  seasonDir,
  onClose,
  onDeleted,
}: {
  itemId: string;
  title: string;
  season: number;
  seasonDir?: string;
  onClose: () => void;
  onDeleted: (message: string) => void;
}) {
  const seasonLabel = season === 0 ? '特别篇' : '第 ' + season + ' 季';
  const inspect = useFetch(
    () => apiGet<SeasonDeleteInfoData>('manage.php', { action: 'season_delete_info', itemId, season }),
    [itemId, season],
  );
  const data = inspect.data;
  const expected = data?.expectedConfirm || data?.dirName || seasonDir || '';
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const matches = confirm === expected && expected !== '';
  const allowed = !!data && data.canDelete !== false;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!matches || !allowed || busy) return;
    setBusy(true);
    setError('');
    try {
      const r = await apiPost<ManageResult>('manage.php', { action: 'item_delete_season', itemId, season, confirm });
      const itemTitle = r.title || data?.item?.title || title;
      const seasonName = r.seasonLabel || data?.seasonLabel || seasonLabel;
      const dirName = r.seasonDirName || data?.dirName || expected;
      onDeleted('已删除电视剧《' + itemTitle + '》' + seasonName + '（' + dirName + '）及其全部文件与数据信息');
    } catch (err) {
      setError(msg(err));
      setBusy(false);
    }
  }

  const counts = data?.counts;
  return (
    <Modal title={'删除' + seasonLabel} subtitle={data?.item?.title || title} onClose={onClose}>
      {inspect.error && !data ? <ErrorBox message={inspect.error} onRetry={inspect.reload} /> : null}
      {inspect.loading && !data ? <Loading text="统计季目录与关联信息..." /> : null}
      {data ? (
        <form className="manage-form" onSubmit={submit}>
          <div className="danger-box">
            <strong>危险操作：将永久删除当前季目录及其全部文件（视频 / NFO / 字幕 / 图片等），不会进入备份，不可撤销。</strong>
            <div className="danger-line">季目录：<code>{data.dir}</code></div>
            <div>
              共 {counts?.files || 0} 个文件、{counts?.dirs || 0} 个子目录，合计 <strong>{formatSize(counts?.size)}</strong>
              {data.hasVideo ? '（包含视频文件）' : ''}。
            </div>
            <div>
              同时清除数据库中的 {counts?.episodes || 0} 条分集、{counts?.media || 0} 条分集视频信息缓存、对应搜索索引
              {counts?.pending ? '与该季目录下的 ' + counts.pending + ' 条待整理记录' : ''}。
              电视剧条目、其他季、剧集根目录文件与 tvshow.nfo 保持不变。
            </div>
            {data.truncated ? <div className="hint">目录条目过多，文件统计仅含前 4000 条。</div> : null}
          </div>
          {!allowed ? (
            <div className="warn-box">
              {data.reason || '当前条件不允许删除该季。'}
            </div>
          ) : null}
          <label className="field-label" htmlFor="season-delete-confirm">
            请输入季目录名 <code>{expected}</code> 以确认删除：
          </label>
          <input
            id="season-delete-confirm"
            className="input"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            placeholder={expected}
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            autoFocus
          />
          {error ? <div className="error-box"><span>{error}</span></div> : null}
          <div className="modal-foot">
            <span className="hint">{!allowed ? '当前条件不允许删除' : matches ? '确认名称已匹配' : '名称不匹配时无法删除'}</span>
            <div className="modal-buttons">
              <button type="button" className="btn" onClick={onClose} disabled={busy}>取消</button>
              <button type="submit" className="btn danger" disabled={busy || !matches || !allowed}>
                {busy ? '删除中...' : '永久删除' + seasonLabel}
              </button>
            </div>
          </div>
        </form>
      ) : null}
    </Modal>
  );
}

function episodeCandidateKey(ep: { season: number; episode: number }): string {
  return ep.season + ':' + ep.episode;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function EpisodeRescrapeDialog({
  itemId,
  episode,
  onClose,
  onDone,
}: {
  itemId: string;
  episode: Episode;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const dataQuery = useFetch(
    () => apiGet<EpisodeCandidatesData>('manage.php', { action: 'episode_candidates', itemId }),
    [itemId],
  );
  const data = dataQuery.data;
  const [query, setQuery] = useState('');
  const [selectedKey, setSelectedKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const candidates = useMemo<EpisodeCandidate[]>(() => data?.episodes || [], [data]);

  useEffect(() => {
    if (candidates.length === 0) {
      setSelectedKey('');
      return;
    }
    if (selectedKey && candidates.some((e) => episodeCandidateKey(e) === selectedKey)) return;
    const match = candidates.find((e) => e.season === episode.season && e.episode === episode.episode);
    setSelectedKey(episodeCandidateKey(match || candidates[0]));
  }, [candidates, episode.season, episode.episode, selectedKey]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return candidates;
    return candidates.filter((e) => {
      const code = 's' + pad2(e.season) + 'e' + pad2(e.episode);
      const alt = e.season + 'x' + pad2(e.episode);
      const hay = [code, alt, e.season + ' ' + e.episode, e.name, e.original_name, e.air_date, e.overview].join(' ').toLowerCase();
      return hay.includes(q);
    });
  }, [candidates, query]);

  const selected = useMemo(
    () => candidates.find((e) => episodeCandidateKey(e) === selectedKey) || null,
    [candidates, selectedKey],
  );

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !selected) return;
    setBusy(true);
    setError('');
    try {
      const r = await apiPost<ManageResult>('manage.php', {
        action: 'item_episode_rescrape',
        itemId,
        episodeId: episode.id,
        tmdbSeason: selected.season,
        tmdbEpisode: selected.episode,
      });
      onDone(
        '已重新刮削单集 ' +
          episodeCode(episode.season, episode.episode) +
          '：' +
          (r.title || selected.name) +
          '（使用 ' +
          episodeCode(selected.season, selected.episode) +
          ' 元数据）',
      );
    } catch (err) {
      setError(msg(err));
      setBusy(false);
    }
  }

  return (
    <Modal
      title="选择分集"
      subtitle={(data?.showTitle ? data.showTitle + ' · ' : '') + '当前单集 ' + episodeCode(episode.season, episode.episode) + ' · ' + (episode.title || '未命名单集')}
      onClose={onClose}
      wide
      bodyClass="episode-picker-body"
    >
      {dataQuery.error && !data ? <ErrorBox message={dataQuery.error} onRetry={dataQuery.reload} /> : null}
      {dataQuery.loading && !data ? <Loading text="获取 TMDB 单集列表..." /> : null}
      {data ? (
        <form className="manage-form episode-picker-form" onSubmit={submit}>
          <div className="hint">
            从当前电视剧的 TMDB 单集中选择要应用的条目；本地视频文件与 SxxEyy 编号保持不变，将用所选单集的标题、简介、播出日期、评分、时长与剧照覆盖当前单集的 NFO 与缩略图（覆盖前自动备份旧文件）。
          </div>
          {(data.warnings || []).length > 0 ? (
            <div className="warn-box">部分季获取失败：{(data.warnings || []).join('；')}</div>
          ) : null}
          {candidates.length === 0 ? (
            <EmptyState title="没有可选择的单集" hint="TMDB 未返回当前电视剧的单集列表，请确认电视剧 TMDB ID 后重试。" />
          ) : (
            <div className="episode-picker-layout">
              <div className="episode-picker-left">
                <input
                  className="input episode-picker-search"
                  type="search"
                  placeholder="搜索标题、季集（如 S03E01）或播出日期..."
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  autoFocus
                />
                <div className="episode-picker-list">
                  <div className="episode-picker-head">
                    <span>季</span>
                    <span>集</span>
                    <span>播出时间</span>
                    <span>标题</span>
                  </div>
                  {filtered.map((c) => {
                    const key = episodeCandidateKey(c);
                    const active = key === selectedKey;
                    return (
                      <button
                        type="button"
                        key={key}
                        className={'episode-picker-row' + (active ? ' active' : '')}
                        onClick={() => setSelectedKey(key)}
                      >
                        <span>{c.season}</span>
                        <span>{c.episode}</span>
                        <span>{c.air_date || '—'}</span>
                        <span className="episode-picker-title" title={c.name}>{c.name}</span>
                      </button>
                    );
                  })}
                  {filtered.length === 0 ? <div className="hint episode-picker-empty">没有匹配的单集</div> : null}
                </div>
                <div className="hint">
                  共 {candidates.length} 集
                  {filtered.length !== candidates.length ? '，匹配 ' + filtered.length + ' 集' : ''}
                </div>
              </div>
              <div className="episode-picker-right">
                {selected ? (
                  <>
                    <div className="episode-picker-preview-title">
                      {episodeCode(selected.season, selected.episode)} · {selected.name}
                    </div>
                    {selected.original_name && selected.original_name !== selected.name ? (
                      <div className="hint">{selected.original_name}</div>
                    ) : null}
                    <div className="episode-picker-preview-meta">
                      {[
                        selected.air_date || '',
                        selected.runtime ? selected.runtime + ' 分钟' : '',
                        selected.rating != null
                          ? '★ ' + formatRating(selected.rating) + (selected.votes ? ' (' + selected.votes + ')' : '')
                          : '',
                      ]
                        .filter(Boolean)
                        .join(' · ') || '—'}
                    </div>
                    <div className="episode-picker-overview">{selected.overview || '暂无剧情简介。'}</div>
                  </>
                ) : (
                  <div className="hint">请在左侧选择一个单集</div>
                )}
              </div>
            </div>
          )}
          {error ? <div className="error-box"><span>{error}</span></div> : null}
          <div className="modal-foot">
            <span className="hint">
              {selected
                ? '将使用 ' + episodeCode(selected.season, selected.episode) + ' 元数据覆盖当前单集 ' + episodeCode(episode.season, episode.episode)
                : '请选择要使用的单集'}
            </span>
            <div className="modal-buttons">
              <button type="button" className="btn" onClick={onClose} disabled={busy}>取消</button>
              <button type="submit" className="btn primary" disabled={busy || !selected}>
                {busy ? '刮削中...' : '确定重新刮削'}
              </button>
            </div>
          </div>
        </form>
      ) : null}
    </Modal>
  );
}

export function ThemeDownloadDialog({
  itemId,
  title,
  onClose,
  onDone,
}: {
  itemId: string;
  title: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [mode, setMode] = useState<'plex' | 'url' | 'upload'>('url');
  const [url, setUrl] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (mode === 'plex') {
        const r = await apiPost<ManageResult>('manage.php', { action: 'item_set_theme', itemId, source: 'plex' });
        onDone('已从 Plex 主题曲库设置背景音乐：' + (r.themeName || 'theme'));
      } else if (mode === 'url') {
        const u = url.trim();
        if (!/^https?:\/\//i.test(u)) {
          setError('请输入 http:// 或 https:// 开头的音频链接');
          setBusy(false);
          return;
        }
        const r = await apiPost<ManageResult>('manage.php', { action: 'item_set_theme', itemId, url: u });
        onDone('已下载并设置背景音乐：' + (r.themeName || 'theme'));
      } else {
        if (!file) {
          setError('请选择本地音频文件');
          setBusy(false);
          return;
        }
        if (file.size > 50 * 1024 * 1024) {
          setError('音频文件不能超过 50MB');
          setBusy(false);
          return;
        }
        const form = new FormData();
        form.append('action', 'item_set_theme');
        form.append('itemId', itemId);
        form.append('file', file);
        const r = await apiUpload<ManageResult>('manage.php', form);
        onDone('已上传并设置背景音乐：' + (r.themeName || 'theme'));
      }
    } catch (err) {
      setError(msg(err));
      setBusy(false);
    }
  }

  return (
    <Modal title="设置背景音乐" subtitle={title} onClose={onClose}>
      <form className="manage-form" onSubmit={submit}>
        <div className="hint">
          支持从 Plex 主题曲库获取，或手动填写音频直链 / 上传本地文件；保存为电视剧目录下的 <code>theme.&lt;格式&gt;</code>，如已有背景音乐会先备份旧文件。仅电视剧支持背景音乐。
        </div>
        <div className="theme-source-tabs">
          <button
            type="button"
            className={'btn small' + (mode === 'url' ? ' active-btn' : '')}
            onClick={() => {
              setMode('url');
              setError('');
            }}
            disabled={busy}
          >
            链接下载
          </button>
          <button
            type="button"
            className={'btn small' + (mode === 'upload' ? ' active-btn' : '')}
            onClick={() => {
              setMode('upload');
              setError('');
            }}
            disabled={busy}
          >
            本地上传
          </button>
          <button
            type="button"
            className={'btn small' + (mode === 'plex' ? ' active-btn' : '')}
            onClick={() => {
              setMode('plex');
              setError('');
            }}
            disabled={busy}
          >
            Plex 主题曲库
          </button>
        </div>
        {mode === 'plex' ? (
          <div className="hint">
            按该电视剧的 TVDB ID 从 Plex 主题曲库（tvthemes.plexapp.com）下载，通常为 30 秒以内的 MP3；缺少 TVDB ID 时会尝试通过 TMDB 自动补全。该服务为第三方公开接口，部分剧集可能没有主题曲，或因网络限制无法访问。
          </div>
        ) : mode === 'url' ? (
          <>
            <label className="field-label" htmlFor="theme-url">音频下载链接（http/https）</label>
            <input
              id="theme-url"
              className="input"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com/theme.mp3"
              autoFocus
              spellCheck={false}
              disabled={busy}
            />
            <div className="hint">由 NAS 服务器下载音频文件并保存到电视剧目录。</div>
          </>
        ) : (
          <>
            <label className="field-label" htmlFor="theme-file">选择本地音频文件</label>
            <input
              id="theme-file"
              className="input"
              type="file"
              accept=".mp3,.flac,.m4a,.aac,.ogg,.opus,.wav,audio/*"
              onChange={(e) => setFile(e.target.files?.[0] || null)}
              disabled={busy}
            />
            {file ? <div className="hint">已选择：{file.name}（{formatSize(file.size)}）</div> : null}
          </>
        )}
        {error ? <div className="error-box"><span>{error}</span></div> : null}
        <div className="modal-foot">
          <span className="hint">仅电视剧支持背景音乐</span>
          <div className="modal-buttons">
            <button type="button" className="btn" onClick={onClose} disabled={busy}>取消</button>
            <button
              type="submit"
              className="btn primary"
              disabled={busy || (mode === 'url' ? url.trim() === '' : mode === 'upload' ? !file : false)}
            >
              {busy ? '处理中...' : mode === 'plex' ? '从 Plex 下载并设置' : mode === 'url' ? '下载并设为背景音乐' : '上传并设为背景音乐'}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}

type RescrapePartId =
  | 'title'
  | 'year'
  | 'rating'
  | 'plot'
  | 'tagline'
  | 'runtime'
  | 'mpaa'
  | 'genres'
  | 'countries'
  | 'companies'
  | 'status'
  | 'ids'
  | 'credits'
  | 'poster'
  | 'fanart'
  | 'seasonPosters';
type RescrapePartOption = { id: RescrapePartId; label: string; group: 'meta' | 'extra' };

const RESCRAPE_PART_OPTIONS_MOVIE: RescrapePartOption[] = [
  { id: 'title', label: '标题', group: 'meta' },
  { id: 'year', label: '年份与首映', group: 'meta' },
  { id: 'rating', label: '评分', group: 'meta' },
  { id: 'plot', label: '剧情简介', group: 'meta' },
  { id: 'tagline', label: '标语', group: 'meta' },
  { id: 'runtime', label: '时长', group: 'meta' },
  { id: 'genres', label: '类型', group: 'meta' },
  { id: 'countries', label: '国家/地区', group: 'meta' },
  { id: 'companies', label: '制作公司', group: 'meta' },
  { id: 'status', label: '状态', group: 'meta' },
  { id: 'ids', label: '外部 ID', group: 'meta' },
  { id: 'credits', label: '演职人员', group: 'extra' },
  { id: 'poster', label: '海报', group: 'extra' },
  { id: 'fanart', label: '同人画', group: 'extra' },
];
const RESCRAPE_PART_OPTIONS_TV: RescrapePartOption[] = [
  { id: 'title', label: '标题', group: 'meta' },
  { id: 'year', label: '年份与首映', group: 'meta' },
  { id: 'rating', label: '评分', group: 'meta' },
  { id: 'plot', label: '剧情简介', group: 'meta' },
  { id: 'tagline', label: '标语', group: 'meta' },
  { id: 'mpaa', label: '分级', group: 'meta' },
  { id: 'genres', label: '类型', group: 'meta' },
  { id: 'countries', label: '国家/地区', group: 'meta' },
  { id: 'companies', label: '制作公司 / 平台', group: 'meta' },
  { id: 'status', label: '状态', group: 'meta' },
  { id: 'ids', label: '外部 ID', group: 'meta' },
  { id: 'credits', label: '演职人员', group: 'extra' },
  { id: 'poster', label: '海报', group: 'extra' },
  { id: 'fanart', label: '同人画', group: 'extra' },
  { id: 'seasonPosters', label: '季海报', group: 'extra' },
];

export function ItemRescrapeDialog({
  itemId,
  mediaType,
  title,
  year,
  tmdbId,
  onClose,
  onDone,
}: {
  itemId: string;
  mediaType: 'movie' | 'tv';
  title: string;
  year?: number | null;
  tmdbId?: string | null;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const typeLabel = mediaType === 'tv' ? '电视剧' : '电影';
  const currentTmdb = String(tmdbId || '').trim();
  const partOptions = mediaType === 'tv' ? RESCRAPE_PART_OPTIONS_TV : RESCRAPE_PART_OPTIONS_MOVIE;
  const metaPartOptions = partOptions.filter((p) => p.group === 'meta');
  const extraPartOptions = partOptions.filter((p) => p.group === 'extra');
  const [parts, setParts] = useState<Set<RescrapePartId>>(() => new Set(partOptions.map((p) => p.id)));
  const allPartsRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(title || '');
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [candidates, setCandidates] = useState<TmdbCandidate[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const started = useRef(false);

  const selectedPartIds = partOptions.filter((p) => parts.has(p.id)).map((p) => p.id);
  const selectedPartLabels = partOptions.filter((p) => parts.has(p.id)).map((p) => p.label);
  const allSelected = parts.size === partOptions.length;
  const selectionSummary =
    selectedPartIds.length === 0
      ? ''
      : allSelected
        ? '全部内容（' + partOptions.length + ' 项）'
        : selectedPartLabels.join('、');

  useEffect(() => {
    if (allPartsRef.current) {
      allPartsRef.current.indeterminate = parts.size > 0 && parts.size < partOptions.length;
    }
  }, [parts, partOptions]);

  function toggleAll(checked: boolean): void {
    setError('');
    setParts(checked ? new Set(partOptions.map((p) => p.id)) : new Set());
  }

  function togglePart(id: RescrapePartId): void {
    setError('');
    setParts((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const runSearch = useCallback(
    async (q: string) => {
      const keyword = q.trim();
      if (!keyword) {
        setError('请输入要搜索的片名、剧名或 IMDb ID');
        return;
      }
      setSearching(true);
      setError('');
      setSearched(false);
      setCandidates([]);
      setSelectedId(null);
      try {
        const r = await apiGet<TmdbSearchData>('manage.php', {
          action: 'tmdb_search',
          itemId,
          q: keyword,
          year: year ? String(year) : undefined,
        });
        const list = r.candidates || [];
        setCandidates(list);
        const preferred = currentTmdb !== '' ? list.find((c) => String(c.id) === currentTmdb) : undefined;
        setSelectedId(preferred ? preferred.id : list.length > 0 ? list[0].id : null);
        setSearched(true);
      } catch (e) {
        setError(msg(e));
      } finally {
        setSearching(false);
      }
    },
    [itemId, year, currentTmdb],
  );

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if ((title || '').trim() !== '') void runSearch(title.trim());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selected = candidates.find((c) => c.id === selectedId) || null;

  async function confirm(): Promise<void> {
    if (!selected || busy || selectedPartIds.length === 0) return;
    setBusy(true);
    setError('');
    try {
      const r = await apiPost<ManageResult>('manage.php', {
        action: 'item_rescrape',
        itemId,
        tmdbId: selected.id,
        parts: selectedPartIds,
      });
      const info = r.tmdb;
      const msgParts = ['已重选刮削' + (info ? '：' + info.title + (info.year ? ' (' + info.year + ')' : '') : '')];
      const labelById = new Map<string, string>(partOptions.map((p) => [p.id, p.label]));
      const resultIds = r.updatedParts && r.updatedParts.length > 0 ? r.updatedParts : selectedPartIds;
      const resultLabels = resultIds
        .map((id) => labelById.get(id) || (id === 'basic' ? '基本信息' : ''))
        .filter((x): x is string => Boolean(x));
      if (resultLabels.length > 0) {
        msgParts.push(
          '已更新：' + (allSelected && resultLabels.length === partOptions.length ? '全部内容（' + resultLabels.length + ' 项）' : resultLabels.join('、')),
        );
      }
      if (r.nfoUpdated) {
        msgParts.push('NFO 已重写');
        if (r.backupPath) msgParts.push('原 NFO 已备份');
      }
      const imgs = r.images?.downloaded || [];
      if (imgs.length > 0) msgParts.push('已更新图片 ' + imgs.length + ' 张');
      const failedImgs = r.images?.failed || [];
      if (failedImgs.length > 0) msgParts.push('失败图片：' + failedImgs.join('、'));
      const missingImgs = r.missingImages || [];
      if (missingImgs.length > 0) msgParts.push('TMDB 无可用图片：' + missingImgs.join('、'));
      onDone(msgParts.join('，'));
    } catch (e) {
      setError(msg(e));
      setBusy(false);
    }
  }

  const subtitle = [title ? title + (year ? ' (' + year + ')' : '') : '', currentTmdb ? 'TMDB ' + currentTmdb : ''].filter(Boolean).join(' · ');

  return (
    <Modal title={'重选刮削 · ' + typeLabel} subtitle={subtitle} onClose={onClose} wide bodyClass="scrape-modal-body">
      <div className="hint">
        搜索并选择 TMDB 条目，并按字段勾选要更新的内容；未勾选的字段保持原值。覆盖前自动备份，不修改现有目录名与视频文件名。
      </div>
      <form
        className="filter-form tmdb-search-form scrape-search-form"
        onSubmit={(e) => {
          e.preventDefault();
          void runSearch(query);
        }}
      >
        <input
          className="input filter-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="片名 / 剧名 / IMDb ID（tt...）"
          aria-label="TMDB 搜索关键词"
          disabled={searching || busy}
        />
        <button className="btn primary" type="submit" disabled={searching || busy || query.trim() === ''}>
          {searching ? '搜索中...' : '搜索'}
        </button>
      </form>

      {error ? <div className="error-box"><span>{error}</span></div> : null}
      {searching ? <Loading text="正在查询 TMDB..." /> : null}
      {!searching && searched && candidates.length === 0 && !error ? (
        <EmptyState title="没有找到匹配结果" hint="可尝试输入更准确的片名、英文原名或 IMDb ID（tt...）后重试。" />
      ) : null}
      {candidates.length > 0 ? (
        <div className="scrape-layout">
          <div className="scrape-results" role="listbox" aria-label="搜索结果">
            <div className="scrape-results-head">
              <span>名称</span>
              <span>年份</span>
              <span>TMDB ID</span>
              <span>匹配度</span>
            </div>
            {candidates.map((c) => (
              <button
                type="button"
                key={c.id}
                className={'scrape-result' + (c.id === selectedId ? ' active' : '')}
                onClick={() => setSelectedId(c.id)}
                role="option"
                aria-selected={c.id === selectedId}
                disabled={busy}
              >
                <span className="scrape-result-title">
                  {c.title}
                  {c.original_title && c.original_title !== c.title ? <small>{c.original_title}</small> : null}
                </span>
                <span>{c.year || '—'}</span>
                <span>{c.id}</span>
                <span className="scrape-score">{c.score != null ? c.score + '%' : '—'}</span>
              </button>
            ))}
          </div>
          <div className="scrape-preview">
            {selected ? (
              <>
                {selected.poster_path ? (
                  <img
                    className="scrape-poster"
                    src={'https://image.tmdb.org/t/p/w185' + selected.poster_path}
                    alt={selected.title}
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).style.display = 'none';
                    }}
                  />
                ) : (
                  <div className="scrape-poster scrape-poster-empty">无海报</div>
                )}
                <div className="scrape-preview-body">
                  <h3>
                    {selected.title}
                    {selected.year ? ' (' + selected.year + ')' : ''}
                  </h3>
                  {selected.original_title && selected.original_title !== selected.title ? (
                    <div className="hint">{selected.original_title}</div>
                  ) : null}
                  <div className="detail-meta">
                    <span>TMDB {selected.id}</span>
                    {selected.vote_average != null ? (
                      <span className="rating-text">★ {formatRating(selected.vote_average)}</span>
                    ) : null}
                  </div>
                  <p className="scrape-overview">{selected.overview || '暂无简介。'}</p>
                </div>
              </>
            ) : (
              <div className="hint">请选择左侧搜索结果。</div>
            )}
          </div>
        </div>
      ) : null}

      <div className="scrape-parts" role="group" aria-label="刮削内容">
        <div className="scrape-parts-head">
          <span className="scrape-parts-title">刮削内容</span>
          <span className="hint">仅更新勾选的部分，未勾选的保持原样</span>
          <label className="scrape-parts-all">
            <input
              ref={allPartsRef}
              type="checkbox"
              checked={allSelected}
              onChange={(e) => toggleAll(e.target.checked)}
              disabled={busy}
            />
            全选
          </label>
        </div>
        <div className="scrape-parts-group">
          <div className="scrape-parts-group-title">元数据字段</div>
          <div className="scrape-parts-grid">
            {metaPartOptions.map((opt) => {
              const checked = parts.has(opt.id);
              return (
                <label key={opt.id} className={'scrape-part' + (checked ? ' checked' : '')}>
                  <input type="checkbox" checked={checked} onChange={() => togglePart(opt.id)} disabled={busy} />
                  <span className="scrape-part-label">{opt.label}</span>
                </label>
              );
            })}
          </div>
        </div>
        <div className="scrape-parts-group">
          <div className="scrape-parts-group-title">演职人员与图片</div>
          <div className="scrape-parts-grid">
            {extraPartOptions.map((opt) => {
              const checked = parts.has(opt.id);
              return (
                <label key={opt.id} className={'scrape-part' + (checked ? ' checked' : '')}>
                  <input type="checkbox" checked={checked} onChange={() => togglePart(opt.id)} disabled={busy} />
                  <span className="scrape-part-label">{opt.label}</span>
                </label>
              );
            })}
          </div>
        </div>
      </div>

      <div className="modal-foot">
        <span className="hint">
          {selected
            ? selectedPartIds.length > 0
              ? '将按「' + selected.title + (selected.year ? ' (' + selected.year + ')' : '') + '」更新：' + selectionSummary
              : '请至少选择一项刮削内容'
            : '请搜索并选择目标影视'}
        </span>
        <div className="modal-buttons">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>取消</button>
          <button
            type="button"
            className="btn primary"
            onClick={() => void confirm()}
            disabled={!selected || busy || searching || selectedPartIds.length === 0}
          >
            {busy ? '正在重选刮削...' : '重选并刮削'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

const UPLOAD_MAX_SIDE = 2400;
const UPLOAD_MAX_BYTES = 1800 * 1024;
const UPLOAD_ACCEPT = 'image/jpeg,image/png,image/webp,image/bmp,image/gif';

type UploadImage = {
  blob: Blob;
  previewUrl: string;
  name: string;
  width: number;
  height: number;
  size: number;
};

function loadUploadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('无法读取图片文件，请选择有效的 JPG / PNG / WebP / BMP / GIF 图片'));
    };
    img.src = url;
  });
}

function encodeCanvasJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('图片转换失败'))), 'image/jpeg', quality);
  });
}

/** 将用户选择的本地图片整理为可上传的 JPG（保留符合大小限制的 JPG 原图，其他格式/过大图片自动缩放压缩） */
async function prepareUploadImage(file: File): Promise<UploadImage> {
  if (!file || file.size <= 0) throw new Error('请选择有效的图片文件');
  if (file.size > 40 * 1024 * 1024) throw new Error('图片文件过大（最大 40MB）');
  const img = await loadUploadImage(file);
  const nw = img.naturalWidth || img.width;
  const nh = img.naturalHeight || img.height;
  if (!nw || !nh) throw new Error('无法读取图片尺寸');
  const isJpeg = file.type === 'image/jpeg' || /\.jpe?g$/i.test(file.name);
  if (isJpeg && file.size <= UPLOAD_MAX_BYTES && Math.max(nw, nh) <= UPLOAD_MAX_SIDE) {
    return {
      blob: file,
      previewUrl: URL.createObjectURL(file),
      name: file.name,
      width: nw,
      height: nh,
      size: file.size,
    };
  }
  const scale = Math.min(1, UPLOAD_MAX_SIDE / Math.max(nw, nh));
  let w = Math.max(1, Math.round(nw * scale));
  let h = Math.max(1, Math.round(nh * scale));
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('当前浏览器不支持图片处理，请上传 JPG 图片');
  const draw = (cw: number, ch: number): void => {
    canvas.width = cw;
    canvas.height = ch;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, cw, ch);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, cw, ch);
  };
  draw(w, h);
  let quality = 0.9;
  let blob = await encodeCanvasJpeg(canvas, quality);
  while (blob.size > UPLOAD_MAX_BYTES && quality > 0.66) {
    quality = Math.max(0.65, quality - 0.07);
    blob = await encodeCanvasJpeg(canvas, quality);
  }
  let guard = 0;
  while (blob.size > UPLOAD_MAX_BYTES && guard < 6) {
    guard++;
    w = Math.max(1, Math.round(w * 0.82));
    h = Math.max(1, Math.round(h * 0.82));
    draw(w, h);
    blob = await encodeCanvasJpeg(canvas, 0.82);
  }
  if (blob.size > 4 * 1024 * 1024) throw new Error('图片压缩后仍然过大，请选择较小的图片');
  const baseName = file.name.replace(/\.[^.]+$/, '') || 'upload';
  return {
    blob,
    previewUrl: URL.createObjectURL(blob),
    name: baseName + '.jpg',
    width: w,
    height: h,
    size: blob.size,
  };
}

export function ItemImageDialog({
  itemId,
  kind,
  season,
  episodeId,
  title,
  onClose,
  onDone,
}: {
  itemId: string;
  kind: 'poster' | 'fanart' | 'season_poster' | 'episode_image';
  season?: number;
  episodeId?: string;
  title: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const data = useFetch(
    () =>
      apiGet<ImageCandidatesData>('manage.php', {
        action: 'image_candidates',
        itemId,
        kind,
        season: season != null ? season : undefined,
        episodeId: episodeId || undefined,
      }),
    [itemId, kind, season, episodeId],
  );
  const [selected, setSelected] = useState<{ type: 'tmdb' | 'local' | 'upload'; key: string } | null>(null);
  const [upload, setUpload] = useState<UploadImage | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const kindLabel = kind === 'poster' ? '封面' : kind === 'fanart' ? '同人画' : kind === 'season_poster' ? '季海报' : '缩略图';

  useEffect(() => {
    setSelected(null);
    setUpload(null);
    setPreparing(false);
    setError('');
  }, [itemId, kind, season, episodeId]);

  useEffect(() => {
    if (!upload) return;
    return () => URL.revokeObjectURL(upload.previewUrl);
  }, [upload]);

  async function handlePickFile(file: File): Promise<void> {
    if (busy || preparing) return;
    setPreparing(true);
    setError('');
    try {
      const prepared = await prepareUploadImage(file);
      setUpload(prepared);
      setSelected({ type: 'upload', key: 'upload' });
    } catch (e) {
      setError(msg(e));
    } finally {
      setPreparing(false);
    }
  }

  async function apply(): Promise<void> {
    if (!selected || busy || preparing) return;
    if (selected.type === 'upload' && !upload) return;
    setBusy(true);
    setError('');
    try {
      let r: ManageResult;
      if (selected.type === 'upload' && upload) {
        const form = new FormData();
        form.append('action', 'item_set_image');
        form.append('itemId', itemId);
        form.append('kind', kind);
        if (season != null) form.append('season', String(season));
        if (episodeId) form.append('episodeId', episodeId);
        form.append('file', upload.blob, upload.name || 'upload.jpg');
        r = await apiUpload<ManageResult>('manage.php', form);
      } else {
        const body: Record<string, unknown> = { action: 'item_set_image', itemId, kind };
        if (season != null) body.season = season;
        if (episodeId) body.episodeId = episodeId;
        if (selected.type === 'tmdb') body.tmdbPath = selected.key;
        else body.localName = selected.key;
        r = await apiPost<ManageResult>('manage.php', body);
      }
      const parts = ['已更换' + kindLabel];
      if (r.backupPath) parts.push('原图已备份');
      onDone(parts.join('，'));
    } catch (e) {
      setError(msg(e));
      setBusy(false);
    }
  }

  const d = data.data;
  const destName = d?.destName || (kind === 'poster' ? 'poster.jpg' : kind === 'fanart' ? 'fanart.jpg' : '');
  return (
    <Modal title={'选择' + kindLabel} subtitle={title} onClose={onClose} wide bodyClass="image-modal-body">
      {data.error && !d ? <ErrorBox message={data.error} onRetry={data.reload} /> : null}
      {data.loading && !d ? <Loading text="正在读取图片候选..." /> : null}
      {error ? <div className="error-box"><span>{error}</span></div> : null}
      {d ? (
        <>
          {d.warning ? <div className="warn-box">{d.warning}</div> : null}
          <div className="image-picker-scroll">
            <h3 className="image-picker-title">本地上传</h3>
            <div className="image-upload-bar">
              <button
                type="button"
                className="btn small"
                onClick={() => fileInputRef.current?.click()}
                disabled={busy || preparing}
              >
                {preparing ? '正在处理图片...' : upload ? '重新选择本地图片' : '选择本地图片'}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                className="image-upload-input"
                accept={UPLOAD_ACCEPT}
                onChange={(e) => {
                  const input = e.currentTarget;
                  const f = input.files && input.files[0];
                  input.value = '';
                  if (f) void handlePickFile(f);
                }}
                disabled={busy || preparing}
                aria-label="选择本地图片文件"
              />
              <span className="hint">支持 JPG / PNG / WebP / BMP / GIF；非 JPG 或过大图片会自动转为 JPG 并压缩</span>
            </div>
            {upload ? (
              <div className={'image-picker-grid kind-' + kind}>
                <button
                  type="button"
                  className={'image-pick-item' + (selected?.type === 'upload' ? ' active' : '')}
                  onClick={() => {
                    setSelected({ type: 'upload', key: 'upload' });
                    setError('');
                  }}
                  disabled={busy}
                  title={'使用上传的图片 ' + upload.name}
                >
                  <img src={upload.previewUrl} alt="上传图片预览" />
                  <span className="image-pick-meta">
                    <span className="image-pick-name">{upload.name}</span>
                    <span>{upload.width}×{upload.height} · {formatSize(upload.size)}</span>
                  </span>
                </button>
              </div>
            ) : null}
            <h3 className="image-picker-title">目录内本地图片（{d.local.length}）</h3>
            {d.local.length === 0 ? (
              <div className="hint">目录内暂无可选本地图片（仅支持 JPG/JPEG）。</div>
            ) : (
              <div className={'image-picker-grid kind-' + kind}>
                {d.local.map((l) => {
                  const isCurrent = l.name.toLowerCase() === destName.toLowerCase();
                  const isSel = selected?.type === 'local' && selected.key === l.name;
                  return (
                    <button
                      type="button"
                      key={'local:' + l.name}
                      className={'image-pick-item' + (isSel ? ' active' : '')}
                      onClick={() => setSelected({ type: 'local', key: l.name })}
                      disabled={busy || isCurrent}
                      title={isCurrent ? '当前图片' : '使用本地图片 ' + l.name}
                    >
                      <img src={imageUrl(l.path, 240)} alt={l.name} loading="lazy" />
                      <span className="image-pick-meta">
                        <span className="image-pick-name">{l.name}</span>
                        {isCurrent ? <span className="image-pick-badge">当前</span> : <span>{formatSize(l.size)}</span>}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
            <h3 className="image-picker-title">TMDB 图片候选（{d.candidates.length}）</h3>
            {d.candidates.length === 0 ? (
              <div className="hint">没有获取到 TMDB 候选图片。</div>
            ) : (
              <div className={'image-picker-grid kind-' + kind}>
                {d.candidates.map((c) => {
                  const isSel = selected?.type === 'tmdb' && selected.key === c.file_path;
                  return (
                    <button
                      type="button"
                      key={'tmdb:' + c.file_path}
                      className={'image-pick-item' + (isSel ? ' active' : '')}
                      onClick={() => setSelected({ type: 'tmdb', key: c.file_path })}
                      disabled={busy}
                      title={'选择 TMDB 图片 ' + c.file_path}
                    >
                      <img src={c.preview_url} alt={c.file_path} loading="lazy" />
                      <span className="image-pick-meta">
                        <span className="image-pick-name">
                          {(c.language || '无语言').toUpperCase()}
                          {c.width && c.height ? ' · ' + c.width + '×' + c.height : ''}
                        </span>
                        {c.vote_average ? <span className="image-pick-badge">★ {Number(c.vote_average).toFixed(1)}</span> : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <div className="modal-foot">
            <span className="hint">
              {selected
                ? selected.type === 'local'
                  ? '将使用目录内图片：' + selected.key
                  : selected.type === 'upload'
                    ? '将上传本地图片「' + (upload?.name || '') + '」并替换当前' + kindLabel
                    : '将从 TMDB 下载所选图片并替换当前' + kindLabel
                : preparing
                  ? '正在处理上传图片...'
                  : '请选择一张图片'}
            </span>
            <div className="modal-buttons">
              <button type="button" className="btn" onClick={onClose} disabled={busy}>取消</button>
              <button type="button" className="btn primary" onClick={() => void apply()} disabled={!selected || busy || preparing}>
                {busy ? '正在应用...' : '应用为' + kindLabel}
              </button>
            </div>
          </div>
        </>
      ) : null}
    </Modal>
  );
}
