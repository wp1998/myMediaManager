import { useEffect, useState } from 'react';
import { tr, getCurrentLocale } from './i18n';
import type { ReactNode } from 'react';
import { imageUrl } from './api';
import { ImdbLogo, TmdbLogo } from './RatingLogos';
import type { ItemSummary } from './types';

export function formatSize(bytes?: number | null): string {
  if (!bytes) return '—';
  const gb = bytes / 1073741824;
  if (gb >= 1) return gb.toFixed(1) + ' GB';
  const mb = bytes / 1048576;
  if (mb >= 1) return mb.toFixed(0) + ' MB';
  return Math.max(1, Math.round(bytes / 1024)) + ' KB';
}

export function formatRuntime(min?: number | null): string {
  if (!min) return '';
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h > 0 ? h + tr(" 小时 ") + m + tr(" 分") : m + tr(" 分钟");
}

export function formatTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(getCurrentLocale(), { hour12: false });
}

export function formatDuration(ms?: number | null): string {
  if (!ms) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return s + tr(" 秒");
  return Math.floor(s / 60) + tr(" 分 ") + (s % 60) + tr(" 秒");
}

export function formatRating(v?: number | null): string {
  if (v == null || !Number.isFinite(Number(v))) return '';
  return Number(v).toFixed(1);
}

export interface RatingFields {
  rating?: number | null;
  votes?: number | null;
  tmdb_rating?: number | null;
  tmdb_votes?: number | null;
  imdb_rating?: number | null;
  imdb_votes?: number | null;
}

function voteTitle(votes?: number | null): string | undefined {
  if (votes == null || !Number.isFinite(Number(votes)) || Number(votes) <= 0) return undefined;
  return tr("评分人数：") + Number(votes).toLocaleString(getCurrentLocale());
}

/** 主评分：IMDb 优先，缺失回退 TMDB，再兼容旧的单一 rating；评分人数仅在悬停提示中显示。mainOnly 只显示主评分（不带 IMDb/TMDB 来源标签），withLogos 用品牌图形替换 IMDb/TMDB 文字 */
export function RatingPair({ item, mainOnly = false, withLogos = false }: { item: RatingFields; compact?: boolean; mainOnly?: boolean; withLogos?: boolean }) {
  const imdb = formatRating(item.imdb_rating);
  const tmdb = formatRating(item.tmdb_rating);
  const legacy = formatRating(item.rating);
  if (mainOnly) {
    if (imdb) return <span className="rating-text rating-tip" title={voteTitle(item.imdb_votes)}>★ {imdb}</span>;
    if (tmdb) return <span className="rating-text rating-tip" title={voteTitle(item.tmdb_votes)}>★ {tmdb}</span>;
    return legacy ? <span className="rating-text rating-tip" title={voteTitle(item.votes)}>★ {legacy}</span> : null;
  }
  const imdbMark = withLogos ? <ImdbLogo /> : 'IMDb';
  const tmdbMark = withLogos ? <TmdbLogo /> : 'TMDB';
  const markClass = withLogos ? ' rating-with-logo' : '';
  if (imdb) {
    return (
      <>
        <span className={'rating-text rating-tip' + markClass} title={voteTitle(item.imdb_votes)}>{imdbMark} ★ {imdb}</span>
        {tmdb ? <span className={'tmdb-rating rating-tip' + markClass} title={voteTitle(item.tmdb_votes)}>{tmdbMark} ★ {tmdb}</span> : null}
      </>
    );
  }
  if (tmdb) {
    return <span className={'rating-text rating-tip' + markClass} title={voteTitle(item.tmdb_votes)}>{tmdbMark} ★ {tmdb}</span>;
  }
  return legacy ? <span className="rating-text rating-tip" title={voteTitle(item.votes)}>★ {legacy}</span> : null;
}

export function ratingBadgeText(item: RatingFields): string {
  // 封面主评分只显示分数，不带 IMDb / TMDB 来源字样
  return formatRating(item.imdb_rating) || formatRating(item.tmdb_rating) || formatRating(item.rating);
}

