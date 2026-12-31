import { useEffect, useMemo, useState } from 'react';
import { tr, getCurrentLocale, useI18n, LOCALES, type Locale } from './i18n';
import type { FormEvent } from 'react';
import { apiGet, apiPost, useFetch } from './api';
import { ErrorBox, Loading, Pagination, formatSize } from './components';
import { GenresTab } from './GenresTab';
import { DatabaseTab } from './DatabaseTab';
import UsersTab from './UsersTab';
import type { CacheInfo, Check, CheckStatus, ImdbSummaryResponse, ImdbTestResponse, LogCategory, LogEntry, LogsData, ProbeData, SettingsInfo, SettingsResponse, SiteInfo } from './types';

const GROUP_LABELS: Record<string, string> = {
  php: "PHP 环境",
  'php-sqlite': 'PHP SQLite',
  data: "数据目录",
  media: "PHP 媒体目录",
  engine: "Node 引擎",
  'node-sqlite': 'Node SQLite',
  'media-tools': "媒体探测工具",
  network: "NAS 网络",
  tmdb: 'TMDB',
  jellyfin: 'Jellyfin',
  fsperm: "文件权限（引擎实测）",
};

const GROUP_ORDER = ['php', 'php-sqlite', 'data', 'media', 'engine', 'node-sqlite', 'media-tools', 'network', 'tmdb', 'jellyfin', 'fsperm'];
const STATUS_LABEL: Record<CheckStatus, string> = { pass: "通过", fail: "失败", warn: "警告", skip: "跳过" };

type SettingsTab = 'connection' | 'appearance' | 'rules' | 'genres' | 'database' | 'logs' | 'users' | 'probe';

function RootsEditor({
  label,
  values,
  onChange,
  disabled,
}: {
  label: string;
  values: string[];
  onChange: (next: string[]) => void;
  disabled: boolean;
}) {
  const updateAt = (idx: number, value: string): void => {
    const next = [...values];
    next[idx] = value;
    onChange(next);
  };
  return (
    <div className="field">
      <span className="field-label">{label}</span>
      {values.map((v, idx) => (
        <div className="roots-row" key={idx}>
          <input
            className="input roots-input"
            value={v}
            onChange={(e) => updateAt(idx, e.target.value)}
            placeholder="/volume1/电影"
            disabled={disabled}
            aria-label={label + ' ' + (idx + 1)}
          />
          <button
            type="button"
            className="btn ghost small"
            onClick={() => onChange(values.filter((_, i) => i !== idx))}
            disabled={disabled || values.length <= 1}
          >
            {tr("删除")}
          </button>
        </div>
      ))}
      <div>
        <button
          type="button"
          className="btn small"
          onClick={() => onChange([...values, ''])}
          disabled={disabled}
        >
          {tr("添加目录")}
        </button>
      </div>
    </div>
  );
}

