import { useState } from 'react';
import { tr } from './i18n';
import { apiGet, imageUrl, useFetch } from './api';
import { ErrorBox, Loading, Poster, RatingPair, StatePill, formatRuntime } from './components';
import { CastPanel, DirectoryTreeModal, NfoModal, ProductionInfoPanel } from './DetailShared';
import { FavoriteButton } from './FavoriteButton';
import { ItemDeleteDialog, ItemImageDialog, ItemRescrapeDialog, VideoPlayerDialog } from './ManageDialogs';
import { navigate } from './router';
import type { ItemData, MediaInfo } from './types';

// ============ 电影详情页 ============

const VIDEO_CODEC_MAP: Record<string, { name: string; detail: string }> = {
  h264: { name: 'H.264', detail: 'MPEG-4/AVC' },
  avc: { name: 'H.264', detail: 'MPEG-4/AVC' },
  avc1: { name: 'H.264', detail: 'MPEG-4/AVC' },
  x264: { name: 'H.264', detail: 'MPEG-4/AVC' },
  hevc: { name: 'H.265', detail: 'HEVC' },
  h265: { name: 'H.265', detail: 'HEVC' },
  hvc1: { name: 'H.265', detail: 'HEVC' },
  hev1: { name: 'H.265', detail: 'HEVC' },
  x265: { name: 'H.265', detail: 'HEVC' },
  av1: { name: 'AV1', detail: 'AOMedia' },
  av01: { name: 'AV1', detail: 'AOMedia' },
  vp9: { name: 'VP9', detail: 'WebM' },
  vp09: { name: 'VP9', detail: 'WebM' },
  vp8: { name: 'VP8', detail: 'WebM' },
  mpeg4: { name: 'MPEG-4', detail: 'DivX/Xvid' },
  xvid: { name: 'Xvid', detail: 'MPEG-4' },
  divx: { name: 'DivX', detail: 'MPEG-4' },
  mpeg2video: { name: 'MPEG-2', detail: 'MPEG-2 Video' },
  mpeg2: { name: 'MPEG-2', detail: 'MPEG-2 Video' },
  vc1: { name: 'VC-1', detail: 'SMPTE VC-1' },
  wmv3: { name: 'WMV', detail: 'Windows Media' },
  wmv: { name: 'WMV', detail: 'Windows Media' },
  theora: { name: 'Theora', detail: 'Ogg' },
  prores: { name: 'ProRes', detail: 'Apple' },
};

export function videoCodecInfo(raw: string | null | undefined): { name: string; detail: string } | null {
  const key = (raw || '').trim().toLowerCase();
  if (!key) return null;
  return VIDEO_CODEC_MAP[key] || { name: key.toUpperCase(), detail: '' };
}

const AUDIO_CODEC_MAP: Record<string, string> = {
  aac: 'AAC',
  ac3: 'AC-3',
  eac3: 'E-AC-3',
  dts: 'DTS',
  truehd: 'TrueHD',
  flac: 'FLAC',
  mp3: 'MP3',
  opus: 'Opus',
  vorbis: 'Vorbis',
  alac: 'ALAC',
  pcm: 'PCM',
  pcm_s16le: 'PCM',
  pcm_s24le: 'PCM',
};

export function audioCodecInfo(raw: string | null | undefined): string | null {
  const key = (raw || '').trim().toLowerCase();
  if (!key) return null;
  return AUDIO_CODEC_MAP[key] || key.toUpperCase();
}

export function channelLayout(raw: number | null | undefined): string | null {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  const map: Record<number, string> = { 1: '1.0', 2: '2.0', 3: '2.1', 4: '4.0', 5: '5.0', 6: '5.1', 7: '6.1', 8: '7.1' };
  return map[n] || Math.round(n) + tr(" 声道");
}

export function aspectLabel(raw: string | null | undefined): string | null {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return (Math.round(n * 100) / 100).toFixed(2);
}

