import { useEffect, useMemo, useState, useRef } from 'react';
import { tr } from './i18n';
import type { FormEvent } from 'react';
import { apiGet, useFetch } from './api';
import { BatchScrapeDialog, DeleteDialog, RenameDialog, ScrapeDialog } from './ManageDialogs';
import { buildUrl, navigate } from './router';
import type { Route } from './router';
import {
  EmptyState,
  ErrorBox,
  ItemCard,
  Loading,
  Poster,
  Pagination,
  StatePill,
  RatingPair,
  episodeCode,
  formatDuration,
  formatSize,
  formatTime,
} from './components';
import type {
  FacetsData,
  ItemSummary,
  ListData,
  PendingData,
  PendingItem,
  ScanSummary,
  SearchData,
  StatsData,
  SuggestData,
  SuggestItem,
} from './types';

// ============ 仪表盘 ============

export function HomePage({ refreshKey, authed }: { refreshKey: number; authed: boolean }) {
  const [showScanDetail, setShowScanDetail] = useState(false);
  const { data, error, loading, reload } = useFetch(() => apiGet<StatsData>('library.php', { action: 'stats' }), [refreshKey]);
  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorBox message={error} onRetry={reload} />;
  if (!data) return null;
  if (!data.initialized) {
    return (
      <div className="page">
        <div className="page-head">
          <div>
            <h1>{tr("仪表盘")}</h1>
            <p className="page-sub">{tr("媒体库尚未建立索引")}</p>
          </div>
        </div>
        <EmptyState
          title={tr("还没有扫描过媒体库")}
          hint={authed ? tr("点击右上角「立即扫描」，只读解析 电影 / 电视剧 目录并建立索引（不会改动任何媒体文件）。") : tr("媒体库尚未初始化，请登录后由管理员执行扫描。")}
        />
      </div>
    );
  }
  const movies = data.movies || { total: 0, ok: 0, missing_artwork: 0, size: 0 };
  const tv = data.tv || { shows: 0, ok: 0, missing_artwork: 0, episodes: 0, episodes_pending: 0, size: 0 };
  const pending = data.pending || { pending: 0, anomaly: 0, ignored: 0 };
  const last = data.lastScan || null;
  const res: ScanSummary | null = last && last.result ? last.result : null;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>{tr("仪表盘")}</h1>
          <p className="page-sub">{authed ? tr("媒体库索引与扫描概况") : tr("媒体库概览")}</p>
        </div>
      </div>

      <div className="stat-cards">
        <a className="stat-card" href="#/movies">
          <div className="stat-card-label">{tr("电影")}</div>
          <div className="stat-card-num">{movies.total}</div>
          <div className="stat-card-detail">
            {authed ? (
              <>{tr("已整理")}{movies.ok}{tr(" · 缺图 ")}{movies.missing_artwork}
                <br />
              </>
            ) : null}{tr("占用")}{formatSize(movies.size)}
          </div>
        </a>
        <a className="stat-card" href="#/tv">
          <div className="stat-card-label">{tr("电视剧")}</div>
          <div className="stat-card-num">{tv.shows}</div>
          <div className="stat-card-detail">
            {tv.episodes}{tr(" 集")}{authed ? tr(" · 集待整理 ") + tv.episodes_pending : ''}
            <br />
            {authed ? tr("缺图 ") + tv.missing_artwork + tr(" 部 · ") : ''}{tr("占用 ")}{formatSize(tv.size)}
          </div>
        </a>
        {authed ? (
          <a className="stat-card warn" href="#/pending">
            <div className="stat-card-label">{tr("待整理 / 异常")}</div>
            <div className="stat-card-num">{pending.pending + pending.anomaly}</div>
            <div className="stat-card-detail">{tr("待整理")}{pending.pending}{tr(" · 异常 ")}{pending.anomaly}
              <br />{tr("可重命名 / 重建 NFO / 删除")}</div>
          </a>
        ) : null}
        {authed ? (
        <button
          type="button"
          className={'stat-card stat-card-button' + (showScanDetail ? ' active' : '')}
          onClick={() => setShowScanDetail((v) => !v)}
          aria-expanded={showScanDetail}
          aria-controls="last-scan-detail"
          title={showScanDetail ? tr("收起最近一次扫描详情") : tr("展开最近一次扫描详情")}
        >
          <div className="stat-card-label">{tr("最近扫描")}</div>
          <div className="stat-card-num small">{last ? (last.status === 'done' ? tr("完成") : last.status === 'failed' ? tr("失败") : tr("进行中")) : tr("未扫描")}</div>
          <div className="stat-card-detail">
            {last ? (
              <>
                {formatTime(last.finished_at || last.started_at || last.created_at)}
                <br />
                {res ? tr("耗时 ") + formatDuration(res.durationMs) : last.error || last.phase || ''}
              </>
            ) : (
              tr("点击右上角「立即扫描」")
            )}
          </div>
        </button>
        ) : null}
      </div>

      {authed && showScanDetail ? (
      <section className="panel" id="last-scan-detail">
        <div className="panel-head">
          <h2>{tr("最近一次扫描详情")}</h2>
          {last ? (
            <span className="hint">
              <code>{last.id}</code>
            </span>
          ) : null}
        </div>
        {!last ? (
          <div className="hint">{tr("尚未执行过扫描。")}</div>
        ) : res ? (
          <div className="scan-grid">
            <div>
              <div className="sg-label">{tr("电影目录")}</div>
              <div className="sg-val">{res.movies.total}</div>
              <div className="sg-sub">{tr("已整理")}{res.movies.ok}{tr(" · 缺图 ")}{res.movies.missing_artwork}
                <br />{tr("待整理")}{res.movies.pending}{tr(" · 异常 ")}{res.movies.anomaly}{tr(" · 未变动跳过 ")}{res.movies.unchanged ?? 0}
              </div>
            </div>
            <div>
              <div className="sg-label">{tr("电视剧")}</div>
              <div className="sg-val">
                {res.tv.shows}{tr(" 部 / ")}{res.tv.episodes}{tr("集")}</div>
              <div className="sg-sub">{tr("已整理")}{res.tv.ok}{tr(" 部 · 缺图 ")}{res.tv.missing_artwork}{tr("部")}<br />{tr("待整理")}{res.tv.pending}{tr(" · 异常 ")}{res.tv.anomaly}{tr(" · 集待整理 ")}{res.tv.episodes_pending}{tr(" · 未变动跳过 ")}{res.tv.unchanged ?? 0}{tr("部")}</div>
            </div>
            <div>
              <div className="sg-label">{tr("索引")}</div>
              <div className="sg-val">{res.fts}{tr(" 文档")}</div>
              <div className="sg-sub">
                {res.genres}{tr("个类型")}<br />{tr("耗时")}{formatDuration(res.durationMs)}
              </div>
            </div>
          </div>
        ) : last.status === 'failed' ? (
          <div className="error-text">{tr("扫描失败：")}{last.error || tr("未知错误")}</div>
        ) : (
          <div className="hint">
            {last.phase || tr("进行中")} {last.progress} / {last.total}
          </div>
        )}
      </section>
      ) : null}

      {data.recent && data.recent.length > 0 ? (
        <section className="panel">
          <div className="panel-head">
            <h2>{tr("最近加入索引")}</h2>
            <a className="link" href="#/movies">{tr("全部电影 →")}</a>
          </div>
          <div className="poster-grid">
            {data.recent.map((it) => (
              <ItemCard key={it.id} item={it} />
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}

// ============ 电影 / 电视剧 浏览 ============

const SORT_OPTIONS: Array<{ value: string; label: string; hint?: string }> = [
  { value: 'title', label: "标题" },
  { value: 'year', label: "年份" },
  { value: 'rating', label: "评分" },
  { value: 'size', label: "大小" },
  { value: 'added', label: "加入时间", hint: "电影/电视剧文件夹的创建时间（放入 NAS 的时间）" },
  { value: 'updated', label: "更新时间", hint: "文件夹内视频文件的最近变动时间（创建、重命名、修改）" },
];

function highlightMatch(text: string, query: string) {
  const lower = text.toLowerCase();
  const idx = lower.indexOf(query.toLowerCase());
  if (idx < 0 || !query) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="suggest-mark">{text.slice(idx, idx + query.length)}</mark>
      {text.slice(idx + query.length)}
    </>
  );
}

const DEFAULT_SORT_MOVIE = 'added';
const DEFAULT_SORT_TV = 'updated';
const defaultOrderFor = (sort: string): 'asc' | 'desc' => (sort === 'title' ? 'asc' : 'desc');

const ORG_OPTION_LIMIT = 50;

function OrgFilterCombobox({
  type,
  value,
  options,
  onSelect,
}: {
  type: 'movie' | 'tv';
  value: string;
  options: Array<{ name: string; count: number }>;
  onSelect: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(-1);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const listId = 'org-combo-list-' + type;
  const labelAll = type === 'movie' ? tr("全部制作公司") : tr("全部公司 / 平台");
  const kindLabel = type === 'movie' ? tr("制作公司") : tr("公司 / 平台");
  const trimmedQuery = query.trim();
  const lowerQuery = trimmedQuery.toLowerCase();

  const filtered = useMemo(() => {
    if (!lowerQuery) return options;
    return options.filter((o) => o.name.toLowerCase().includes(lowerQuery));
  }, [options, lowerQuery]);

  const entries = useMemo(() => {
    const list = filtered.slice(0, ORG_OPTION_LIMIT).map((o) => ({ name: o.name, label: o.name, count: o.count as number | null }));
    if (!lowerQuery) list.unshift({ name: '', label: labelAll, count: null });
    return list;
  }, [filtered, lowerQuery, labelAll]);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
        setQuery('');
        setActive(-1);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  const closeCombo = (refocus = false): void => {
    setOpen(false);
    setQuery('');
    setActive(-1);
    if (refocus) window.setTimeout(() => triggerRef.current?.focus(), 0);
  };

  const openCombo = (): void => {
    setQuery('');
    const idx = entries.findIndex((e) => e.name === value);
    setActive(idx >= 0 ? idx : 0);
    setOpen(true);
  };

  const choose = (name: string): void => {
    closeCombo(true);
    if (name !== value) onSelect(name);
  };

  return (
    <div className="org-combo" ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className={'input select org-combo-trigger' + (open ? ' open' : '') + (value ? ' has-value' : '')}
        onClick={() => (open ? closeCombo() : openCombo())}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            if (!open) openCombo();
          } else if (e.key === 'Escape' && open) {
            e.preventDefault();
            closeCombo();
          }
        }}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={kindLabel}
        title={value || labelAll}
      >
        <span className="org-combo-value">{value || labelAll}</span>
        <span className="org-combo-caret" aria-hidden="true">▾</span>
      </button>
      {value ? (
        <button
          type="button"
          className="org-combo-clear"
          aria-label={tr("清除") + kindLabel + tr("筛选")}
          title={tr("清除筛选")}
          onClick={(e) => {
            e.stopPropagation();
            closeCombo();
            if (value) onSelect('');
          }}
        >
          ×
        </button>
      ) : null}
      {open ? (
        <div className="org-combo-pop">
          <input
            ref={inputRef}
            className="input org-combo-search"
            type="text"
            autoComplete="off"
            placeholder={type === 'movie' ? tr("搜索制作公司…") : tr("搜索公司 / 平台…")}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (entries.length > 0) setActive((i) => (i < 0 || i >= entries.length - 1 ? 0 : i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (entries.length > 0) setActive((i) => (i <= 0 || i >= entries.length ? entries.length - 1 : i - 1));
              } else if (e.key === 'Home') {
                e.preventDefault();
                setActive(0);
              } else if (e.key === 'End') {
                e.preventDefault();
                setActive(entries.length > 0 ? entries.length - 1 : -1);
              } else if (e.key === 'Enter') {
                e.preventDefault();
                if (active >= 0 && active < entries.length) choose(entries[active].name);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                closeCombo(true);
              } else if (e.key === 'Tab') {
                closeCombo();
              }
            }}
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={active >= 0 && active < entries.length ? listId + '-opt-' + active : undefined}
            aria-label={type === 'movie' ? tr("搜索制作公司") : tr("搜索公司 / 平台")}
          />
          <div className="org-combo-list" id={listId} role="listbox" aria-label={kindLabel}>
            {entries.length === 0 ? (
              <div className="org-combo-empty">{tr("没有匹配的")}{kindLabel}{tr("，请换个关键词试试")}</div>
            ) : (
              entries.map((e, idx) => {
                const selected = e.name === value;
                return (
                  <button
                    key={e.name || '__all'}
                    id={listId + '-opt-' + idx}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className={'org-combo-option' + (idx === active ? ' active' : '') + (selected ? ' selected' : '')}
                    onMouseEnter={() => setActive(idx)}
                    onMouseDown={(ev) => ev.preventDefault()}
                    onClick={() => choose(e.name)}
                  >
                    <span className="org-combo-option-name">
                      {trimmedQuery ? highlightMatch(e.label, trimmedQuery) : e.label}
                    </span>
                    {e.count !== null ? <span className="org-combo-option-count">{e.count}</span> : null}
                    {selected ? <span className="org-combo-check" aria-hidden="true">✓</span> : null}
                  </button>
                );
              })
            )}
          </div>
          <div className="org-combo-foot">
            {lowerQuery
              ? filtered.length > ORG_OPTION_LIMIT
                ? tr("匹配 ") + filtered.length + tr(" 项，仅显示前 ") + ORG_OPTION_LIMIT + tr(" 项，请输入更精确的关键词")
                : tr("匹配 ") + filtered.length + tr(" 项")
              : options.length > ORG_OPTION_LIMIT
                ? tr("共 ") + options.length + tr(" 个选项，已显示数量最多的前 ") + ORG_OPTION_LIMIT + tr(" 项，输入关键词可搜索全部")
                : tr("共 ") + options.length + tr(" 个选项")}
            {' · '}{tr("↑↓ 选择 · Enter 确认 · Esc 关闭")}</div>
        </div>
      ) : null}
    </div>
  );
}

export function LibraryPage({ type, route, refreshKey }: { type: 'movie' | 'tv'; route: Route; refreshKey: number }) {
  const base = type === 'movie' ? '/movies' : '/tv';
  const params = route.params;
  const page = Math.max(1, Number(params.get('page') || '1') || 1);
  const q = params.get('q') || '';
  const genre = params.get('genre') || '';
  const year = params.get('year') || '';
  const org = params.get('org') || '';
  const seasons = type === 'tv' ? params.get('seasons') || '' : '';
  const defaultSort = type === 'tv' ? DEFAULT_SORT_TV : DEFAULT_SORT_MOVIE;
  const sort = params.get('sort') || defaultSort;
  const defaultOrder = defaultOrderFor(sort);
  const orderParam = params.get('order');
  const effectiveOrder = orderParam === 'asc' || orderParam === 'desc' ? orderParam : defaultOrder;
  const pageSize = 40;

  const [searchText, setSearchText] = useState(q);
  useEffect(() => {
    setSearchText(q);
  }, [q]);

  const [suggestions, setSuggestions] = useState<SuggestItem[]>([]);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [suggestLoading, setSuggestLoading] = useState(false);
  const [suggestActive, setSuggestActive] = useState(-1);
  const suggestWrapRef = useRef<HTMLDivElement | null>(null);
  const suggestQuery = searchText.trim();

  useEffect(() => {
    if (!suggestQuery) {
      setSuggestions([]);
      setSuggestActive(-1);
      setSuggestLoading(false);
      return;
    }
    let cancelled = false;
    setSuggestLoading(true);
    const timer = window.setTimeout(() => {
      apiGet<SuggestData>('library.php', { action: 'suggest', type, q: suggestQuery, limit: 8 })
        .then((r) => {
          if (cancelled) return;
          setSuggestions(r.items || []);
          setSuggestActive(-1);
          setSuggestLoading(false);
          setSuggestOpen(true);
        })
        .catch(() => {
          if (cancelled) return;
          setSuggestions([]);
          setSuggestLoading(false);
        });
    }, 160);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [suggestQuery, type, refreshKey]);

  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (suggestWrapRef.current && !suggestWrapRef.current.contains(e.target as Node)) {
        setSuggestOpen(false);
        setSuggestActive(-1);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, []);

  const listFrom = route.hash.startsWith('/') ? route.hash : '/' + route.hash;
  const openSuggestion = (item: SuggestItem): void => {
    setSuggestOpen(false);
    setSuggestActive(-1);
    navigate((item.type === 'tv' ? '/tv/' : '/movie/') + item.id + '?from=' + encodeURIComponent(listFrom));
  };

  const list = useFetch(
    () =>
      apiGet<ListData>('library.php', {
        action: type === 'movie' ? 'movies' : 'tv',
        page,
        pageSize,
        q: q || undefined,
        genre: genre || undefined,
        year: year || undefined,
        org: org || undefined,
        seasons: type === 'tv' && seasons ? seasons : undefined,
        sort,
        order: effectiveOrder,
      }),
    [type, page, pageSize, q, genre, year, org, seasons, sort, effectiveOrder, refreshKey],
  );
  const facets = useFetch(() => apiGet<FacetsData>('library.php', { action: 'facets', type }), [type, refreshKey]);

  const go = (patch: Record<string, string | undefined>, resetPage = true): void => {
    const nSort = patch.sort !== undefined ? patch.sort || defaultSort : sort;
    const nOrder = patch.order !== undefined ? patch.order || '' : effectiveOrder;
    const nDef = defaultOrderFor(nSort);
    const nPage = resetPage ? undefined : patch.page !== undefined ? patch.page : page > 1 ? String(page) : undefined;
    navigate(
      buildUrl(base, {
        q: patch.q !== undefined ? patch.q : q,
        genre: patch.genre !== undefined ? patch.genre : genre,
        year: patch.year !== undefined ? patch.year : year,
        org: patch.org !== undefined ? patch.org : org,
        seasons: type === 'tv' ? (patch.seasons !== undefined ? patch.seasons : seasons) : undefined,
        sort: nSort === defaultSort ? undefined : nSort,
        order: nOrder === nDef ? undefined : nOrder,
        page: nPage,
      }),
    );
  };

  const submitSearch = (e: FormEvent) => {
    e.preventDefault();
    go({ q: searchText.trim() });
  };

  const hasFilter = !!(q || genre || year || org || seasons);
  const label = type === 'movie' ? tr("电影") : tr("电视剧");
  const data = list.data;
  const items: ItemSummary[] = data ? data.items : [];

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>{label}</h1>
          <p className="page-sub">
            {data && data.ok ? tr("共 ") + data.total + ' ' + (type === 'movie' ? tr("部") : tr("部电视剧")) : tr("浏览媒体库")}
            {q ? tr(" · 筛选「") + q + '」' : ''}
            {org ? ' · ' + (type === 'movie' ? tr("制作公司「") : tr("公司 / 平台「")) + org + '」' : ''}
            {seasons === 'missing' ? tr(" · 季缺失") : seasons === 'complete' ? tr(" · 季完整") : ''}
          </p>
        </div>
      </div>

      <div className="panel filter-panel">
        <form className="filter-form" onSubmit={submitSearch}>
          <div className="filter-search-wrap" ref={suggestWrapRef}>
            <input
              className="input filter-search"
              type="search"
              autoComplete="off"
              placeholder={type === 'movie' ? tr("按片名 / 原名 / 目录筛选（输入即联想）") : tr("按剧名 / 原名 / 目录筛选（输入即联想）")}
              value={searchText}
              onChange={(e) => {
                setSearchText(e.target.value);
                setSuggestOpen(true);
              }}
              onFocus={() => {
                if (suggestQuery) setSuggestOpen(true);
              }}
              onKeyDown={(e) => {
                if (!suggestOpen || !suggestQuery) return;
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  if (suggestions.length > 0) setSuggestActive((i) => (i + 1) % suggestions.length);
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  if (suggestions.length > 0) setSuggestActive((i) => (i <= 0 ? suggestions.length - 1 : i - 1));
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setSuggestOpen(false);
                  setSuggestActive(-1);
                } else if (e.key === 'Enter' && suggestActive >= 0 && suggestions[suggestActive]) {
                  e.preventDefault();
                  openSuggestion(suggestions[suggestActive]);
                }
              }}
            />
            {suggestOpen && suggestQuery ? (
              <div className="search-suggest" role="listbox" aria-label={type === 'movie' ? tr("电影联想结果") : tr("电视剧联想结果")}>
                {suggestLoading && suggestions.length === 0 ? <div className="suggest-empty">{tr("正在联想匹配...")}</div> : null}
                {!suggestLoading && suggestions.length === 0 ? (
                  <div className="suggest-empty">{tr("没有匹配的")}{type === 'movie' ? tr("电影") : tr("电视剧")}{tr("，按 Enter 或点「筛选」仍可按关键词筛选列表")}</div>
                ) : null}
                {suggestions.map((s, idx) => (
                  <a
                    key={s.id}
                    className={'suggest-item' + (idx === suggestActive ? ' active' : '')}
                    href={'#/' + (s.type === 'tv' ? 'tv/' : 'movie/') + s.id}
                    role="option"
                    aria-selected={idx === suggestActive}
                    onMouseEnter={() => setSuggestActive(idx)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setSuggestOpen(false);
                      setSuggestActive(-1);
                    }}
                  >
                    <Poster path={s.poster_path} title={s.title} className="suggest-poster" width={120} />
                    <span className="suggest-main">
                      <span className="suggest-title">
                        {highlightMatch(s.title, suggestQuery)}
                        {s.year ? <span className="suggest-year"> ({s.year})</span> : null}
                      </span>
                      <span className="suggest-sub">
                        {s.original_title && s.original_title.toLowerCase() !== s.title.toLowerCase() ? (
                          <span>{highlightMatch(s.original_title, suggestQuery)}</span>
                        ) : null}
                        {s.folder_name ? <span className="suggest-folder">{s.folder_name}</span> : null}
                      </span>
                    </span>
                    {s.resolution ? <span className="suggest-badge">{s.resolution}</span> : null}
                  </a>
                ))}
                {suggestions.length > 0 ? (
                  <div className="suggest-foot">{tr("↑↓ 选择 · Enter 打开详情 · 直接回车或点「筛选」按关键词筛选列表")}</div>
                ) : null}
              </div>
            ) : null}
          </div>
          <button className="btn primary" type="submit">{tr("筛选")}</button>
          <select className="input select" value={genre} onChange={(e) => go({ genre: e.target.value })} aria-label={tr("类型")}>
            <option value="">{tr("全部类型")}</option>
            {(facets.data?.genres || []).map((g) => (
              <option key={g.name} value={g.name}>
                {g.name} ({g.count})
              </option>
            ))}
          </select>
          <select className="input select" value={year} onChange={(e) => go({ year: e.target.value })} aria-label={tr("年份")}>
            <option value="">{tr("全部年份")}</option>
            {(facets.data?.years || []).map((y) => (
              <option key={y.year} value={String(y.year)}>
                {y.year} ({y.count})
              </option>
            ))}
          </select>
          <OrgFilterCombobox
            type={type}
            value={org}
            options={facets.data?.orgs || []}
            onSelect={(v) => go({ org: v })}
          />
          {type === 'tv' ? (
            <select className="input select" value={seasons} onChange={(e) => go({ seasons: e.target.value })} aria-label={tr("季状态")}>
              <option value="">{tr("全部季状态")}</option>
              <option value="missing">{tr("季缺失")}{facets.data?.seasonFilters ? ' (' + facets.data.seasonFilters.missing + ')' : ''}
              </option>
              <option value="complete">{tr("季完整")}{facets.data?.seasonFilters ? ' (' + facets.data.seasonFilters.complete + ')' : ''}
              </option>
            </select>
          ) : null}
          <select
            className="input select"
            value={sort}
            onChange={(e) => {
              const v = e.target.value;
              go({ sort: v, order: v === 'title' ? 'asc' : 'desc' });
            }}
            aria-label={tr("排序")}
          >
            {SORT_OPTIONS.map((o) => (
              <option key={o.value} value={o.value} title={o.hint ? tr(o.hint) : undefined}>{tr("按")}{tr(o.label)}
              </option>
            ))}
          </select>
          <button className="btn" type="button" onClick={() => go({ order: effectiveOrder === 'asc' ? 'desc' : 'asc' })}>
            {effectiveOrder === 'asc' ? tr("↑ 升序") : tr("↓ 降序")}
          </button>
          {hasFilter ? (
            <button className="btn ghost" type="button" onClick={() => go({ q: '', genre: '', year: '', org: '', seasons: '' })}>{tr("清除筛选")}</button>
          ) : null}
        </form>
      </div>

      {list.error && !data ? <ErrorBox message={list.error} onRetry={list.reload} /> : null}
      {list.loading && !data ? <Loading /> : null}
      {data && data.initialized === false ? (
        <EmptyState title={tr("数据库尚未初始化")} hint={tr("请先点击右上角「立即扫描」建立媒体索引。")} />
      ) : null}
      {data && data.initialized !== false && items.length === 0 && !list.loading ? (
        <EmptyState title={hasFilter ? tr("没有符合筛选条件的条目") : tr("媒体库为空")} hint={hasFilter ? tr("尝试调整或清除筛选条件。") : tr("点击右上角「立即扫描」。")} />
      ) : null}
      {items.length > 0 ? (
        <>
          <div className="poster-grid">
            {items.map((it) => (
              <ItemCard key={it.id} item={it} from={listFrom} />
            ))}
          </div>
          <Pagination
            page={page}
            pageSize={pageSize}
            total={data ? data.total : 0}
            onPage={(p) => go({ page: p > 1 ? String(p) : undefined }, false)}
          />
        </>
      ) : null}
    </div>
  );
}