export default function SettingsPage() {
  const [tab, setTab] = useState<SettingsTab>('connection');
  const { locale, setLocale } = useI18n();
  const settingsQuery = useFetch(() => apiGet<SettingsResponse>('settings.php'), []);
  const probeQuery = useFetch(() => apiGet<ProbeData>('probe.php'), []);

  const settings = settingsQuery.data?.settings || null;
  const cache = settingsQuery.data?.cache || null;
  const probe = probeQuery.data;

  const [tmdbKey, setTmdbKey] = useState('');
  const [omdbKey, setOmdbKey] = useState('');
  const [omdbTestBusy, setOmdbTestBusy] = useState(false);
  const [omdbTestMessage, setOmdbTestMessage] = useState('');
  const [omdbTestError, setOmdbTestError] = useState('');
  const [imdbSummary, setImdbSummary] = useState<ImdbSummaryResponse | null>(null);
  const [imdbBusy, setImdbBusy] = useState(false);
  const [imdbMessage, setImdbMessage] = useState('');
  const [imdbError, setImdbError] = useState('');
  const [imdbForce, setImdbForce] = useState(false);
  const [jellyfinUrl, setJellyfinUrl] = useState('http://192.168.1.37:8096');
  const [jellyfinKey, setJellyfinKey] = useState('');
  const [movieRoots, setMovieRoots] = useState<string[]>(['']);
  const [tvRoots, setTvRoots] = useState<string[]>(['']);
  const [rootsMessage, setRootsMessage] = useState('');
  const [rootsSaving, setRootsSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const [cacheBusy, setCacheBusy] = useState(false);
  const [cacheMessage, setCacheMessage] = useState('');
  const [cacheError, setCacheError] = useState('');
  const [siteTitle, setSiteTitle] = useState('myMediaManager');
  const [siteSubtitle, setSiteSubtitle] = useState('');
  const [siteIntro, setSiteIntro] = useState('');
  const [siteFooter, setSiteFooter] = useState('');
  const [siteSaving, setSiteSaving] = useState(false);
  const [siteMessage, setSiteMessage] = useState('');

  useEffect(() => {
    if (settings) {
      setJellyfinUrl(settings.jellyfin_url || 'http://192.168.1.37:8096');
      setSiteTitle(settings.site_title ?? 'myMediaManager');
      setSiteSubtitle(settings.site_subtitle ?? '');
      setSiteIntro(settings.site_intro ?? '');
      setSiteFooter(settings.site_footer ?? '');
      setMovieRoots(settings.media_roots?.movie?.length ? [...settings.media_roots.movie] : settings.roots?.movie ? [settings.roots.movie] : ['']);
      setTvRoots(settings.media_roots?.tv?.length ? [...settings.media_roots.tv] : settings.roots?.tv ? [settings.roots.tv] : ['']);
    }
  }, [settings]);

  async function loadImdbSummary(): Promise<void> {
    try {
      const r = await apiGet<ImdbSummaryResponse>('imdb.php', { action: 'summary' });
      setImdbSummary(r);
    } catch (err) {
      setImdbError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    if (tab !== 'connection') return;
    void loadImdbSummary();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  useEffect(() => {
    if (tab !== 'connection') return;
    const running = !!(imdbSummary?.running || imdbSummary?.job?.status === 'running');
    if (!running) return;
    const timer = window.setInterval(() => {
      void loadImdbSummary();
    }, 2000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, imdbSummary?.running, imdbSummary?.job?.status]);

  async function saveSiteInfo(e: FormEvent) {
    e.preventDefault();
    if (siteSaving) return;
    setSiteSaving(true);
    setSiteMessage(tr("保存中..."));
    try {
      const r = await apiPost<{ ok: boolean; settings: SettingsInfo; site?: SiteInfo }>('settings.php', {
        site_title: siteTitle.trim(),
        site_subtitle: siteSubtitle.trim(),
        site_intro: siteIntro.trim(),
        site_footer: siteFooter.trim(),
      });
      const savedSite: SiteInfo = r.site || {
        title: siteTitle.trim() || 'myMediaManager',
        subtitle: siteSubtitle.trim(),
        intro: siteIntro.trim() || siteSubtitle.trim(),
        footer: siteFooter.trim(),
      };
      // 用服务端返回的最终值（trim / 空标题回退）同步表单，不立即 reload 设置数据，避免旧缓存覆盖刚保存内容
      setSiteTitle(savedSite.title);
      setSiteSubtitle(savedSite.subtitle || '');
      setSiteIntro(r.settings?.site_intro ?? siteIntro.trim());
      setSiteFooter(savedSite.footer);
      setSiteMessage(tr("网站信息已保存"));
      window.dispatchEvent(new CustomEvent<SiteInfo>('mm-site-updated', { detail: savedSite }));
    } catch (err) {
      setSiteMessage(tr("保存失败：") + (err instanceof Error ? err.message : String(err)));
    } finally {
      setSiteSaving(false);
    }
  }

  async function saveSettings(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setMessage(tr("保存中..."));
    const body: Record<string, unknown> = {};
    if (tmdbKey.trim()) body.tmdb_key = tmdbKey.trim();
    if (omdbKey.trim()) body.omdb_key = omdbKey.trim();
    if (jellyfinUrl.trim()) body.jellyfin_url = jellyfinUrl.trim();
    if (jellyfinKey.trim()) body.jellyfin_key = jellyfinKey.trim();
    try {
      await apiPost('settings.php', body);
      setTmdbKey('');
      setOmdbKey('');
      setJellyfinKey('');
      setMessage(tr("设置已保存"));
      settingsQuery.reload();
      probeQuery.reload();
      void loadImdbSummary();
    } catch (err) {
      setMessage(tr("保存失败：") + (err instanceof Error ? err.message : String(err)));
    } finally {
      setSaving(false);
    }
  }

  async function testOmdb() {
    if (omdbTestBusy) return;
    setOmdbTestBusy(true);
    setOmdbTestMessage('');
    setOmdbTestError('');
    try {
      const r = await apiPost<ImdbTestResponse>('imdb.php', { action: 'test' });
      const res = r.result;
      setOmdbTestMessage(
        res
          ? tr("连接成功：") + (res.title || 'OK') + (res.year ? ' (' + res.year + ')' : '') + ' · IMDb ' + (res.rating || '—') + (res.votes ? ' (' + res.votes + ')' : '')
          : tr("连接成功"),
      );
    } catch (err) {
      setOmdbTestError(tr("测试失败：") + (err instanceof Error ? err.message : String(err)));
    } finally {
      setOmdbTestBusy(false);
    }
  }

  async function startImdbSync() {
    if (imdbBusy) return;
    setImdbBusy(true);
    setImdbMessage('');
    setImdbError('');
    try {
      const r = await apiPost<{ ok: boolean; already?: boolean; jobId?: string; message?: string }>('imdb.php', {
        action: 'start',
        force: imdbForce,
        daily_limit: 900,
      });
      setImdbMessage(r.already ? r.message || tr("IMDb 评分同步正在进行中") : tr("已开始同步 IMDb 评分（后台运行，可关闭页面）"));
      await loadImdbSummary();
    } catch (err) {
      setImdbError(tr("启动同步失败：") + (err instanceof Error ? err.message : String(err)));
    } finally {
      setImdbBusy(false);
    }
  }

  async function stopImdbSync() {
    if (imdbBusy) return;
    setImdbBusy(true);
    setImdbError('');
    try {
      const r = await apiPost<{ ok: boolean; stopped?: boolean; message?: string }>('imdb.php', { action: 'stop' });
      setImdbMessage(r.message || tr("已发送停止请求"));
      await loadImdbSummary();
    } catch (err) {
      setImdbError(tr("停止同步失败：") + (err instanceof Error ? err.message : String(err)));
    } finally {
      setImdbBusy(false);
    }
  }

  async function saveRoots(e: FormEvent) {
    e.preventDefault();
    if (rootsSaving) return;
    const clean = (list: string[]): string[] => Array.from(new Set(list.map((v) => v.trim()).filter((v) => v !== '')));
    const movies = clean(movieRoots);
    const tvs = clean(tvRoots);
    if (movies.length === 0 || tvs.length === 0) {
      setRootsMessage(tr("保存失败：") + tr("每种类型至少保留一个目录"));
      return;
    }
    setRootsSaving(true);
    setRootsMessage(tr("保存中..."));
    try {
      await apiPost('settings.php', { media_roots: { movie: movies, tv: tvs } });
      setMovieRoots(movies);
      setTvRoots(tvs);
      setRootsMessage(tr("目录设置已保存"));
      settingsQuery.reload();
    } catch (err) {
      setRootsMessage(tr("保存失败：") + (err instanceof Error ? err.message : String(err)));
    } finally {
      setRootsSaving(false);
    }
  }

  async function clearCache() {
    if (cacheBusy) return;
    if (!window.confirm(tr("确定清理网页图片缓存吗？清理后缩略图会在下次访问时自动重新生成，不影响原图、媒体文件、数据库与备份。"))) return;
    setCacheBusy(true);
    setCacheMessage('');
    setCacheError('');
    try {
      const r = await apiPost<{ ok: boolean; cleared?: { files: number; size: number; failed?: number }; cache?: CacheInfo }>('settings.php', {
        action: 'clear_cache',
      });
      const cleared = r.cleared || { files: 0, size: 0, failed: 0 };
      setCacheMessage(
        tr("已清理缓存：") + cleared.files + tr(" 个文件，释放 ") + (cleared.size > 0 ? formatSize(cleared.size) : '0 B') +
          (cleared.failed ? '，' + cleared.failed + tr(" 个失败") : ''),
      );
      settingsQuery.reload();
    } catch (err) {
      setCacheError(tr("清理缓存失败：") + (err instanceof Error ? err.message : String(err)));
    } finally {
      setCacheBusy(false);
    }
  }

  const grouped = useMemo(() => {
    const map: Record<string, Check[]> = {};
    for (const c of probe?.checks || []) {
      if (!map[c.group]) map[c.group] = [];
      map[c.group].push(c);
    }
    const keys = [...GROUP_ORDER.filter((g) => map[g]), ...Object.keys(map).filter((g) => !GROUP_ORDER.includes(g))];
    return { map, keys };
  }, [probe]);

  const summary = probe?.summary || { pass: 0, fail: 0, warn: 0, skip: 0 };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>{tr("设置")}</h1>
          <p className="page-sub">{tr("连接配置、外观、规则、类型、数据库、日志与部署探测")}</p>
        </div>
      </div>

      <div className="tabs">
        <button className={'tab' + (tab === 'connection' ? ' active' : '')} onClick={() => setTab('connection')}>{tr("基本")}</button>
        <button className={'tab' + (tab === 'appearance' ? ' active' : '')} onClick={() => setTab('appearance')}>{tr("外观")}</button>
        <button className={'tab' + (tab === 'rules' ? ' active' : '')} onClick={() => setTab('rules')}>{tr("规则")}</button>
        <button className={'tab' + (tab === 'genres' ? ' active' : '')} onClick={() => setTab('genres')}>{tr("类型")}</button>
        <button className={'tab' + (tab === 'database' ? ' active' : '')} onClick={() => setTab('database')}>{tr("数据库")}</button>
        <button className={'tab' + (tab === 'logs' ? ' active' : '')} onClick={() => setTab('logs')}>{tr("日志")}</button>
        <button className={'tab' + (tab === 'users' ? ' active' : '')} onClick={() => setTab('users')}>{tr("用户")}</button>
        <button className={'tab' + (tab === 'probe' ? ' active' : '')} onClick={() => setTab('probe')}>{tr("部署探测")}<span className="tab-count">{summary.pass + summary.fail + summary.warn + summary.skip}</span>
        </button>
      </div>

      {tab === 'appearance' ? (
        <section className="panel">
          <div className="panel-head"><h2>{tr("界面语言")}</h2><span className="hint">{tr("切换后立即生效，并保存在当前浏览器")}</span></div>
          <div className="settings-grid">
            <div className="field">
              <label className="field-label" htmlFor="mm-locale">{tr("语言")}</label>
              <select
                id="mm-locale"
                className="input select"
                value={locale}
                onChange={(e) => setLocale(e.target.value as Locale)}
              >
                {LOCALES.map((l) => (
                  <option key={l.value} value={l.value}>{l.nativeLabel}</option>
                ))}
              </select>
              <span className="hint">{tr("当前语言：")}{locale}</span>
            </div>
          </div>
          <p className="hint cache-note">
            {tr("切换语言后，导航、列表与设置页文案将随之变化；媒体标题等数据库内容保持不变。默认语言为简体中文。")}
          </p>
          <div className="cache-actions">
            <span className="hint">{tr("示例：")}</span>
            <span>{tr("主页")}</span>
            <span>·</span>
            <span>{tr("电影")}</span>
            <span>·</span>
            <span>{tr("电视剧")}</span>
            <span>·</span>
            <span>{tr("设置")}</span>
          </div>
        </section>
      ) : null}

      {tab === 'connection' ? (
        <>
        <section className="panel">
          <div className="panel-head"><h2>{tr("网站信息")}</h2><span className="hint">{tr("显示在网站顶部与页脚")}</span></div>
          <form onSubmit={saveSiteInfo} className="settings-grid">
            <div className="field">
              <label className="field-label" htmlFor="site-title">{tr("网站标题")}</label>
              <input
                id="site-title"
                className="input"
                value={siteTitle}
                onChange={(e) => setSiteTitle(e.target.value)}
                placeholder="myMediaManager"
                maxLength={80}
                disabled={siteSaving}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="site-subtitle">{tr("副标题")}</label>
              <input
                id="site-subtitle"
                className="input"
                value={siteSubtitle}
                onChange={(e) => setSiteSubtitle(e.target.value)}
                placeholder={tr("显示在网站标题旁（可留空）")}
                maxLength={300}
                disabled={siteSaving}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="site-intro">{tr("网站介绍")}</label>
              <textarea
                id="site-intro"
                className="input site-textarea"
                rows={2}
                value={siteIntro}
                onChange={(e) => setSiteIntro(e.target.value)}
                placeholder={tr("写入网页 HTML 源码的 meta description（留空时沿用副标题）")}
                maxLength={300}
                disabled={siteSaving}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="site-footer">{tr("底部说明")}</label>
              <textarea
                id="site-footer"
                className="input site-textarea"
                rows={2}
                value={siteFooter}
                onChange={(e) => setSiteFooter(e.target.value)}
                placeholder={tr("显示在页面最底部（可留空）")}
                maxLength={300}
                disabled={siteSaving}
              />
            </div>
            <div className="field actions">
              <button className="btn primary" type="submit" disabled={siteSaving}>
                {siteSaving ? tr("保存中...") : tr("保存网站信息")}
              </button>
              {siteMessage ? <span className="hint">{siteMessage}</span> : null}
            </div>
          </form>
        </section>
        <section className="panel">
          <div className="panel-head"><h2>{tr("目录设置")}</h2><span className="hint">{tr("电影与电视剧可分别配置多个目录，第一个为主目录")}</span></div>
          <form onSubmit={saveRoots} className="settings-grid">
            <RootsEditor label={tr("电影目录")} values={movieRoots} onChange={setMovieRoots} disabled={rootsSaving} />
            <RootsEditor label={tr("电视剧目录")} values={tvRoots} onChange={setTvRoots} disabled={rootsSaving} />
            <div className="field actions">
              <button className="btn primary" type="submit" disabled={rootsSaving}>
                {rootsSaving ? tr("保存中...") : tr("保存目录设置")}
              </button>
              {rootsMessage ? <span className="hint">{rootsMessage}</span> : null}
            </div>
          </form>
          <p className="hint cache-note">
            {tr("新增目录后需重新扫描才会纳入索引；扫描为只读，不会修改媒体文件。")}
          </p>
        </section>
        <section className="panel">
          <div className="panel-head"><h2>{tr("连接设置")}</h2></div>
          {settingsQuery.error && !settings ? <ErrorBox message={settingsQuery.error} onRetry={settingsQuery.reload} /> : null}
          {settingsQuery.loading && !settings ? <Loading /> : null}
          <form onSubmit={saveSettings} className="settings-grid">
            <div className="field">
              <label className="field-label" htmlFor="tmdb">TMDB API Key</label>
              <input
                id="tmdb"
                className="input"
                type="password"
                value={tmdbKey}
                onChange={(e) => setTmdbKey(e.target.value)}
                placeholder={settings?.tmdb_key_set ? tr("已配置（留空保持不变）") : tr("粘贴 TMDB API Key 或 v4 Token")}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="omdb">{tr("OMDb API Key（IMDb 评分）")}</label>
              <input
                id="omdb"
                className="input"
                type="password"
                value={omdbKey}
                onChange={(e) => setOmdbKey(e.target.value)}
                placeholder={settings?.omdb_key_set ? tr("已配置（留空保持不变）") : tr("粘贴 OMDb API Key（用于获取 IMDb 评分）")}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="jf">Jellyfin URL</label>
              <input id="jf" className="input" value={jellyfinUrl} onChange={(e) => setJellyfinUrl(e.target.value)} />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="jfkey">Jellyfin API Key</label>
              <input
                id="jfkey"
                className="input"
                type="password"
                value={jellyfinKey}
                onChange={(e) => setJellyfinKey(e.target.value)}
                placeholder={settings?.jellyfin_key_set ? tr("已配置（留空保持不变）") : tr("粘贴 Jellyfin API Key")}
              />
            </div>
            <div className="field actions">
              <button className="btn primary" type="submit" disabled={saving}>{saving ? tr("保存中...") : tr("保存并重新探测")}</button>
              {message ? <span className="hint">{message}</span> : null}
            </div>
          </form>
          {settings ? (
            <div className="meta-line">
              <span>TMDB Key：{settings.tmdb_key_set ? tr("已配置") : tr("未配置")}</span>
              <span>OMDb Key：{settings.omdb_key_set ? tr("已配置") : tr("未配置")}</span>
              <span>Jellyfin Key：{settings.jellyfin_key_set ? tr("已配置") : tr("未配置")}</span>
              <span>{tr("电影根：")}{settings.roots.movie}</span>
              <span>{tr("电视剧根：")}{settings.roots.tv}</span>
              <span>Node：{settings.node_bin}</span>
              <span>{tr("探测文件：")}{settings.probe_file || tr("（无）")}</span>
            </div>
          ) : null}
        </section>
        <section className="panel">
          <div className="panel-head">
            <h2>{tr("IMDb 评分（OMDb）")}</h2>
            <span className="hint">{tr("TMDB 与 IMDb 评分独立保存；页面主评分以 IMDb 为准，缺失时回退 TMDB")}</span>
          </div>
          {(() => {
            const counts = imdbSummary?.counts;
            const job = imdbSummary?.job;
            const running = !!(imdbSummary?.running || job?.status === 'running');
            const pct = job && job.total > 0 ? Math.min(100, Math.round((job.progress / job.total) * 100)) : 0;
            const res = job?.result;
            return (
              <>
                {counts ? (
                  <dl className="kv db-kv">
                    <dt>{tr("电影")}</dt>
                    <dd>{tr("共")}{counts.movies.total}{tr(" 部 · IMDb 已评分 ")}{counts.movies.imdb}{tr(" · TMDB 已评分 ")}{counts.movies.tmdb}
                      {' '}{tr("· 已查无 IMDb 评分 ")}{counts.movies.no_rating}{tr(" · 待同步（未查询） ")}{counts.movies.pending}
                    </dd>
                    <dt>{tr("电视剧")}</dt>
                    <dd>{tr("共")}{counts.tv.total}{tr(" 部 · IMDb 已评分 ")}{counts.tv.imdb}{tr(" · TMDB 已评分 ")}{counts.tv.tmdb}
                      {' '}{tr("· 已查无 IMDb 评分 ")}{counts.tv.no_rating}{tr(" · 待同步（未查询） ")}{counts.tv.pending}
                    </dd>
                    <dt>{tr("分集")}</dt>
                    <dd>{tr("共")}{counts.episodes.total}{tr(" 集 · IMDb 已评分 ")}{counts.episodes.imdb}{tr(" · TMDB 已评分 ")}{counts.episodes.tmdb}
                      {' '}{tr("· 已查无 IMDb 评分 ")}{counts.episodes.no_rating}{tr(" · 待同步（未查询） ")}{counts.episodes.pending}
                      {counts.episodes.ineligible ? tr(" · 无季集号不参与同步 ") + counts.episodes.ineligible : ''}
                    </dd>
                    <dt>{tr("今日 OMDb 请求")}</dt>
                    <dd>
                      {imdbSummary?.today_used ?? 0} / {imdbSummary?.daily_limit ?? 900}
                      <span className="hint">{tr("（今日剩余 ")}{imdbSummary?.remaining_today ?? 900}{tr(" 次；默认每天最多 900 次，未完成部分次日继续）")}</span>
                    </dd>
                  </dl>
                ) : (
                  <div className="hint">{tr("正在读取 IMDb 评分统计...")}</div>
                )}
                {counts ? (
                  <div className="hint cache-note">{tr("说明：「待同步（未查询）」指尚未查询过 OMDb 的条目；「已查无 IMDb 评分」指已查询过但 OMDb 未找到或无评分，不计入待同步；如需重试这些条目，请勾选「强制刷新已有 IMDb 评分」。")}</div>
                ) : null}
                {running || job ? (
                  <div className="imdb-job-box">
                    {running ? (
                      <>
                        <div className="hint">{tr("正在同步：")}{job?.phase || tr("准备中")} · {job?.progress ?? 0} / {job?.total ?? 0}（{pct}%）
                        </div>
                        <div className="scan-progress" style={{ position: 'relative', inset: 'auto', width: '100%', height: 8, borderRadius: 4, overflow: 'hidden', marginTop: 6 }}>
                          <div className="scan-progress-inner" style={{ width: (pct > 0 ? pct : 4) + '%' }} />
                        </div>
                      </>
                    ) : (
                      <div className="hint">{tr("上次同步：")}{job?.phase || job?.status}
                        {res
                          ? tr(" · 更新条目 ") + res.updatedItems + tr("、分集 ") + res.updatedEpisodes + tr("，未找到/无评分 ") + (res.notFoundItems + res.notFoundEpisodes) + tr("，失败 ") + res.failed + tr("，今日已用 ") + res.todayUsed + '/' + res.dailyLimit + tr("；剩余待同步（未查询） ") + (res.remainingItems + res.remainingEpisodes) + tr(" 条")
                          : ''}
                        {job?.error ? tr(" · 错误：") + job.error : ''}
                      </div>
                    )}
                  </div>
                ) : null}
                {imdbMessage ? (
                  <div className="notice-box">
                    <span>{imdbMessage}</span>
                    <button type="button" className="btn ghost small" onClick={() => setImdbMessage('')}>{tr("关闭")}</button>
                  </div>
                ) : null}
                {imdbError ? <div className="error-text">{imdbError}</div> : null}
                {omdbTestMessage ? <div className="notice-box"><span>{omdbTestMessage}</span><button type="button" className="btn ghost small" onClick={() => setOmdbTestMessage('')}>{tr("关闭")}</button></div> : null}
                {omdbTestError ? <div className="error-text">{omdbTestError}</div> : null}
                <div className="cache-actions">
                  <button type="button" className="btn" onClick={() => void testOmdb()} disabled={omdbTestBusy || !settings?.omdb_key_set}>
                    {omdbTestBusy ? tr("测试中...") : tr("测试 OMDb 连接")}
                  </button>
                  <button type="button" className="btn primary" onClick={() => void startImdbSync()} disabled={imdbBusy || running || !settings?.omdb_key_set}>
                    {imdbBusy ? tr("处理中...") : tr("同步 IMDb 评分")}
                  </button>
                  {running ? (
                    <button type="button" className="btn" onClick={() => void stopImdbSync()} disabled={imdbBusy}>{tr("停止同步")}</button>
                  ) : null}
                  <label className="hint imdb-force-label">
                    <input type="checkbox" checked={imdbForce} onChange={(e) => setImdbForce(e.target.checked)} disabled={running || imdbBusy} />{tr("强制刷新已有 IMDb 评分")}</label>
                </div>
                <div className="hint cache-note">{tr("仅更新数据库中的 IMDb 评分与票数，不改动真实媒体文件与 NFO；优先同步电影和电视剧，再同步分集。未配置 OMDb Key 时请先在上方保存 Key 后再测试。")}</div>
              </>
            );
          })()}
        </section>
        <section className="panel">
          <div className="panel-head">
            <h2>{tr("缓存")}</h2>
            <span className="hint">{tr("网页图片缩略图缓存（WebP / JPEG）")}</span>
          </div>
          <dl className="kv db-kv">
            <dt>{tr("缓存目录")}</dt>
            <dd><code>{cache?.dir || '—'}</code></dd>
            <dt>{tr("缓存大小")}</dt>
            <dd>
              {cache ? (
                <>
                  <strong>{cache.size > 0 ? formatSize(cache.size) : '0 B'}</strong>
                  <span className="hint">（{Number(cache.size).toLocaleString()}{tr(" 字节 · ")}{cache.files}{tr(" 个文件）")}</span>
                </>
              ) : '—'}
            </dd>
          </dl>
          {cacheError ? <div className="error-text">{cacheError}</div> : null}
          {cacheMessage ? (
            <div className="notice-box">
              <span>{cacheMessage}</span>
              <button type="button" className="btn ghost small" onClick={() => setCacheMessage('')}>{tr("关闭")}</button>
            </div>
          ) : null}
          <div className="cache-actions">
            <button
              type="button"
              className="btn primary"
              onClick={() => void clearCache()}
              disabled={cacheBusy || !cache || cache.files === 0}
            >
              {cacheBusy ? tr("清理中...") : tr("清理缓存")}
            </button>
            {cache && cache.files === 0 ? <span className="hint">{tr("当前没有缓存文件")}</span> : null}
          </div>
          <div className="hint cache-note">{tr("仅清理网页显示的缩略图缓存，不影响原图、媒体文件、数据库与备份；清理后访问页面会自动重新生成。")}</div>
        </section>
        </>
      ) : null}

      {tab === 'rules' ? (
        <>
          <div className="rule-banner">
            <strong>{tr("当前生效规则")}</strong>
            <span>{tr("以下为应用当前使用的刮削与文件重命名规范（只读展示）。自动扫描严格只读；人工写操作需显式触发，覆盖 NFO / 图片前自动备份并可撤销。")}</span>
          </div>

          <div className="rules-two-col">
            <section className="panel">
              <div className="panel-head"><h2>{tr("电影刮削规则")}</h2><span className="pill ok">TMDB</span></div>
              <dl className="rule-kv">
                <dt>{tr("数据源")}</dt>
                <dd>TMDB v3 API（<code>https://api.tmdb.org/3</code>{tr("），语言 ")}<code>zh-CN</code>{tr(" 中文优先（缺失字段由 TMDB 回退英文）")}</dd>
                <dt>{tr("识别匹配")}</dt>
                <dd>{tr("目录名解析为 ")}<code>{tr("片名 (年份)")}</code>{tr("；已有 NFO 的标题、年份、TMDB/IMDb ID 作为元数据来源；人工处理时可手动搜索 TMDB 并选择候选条目")}</dd>
                <dt>{tr("整理判定")}</dt>
                <dd>{tr("规范目录 + 与视频匹配的同名 NFO → 已整理；缺 NFO、目录名不是 ")}<code>{tr("片名 (年份)")}</code>{tr(" 规范形式或根目录散落视频 → 待整理；有 NFO 但缺海报/背景图 → 缺图；旧命名遗留 NFO 自动忽略")}</dd>
                <dt>{tr("刮削字段")}</dt>
                <dd>{tr("标题（中文优先）、原名 ")}<code>originaltitle</code> / <code>sorttitle</code>{tr("、简介、标语、年份、时长、评分与票数、类型、国家/地区、制片公司、演员、导演、编剧、标签、合集、分级、首映日期、TMDB / IMDb ID")}</dd>
                <dt>{tr("媒体信息")}</dt>
                <dd>{tr("从 NFO ")}<code>&lt;fileinfo&gt;&lt;streamdetails&gt;</code>{tr(" 只读解析分辨率、长宽比、视频编码、音频编码、声道；NFO 缺少时回退文件名/数据库字段")}</dd>
                <dt>{tr("NFO 写入")}</dt>
                <dd>{tr("Kodi 格式 ")}<code>&lt;movie&gt;</code>{tr("；中文标题优先，原名写入 ")}<code>&lt;originaltitle&gt;</code>{tr(" 与 ")}<code>&lt;sorttitle&gt;</code>{tr("；覆盖前备份旧文件，临时文件 + 原子改名写入并校验 XML；重建 NFO 保留原 ")}<code>&lt;fileinfo&gt;</code>{tr(" 流信息；只覆盖白名单文件")}</dd>
                <dt>{tr("图片")}</dt>
                <dd><code>poster.jpg</code>（TMDB poster w500）、<code>fanart.jpg</code>（backdrop original）、<code>banner.jpg</code>{tr("（有则刮削）；电影不刮削 ")}<code>logo.png</code> / <code>disc.png</code> / <code>thumb.jpg</code> / <code>clearart.png</code>{tr("；演职员头像使用 TMDB h632 写入 NFO")}</dd>
              </dl>
              <div className="rule-example-label">{tr("样例")}</div>
              <pre className="rule-example">{tr("原始:  无爱可诉.2017.BD1080p.中文字幕.mp4\n目标:  无爱可诉 (2017)/无爱可诉 (2017) 1080p AAC.mp4\nNFO:   无爱可诉 (2017)/无爱可诉 (2017) 1080p AAC.nfo\n匹配:  TMDB 429174 · IMDb tt6304162 · 原名 Нелюбовь\n字段:  <title>无爱可诉</title> / <originaltitle>Нелюбовь</originaltitle>\n图片:  poster.jpg · fanart.jpg")}</pre>
            </section>

            <section className="panel">
              <div className="panel-head"><h2>{tr("电视剧刮削规则")}</h2><span className="pill ok">TMDB</span></div>
              <dl className="rule-kv">
                <dt>{tr("数据源")}</dt>
                <dd>{tr("TMDB v3 API，语言 ")}<code>zh-CN</code>{tr(" 中文优先；电视剧详情附加 ")}<code>credits</code>、<code>external_ids</code>、<code>content_ratings</code></dd>
                <dt>{tr("识别匹配")}</dt>
                <dd>{tr("电视剧根目录 ")}<code>tvshow.nfo</code>{tr(" 提供剧名、年份、外部 ID；分集由季目录（")}<code>Season N</code>{tr("）与视频文件名（")}<code>S01E01</code>、<code>1x01</code>、<code>{tr("第x季/第x集")}</code>、<code>E01</code>{tr("、多集连播）解析；分集元数据来自同名 NFO")}</dd>
                <dt>{tr("整理判定")}</dt>
                <dd>{tr("无 ")}<code>tvshow.nfo</code>{tr(" 的新剧目录 → 待整理；已有电视剧的季目录内新出现、缺少同名 NFO 的视频 → 仅该集待整理；季目录名必须为 ")}<code>Season N</code>{tr("（不补零）")}</dd>
                <dt>{tr("刮削字段")}</dt>
                <dd>{tr("剧名（中文优先）、原名 ")}<code>originaltitle</code>{tr("、简介、标语、首播日期、状态、评分与票数、类型、国家/地区、电视台/制片公司、分级、演员、TMDB / IMDb / TVDB ID；分集：标题、原名、剧情、播出日期、时长、评分、季/集号、剧照")}</dd>
                <dt>{tr("NFO 写入")}</dt>
                <dd>{tr("Kodi 格式 ")}<code>&lt;tvshow&gt;</code> / <code>&lt;episodedetails&gt;</code>{tr("；写入前备份、原子写入、写后校验 XML；不破坏未知标签与原文件内容")}</dd>
                <dt>{tr("图片 / 主题曲")}</dt>
                <dd>{tr("电视剧海报 ")}<code>poster.jpg</code>{tr("、背景 ")}<code>fanart.jpg</code>{tr("、季海报 ")}<code>seasonNN-poster.jpg</code> / <code>season-specials-poster.jpg</code>{tr("（兼容季目录内 ")}<code>poster.jpg</code>{tr("）、分集剧照 ")}<code>{tr("&lt;视频基名&gt;-thumb.jpg")}</code>{tr("（兼容同名图）；主题曲 ")}<code>theme.mp3</code>{tr(" 等（仅电视剧支持；缺失时电视剧详情页显示「暂无」，管理员可手动刮削下载）")}</dd>
              </dl>
              <div className="rule-example-label">{tr("样例")}</div>
              <pre className="rule-example">{tr("电视剧: 蓝色星球2 (2017)/\n文件:  tvshow.nfo · poster.jpg · fanart.jpg · season01-poster.jpg · theme.mp3\n匹配:  TMDB 74313 · IMDb tt6769208 · TVDB 330942\n分集:  Season 1/蓝色星球2 - S01E01 - 同一片大海 - 1080p.mp4\n       Season 1/蓝色星球2 - S01E01 - 同一片大海 - 1080p.nfo\n       Season 1/蓝色星球2 - S01E01 - 同一片大海 - 1080p-thumb.jpg")}</pre>
            </section>
          </div>

          <section className="panel">
            <div className="panel-head"><h2>{tr("文件重命名规则")}</h2><span className="hint">{tr("保留原视频扩展名 · 视频内容绝不修改")}</span></div>
            <div className="rule-table-wrap">
              <table className="rule-table">
                <thead>
                  <tr><th>{tr("类型")}</th><th>{tr("命名规则")}</th><th>{tr("样例")}</th></tr>
                </thead>
                <tbody>
                  <tr className="rule-group-row"><td colSpan={3}>{tr("电影")}</td></tr>
                  <tr><td>{tr("电影目录")}</td><td><code>{tr("片名 (年份)")}</code></td><td><code>{tr("无爱可诉 (2017)/")}</code></td></tr>
                  <tr><td>{tr("电影视频")}</td><td><code>{tr("片名 (年份) 分辨率 音频编码.ext")}</code>{tr("（保留原视频扩展名；无音轨信息时省略音频编码）")}</td><td><code>{tr("无爱可诉 (2017) 1080p AAC.mp4")}</code></td></tr>
                  <tr><td>{tr("电影 NFO")}</td><td>{tr("与视频同名：")}<code>{tr("&lt;视频基名&gt;.nfo")}</code></td><td><code>{tr("无爱可诉 (2017) 1080p AAC.nfo")}</code></td></tr>
                  <tr><td>{tr("电影字幕")}</td><td><code>{tr("&lt;视频基名&gt;.&lt;语言&gt;.srt")}</code>{tr("（随视频移动并改名，内容不改）")}</td><td><code>{tr("无爱可诉 (2017) 1080p AAC.zh.srt")}</code></td></tr>
                  <tr><td>{tr("电影图片")}</td><td><code>poster.jpg</code> · <code>fanart.jpg</code> · <code>banner.jpg</code>{tr("（不刮削 logo / disc / thumb / clearart）")}</td><td><code>{tr("无爱可诉 (2017)/poster.jpg")}</code></td></tr>
                  <tr><td>{tr("重复影片多版本")}</td><td>{tr("同 TMDB ID 每次询问：多版本（加版本后缀，如 ")}<code>- 2160p</code>{tr("）/ 跳过 / 单独整理")}</td><td><code>{tr("无爱可诉 (2017) 1080p AAC - 2160p.mkv")}</code></td></tr>

                  <tr className="rule-group-row"><td colSpan={3}>{tr("电视剧")}</td></tr>
                  <tr><td>{tr("电视剧目录")}</td><td><code>{tr("剧名 (年份)")}</code></td><td><code>{tr("蓝色星球2 (2017)/")}</code></td></tr>
                  <tr><td>{tr("电视剧 NFO")}</td><td><code>tvshow.nfo</code></td><td><code>{tr("蓝色星球2 (2017)/tvshow.nfo")}</code></td></tr>
                  <tr><td>{tr("季目录")}</td><td><code>Season N</code>{tr("（不补零；特别篇第 0 季为 ")}<code>Season 0</code>）</td><td><code>Season 1/</code></td></tr>
                  <tr><td>{tr("季海报")}</td><td><code>seasonNN-poster.jpg</code>{tr("（特别篇 ")}<code>season-specials-poster.jpg</code>{tr("；兼容季目录内 ")}<code>poster.jpg</code>）</td><td><code>season01-poster.jpg</code></td></tr>
                  <tr><td>{tr("分集视频")}</td><td><code>{tr("剧名 - S01E01 - 集名.ext")}</code>{tr("（中文标题优先；分辨率后缀可选，如 ")}<code>- 1080p</code>{tr("，不强制统一带分辨率后缀）")}</td><td><code>{tr("蓝色星球2 - S01E01 - 同一片大海.mp4")}</code><br /><code>{tr("9号秘事 - S01E01 - 沙丁鱼游戏.mkv")}</code></td></tr>
                  <tr><td>{tr("分集 NFO")}</td><td>{tr("与分集视频同名：")}<code>{tr("&lt;分集视频基名&gt;.nfo")}</code>{tr("（跟随视频名，分辨率后缀可有可无）")}</td><td><code>{tr("蓝色星球2 - S01E01 - 同一片大海.nfo")}</code></td></tr>
                  <tr><td>{tr("分集剧照")}</td><td><code>{tr("&lt;分集视频基名&gt;-thumb.jpg")}</code>{tr("（跟随视频基名；兼容同名 ")}<code>{tr("&lt;视频基名&gt;.jpg")}</code>{tr(" 等）")}</td><td><code>{tr("蓝色星球2 - S01E01 - 同一片大海-thumb.jpg")}</code></td></tr>
                  <tr><td>{tr("分集字幕")}</td><td><code>{tr("&lt;分集视频基名&gt;.&lt;语言&gt;.srt")}</code>{tr("（随视频移动并改名，内容不改）")}</td><td><code>{tr("蓝色星球2 - S01E01 - 同一片大海.zh.srt")}</code></td></tr>
                  <tr><td>{tr("主题曲")}</td><td><code>theme.mp3</code></td><td><code>{tr("蓝色星球2 (2017)/theme.mp3")}</code></td></tr>

                  <tr className="rule-group-row"><td colSpan={3}>{tr("其他文件与约束")}</td></tr>
                  <tr><td>{tr("发布组杂项 / sample / 广告 / 隐藏文件")}</td><td>{tr("整理时删除（含 ")}<code>Thumbs.db</code>{tr(" 等隐藏文件）；删除操作保存到系统日志")}</td><td><code>sample.mkv</code> · <code>{tr("发布说明.txt")}</code> · <code>Thumbs.db</code></td></tr>
                  <tr><td>{tr("非白名单文件")}</td><td>{tr("扫描只读不改动；可在待整理「重命名目录与文件」窗口或详情页「目录内文件」弹窗（电影目录 / 电视剧目录 / 季目录）选择并删除指定的白名单之外文件（确认后永久删除，操作记录到操作日志）；其余文件保留不改")}</td><td><code>Thumbs.db</code> · <code>desktop.ini</code> · <code>*.torrent</code> · <code>notes.txt</code></td></tr>
                  <tr><td>{tr("已符合规范的文件")}</td><td>{tr("只读扫描绝不改动；视频仅在整理时移动/改名，绝不修改视频内容")}</td><td>—</td></tr>
                </tbody>
              </table>
            </div>
            <p className="hint rules-footnote">{tr("说明：发布组杂项、sample、广告文本与隐藏文件（如")}<code>Thumbs.db</code>{tr("）在整理时删除，删除操作保存到系统日志。人工「重命名」弹窗的「按规范填充建议」仅自动填入 ")}<code>{tr("片名 (年份)")}</code>{tr("+ 分辨率，不猜测音轨编码（如 AAC / AC3）；音轨后缀来自文件名解析或媒体探测。字幕只改名不改内容；所有人工写操作需显式触发并经过路径白名单校验，覆盖 NFO / 图片前自动备份且可撤销；人工删除目录为永久删除，需输入目录名强确认。")}</p>
          </section>
          <section className="panel">
            <div className="panel-head"><h2>{tr("文件白名单规则")}</h2><span className="hint">{tr("判定依据：扩展名 / 主题曲文件名（不区分大小写）")}</span></div>
            <div className="rule-table-wrap">
              <table className="rule-table">
                <thead>
                  <tr><th>{tr("类别")}</th><th>{tr("是否白名单")}</th><th>{tr("规则与样例")}</th></tr>
                </thead>
                <tbody>
                  <tr className="rule-group-row"><td colSpan={3}>{tr("白名单内文件（受保护，不允许在待整理「重命名目录与文件」窗口或目录文件弹窗删除）")}</td></tr>
                  <tr><td>{tr("视频文件")}</td><td>{tr("白名单")}</td><td>{tr("扩展名 ")}<code>.mkv</code> / <code>.mp4</code> / <code>.avi</code> / <code>.ts</code> / <code>.m2ts</code> / <code>.mov</code> / <code>.wmv</code> / <code>.flv</code> / <code>.webm</code> / <code>.rmvb</code> / <code>.rm</code></td></tr>
                  <tr><td>{tr("NFO / 元数据")}</td><td>{tr("白名单")}</td><td><code>.nfo</code> / <code>.xml</code>{tr("，如 ")}<code>tvshow.nfo</code>、<code>{tr("片名 (年份) 1080p AAC.nfo")}</code></td></tr>
                  <tr><td>{tr("图片")}</td><td>{tr("白名单")}</td><td>{tr("扩展名 ")}<code>.jpg</code> / <code>.jpeg</code> / <code>.png</code> / <code>.webp</code> / <code>.gif</code> / <code>.bmp</code>{tr("；包含 poster、fanart、")}<code>movieset-*.jpg</code>、<code>seasonNN-poster.*</code>{tr("、分集 ")}<code>-thumb.jpg</code>{tr(" 等全部图片文件")}</td></tr>
                  <tr><td>{tr("字幕")}</td><td>{tr("白名单")}</td><td><code>.srt</code> / <code>.ass</code> / <code>.ssa</code> / <code>.sub</code> / <code>.vtt</code>{tr("，如 ")}<code>{tr("剧名 - S01E01 - 集名.zh.srt")}</code></td></tr>
                  <tr><td>{tr("主题曲")}</td><td>{tr("白名单")}</td><td><code>theme.mp3</code> / <code>theme.flac</code> / <code>theme.m4a</code> / <code>theme.aac</code> / <code>theme.ogg</code> / <code>theme.opus</code> / <code>theme.wav</code></td></tr>
                  <tr className="rule-group-row"><td colSpan={3}>{tr("白名单之外文件（可在待整理「重命名目录与文件」窗口或目录文件弹窗指定删除）")}</td></tr>
                  <tr><td>{tr("其他任意文件")}</td><td>{tr("可删除")}</td><td>{tr("不在上述规则内的文件，如 ")}<code>Thumbs.db</code>、<code>desktop.ini</code>、<code>*.torrent</code>、<code>*.txt</code>、<code>*.url</code>、<code>*.db</code>{tr(" 等；删除前弹出确认框，永久删除并记录到操作日志")}</td></tr>
                  <tr><td>{tr("不列出的项")}</td><td>—</td><td>{tr("以 ")}<code>.</code>{tr(" 开头的点文件、")}<code>@eaDir</code> / <code>#recycle</code>{tr(" 等跳过目录不会出现在重命名窗口列表中，在目录文件弹窗中也不会显示删除按钮且后端拒绝删除")}</td></tr>
                  <tr><td>{tr("判定说明")}</td><td>—</td><td>{tr("不按文件名语义判断，按扩展名（主题曲额外按 ")}<code>theme.*</code>{tr(" 名称）判定；因此 ")}<code>movieset-fanart.jpg</code>、<code>movieset-poster.jpg</code>{tr(" 等图片属于白名单，不可在窗口内删除")}</td></tr>
                </tbody>
              </table>
            </div>
            <p className="hint rules-footnote">{tr("白名单校验同时在后端执行（尝试删除白名单文件返回")}<code>protected_file</code>{tr("），前端仅对白名单之外的文件显示「删除」按钮；如需调整白名单，请修改引擎 ")}<code>engine/manage.ts</code>{tr(" 的 ")}<code>isWhitelistedFile</code>{tr("规则。")}</p>
          </section>
        </>
      ) : null}

      {tab === 'genres' ? <GenresTab /> : null}

      {tab === 'database' ? <DatabaseTab /> : null}

      {tab === 'logs' ? <LogsTab /> : null}

      {tab === 'users' ? <UsersTab /> : null}

      {tab === 'probe' ? (
        <>
          <div className="probe-toolbar">
            <button className="btn" onClick={() => probeQuery.reload()} disabled={probeQuery.loading}>
              {probeQuery.loading ? tr("探测中...") : tr("重新运行探测")}
            </button>
            {probeQuery.error && !probe ? <span className="error-text">{tr("探测失败：")}{probeQuery.error}</span> : null}
          </div>
          {probeQuery.loading && !probe ? <Loading text={tr("正在探测...")} /> : null}
          {probe ? (
            <>
              {probe.ok === false && probe.error ? <div className="error-box">{probe.error}</div> : null}
              <div className="summary-row">
                <div className="stat pass"><div className="stat-num">{summary.pass}</div><div className="stat-label">{tr("通过")}</div></div>
                <div className="stat fail"><div className="stat-num">{summary.fail}</div><div className="stat-label">{tr("失败")}</div></div>
                <div className="stat warn"><div className="stat-num">{summary.warn}</div><div className="stat-label">{tr("警告")}</div></div>
                <div className="stat skip"><div className="stat-num">{summary.skip}</div><div className="stat-label">{tr("跳过")}</div></div>
              </div>
              {grouped.keys.map((g) => (
                <section className="panel" key={g}>
                  <div className="panel-head"><h2>{tr(GROUP_LABELS[g] || g)} <span className="hint">({g})</span></h2></div>
                  <div className="checks">
                    {grouped.map[g].map((c) => (
                      <div className={'check ' + c.status} key={c.id}>
                        <span className={'pill ' + c.status}>{tr(STATUS_LABEL[c.status])}</span>
                        <div className="check-body">
                          <div className="check-name">{c.name}</div>
                          <div className="check-detail">{c.detail}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              ))}
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

const LOG_CATEGORY_LABELS: Record<string, string> = {
  add: "添加",
  modify: "修改",
  delete: "删除",
};

const LOG_ACTION_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '', label: "全部操作" },
  { value: 'rename', label: "重命名" },
  { value: 'write', label: "写入 / 新建文件" },
  { value: 'delete', label: "删除" },
  { value: 'mkdir', label: "新建目录" },
  { value: 'move', label: "移动文件" },
];

function formatLogTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(getCurrentLocale(), { hour12: false });
}

function logStatus(it: LogEntry): { label: string; cls: string } {
  if (it.operation_status === 'undone' || it.undone_at || it.step_status === 'undone') return { label: tr("已撤销"), cls: 'muted' };
  if (it.operation_status === 'failed' || it.step_status !== 'done') return { label: tr("失败"), cls: 'fail' };
  return { label: tr("成功"), cls: 'ok' };
}

function LogsTab() {
  const [category, setCategory] = useState<'' | LogCategory>('');
  const [action, setAction] = useState('');
  const [qInput, setQInput] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const { data, error, loading, reload } = useFetch(
    () =>
      apiGet<LogsData>('logs.php', {
        category: category || undefined,
        action: action || undefined,
        q: q || undefined,
        page,
        pageSize: 50,
      }),
    [category, action, q, page],
  );
  const items = data?.items || [];
  const counts = data?.counts || { all: 0, add: 0, modify: 0, delete: 0 };

  const switchCategory = (next: '' | LogCategory): void => {
    setCategory(next);
    setPage(1);
  };
  const submitSearch = (e: FormEvent): void => {
    e.preventDefault();
    setQ(qInput.trim());
    setPage(1);
  };
  const resetFilters = (): void => {
    setCategory('');
    setAction('');
    setQInput('');
    setQ('');
    setPage(1);
  };
  const hasFilter = !!(category || action || q);

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{tr("操作日志")}</h2>
        <button type="button" className="btn small" onClick={() => reload()} disabled={loading}>
          {loading ? tr("刷新中...") : tr("刷新")}
        </button>
      </div>
      <div className="log-toolbar">
        <div className="log-cat-tabs" role="tablist" aria-label={tr("日志类别")}>
          {([
            ['', tr("全部"), counts.all],
            ['add', tr("添加"), counts.add],
            ['modify', tr("修改"), counts.modify],
            ['delete', tr("删除"), counts.delete],
          ] as Array<[string, string, number]>).map(([val, label, count]) => (
            <button
              key={val || 'all'}
              type="button"
              className={'log-cat-btn' + (category === val ? ' active' : '')}
              onClick={() => switchCategory(val as '' | LogCategory)}
              aria-pressed={category === val}
            >
              {label} <span className="tab-count">{count}</span>
            </button>
          ))}
        </div>
        <form className="log-filter-form" onSubmit={submitSearch}>
          <input
            className="input filter-search"
            type="search"
            placeholder={tr("搜索路径 / 操作 ID / 对象 ID / 类型...")}
            value={qInput}
            onChange={(e) => setQInput(e.target.value)}
            aria-label={tr("搜索日志")}
          />
          <select
            className="input select"
            value={action}
            onChange={(e) => {
              setAction(e.target.value);
              setPage(1);
            }}
            aria-label={tr("操作类型")}
          >
            {LOG_ACTION_OPTIONS.map((op) => (
              <option key={op.value} value={op.value}>{tr(op.label)}</option>
            ))}
          </select>
          <button className="btn primary" type="submit">{tr("查询")}</button>
          {hasFilter ? (
            <button className="btn ghost" type="button" onClick={resetFilters}>{tr("重置")}</button>
          ) : null}
        </form>
      </div>
      {error && !data ? <ErrorBox message={error} onRetry={reload} /> : null}
      {loading && !data ? <Loading text={tr("加载日志...")} /> : null}
      {data && data.initialized === false ? <div className="hint">{tr("数据库尚未初始化。")}</div> : null}
      {data && data.initialized !== false && items.length === 0 && !loading ? (
        <div className="empty-state">
          <div className="empty-title">{tr("暂无符合条件的操作日志")}</div>
          <div className="empty-hint">{tr("调整筛选条件或重置后重试。")}</div>
        </div>
      ) : null}
      {items.length > 0 ? (
        <div className="log-table-wrap">
          <table className="log-table">
            <thead>
              <tr>
                <th>{tr("时间")}</th>
                <th>{tr("类别")}</th>
                <th>{tr("操作")}</th>
                <th>{tr("对象 / 操作")}</th>
                <th>{tr("路径 / 详情")}</th>
                <th>{tr("状态")}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((it) => {
                const st = logStatus(it);
                return (
                  <tr key={it.id}>
                    <td className="log-time">{formatLogTime(it.created_at)}</td>
                    <td>
                      <span className={'log-cat log-cat-' + it.category}>{tr(LOG_CATEGORY_LABELS[it.category] || it.category)}</span>
                    </td>
                    <td>
                      <div className="log-action">{it.action_label}</div>
                      <div className="log-op-type">{it.operation_type_label}</div>
                    </td>
                    <td className="log-obj">
                      <code>{it.item_id || '—'}</code>
                      <div className="log-opid">{it.operation_id}</div>
                    </td>
                    <td className="log-detail">
                      {it.src && it.dst && it.src !== it.dst ? (
                        <>
                          <div className="log-path old">{it.src}</div>
                          <div className="log-path new">→ {it.dst}</div>
                        </>
                      ) : it.dst ? (
                        <div className="log-path new">{it.dst}</div>
                      ) : it.src ? (
                        <div className="log-path">{it.src}</div>
                      ) : (
                        <span className="hint">—</span>
                      )}
                      {it.backup_path ? <div className="log-backup">{tr("备份：")}{it.backup_path}</div> : null}
                    </td>
                    <td>
                      <span className={'pill ' + st.cls}>{st.label}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
      {data && data.total > 0 ? (
        <div className="log-pager">
          <span className="hint">{tr("共 ")}{data.total}{tr(" 条 · 第 ")}{data.page} / {data.pages || 1}{tr(" 页")}</span>
          <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
        </div>
      ) : null}
    </section>
  );
}