export function MovieMediaInfoBar({ info }: { info: MediaInfo }) {
  const video = videoCodecInfo(info.video_codec);
  const audio = audioCodecInfo(info.audio_codec);
  const channels = channelLayout(info.channels);
  const aspect = aspectLabel(info.aspect);
  const hasInfo = !!(info.resolution || aspect || video || audio || channels);
  if (!hasInfo) return null;
  return (
    <div className="media-info" aria-label={tr("媒体信息")}>
      {info.resolution ? (
        <div className="media-info-item media-info-video" title={tr("分辨率")}>
          <span className="media-info-value">{info.resolution}</span>
          <span className="media-info-badge">VIDEO</span>
        </div>
      ) : null}
      {aspect ? (
        <div className="media-info-item media-info-aspect" title={tr("长宽比")}>
          <span className="media-info-screen">
            <span className="media-info-screen-value">{aspect}</span>
          </span>
        </div>
      ) : null}
      {video ? (
        <div className="media-info-item media-info-codec" title={tr("视频编码")}>
          <span className="media-info-value">{video.name}</span>
          {video.detail ? <span className="media-info-badge">{video.detail}</span> : null}
        </div>
      ) : null}
      {audio ? (
        <div className="media-info-item media-info-audio" title={tr("音频编码")}>
          <svg className="media-info-audio-logo" viewBox="0 0 44 26" aria-hidden="true">
            <path d="M5 23 A17 17 0 0 1 39 23" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
            <path d="M10.5 23 A11.5 11.5 0 0 1 33.5 23" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
            <path d="M16 23 A6 6 0 0 1 28 23" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
          </svg>
          <span className="media-info-audio-name">{audio}</span>
        </div>
      ) : null}
      {channels ? (
        <div className="media-info-item media-info-channels" title={tr("声道")}>
          <span className="media-info-value">{channels}</span>
          <span className="media-info-badge">AUDIO</span>
        </div>
      ) : null}
    </div>
  );
}