// ============ 待整理 / 异常 ============

const PENDING_TYPE_LABELS: Record<string, string> = {
  movie: "电影",
  tv: "电视剧",
  episode: "单集",
};

function PendingRow({
  p,
  selectable,
  selected,
  onToggleSelect,
  onScrape,
  onRename,
  onDelete,
}: {
  p: PendingItem;
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: (p: PendingItem) => void;
  onScrape: (p: PendingItem) => void;
  onRename: (p: PendingItem) => void;
  onDelete: (p: PendingItem) => void;
}) {
  const isDir = p.kind === 'dir';
  const mediaType = p.guessed_type === 'movie' || p.guessed_type === 'tv';
  const missing = p.kind === 'missing';
  return (
    <div className={'pending-row ' + p.status + (selected ? ' selected' : '')}>
      <div className="pending-select">
        {selectable ? (
          <input
            type="checkbox"
            checked={!!selected}
            onChange={() => onToggleSelect?.(p)}
            aria-label={tr("选择待整理项 ") + (p.title || p.source_path)}
          />
        ) : null}
      </div>
      <div className="pending-status">
        <StatePill state={p.status} />
      </div>
      <div className="pending-main">
        <div className="pending-head">
          <div className="pending-title">
            {p.title || tr("未命名")}
            {p.year ? <span className="hint"> ({p.year})</span> : null}
            {p.season != null || p.episode != null ? (
              <span className="chip small">{episodeCode(p.season, p.episode)}</span>
            ) : null}
          </div>
          <div className="pending-meta">
            <span className="chip small">{tr(PENDING_TYPE_LABELS[p.guessed_type] || p.guessed_type)}</span>
            {p.show_hint ? <span className="hint">{tr("剧名：")}{p.show_hint}</span> : null}
            {p.confidence ? <span className="hint">{tr("置信度 ")}{Math.round(p.confidence * 100)}%</span> : null}
          </div>
        </div>
        <div className="pending-reason">{p.reason || '—'}</div>
        <div className="pending-path">{p.source_path}</div>
        {missing ? (
          <div className="pending-actions">
            <span className="hint">{tr("路径不存在（重新扫描后清除）")}</span>
          </div>
        ) : (
          <div className="pending-actions">
            <div className="pending-actions-main">
              {(isDir && mediaType) || p.guessed_type === 'episode' ? (
                <button type="button" className="btn small" onClick={() => onScrape(p)}>
                  {p.guessed_type === 'movie' ? tr("刮削电影") : p.guessed_type === 'episode' ? tr("刮削本集") : tr("刮削电视剧")}
                </button>
              ) : null}
              <button type="button" className="btn small" onClick={() => onRename(p)}>
                {isDir ? tr("重命名目录/文件") : tr("重命名文件")}
              </button>
            </div>
            {isDir && mediaType ? (
              <div className="pending-actions-danger">
                <button type="button" className="btn small danger-outline" onClick={() => onDelete(p)}>{tr("删除目录")}</button>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}

function PendingSeasonGroupRow({
  p,
  selectable,
  selected,
  onToggleSelect,
  onScrape,
}: {
  p: PendingItem;
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: (p: PendingItem) => void;
  onScrape: (p: PendingItem) => void;
}) {
  const showTitle = p.tv_show_title || p.show_hint || p.title || tr("未命名");
  const showYear = p.tv_show_year ?? p.year;
  const season = p.tv_season ?? p.season;
  const members = p.tv_group_members || [];
  const count = Math.max(p.tv_group_count || 0, members.length, 1);
  const codes = members
    .map((m) => episodeCode(m.season ?? season, m.episode))
    .filter((x) => x && x !== 'S??E??');
  const preview = codes.slice(0, 8).join('、') + (codes.length > 8 ? tr(" 等") : '');
  const seasonDir = p.tv_season_dir || p.source_path.replace(/[\\/][^\\/]+$/, '');
  const missing = p.kind === 'missing';
  const newSeason = p.tv_group_mode === 'new_season' || (p.tv_season_ok_count ?? 0) === 0;
  const actionLabel = newSeason ? tr("刮削新季") : tr("刮削本季");
  return (
    <div className={'pending-row ' + p.status + (selected ? ' selected' : '')}>
      <div className="pending-select">
        {selectable ? (
          <input
            type="checkbox"
            checked={!!selected}
            onChange={() => onToggleSelect?.(p)}
            aria-label={tr("选择待整理项 ") + (showTitle || p.source_path) + (season != null ? tr(" 第 ") + season + tr(" 季") : '')}
          />
        ) : null}
      </div>
      <div className="pending-status">
        <StatePill state={p.status} />
      </div>
      <div className="pending-main">
        <div className="pending-head">
          <div className="pending-title">
            {showTitle}
            {showYear ? <span className="hint"> ({showYear})</span> : null}
            <span className="chip small">{season === 0 ? tr("特别篇") : tr("第 ") + (season ?? '?') + tr(" 季")}</span>
          </div>
          <div className="pending-meta">
            <span className="chip small">{tr("电视剧")}</span>
            <span className="hint">{tr("待整理 ")}{count}{tr(" 集")}</span>
            {p.confidence ? <span className="hint">{tr("置信度 ")}{Math.round(p.confidence * 100)}%</span> : null}
          </div>
        </div>
        <div className="pending-reason">
          {newSeason ? tr("整季缺少 NFO") : tr("本季部分分集缺少 NFO")}{tr("（待整理 ")}{count}{tr(" 集")}{preview ? '：' + preview : ''}）
        </div>
        <div className="pending-path">{seasonDir || p.source_path}</div>
        {missing ? (
          <div className="pending-actions">
            <span className="hint">{tr("路径不存在（重新扫描后清除）")}</span>
          </div>
        ) : (
          <div className="pending-actions">
            <div className="pending-actions-main">
              <button type="button" className="btn small primary" onClick={() => onScrape(p)}>
                {actionLabel}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

type DialogState =
  | { kind: 'scrape' | 'rename' | 'delete'; item: PendingItem }
  | { kind: 'batch'; items: PendingItem[] }
  | null;
type PendingDisplayRow = { key: string; item: PendingItem; group: PendingItem[] | null };

function isBatchScrapeRow(row: PendingDisplayRow): boolean {
  const p = row.item;
  if (p.kind === 'missing') return false;
  if (p.guessed_type === 'movie' || p.guessed_type === 'tv') return p.kind === 'dir';
  return p.guessed_type === 'episode' && row.group !== null;
}

export function PendingPage({
  route,
  refreshKey,
  onManaged,
  onDialogActive,
}: {
  route: Route;
  refreshKey: number;
  onManaged?: (message: string) => void;
  onDialogActive?: (active: boolean) => void;
}) {
  const params = route.params;
  const status = params.get('status') || '';
  const type = params.get('type') || '';
  const q = params.get('q') || '';
  const [searchText, setSearchText] = useState(q);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [handledIds, setHandledIds] = useState<Set<number>>(() => new Set());
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const selectAllRef = useRef<HTMLInputElement>(null);
  const prevData = useRef<PendingData | null>(null);
  useEffect(() => {
    setSearchText(q);
  }, [q]);
  useEffect(() => {
    setSelectedIds(new Set());
  }, [status, type, q]);
  useEffect(() => {
    return () => {
      // 离开页面时视为弹窗已关闭，允许已排队的重扫继续执行
      onDialogActive?.(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const { data, error, loading, reload } = useFetch(
    () =>
      apiGet<PendingData>('library.php', {
        action: 'pending',
        status: status || undefined,
        type: type || undefined,
        q: q || undefined,
      }),
    [status, type, q, refreshKey],
  );

  useEffect(() => {
    // 重新扫描/筛选导致列表数据更新后，清除「已处理隐藏」标记，让重扫后的真实分类生效
    if (loading || !data) return;
    if (prevData.current !== null && prevData.current !== data) setHandledIds(new Set());
    prevData.current = data;
  }, [data, loading]);

  const go = (patch: Record<string, string | undefined>): void => {
    navigate(
      buildUrl('/pending', {
        status: patch.status !== undefined ? patch.status : status,
        type: patch.type !== undefined ? patch.type : type,
        q: patch.q !== undefined ? patch.q : q,
      }),
    );
  };

  const openDialog = (kind: 'scrape' | 'rename' | 'delete', item: PendingItem): void => {
    onDialogActive?.(true);
    setDialog({ kind, item });
  };
  const closeDialog = (): void => {
    setDialog(null);
    onDialogActive?.(false);
  };
  const toggleSelect = (item: PendingItem): void => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(item.id)) next.delete(item.id);
      else next.add(item.id);
      return next;
    });
  };
  const finishManaged = (item: PendingItem, message: string): void => {
    const groupKey = item.guessed_type === 'episode' ? item.tv_group_key || '' : '';
    setHandledIds((prev) => {
      const next = new Set(prev);
      next.add(item.id);
      if (groupKey) {
        for (const p of data?.items || []) {
          if (p.tv_group_key === groupKey) next.add(p.id);
        }
        for (const m of item.tv_group_members || []) next.add(m.id);
      }
      return next;
    });
    setDialog(null);
    onDialogActive?.(false);
    onManaged?.(message);
  };

  const summary = data?.summary || { pending: 0, anomaly: 0 };
  const total = summary.pending + summary.anomaly;
  const items = (data?.items || []).filter((p) => !handledIds.has(p.id));
  const displayRows = useMemo<PendingDisplayRow[]>(() => {
    const rows: PendingDisplayRow[] = [];
    const groupIndex = new Map<string, number>();
    for (const p of items) {
      const groupable = p.guessed_type === 'episode' && p.tv_group_key && (p.tv_group_mode === 'new_season' || (p.tv_group_count ?? 0) > 1);
      if (groupable && p.tv_group_key) {
        const key = p.tv_group_key;
        const existing = groupIndex.get(key);
        if (existing !== undefined) {
          rows[existing].group?.push(p);
          continue;
        }
        groupIndex.set(key, rows.length);
        rows.push({ key: 'group:' + key, item: p, group: [p] });
      } else {
        rows.push({ key: String(p.id), item: p, group: null });
      }
    }
    return rows;
  }, [items]);

  const eligibleRows = useMemo(() => displayRows.filter(isBatchScrapeRow), [displayRows]);
  const eligibleIdSet = useMemo(() => new Set(eligibleRows.map((r) => r.item.id)), [eligibleRows]);
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set<number>();
      for (const id of prev) if (eligibleIdSet.has(id)) next.add(id);
      return next.size === prev.size ? prev : next;
    });
  }, [eligibleIdSet]);
  const selectedEligibleCount = useMemo(
    () => eligibleRows.reduce((n, r) => n + (selectedIds.has(r.item.id) ? 1 : 0), 0),
    [eligibleRows, selectedIds],
  );
  const allEligibleSelected = eligibleRows.length > 0 && selectedEligibleCount === eligibleRows.length;
  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = selectedEligibleCount > 0 && !allEligibleSelected;
  }, [selectedEligibleCount, allEligibleSelected]);

  const openBatchDialog = (): void => {
    const selectedItems = eligibleRows.filter((r) => selectedIds.has(r.item.id)).map((r) => r.item);
    if (selectedItems.length === 0) return;
    onDialogActive?.(true);
    setDialog({ kind: 'batch', items: selectedItems });
  };

  const finishBatchManaged = (message: string, succeeded: PendingItem[]): void => {
    if (succeeded.length > 0) {
      setHandledIds((prev) => {
        const next = new Set(prev);
        for (const item of succeeded) {
          next.add(item.id);
          if (item.guessed_type === 'episode') {
            const groupKey = item.tv_group_key || '';
            if (groupKey) {
              for (const p of data?.items || []) {
                if (p.tv_group_key === groupKey) next.add(p.id);
              }
            }
            for (const m of item.tv_group_members || []) next.add(m.id);
          }
        }
        return next;
      });
    }
    setSelectedIds(new Set());
    setDialog(null);
    onDialogActive?.(false);
    onManaged?.(message);
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>{tr("待整理 / 异常")}</h1>
          <p className="page-sub">{tr("自动扫描只读发现的问题目录/文件；可在此显式触发刮削、重命名或删除目录（刮削和重命名后自动写入 NFO）")}</p>
        </div>
      </div>

      <div className="tabs">
        <button className={'tab' + (status === '' ? ' active' : '')} onClick={() => go({ status: '' })}>{tr("全部")}<span className="tab-count">{total}</span>
        </button>
        <button className={'tab' + (status === 'pending' ? ' active' : '')} onClick={() => go({ status: 'pending' })}>{tr("待整理")}<span className="tab-count">{summary.pending}</span>
        </button>
        <button className={'tab' + (status === 'anomaly' ? ' active' : '')} onClick={() => go({ status: 'anomaly' })}>{tr("异常")}<span className="tab-count">{summary.anomaly}</span>
        </button>
      </div>

      <div className="panel filter-panel">
        <form
          className="filter-form"
          onSubmit={(e) => {
            e.preventDefault();
            go({ q: searchText.trim() });
          }}
        >
          <input
            className="input filter-search"
            type="search"
            placeholder={tr("按标题 / 路径 / 剧名筛选")}
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
          />
          <button className="btn primary" type="submit">{tr("筛选")}</button>
          <select className="input select" value={type} onChange={(e) => go({ type: e.target.value })} aria-label={tr("类型")}>
            <option value="">{tr("全部类型")}</option>
            <option value="movie">{tr("电影")}</option>
            <option value="tv">{tr("电视剧")}</option>
            <option value="episode">{tr("单集")}</option>
          </select>
          {status || type || q ? (
            <button className="btn ghost" type="button" onClick={() => go({ status: '', type: '', q: '' })}>{tr("清除筛选")}</button>
          ) : null}
        </form>
      </div>

      {error && !data ? <ErrorBox message={error} onRetry={reload} /> : null}
      {loading && !data ? <Loading /> : null}
      {data && data.initialized === false ? <EmptyState title={tr("数据库尚未初始化")} hint={tr("请先点击右上角「立即扫描」。")} /> : null}
      {data && data.initialized !== false && displayRows.length === 0 && !loading ? (
        handledIds.size > 0 ? (
          <EmptyState title={tr("已处理的条目等待重新扫描")} hint={tr("稍后将自动重新扫描更新分类；完成后列表会自动刷新。")} />
        ) : (
          <EmptyState title={tr("没有待整理或异常项")} hint={tr("媒体库目录结构完整。")} />
        )
      ) : null}
      {eligibleRows.length > 0 ? (
        <div className="panel pending-bulk-bar">
          <label className="pending-select-all">
            <input
              ref={selectAllRef}
              type="checkbox"
              checked={allEligibleSelected}
              onChange={(e) => {
                setSelectedIds(e.target.checked ? new Set(eligibleRows.map((r) => r.item.id)) : new Set());
              }}
            />
            <span>{tr("全选可批量刮削（")}{eligibleRows.length}{tr(" 项）")}</span>
          </label>
          {selectedEligibleCount > 0 ? (
            <>
              <span className="hint">{tr("已选 ")}{selectedEligibleCount}{tr(" 项")}</span>
              <div className="pending-bulk-actions">
                <button type="button" className="btn ghost" onClick={() => setSelectedIds(new Set())}>{tr("取消选择")}</button>
                <button type="button" className="btn primary" onClick={openBatchDialog}>{tr("批量刮削 (")}{selectedEligibleCount})
                </button>
              </div>
            </>
          ) : (
            <span className="hint">{tr("勾选多个电影或电视剧后可批量自动匹配 TMDB 并刮削；开始前可预览并改选候选")}</span>
          )}
        </div>
      ) : null}

      {displayRows.length > 0 ? (
        <div className="pending-list">
          {displayRows.map((row) => {
            const selectable = isBatchScrapeRow(row);
            const selected = selectedIds.has(row.item.id);
            return row.group ? (
              <PendingSeasonGroupRow
                key={row.key}
                p={row.item}
                selectable={selectable}
                selected={selected}
                onToggleSelect={toggleSelect}
                onScrape={(it) => openDialog('scrape', it)}
              />
            ) : (
              <PendingRow
                key={row.key}
                p={row.item}
                selectable={selectable}
                selected={selected}
                onToggleSelect={toggleSelect}
                onScrape={(it) => openDialog('scrape', it)}
                onRename={(it) => openDialog('rename', it)}
                onDelete={(it) => openDialog('delete', it)}
              />
            );
          })}
          {data && data.total > (data.items?.length || 0) ? <div className="hint">{tr("仅显示前 ")}{data.items?.length || 0}{tr(" 条，共 ")}{data.total}{tr(" 条。")}</div> : null}
        </div>
      ) : null}

      {dialog && dialog.kind === 'scrape' ? (
        <ScrapeDialog
          item={dialog.item}
          onClose={closeDialog}
          onDone={(m) => finishManaged(dialog.item, m)}
        />
      ) : null}
      {dialog && dialog.kind === 'rename' ? (
        <RenameDialog
          item={dialog.item}
          onClose={closeDialog}
          onDone={(m) => finishManaged(dialog.item, m)}
        />
      ) : null}
      {dialog && dialog.kind === 'delete' ? (
        <DeleteDialog
          item={dialog.item}
          onClose={closeDialog}
          onDone={(m) => finishManaged(dialog.item, m)}
        />
      ) : null}
      {dialog && dialog.kind === 'batch' ? (
        <BatchScrapeDialog
          items={dialog.items}
          onClose={closeDialog}
          onDone={finishBatchManaged}
        />
      ) : null}
    </div>
  );
}

// ============ 搜索结果 ============

export function SearchPage({ route, refreshKey }: { route: Route; refreshKey: number }) {
  const q = (route.params.get('q') || '').trim();
  const { data, error, loading, reload } = useFetch(
    () =>
      q
        ? apiGet<SearchData>('search.php', { q, limit: 60 })
        : Promise.resolve({ ok: true, query: '', match: '', total: 0, items: [], episodes: [] }),
    [q, refreshKey],
  );
  const items = data?.items || [];
  const episodes = data?.episodes || [];
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>{tr("搜索")}</h1>
          <p className="page-sub">
            {q
              ? tr("关键词「") + q + '」' + (data && data.ok ? tr(" · 约 ") + data.total + tr(" 条结果（FTS5）") : '')
              : tr("在顶部搜索框输入片名、原名、演员、类型等")}
          </p>
        </div>
      </div>
      {q ? null : (
        <EmptyState
          title={tr("输入关键词开始搜索")}
          hint={tr("支持中文逐字、英文前缀；搜索电影、电视剧标题、原名、简介、演员、类型与分集信息。")}
        />
      )}
      {error && !data ? <ErrorBox message={error} onRetry={reload} /> : null}
      {loading && !data ? <Loading text={tr("搜索中...")} /> : null}
      {data && data.ok === false ? <ErrorBox message={data.error || tr("搜索失败")} onRetry={reload} /> : null}
      {q && data && data.ok ? (
        <>
          {items.length > 0 ? (
            <section className="panel">
              <div className="panel-head"><h2>{tr("影视条目（")}{items.length}）</h2></div>
              <div className="poster-grid">
                {items.map((it) => (
                  <ItemCard item={it} key={it.id} />
                ))}
              </div>
            </section>
          ) : null}
          {episodes.length > 0 ? (
            <section className="panel">
              <div className="panel-head"><h2>{tr("分集（")}{episodes.length}）</h2></div>
              <div className="pending-list">
                {episodes.map((e) => (
                  <a className="search-episode" key={e.id} href={'#/tv/' + e.show_id}>
                    <div className="episode-code">{episodeCode(e.season, e.episode)}</div>
                    <div className="episode-main">
                      <div className="episode-title">
                        {e.title || tr("未命名")}
                        <span className="hint">
                          {' · '}
                          {e.show_title}
                          {e.show_year ? ' (' + e.show_year + ')' : ''}
                        </span>
                        {e.state === 'pending' ? <span className="pill warn">{tr("待整理")}</span> : null}
                      </div>
                      {e.overview ? <div className="episode-overview">{e.overview}</div> : null}
                    </div>
                    <div className="episode-meta">
                      {e.air_date ? <span>{e.air_date}</span> : null}
                      <RatingPair item={e} compact />
                    </div>
                  </a>
                ))}
              </div>
            </section>
          ) : null}
          {items.length === 0 && episodes.length === 0 ? (
            <EmptyState title={tr("没有找到匹配结果")} hint={tr("尝试减少关键词或换一个词。")} />
          ) : null}
        </>
      ) : null}
    </div>
  );
}
