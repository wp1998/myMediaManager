import { useEffect, useMemo, useRef, useState } from 'react';
import { tr } from './i18n';
import { apiGet, apiPost, imageUrl, useFetch } from './api';
import { ErrorBox, Loading, Poster, RatingPair, StatePill, episodeCode, formatSize } from './components';
import { CastPanel, DirectoryTreeModal, NfoModal, ProductionInfoPanel, ThemeRow } from './DetailShared';
import { FavoriteButton } from './FavoriteButton';
import { aspectLabel, audioCodecInfo, channelLayout, videoCodecInfo } from './MovieDetailPage';
import { EpisodeRescrapeDialog, ItemDeleteDialog, ItemImageDialog, ItemRescrapeDialog, SeasonDeleteDialog, ThemeDownloadDialog, VideoPlayerDialog } from './ManageDialogs';
import { navigate } from './router';
import type { Episode, ExpectedSeason, ItemData, MediaInfo, SeasonInfo } from './types';

// ============ 电视剧详情页 ============

function seasonKey(season: number | null): string {
  return season == null ? 'special' : 's' + season;
}

function seasonLabel(season: number | null): string {
  if (season == null) return tr("未知季");
  return season === 0 ? tr("特别篇") : tr("第 ") + season + tr(" 季");
}

function SeasonPoster({ path, title, version }: { path?: string | null; title: string; version?: number }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [path, version]);
  if (!path || failed) {
    return (
      <div className="poster season-poster-empty" aria-label={tr("暂无季海报")}>
        <span>{tr("暂无季海报")}</span>
      </div>
    );
  }
  return <img className="poster" src={imageUrl(path, 320) + (version ? '&v=' + version : '')} alt={title + tr(" 海报")} loading="lazy" onError={() => setFailed(true)} />;
}

function EpisodeImage({ path, title, code, version }: { path?: string | null; title: string; code: string; version?: number }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [path, version]);
  if (!path || failed) {
    return (
      <div className="detail-episode-still detail-episode-still-empty">
        <span>{code}</span>
        <span>{tr("暂无剧照")}</span>
      </div>
    );
  }
  return <img className="detail-episode-still" src={imageUrl(path, 400) + (version ? '&v=' + version : '')} alt={title} loading="lazy" onError={() => setFailed(true)} />;
}

type TvImageDialogState = {
  kind: 'poster' | 'fanart' | 'season_poster' | 'episode_image';
  season?: number;
  episodeId?: string;
  title: string;
};