export function MovieDetailPage({ id, refreshKey, authed, from }: { id: string; refreshKey: number; authed: boolean; from?: string }) {
  const { data, error, loading, reload } = useFetch(() => apiGet<ItemData>('library.php', { action: 'item', id }), [id, refreshKey]);
  const [treeOpen, setTreeOpen] = useState(false);
  const [nfoOpen, setNfoOpen] = useState(false);
  const [playerOpen, setPlayerOpen] = useState(false);
  const [rescrapeOpen, setRescrapeOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [imageKind, setImageKind] = useState<'poster' | 'fanart' | null>(null);
  const [pageNotice, setPageNotice] = useState('');
  const [imgVer, setImgVer] = useState(0);

  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorBox message={error} onRetry={reload} />;
  if (!data) return null;
  const it = data.item;
  const extra = it.extra || {};
  const warnings = extra.warnings || [];
  const heroStyle = it.fanart_path ? { backgroundImage: 'url("' + imageUrl(it.fanart_path, 1600) + (imgVer ? '&v=' + imgVer : '') + '")' } : undefined;
  const backPath = from && /^\/movies(\?|$)/.test(from) ? from : '/movies';
  const backHref = '#' + backPath;
  const listBaseHref = '#/movies';
  const handleManaged = (message: string): void => {
    setPageNotice(message);
    setImgVer(Date.now());
    reload();
  };

  return (
    <div className="page detail-page detail-page-movie">
      <div className="detail-nav">
        <a className="link" href={backHref}>{tr("← 返回电影")}</a>
        {authed ? (
          <div className="detail-admin-actions">
            <button type="button" className="btn small" onClick={() => setRescrapeOpen(true)} title={tr("搜索并选择 TMDB 目标，按需更新元数据与图片")}>{tr("重选刮削")}</button>
            <button type="button" className="btn small" onClick={() => setImageKind('poster')} title={tr("从 TMDB 或目录内图片中选择封面")}>{tr("选择封面")}</button>
            <button type="button" className="btn small" onClick={() => setImageKind('fanart')} title={tr("从 TMDB 或目录内图片中选择同人画")}>{tr("选择同人画")}</button>
            <button type="button" className="btn small danger-outline" onClick={() => setDeleteOpen(true)} title={tr("永久删除该电影目录及所有数据库关联信息")}>{tr("删除电影")}</button>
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
              <span className="chip">{tr("电影")}</span>
              <StatePill state={it.state} />
              {it.watched ? <span className="pill ok">{tr("已看")}</span> : null}
            </div>
            <h1>{it.title}</h1>
            {it.original_title && it.original_title !== it.title ? <div className="detail-original">{it.original_title}</div> : null}
            <div className="detail-meta">
              {it.year ? <span>{it.year}</span> : null}
              <RatingPair item={it} withLogos />
              {it.runtime ? <span>{formatRuntime(it.runtime)}</span> : null}
              {it.mpaa ? <span className="content-rating" title={tr("元数据分级（MPAA / 内容评级）")}>{tr("评级 ")}{it.mpaa}</span> : null}
              {it.premiered ? <span>{it.premiered}</span> : null}
              {it.resolution ? <span>{it.resolution}</span> : null}
              {it.audio_codec ? <span>{it.audio_codec}</span> : null}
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
            {it.collection ? (
              <div className="detail-collection">
                <span className="detail-collection-label">{tr("所属系列")}</span>
                <a className="chip chip-link" href={'#/collection/' + it.collection.id}>
                  {it.collection.name}
                  <span className="chip-count">{tr("共")}{it.collection.total_parts}{tr(" 部")}{it.collection.missing_parts > 0 ? tr(" · 缺 ") + it.collection.missing_parts : tr(" · 已完整")}
                  </span>
                </a>
              </div>
            ) : null}
            {it.tagline ? <div className="detail-tagline">{it.tagline}</div> : null}
            {it.overview ? <p className="detail-overview">{it.overview}</p> : null}
            <div className="detail-ids">
              {it.tmdb_id ? (
                <a
                  href={'https://www.themoviedb.org/movie/' + encodeURIComponent(it.tmdb_id.trim())}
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
              {it.tvdb_id ? <span>TVDB {it.tvdb_id}</span> : null}
            </div>
          </div>
        </div>
        <FavoriteButton type="movie" id={it.id} authed={authed} />
      </div>

      {warnings.length > 0 ? (
        <div className="warn-box">
          <strong>{tr("提示：")}</strong>
          {warnings.join('；')}
        </div>
      ) : null}

      <div className="detail-grid">
        <section className="panel">
          <div className="panel-head"><h2>{tr("文件信息")}</h2></div>
          {it.media_info ? <MovieMediaInfoBar info={it.media_info} /> : null}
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
            {it.video_path ? (
              <>
                <dt>{tr("视频")}</dt>
                <dd className="kv-action">
                  <code>{it.video_path}</code>
                  {authed ? (
                    <button
                      type="button"
                      className="btn small"
                      onClick={() => setPlayerOpen(true)}
                      aria-label={tr("在线播放当前电影视频")}
                      title={tr("在线播放当前电影视频")}
                    >{tr("播放")}</button>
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
          </dl>
        </section>

        <ProductionInfoPanel
          extra={extra}
          credits={it.credits}
          mediaType="movie"
          productionCompanies={it.production_companies}
          networks={it.networks}
        />
      </div>

      <CastPanel credits={it.credits} fallbackCast={extra.cast} />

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
      {nfoOpen ? (
        <NfoModal id={it.id} nfoPath={it.nfo_path || ''} onClose={() => setNfoOpen(false)} />
      ) : null}
      {playerOpen ? <VideoPlayerDialog id={it.id} title={it.title} onClose={() => setPlayerOpen(false)} /> : null}
      {rescrapeOpen ? (
        <ItemRescrapeDialog
          itemId={it.id}
          mediaType="movie"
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
      {imageKind ? (
        <ItemImageDialog
          itemId={it.id}
          kind={imageKind}
          title={(imageKind === 'poster' ? tr("封面 · ") : tr("同人画 · ")) + it.title}
          onClose={() => setImageKind(null)}
          onDone={(message) => {
            setImageKind(null);
            handleManaged(message);
          }}
        />
      ) : null}
      {deleteOpen ? (
        <ItemDeleteDialog
          itemId={it.id}
          mediaType="movie"
          title={it.title}
          onClose={() => setDeleteOpen(false)}
          onDeleted={() => {
            setDeleteOpen(false);
            navigate(backHref);
          }}
        />
      ) : null}
    </div>
  );
}