export function episodeCode(season: number | null, episode: number | null): string {
  const s = season == null ? '??' : String(season).padStart(2, '0');
  const e = episode == null ? '??' : String(episode).padStart(2, '0');
  return 'S' + s + 'E' + e;
}

export function Poster({ path, title, className, version, width = 320 }: { path?: string | null; title: string; className?: string; version?: string | number | null; width?: number | string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [path]);
  if (path && !failed) {
    const src = imageUrl(path, width) + (version != null && version !== '' ? '&v=' + encodeURIComponent(String(version)) : '');
    return (
      <img
        className={'poster ' + (className || '')}
        src={src}
        alt={title}
        loading="lazy"
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <div className={'poster poster-fallback ' + (className || '')}>
      <span>{(title || '?').slice(0, 1)}</span>
    </div>
  );
}

export function ItemCard({ item, from }: { item: ItemSummary; from?: string }) {
  const mainRating = ratingBadgeText(item);
  const href = '#/' + (item.type === 'tv' ? 'tv/' : 'movie/') + item.id + (from ? '?from=' + encodeURIComponent(from) : '');
  return (
    <a className="item-card" href={href} title={item.title}>
      <div className="poster-wrap">
        <Poster path={item.poster_path} title={item.title} />
        {mainRating ? (
          <div className="rating-badges">
            <span className="rating-badge">{mainRating}</span>
          </div>
        ) : null}
        {item.state === 'missing_artwork' ? <span className="state-badge">{tr("缺图")}</span> : null}
        {item.type === 'tv' && item.missing_season_count && item.missing_season_count > 0 ? (
          <span className="missing-season-badge">{tr("缺 ")}{item.missing_season_count}{tr(" 季")}</span>
        ) : null}
      </div>
      <div className="item-card-title">{item.title}</div>
      <div className="item-card-sub">
        {item.year ? <span>{item.year}</span> : null}
        {item.type === 'tv' && item.episode_count ? <span>{item.episode_count}{tr(" 集")}</span> : null}
        {item.resolution ? <span>{item.resolution}</span> : null}
      </div>
    </a>
  );
}

const STATE_LABELS: Record<string, string> = {
  ok: "已整理",
  missing_artwork: "缺图",
  pending: "待整理",
  anomaly: "异常",
  ignored: "已忽略",
};

const STATE_CLASSES: Record<string, string> = {
  ok: 'ok',
  missing_artwork: 'warn',
  pending: 'warn',
  anomaly: 'fail',
  ignored: 'muted',
};

export function StatePill({ state, label }: { state: string; label?: string }) {
  return <span className={'pill ' + (STATE_CLASSES[state] || 'muted')}>{label ? label : tr(STATE_LABELS[state] || state)}</span>;
}

export function Pagination({
  page,
  pageSize,
  total,
  onPage,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (p: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  return (
    <div className="pagination">
      <button className="btn" disabled={page <= 1} onClick={() => onPage(1)}>{tr("« 首页")}</button>
      <button className="btn" disabled={page <= 1} onClick={() => onPage(page - 1)}>{tr("上一页")}</button>
      <span className="page-info">{tr("第 ")}{page} / {pages}{tr(" 页")}</span>
      <button className="btn" disabled={page >= pages} onClick={() => onPage(page + 1)}>{tr("下一页")}</button>
      <button className="btn" disabled={page >= pages} onClick={() => onPage(pages)}>{tr("末页 »")}</button>
    </div>
  );
}

export function Loading({ text }: { text?: string }) {
  return (
    <div className="loading-row">
      <span className="spinner" />
      <span>{text || tr("加载中...")}</span>
    </div>
  );
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="error-box">
      <span>{message}</span>
      {onRetry ? <button className="btn" onClick={onRetry}>{tr("重试")}</button> : null}
    </div>
  );
}

export function EmptyState({ title, hint, children }: { title: string; hint?: string; children?: ReactNode }) {
  return (
    <div className="empty-state">
      <div className="empty-title">{title}</div>
      {hint ? <div className="empty-hint">{hint}</div> : null}
      {children}
    </div>
  );
}
