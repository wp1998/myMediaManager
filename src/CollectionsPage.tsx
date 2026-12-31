import { useEffect, useState } from 'react';
import { tr } from './i18n';
import type { FormEvent } from 'react';
import { apiGet, imageUrl, useFetch } from './api';
import { EmptyState, ErrorBox, Loading, Poster, formatTime } from './components';
import { buildUrl, navigate } from './router';
import type { Route } from './router';
import type {
  CollectionDetailData,
  CollectionListData,
  CollectionPart,
  CollectionStats,
  CollectionSummary,
} from './types';

const EMPTY_STATS: CollectionStats = {
  collections: 0,
  incomplete: 0,
  complete: 0,
  missingParts: 0,
  missingUnreleased: 0,
  classifiedMovies: 0,
  moviesTotal: 0,
  unclassifiedMovies: 0,
  moviesWithoutTmdb: 0,
};

function yearRange(c: { first_year?: number | null; last_year?: number | null }): string {
  const a = c.first_year;
  const b = c.last_year;
  if (a && b) return a === b ? String(a) : a + '–' + b;
  return a ? String(a) : b ? String(b) : '';
}

export function CollectionsPage({ route, refreshKey }: { route: Route; refreshKey: number }) {
  const params = route.params;
  const q = (params.get('q') || '').trim();
  const filter = params.get('filter') === 'missing' || params.get('filter') === 'complete' ? params.get('filter') || '' : '';
  const [searchText, setSearchText] = useState(q);

  useEffect(() => {
    setSearchText(q);
  }, [q]);

  const { data, error, loading, reload } = useFetch<CollectionListData>(
    () =>
      apiGet<CollectionListData>('collections.php', {
        action: 'list',
        q: q || undefined,
        filter: filter || undefined,
      }),
    [q, filter, refreshKey],
  );

  const go = (patch: { q?: string; filter?: string }): void => {
    navigate(
      buildUrl('/collections', {
        q: patch.q !== undefined ? patch.q : q,
        filter: patch.filter !== undefined ? patch.filter : filter,
      }),
    );
  };

  const stats = data?.stats || EMPTY_STATS;
  const collections = data?.collections || [];
  const synced = data ? data.synced !== false : false;
  const hasFilter = !!(q || filter);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>{tr("系列电影")}</h1>
          <p className="page-sub">{tr("按 TMDB 系列（合集）归类电影库；系列不是独立视频文件，只展示库内电影所属的系列并标记缺失条目")}</p>
        </div>
      </div>

      {error && !data ? <ErrorBox message={error} onRetry={reload} /> : null}
      {loading && !data ? <Loading /> : null}

      {data && data.initialized === false ? (
        <EmptyState title={tr("数据库尚未初始化")} hint={tr("请先登录并点击右上角「立即扫描」建立媒体索引。")} />
      ) : null}

      {data && data.initialized !== false && !synced ? (
        <EmptyState
          title={tr("暂无系列电影数据")}
          hint={tr("在待整理页刮削电影或在电影详情页重选刮削后，会自动同步该电影所属的 TMDB 系列并标记缺失影片。")}
        />
      ) : null}

      {data && data.initialized !== false && synced ? (
        <>
          <div className="collection-stats">
            <div className="collection-stat">
              <div className="collection-stat-label">{tr("系列总数")}</div>
              <div className="collection-stat-num">{stats.collections}</div>
              <div className="collection-stat-sub">{tr("完整 ")}{stats.complete}{tr(" · 有缺失 ")}{stats.incomplete}</div>
            </div>
            <div className={'collection-stat' + (stats.incomplete > 0 ? ' warn' : '')}>
              <div className="collection-stat-label">{tr("有缺失的系列")}</div>
              <div className="collection-stat-num">{stats.incomplete}</div>
              <div className="collection-stat-sub">{tr("库内电影未覆盖全部系列条目")}</div>
            </div>
            <div className={'collection-stat' + (stats.missingParts > 0 ? ' warn' : '')}>
              <div className="collection-stat-label">{tr("缺失影片")}</div>
              <div className="collection-stat-num">{stats.missingParts}</div>
              <div className="collection-stat-sub">
                {stats.missingUnreleased > 0 ? tr("其中未上映 ") + stats.missingUnreleased + tr(" 部") : tr("均为已上映条目")}
              </div>
            </div>
            <div className="collection-stat">
              <div className="collection-stat-label">{tr("已归类电影")}</div>
              <div className="collection-stat-num">{stats.classifiedMovies}</div>
              <div className="collection-stat-sub">{tr("电影库共")}{stats.moviesTotal}{tr(" 部 · 未归类 ")}{stats.unclassifiedMovies}{tr("部")}</div>
            </div>
          </div>

          {stats.moviesWithoutTmdb > 0 ? (
            <div className="hint collection-note">{tr("有")}{stats.moviesWithoutTmdb}{tr("部电影缺少有效 TMDB ID，无法判断所属系列；可在电影详情页「重选刮削」补齐，刮削后会自动刷新所属系列。")}</div>
          ) : null}

          <div className="tabs">
            <button className={'tab' + (filter === '' ? ' active' : '')} onClick={() => go({ filter: '' })}>{tr("全部")}<span className="tab-count">{stats.collections}</span>
            </button>
            <button className={'tab' + (filter === 'missing' ? ' active' : '')} onClick={() => go({ filter: 'missing' })}>{tr("有缺失")}<span className="tab-count">{stats.incomplete}</span>
            </button>
            <button className={'tab' + (filter === 'complete' ? ' active' : '')} onClick={() => go({ filter: 'complete' })}>{tr("已完整")}<span className="tab-count">{stats.complete}</span>
            </button>
          </div>

          <div className="panel filter-panel">
            <form
              className="filter-form"
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                go({ q: searchText.trim() });
              }}
            >
              <input
                className="input filter-search"
                type="search"
                placeholder={tr("按系列名称搜索")}
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
              />
              <button className="btn primary" type="submit">{tr("搜索")}</button>
              {hasFilter ? (
                <button
                  className="btn ghost"
                  type="button"
                  onClick={() => {
                    setSearchText('');
                    go({ q: '', filter: '' });
                  }}
                >{tr("清除筛选")}</button>
              ) : null}
            </form>
          </div>

          {collections.length === 0 && !loading ? (
            <EmptyState
              title={hasFilter ? tr("没有符合条件的系列") : tr("没有发现库内电影所属的系列")}
              hint={
                hasFilter
                  ? tr("尝试调整或清除筛选条件。")
                  : tr("TMDB 未返回库内电影所属的合集；电影刮削后会按 TMDB 合集自动归类。")
              }
            />
          ) : null}

          {collections.length > 0 ? (
            <div className="collection-grid">
              {collections.map((c) => {
                const years = yearRange(c);
                return (
                  <a className="collection-card" key={c.id} href={'#/collection/' + c.id} title={c.name}>
                    <div className="poster-wrap">
                      <Poster path={c.poster_path} title={c.name} />
                      <span className={'collection-badge ' + (c.missing_count > 0 ? 'warn' : 'ok')}>
                        {c.missing_count > 0 ? tr("缺失 ") + c.missing_count + tr(" 部") : tr("已完整")}
                      </span>
                    </div>
                    <div className="collection-card-title">{c.name}</div>
                    <div className="collection-card-sub">
                      <span>{tr("库内 ")}{c.present_count}{tr(" / 共 ")}{c.total_parts}{tr(" 部")}</span>
                      {years ? <span>{years}</span> : null}
                    </div>
                  </a>
                );
              })}
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function partSub(part: CollectionPart): string {
  const bits: string[] = [];
  if (part.year) bits.push(String(part.year));
  else if (part.release_date) bits.push(part.release_date);
  if (part.in_library) {
    if (part.item_resolution) bits.push(part.item_resolution);
    if (part.item_count && part.item_count > 1) bits.push(part.item_count + tr(" 个版本"));
  } else if (part.unreleased) {
    bits.push(tr("未上映"));
  }
  return bits.join(' · ');
}

function CollectionPartCard({ part }: { part: CollectionPart }) {
  const title = part.in_library ? part.library_title || part.title : part.title;
  const sub = partSub(part);
  const cls = 'collection-part ' + (part.missing ? 'missing' : 'present');
  const inner = (
    <>
      <div className="poster-wrap">
        <Poster path={part.poster_path} title={part.title} />
        {part.missing ? (
          <>
            <span className="collection-part-badge missing">{tr("缺失")}</span>
            {part.unreleased ? <span className="collection-part-badge unreleased">{tr("未上映")}</span> : null}
          </>
        ) : (
          <span className="collection-part-badge present">{tr("已入库")}</span>
        )}
      </div>
      <div className="collection-part-title">{title}</div>
      {sub ? <div className="collection-part-sub">{sub}</div> : null}
    </>
  );
  if (part.in_library && part.item_id) {
    return (
      <a className={cls} href={'#/movie/' + encodeURIComponent(part.item_id)} title={part.title}>
        {inner}
      </a>
    );
  }
  return (
    <div className={cls} title={part.title}>
      {inner}
    </div>
  );
}

export function CollectionDetailPage({ id, refreshKey }: { id: string; refreshKey: number }) {
  const { data, error, loading, reload } = useFetch<CollectionDetailData>(
    () => apiGet<CollectionDetailData>('collections.php', { action: 'detail', id }),
    [id, refreshKey],
  );
  if (loading && !data) return <Loading />;
  if (error && !data) {
    return (
      <div className="page">
        <div className="detail-nav">
          <a className="link" href="#/collections">{tr("← 返回系列电影")}</a>
        </div>
        <ErrorBox message={error} onRetry={reload} />
      </div>
    );
  }
  const c = data?.collection;
  if (!c) return null;
  const parts = data?.parts || [];
  const years = yearRange(c);
  const heroStyle = c.fanart_path ? { backgroundImage: 'url("' + imageUrl(c.fanart_path, 1600) + '")' } : undefined;

  return (
    <div className="page detail-page detail-page-movie">
      <div className="detail-nav">
        <a className="link" href="#/collections">{tr("← 返回系列电影")}</a>
      </div>

      <div className="detail-hero" style={heroStyle}>
        <div className="detail-hero-shade" />
        <div className="detail-hero-inner">
          <Poster path={c.poster_path} title={c.name} className="detail-poster" width={400} />
          <div className="detail-info">
            <div className="detail-type">
              <span className="chip">{tr("系列电影")}</span>
              {c.missing_count > 0 ? (
                <span className="pill warn">{tr("缺失 ")}{c.missing_count}{tr(" 部")}</span>
              ) : (
                <span className="pill ok">{tr("已完整")}</span>
              )}
              {c.missing_unreleased > 0 ? <span className="pill muted">{tr("未上映 ")}{c.missing_unreleased}{tr(" 部")}</span> : null}
            </div>
            <h1>{c.name}</h1>
            <div className="detail-meta">
              <span>{tr("共 ")}{c.total_parts}{tr(" 部")}</span>
              <span>{tr("库内 ")}{c.present_count}{tr(" 部")}</span>
              {years ? <span>{years}</span> : null}
              {c.synced_at ? <span>{tr("同步于 ")}{formatTime(c.synced_at)}</span> : null}
            </div>
            {c.overview ? <p className="detail-overview">{c.overview}</p> : null}
            <div className="detail-ids">
              <a
                href={'https://www.themoviedb.org/collection/' + encodeURIComponent(String(c.id))}
                target="_blank"
                rel="noopener noreferrer"
                title={tr("在 TMDB 打开系列页面")}
              >{tr("TMDB 系列")}{c.id}
              </a>
            </div>
          </div>
        </div>
      </div>

      <section className="panel">
        <div className="panel-head">
          <h2>{tr("全部影片（")}{c.total_parts}）</h2>
          <span className="hint">{tr("按上映日期排序 · 已入库")}{c.present_count}{tr(" 部 · 缺失 ")}{c.missing_count}{tr("部")}</span>
        </div>
        {c.missing_unreleased > 0 ? (
          <div className="hint collection-note">{tr("缺失项中")}{c.missing_unreleased}{tr("部尚未上映，可暂不补齐。")}</div>
        ) : null}
        {parts.length === 0 ? (
          <div className="hint">{tr("TMDB 未返回该系列的影片条目。")}</div>
        ) : (
          <div className="collection-parts-grid">
            {parts.map((p) => (
              <CollectionPartCard key={p.tmdb_movie_id} part={p} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