export function TvDetailPage({ id, refreshKey, authed, from }: { id: string; refreshKey: number; authed: boolean; from?: string }) {
  const { data, error, loading, reload } = useFetch(() => apiGet<ItemData>('library.php', { action: 'item', id }), [id, refreshKey]);
  const [selectedSeason, setSelectedSeason] = useState<string | null>(null);
  const [treeOpen, setTreeOpen] = useState(false);
  const [seasonTree, setSeasonTree] = useState<{ dir: string; folderPath: string } | null>(null);
  const [nfoOpen, setNfoOpen] = useState(false);
  const [rescrapeOpen, setRescrapeOpen] = useState(false);
  const [rescrapeEpisode, setRescrapeEpisode] = useState<Episode | null>(null);
  const [playerEpisode, setPlayerEpisode] = useState<Episode | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteSeasonOpen, setDeleteSeasonOpen] = useState(false);
  const [themeDialogOpen, setThemeDialogOpen] = useState(false);
  const [imageDialog, setImageDialog] = useState<TvImageDialogState | null>(null);
  const [pageNotice, setPageNotice] = useState('');
  const [normalizingSeason, setNormalizingSeason] = useState(false);
  const [imgVer, setImgVer] = useState(0);
  const [episodeMedia, setEpisodeMedia] = useState<Record<string, MediaInfo | null>>({});
  const probedEpisodesRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    setSelectedSeason(null);
    setTreeOpen(false);
    setSeasonTree(null);
    setNfoOpen(false);
    setRescrapeOpen(false);
    setRescrapeEpisode(null);
    setDeleteOpen(false);
    setDeleteSeasonOpen(false);
    setThemeDialogOpen(false);
    setImageDialog(null);
    setPageNotice('');
    setNormalizingSeason(false);
    setImgVer(0);
    setEpisodeMedia({});
    probedEpisodesRef.current = new Set();
  }, [id]);

  const episodes = data ? data.episodes : [];
  const groups = useMemo(() => {
    const m = new Map<number | null, Episode[]>();
    for (const e of episodes) {
      const k = e.season;
      if (!m.has(k)) m.set(k, []);
      (m.get(k) as Episode[]).push(e);
    }
    return Array.from(m.entries()).sort((a, b) => (a[0] ?? -1) - (b[0] ?? -1));
  }, [episodes]);
  const seasonMeta = useMemo(() => {
    const m = new Map<number, SeasonInfo>();
    for (const sp of data?.item.extra?.seasons || []) {
      m.set(sp.season, sp);
    }
    return m;
  }, [data]);
  const expectedSeasons = data?.item.expected_seasons || [];
  const missingSeasons = data?.item.missing_seasons || [];
  const missingSeasonCount = data?.item.missing_season_count ?? missingSeasons.length;
  const presentSeasonCount = useMemo(() => groups.filter(([s]) => s != null && s >= 1).length, [groups]);
  const seasonCards = useMemo(() => {
    const cards: Array<{ season: number | null; eps: Episode[]; missing: ExpectedSeason | null }> = [];
    const present = new Set<number>();
    for (const [s, eps] of groups) {
      if (s != null && s >= 1) present.add(s);
      cards.push({ season: s, eps, missing: null });
    }
    for (const ms of missingSeasons) {
      const n = Number(ms.season);
      if (!Number.isFinite(n) || n < 1 || present.has(n)) continue;
      cards.push({ season: n, eps: [], missing: ms });
    }
    cards.sort((a, b) => (a.season ?? -1) - (b.season ?? -1));
    return cards;
  }, [groups, missingSeasons]);

  // 管理员选中某季后，对缺少完整视频信息的分集按需探测并缓存（分辨率/宽高比/编码/声道）
  useEffect(() => {
    if (!authed || !selectedSeason) return;
    const group = groups.find(([s]) => seasonKey(s) === selectedSeason);
    if (!group || group[1].length === 0) return;
    const need = group[1]
      .filter((e) => {
        if (probedEpisodesRef.current.has(e.id)) return false;
        const mi = e.media_info;
        return !mi || !mi.resolution || !mi.aspect || !mi.video_codec || !mi.audio_codec || mi.channels == null;
      })
      .map((e) => e.id);
    if (need.length === 0) return;
    need.forEach((eid) => probedEpisodesRef.current.add(eid));
    const chunks: string[][] = [];
    for (let i = 0; i < need.length; i += 60) chunks.push(need.slice(i, i + 60));
    let alive = true;
    for (const chunk of chunks) {
      apiGet<{ ok: boolean; media?: Record<string, MediaInfo | null> }>('library.php', {
        action: 'episode_media',
        itemId: id,
        ids: chunk.join(','),
      })
        .then((res) => {
          if (!alive) return;
          setEpisodeMedia((prev) => {
            const next = { ...prev };
            for (const eid of chunk) {
              next[eid] =
                res.media && Object.prototype.hasOwnProperty.call(res.media, eid) ? (res.media[eid] ?? null) : null;
            }
            return next;
          });
        })
        .catch(() => undefined);
    }
    return () => {
      alive = false;
    };
  }, [authed, selectedSeason, groups, id]);

  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorBox message={error} onRetry={reload} />;
  if (!data) return null;
  const it = data.item;
  const selected = selectedSeason ? groups.find(([s]) => seasonKey(s) === selectedSeason) : undefined;
  const selectedMeta = selected && selected[0] != null ? seasonMeta.get(selected[0]) : undefined;
  const selectedSeasonNumber = selected ? selected[0] : null;
  const desiredSeasonDir = selectedSeasonNumber != null ? 'Season ' + selectedSeasonNumber : '';
  const seasonDirNonStandard = !!(selectedMeta && desiredSeasonDir && selectedMeta.dir !== desiredSeasonDir);
  async function fixSeasonDir(): Promise<void> {
    if (normalizingSeason || !selectedMeta || !desiredSeasonDir) return;
    const fromDir = selectedMeta.dir || '';
    if (!window.confirm(tr("将把季目录「") + fromDir + tr("」规范为「") + desiredSeasonDir + tr("」并刷新索引，是否继续？"))) return;
    setNormalizingSeason(true);
    setPageNotice(tr("正在规范季目录..."));
    try {
      const r = await apiPost<{
        ok: boolean;
        changes?: Array<{ action?: string; from?: string; to?: string }>;
        skipped?: Array<{ from?: string; to?: string; reason?: string }>;
      }>('seasons.php', { action: 'normalize', apply: true, itemId: it.id });
      const changes = r.changes || [];
      const skipped = r.skipped || [];
      if (changes.length > 0) {
        setPageNotice(tr("已规范季目录：") + changes.map((c) => (c.from || '') + ' → ' + (c.to || '')).join('、'));
      } else if (skipped.length > 0) {
        setPageNotice(tr("未能规范季目录：") + skipped.map((s) => s.reason || tr("未知原因")).join('；'));
      } else {
        setPageNotice(tr("季目录已规范"));
      }
      reload();
    } catch (err) {
      setPageNotice(tr("规范季目录失败：") + (err instanceof Error ? err.message : String(err)));
    } finally {
      setNormalizingSeason(false);
    }
  }
  const extra = it.extra || {};
  const warnings = extra.warnings || [];
  const heroStyle = it.fanart_path ? { backgroundImage: 'url("' + imageUrl(it.fanart_path, 1600) + (imgVer ? '&v=' + imgVer : '') + '")' } : undefined;
  const backPath = from && /^\/tv(\?|$)/.test(from) ? from : '/tv';
  const backHref = '#' + backPath;
  const listBaseHref = '#/tv';
  const handleManaged = (message: string): void => {
    setPageNotice(message);
    setImgVer(Date.now());
    setEpisodeMedia({});
    probedEpisodesRef.current = new Set();
    reload();
  };
  const episodeMediaFor = (ep: Episode): MediaInfo | null => {
    if (Object.prototype.hasOwnProperty.call(episodeMedia, ep.id)) return episodeMedia[ep.id];
    return ep.media_info ?? null;
  };

  return (
    <div className="page detail-page detail-page-tv">
      <div className="detail-nav">
        <a className="link" href={backHref}>{tr("← 返回电视剧")}</a>
        {authed ? (
          <div className="detail-admin-actions">
            <button type="button" className="btn small" onClick={() => setRescrapeOpen(true)} title={tr("搜索并选择 TMDB 目标，按需更新元数据与图片")}>{tr("重选刮削")}</button>
            <button type="button" className="btn small" onClick={() => setImageDialog({ kind: 'poster', title: tr("封面 · ") + it.title })} title={tr("从 TMDB 或目录内图片中选择封面")}>{tr("选择封面")}</button>
            <button type="button" className="btn small" onClick={() => setImageDialog({ kind: 'fanart', title: tr("同人画 · ") + it.title })} title={tr("从 TMDB 或目录内图片中选择同人画")}>{tr("选择同人画")}</button>
            <button type="button" className="btn small danger-outline" onClick={() => setDeleteOpen(true)} title={tr("永久删除该电视剧目录及所有数据库关联信息")}>{tr("删除电视剧")}</button>
          </div>
        ) : null}
      </div>

      {pageNotice ? (
        <div className="notice-box">
          <span>{pageNotice}</span>
          <button type="button" className="btn ghost small" onClick={() => setPageNotice('')}>{tr("关闭")}</button>
        </div>
      ) : null}

      <div className="detail-hero" style={heroStyle}>
        <div className="detail-hero-shade" />
        <div className="detail-hero-inner">
          <Poster path={it.poster_path} title={it.title} className="detail-poster" version={imgVer} width={400} />
          <div className="detail-info">
            <div className="detail-type">
              <span className="chip">{tr("电视剧")}</span>
              <StatePill state={it.state} />
              {missingSeasonCount > 0 ? <span className="pill warn">{tr("缺失 ")}{missingSeasonCount}{tr(" 季")}</span> : null}
              {it.watched ? <span className="pill ok">{tr("已看")}</span> : null}
            </div>
            <h1>{it.title}</h1>
            {it.original_title && it.original_title !== it.title ? <div className="detail-original">{it.original_title}</div> : null}
            <div className="detail-meta">
              {it.year ? <span>{it.year}</span> : null}
              <RatingPair item={it} withLogos />
              {it.runtime ? <span>{it.runtime}{tr(" 分钟/集")}</span> : null}
              {it.mpaa ? <span className="content-rating" title={tr("元数据分级（TV 内容评级）")}>{tr("评级 ")}{it.mpaa}</span> : null}
              {it.premiered ? <span>{it.premiered}</span> : null}
              {it.status ? <span>{it.status}</span> : null}
            </div>
            {it.genres.length > 0 ? (
              <div className="chip-row">
                {it.genres.map((g) => (
                  <a className="chip chip-link" key={g} href={listBaseHref + '?genre=' + encodeURIComponent(g)}>
                    {g}
                  </a>
                ))}
              </div>
            ) : null}
            {it.tagline ? <div className="detail-tagline">{it.tagline}</div> : null}
            {it.overview ? <p className="detail-overview">{it.overview}</p> : null}
            <div className="detail-ids">
              {it.tmdb_id ? (
                <a
                  href={'https://www.themoviedb.org/tv/' + encodeURIComponent(it.tmdb_id.trim())}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={tr("在 TMDB 打开详情页")}
                >
                  TMDB {it.tmdb_id}
                </a>
              ) : null}
              {it.imdb_id ? (
                <a
                  href={'https://www.imdb.com/title/' + encodeURIComponent(/^tt/i.test(it.imdb_id.trim()) ? it.imdb_id.trim() : 'tt' + it.imdb_id.trim()) + '/'}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={tr("在 IMDb 打开详情页")}
                >
                  IMDb {it.imdb_id}
                </a>
              ) : null}
              {it.tvdb_id ? (
                <a
                  href={'https://thetvdb.com/dereferrer/series/' + encodeURIComponent(it.tvdb_id.trim())}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={tr("在 TVDB 打开详情页")}
                >
                  TVDB {it.tvdb_id}
                </a>
              ) : null}
              <span>
                {it.season_count || 0}{tr(" 季 · ")}{it.episode_count || 0}{tr("集")}{it.episode_pending ? tr(" · 集待整理 ") + it.episode_pending : ''}
              </span>
            </div>
          </div>
        </div>
        <FavoriteButton type="tv" id={it.id} authed={authed} />
      </div>

      {warnings.length > 0 ? (
        <div className="warn-box">
          <strong>{tr("提示：")}</strong>
          {warnings.join('；')}
        </div>
      ) : null}

      <div className="detail-grid">
        <section className="panel">
          <div className="panel-head"><h2>{tr("电视剧文件")}</h2></div>
          <dl className="kv">
            {it.folder_path ? (
              <>
                <dt>{tr("目录")}</dt>
                <dd className="kv-action">
                  <code>{it.folder_path}</code>
                  {authed ? (
                    <button type="button" className="btn small" onClick={() => setTreeOpen(true)} aria-label={tr("查看目录文件树")} title={tr("查看目录文件树")}>{tr("详情")}</button>
                  ) : null}
                </dd>
              </>
            ) : null}
            {it.nfo_path ? (
              <>
                <dt>NFO</dt>
                <dd className="kv-action">
                  <code>{it.nfo_path}</code>
                  {authed ? (
                    <button type="button" className="btn small" onClick={() => setNfoOpen(true)} aria-label={tr("查看 NFO 文件内容")} title={tr("查看 NFO 文件内容")}>{tr("详情")}</button>
                  ) : null}
                </dd>
              </>
            ) : null}
            <ThemeRow id={it.id} themePath={it.theme_path} authed={authed} onDownload={() => setThemeDialogOpen(true)} />
          </dl>
        </section>

        <ProductionInfoPanel
          extra={extra}
          credits={it.credits}
          mediaType="tv"
          productionCompanies={it.production_companies}
          networks={it.networks}
        />
      </div>

      <CastPanel credits={it.credits} fallbackCast={extra.cast} />

      <section className="panel">
        <div className="panel-head">
          <h2>{tr("季与分集")}</h2>
          {expectedSeasons.length > 0 ? (
            <span className="hint">{tr("TMDB 共 ")}{expectedSeasons.length}{tr(" 季 · 本地 ")}{presentSeasonCount}{tr(" 季")}</span>
          ) : null}
          <div className="season-head-tags">
            {missingSeasonCount > 0 ? <span className="pill warn">{tr("缺失 ")}{missingSeasonCount}{tr(" 季")}</span> : null}
            {it.episode_pending ? <span className="pill warn">{tr("集待整理 ")}{it.episode_pending}</span> : null}
          </div>
        </div>
        {seasonCards.length === 0 ? (
          <div className="hint">{tr("没有可显示的分集。")}</div>
        ) : (
          <>
            <div className="season-grid">
              {seasonCards.map((card) => {
                const { season, eps, missing } = card;
                if (missing) {
                  const bits = [tr("缺失")];
                  if (missing.air_date) bits.push(missing.air_date.slice(0, 4));
                  if (missing.episode_count != null) bits.push(tr("共 ") + missing.episode_count + tr(" 集"));
                  return (
                    <div className="season-item" key={'missing-' + season}>
                      <div
                        className="season-card season-card-missing"
                        aria-label={seasonLabel(season) + tr(" 缺失")}
                        title={seasonLabel(season) + tr(" 缺失") + (missing.name ? ' · ' + missing.name : '')}
                      >
                        <div className="poster season-poster-empty season-poster-missing" aria-label={tr("缺失季海报")}>
                          <span>{tr("缺失季")}</span>
                        </div>
                        <span className="season-card-title">{seasonLabel(season)}</span>
                        <span className="season-card-sub">{bits.join(' · ')}</span>
                        <span className="collection-part-badge missing season-missing-badge">{tr("缺失")}</span>
                      </div>
                    </div>
                  );
                }
                const key = seasonKey(season);
                const active = selectedSeason === key;
                const meta = season != null ? seasonMeta.get(season) : undefined;
                return (
                  <div className="season-item" key={key}>
                    <button
                      type="button"
                      className={'season-card' + (active ? ' active' : '')}
                      onClick={() => setSelectedSeason(active ? null : key)}
                      aria-pressed={active}
                    >
                      <SeasonPoster path={season != null ? meta?.poster_path : null} title={seasonLabel(season)} version={imgVer} />
                      <span className="season-card-title">{seasonLabel(season)}</span>
                      <span className="season-card-sub">
                        {eps.length}{tr("集")}{season != null && meta && meta.dir !== 'Season ' + season ? tr(" · 目录不规范") : ''}
                      </span>
                    </button>
                    {authed && season != null ? (
                      <button
                        type="button"
                        className="image-edit-overlay season-poster-edit"
                        onClick={() =>
                          setImageDialog({
                            kind: 'season_poster',
                            season: Number(season),
                            title: (season === 0 ? tr("特别篇") : seasonLabel(season)) + tr("海报 · ") + it.title,
                          })
                        }
                        title={tr("从 TMDB 或目录内图片中选择季海报")}
                      >{tr("换季海报")}</button>
                    ) : null}
                  </div>
                );
              })}
            </div>
            {selected && selected[1].length > 0 ? (
              <div className="episode-panel">
                <div className="episode-panel-head">
                  <h3>{seasonLabel(selected[0])}{tr(" · 分集")}</h3>
                  <span className="hint">{selected[1].length}{tr(" 集")}</span>
                  <button className="btn ghost" type="button" onClick={() => setSelectedSeason(null)}>{tr("收起")}</button>
                </div>
                {authed && selectedMeta ? (
                  <div className="season-info-block">
                    <div className="season-meta">
                      <div className="season-meta-dir">
                        <span className="hint">{tr("季目录 ")}</span>
                        <code>{(it.folder_path ? it.folder_path.replace(/[\\/]+$/, '') + '/' : '') + selectedMeta.dir}</code>
                        {seasonDirNonStandard ? (
                          <>
                            <span className="pill warn season-dir-warn">{tr("命名不规范")}</span>
                            <button
                              type="button"
                              className="btn small season-dir-fix"
                              onClick={() => void fixSeasonDir()}
                              disabled={normalizingSeason}
                              title={tr("重命名为 ") + desiredSeasonDir}
                            >
                              {normalizingSeason ? tr("规范中...") : tr("规范为 ") + desiredSeasonDir}
                            </button>
                          </>
                        ) : null}
                      </div>
                      <div className="season-meta-stats">
                        <span>{tr("文件 ")}{selectedMeta.file_count ?? 0}{tr(" 个")}</span>
                        <span>{tr("视频 ")}{selectedMeta.episodes}{tr(" 集 / ")}{formatSize(selectedMeta.video_size)}</span>
                        <span>{tr("目录共 ")}{formatSize(selectedMeta.total_size)}</span>
                        <span className="season-meta-actions">
                          {selectedMeta.files && selectedMeta.files.length > 0 ? (
                            <button
                              type="button"
                              className="btn small season-file-detail"
                              onClick={() => {
                                const dir = selectedMeta.dir || '';
                                const base = (it.folder_path || '').replace(/[\\/]+$/, '');
                                setSeasonTree({ dir, folderPath: dir ? base + '/' + dir : base });
                              }}
                              aria-label={tr("查看季目录文件树")}
                              title={tr("查看季目录文件树")}
                            >{tr("文件详情")}</button>
                          ) : null}
                          <button
                            type="button"
                            className="btn small danger-outline season-delete-btn"
                            onClick={() => setDeleteSeasonOpen(true)}
                            aria-label={tr("删除当前季")}
                            title={tr("删除当前季目录及其全部文件与数据信息")}
                          >{tr("删除当前季")}</button>
                        </span>
                      </div>
                    </div>
                  </div>
                ) : null}
                <div className="detail-episode-list">
                  {selected[1].map((e) => {
                    const mi = episodeMediaFor(e);
                    const epResolution = mi?.resolution || e.resolution || null;
                    const epAspect = mi ? aspectLabel(mi.aspect) : null;
                    const epVideo = mi ? videoCodecInfo(mi.video_codec) : null;
                    const epAudio = mi ? audioCodecInfo(mi.audio_codec) : null;
                    const epChannelsRaw = mi ? channelLayout(mi.channels) : null;
                    const epChannels = epChannelsRaw ? (epChannelsRaw.endsWith(tr("声道")) ? epChannelsRaw : epChannelsRaw + tr(" 声道")) : null;
                    return (
                    <div className="detail-episode-row" key={e.id}>
                      <div className="episode-thumb-wrap">
                        <EpisodeImage path={e.image_path} title={e.title || tr("未命名")} code={episodeCode(e.season, e.episode)} version={imgVer} />
                        {authed ? (
                          <button
                            type="button"
                            className="image-edit-overlay episode-still-edit"
                            onClick={() =>
                              setImageDialog({
                                kind: 'episode_image',
                                episodeId: e.id,
                                title: episodeCode(e.season, e.episode) + tr(" 缩略图 · ") + it.title,
                              })
                            }
                            title={tr("从 TMDB 或季目录内图片中选择分集缩略图")}
                          >{tr("换缩略图")}</button>
                        ) : null}
                      </div>
                      <div className="detail-episode-main">
                        <div className="detail-episode-title">
                          <span className="detail-episode-code">{episodeCode(e.season, e.episode)}</span>
                          <span>{e.title || tr("未命名")}</span>
                          {e.state === 'pending' ? <span className="pill warn">{tr("待整理")}</span> : null}
                          {e.watched ? <span className="pill ok">{tr("已看")}</span> : null}
                          {authed ? (
                            <span className="detail-episode-actions">
                              <button
                                type="button"
                                className="btn small"
                                onClick={() => setPlayerEpisode(e)}
                                title={tr("在线播放本集")}
                              >{tr("播放")}</button>
                              <button
                                type="button"
                                className="btn small detail-episode-rescrape"
                                onClick={() => setRescrapeEpisode(e)}
                                title={tr("从当前电视剧的 TMDB 单集中选择一个单集，重新刮削该单集 NFO 与缩略图")}
                              >{tr("削刮单集")}</button>
                            </span>
                          ) : null}
                        </div>
                        {e.original_title && e.original_title !== e.title ? <div className="detail-episode-original">{e.original_title}</div> : null}
                        <div className="detail-episode-overview">{e.overview || tr("暂无剧情介绍。")}</div>
                        <div className="detail-episode-meta">
                          {e.air_date ? <span>{e.air_date}</span> : null}
                          {e.runtime ? <span>{e.runtime}{tr(" 分钟")}</span> : null}
                          <RatingPair item={e} compact />
                          {epResolution ? <span>{epResolution}</span> : null}
                          {epAspect ? <span>{epAspect}</span> : null}
                          {epVideo ? <span title={epVideo.detail || undefined}>{epVideo.name}</span> : null}
                          {epAudio ? <span>{epAudio}</span> : null}
                          {epChannels ? <span>{epChannels}</span> : null}
                        </div>
                      </div>
                    </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="hint season-tip">{tr("点击季海报查看该季分集海报、名称与剧情介绍。")}</div>
            )}
          </>
        )}
      </section>

      {treeOpen ? (
        <DirectoryTreeModal
          id={it.id}
          folderPath={it.folder_path || ''}
          onClose={() => setTreeOpen(false)}
          onDone={(message) => {
            setTreeOpen(false);
            handleManaged(message);
          }}
        />
      ) : null}
      {seasonTree ? (
        <DirectoryTreeModal
          id={it.id}
          folderPath={seasonTree.folderPath}
          dir={seasonTree.dir || undefined}
          onClose={() => setSeasonTree(null)}
          onDone={(message) => {
            setSeasonTree(null);
            handleManaged(message);
          }}
        />
      ) : null}
      {nfoOpen ? (
        <NfoModal id={it.id} nfoPath={it.nfo_path || ''} onClose={() => setNfoOpen(false)} />
      ) : null}
      {rescrapeOpen ? (
        <ItemRescrapeDialog
          itemId={it.id}
          mediaType="tv"
          title={it.title}
          year={it.year}
          tmdbId={it.tmdb_id}
          onClose={() => setRescrapeOpen(false)}
          onDone={(message) => {
            setRescrapeOpen(false);
            handleManaged(message);
          }}
        />
      ) : null}
      {imageDialog ? (
        <ItemImageDialog
          itemId={it.id}
          kind={imageDialog.kind}
          season={imageDialog.season}
          episodeId={imageDialog.episodeId}
          title={imageDialog.title}
          onClose={() => setImageDialog(null)}
          onDone={(message) => {
            setImageDialog(null);
            handleManaged(message);
          }}
        />
      ) : null}
      {deleteOpen ? (
        <ItemDeleteDialog
          itemId={it.id}
          mediaType="tv"
          title={it.title}
          onClose={() => setDeleteOpen(false)}
          onDeleted={() => {
            setDeleteOpen(false);
            navigate(backHref);
          }}
        />
      ) : null}
      {deleteSeasonOpen && selectedMeta && selectedSeasonNumber != null ? (
        <SeasonDeleteDialog
          itemId={it.id}
          title={it.title}
          season={selectedSeasonNumber}
          seasonDir={selectedMeta.dir}
          onClose={() => setDeleteSeasonOpen(false)}
          onDeleted={(message) => {
            setDeleteSeasonOpen(false);
            setSelectedSeason(null);
            handleManaged(message);
          }}
        />
      ) : null}
      {playerEpisode ? (
        <VideoPlayerDialog
          id={it.id}
          episodeId={playerEpisode.id}
          title={it.title + ' · ' + episodeCode(playerEpisode.season, playerEpisode.episode) + (playerEpisode.title ? ' ' + playerEpisode.title : '')}
          onClose={() => setPlayerEpisode(null)}
        />
      ) : null}
      {rescrapeEpisode ? (
        <EpisodeRescrapeDialog
          itemId={it.id}
          episode={rescrapeEpisode}
          onClose={() => setRescrapeEpisode(null)}
          onDone={(message) => {
            setRescrapeEpisode(null);
            handleManaged(message);
          }}
        />
      ) : null}
      {themeDialogOpen ? (
        <ThemeDownloadDialog
          itemId={it.id}
          title={it.title}
          onClose={() => setThemeDialogOpen(false)}
          onDone={(message) => {
            setThemeDialogOpen(false);
            handleManaged(message);
          }}
        />
      ) : null}
    </div>
  );
}
