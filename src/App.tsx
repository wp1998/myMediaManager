import { useCallback, useEffect, useRef, useState } from 'react';
import { tr, useI18n } from './i18n';
import type { FormEvent } from 'react';
import { ApiError, apiGet, apiPost, authStatus, login, logout } from './api';
import type { AuthUser } from './api';
import AccountPage from './AccountPage';
import { HomePage, LibraryPage, PendingPage, SearchPage } from './pages';
import { MovieDetailPage } from './MovieDetailPage';
import { TvDetailPage } from './TvDetailPage';
import { PersonDetailPage } from './PersonDetailPage';
import { CollectionDetailPage, CollectionsPage } from './CollectionsPage';
import SettingsPage from './SettingsPage';
import { navigate, useRoute } from './router';
import type { Job, SiteInfo } from './types';

function NavLink({ href, label, active, badge }: { href: string; label: string; active: boolean; badge?: number }) {
  return (
    <a className={'nav-link' + (active ? ' active' : '')} href={href}>
      {label}
      {badge ? <span className="nav-badge">{badge}</span> : null}
    </a>
  );
}

function LoginPage({ onLoggedIn, siteTitle }: { onLoggedIn: (user: AuthUser) => void; siteTitle?: string }) {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const j = await login(username.trim() || 'admin', password);
      if (j.ok && j.user) {
        setPassword('');
        onLoggedIn(j.user);
      } else {
        setError(j.error || tr("登录失败"));
      }
    } catch (err) {
      setError(tr("请求失败：") + (err instanceof Error ? err.message : String(err)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="center-page">
      <form className="login-card" onSubmit={submit}>
        <div className="brand">{siteTitle || 'myMediaManager'}</div>
        <div className="subtitle">{tr("NAS 媒体库管理 · 请登录")}</div>
        <label className="field-label" htmlFor="login-username">{tr("用户名")}</label>
        <input
          id="login-username"
          className="input"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          placeholder={tr("用户名（初始管理员为 admin）")}
          autoComplete="username"
          autoFocus
        />
        <label className="field-label" htmlFor="pw">{tr("密码")}</label>
        <input
          id="pw"
          className="input"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={tr("输入密码")}
          autoComplete="current-password"
        />
        {error ? <div className="error-text">{error}</div> : null}
        <button className="btn primary full" type="submit" disabled={busy}>{busy ? tr("登录中...") : tr("登录")}</button>
      </form>
    </div>
  );
}

interface LatestResponse {
  ok: boolean;
  initialized?: boolean;
  job?: Job | null;
  running?: boolean;
  pending?: boolean;
}

interface StartResponse {
  ok: boolean;
  jobId?: string;
  already?: boolean;
  job?: Job | null;
  running?: boolean;
  error?: string;
}

function Shell({
  authed,
  user,
  onLoggedIn,
  onLogout,
  site,
}: {
  authed: boolean;
  user: AuthUser | null;
  onLoggedIn: (user: AuthUser) => void;
  onLogout: () => void;
  site: SiteInfo;
}) {
  useI18n();
  const route = useRoute();
  const isAdmin = !!user && user.role === 'admin';
  const [scanJob, setScanJob] = useState<Job | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [pendingCount, setPendingCount] = useState(0);
  const [searchText, setSearchText] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark',
  );

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem('mm_theme', theme);
    } catch {
      // ignore storage failures (private mode etc.)
    }
  }, [theme]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'mm_theme' && (e.newValue === 'light' || e.newValue === 'dark')) {
        document.documentElement.setAttribute('data-theme', e.newValue);
        setTheme(e.newValue);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const pollTimer = useRef<number | null>(null);
  const pollGen = useRef(0);

  const stopPolling = useCallback(() => {
    pollGen.current++;
    if (pollTimer.current != null) {
      window.clearTimeout(pollTimer.current);
      pollTimer.current = null;
    }
  }, []);

  const pollJob = useCallback(
    (jobId: string) => {
      stopPolling();
      const gen = pollGen.current;
      setScanning(true);
      const tick = async () => {
        if (gen !== pollGen.current) return;
        try {
          const r = await apiGet<{ ok: boolean; job: Job | null; pending?: boolean }>('scan.php', { action: 'status', id: jobId });
          if (gen !== pollGen.current) return;
          if (r.job) {
            setScanJob(r.job);
            if (r.job.status === 'done') {
              setScanning(false);
              setScanError('');
              setRefreshKey((k) => k + 1);
              return;
            }
            if (r.job.status === 'failed') {
              setScanning(false);
              setScanError(r.job.error || tr("扫描失败"));
              setRefreshKey((k) => k + 1);
              return;
            }
          }
        } catch (err) {
          if (err instanceof ApiError && err.status === 401) {
            setScanning(false);
            return;
          }
          // 瞬时错误继续轮询
        }
        if (gen !== pollGen.current) return;
        pollTimer.current = window.setTimeout(() => void tick(), 1200);
      };
      void tick();
    },
    [stopPolling],
  );

  const pollLatest = useCallback(() => {
    stopPolling();
    const gen = pollGen.current;
    setScanning(true);
    const tick = async () => {
      if (gen !== pollGen.current) return;
      try {
        const r = await apiGet<LatestResponse>('scan.php', { action: 'latest' });
        if (gen !== pollGen.current) return;
        if (r.job) setScanJob(r.job);
        if (!r.running) {
          setScanning(false);
          setRefreshKey((k) => k + 1);
          return;
        }
        if (r.job && r.job.status === 'running') {
          setScanJob(r.job);
          pollJob(r.job.id);
          return;
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          setScanning(false);
          return;
        }
      }
      if (gen !== pollGen.current) return;
      pollTimer.current = window.setTimeout(() => void tick(), 1200);
    };
    void tick();
  }, [pollJob, stopPolling]);

  useEffect(() => {
    if (!isAdmin) {
      stopPolling();
      setScanning(false);
      setScanJob(null);
      setScanError('');
      return;
    }
    let alive = true;
    apiGet<LatestResponse>('scan.php', { action: 'latest' })
      .then((r) => {
        if (!alive) return;
        if (r.job) setScanJob(r.job);
        if (r.running) {
          if (r.job && r.job.status === 'running') pollJob(r.job.id);
          else pollLatest();
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      stopPolling();
    };
  }, [isAdmin, pollJob, pollLatest, stopPolling]);

  const startScan = useCallback(async () => {
    setScanError('');
    try {
      const r = await apiPost<StartResponse>('scan.php', {}, { action: 'start' });
      if (r.job) setScanJob(r.job);
      if (r.jobId) pollJob(r.jobId);
      else pollLatest();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return;
      setScanError(err instanceof Error ? err.message : String(err));
    }
  }, [pollJob, pollLatest]);

  const handleManaged = useCallback((message: string) => {
    setNotice(message + tr("；已刷新当前影视索引，可继续处理下一项。"));
    setRefreshKey((k) => k + 1);
  }, []);

  const handleDialogActive = useCallback((_active: boolean) => {
    // 弹窗开关仅用于界面状态；人工操作后由后端定向刷新当前影视，不再触发全库重扫
  }, []);

  useEffect(() => {
    if (!isAdmin) {
      setPendingCount(0);
      return;
    }
    let alive = true;
    apiGet<{ ok: boolean; total: number }>('library.php', { action: 'pending_count' })
      .then((r) => {
        if (alive) setPendingCount(Number(r.total) || 0);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [isAdmin, refreshKey, route.path]);

  useEffect(() => {
    const onHash = () => {
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    if (route.path === '/search') {
      setSearchText(route.params.get('q') || '');
    }
  }, [route]);

  const submitGlobalSearch = (e: FormEvent) => {
    e.preventDefault();
    const q = searchText.trim();
    if (q === '') return;
    navigate('/search?q=' + encodeURIComponent(q));
  };

  const pct = scanJob && scanJob.total > 0 ? Math.min(100, Math.round((scanJob.progress / scanJob.total) * 100)) : 0;
  const scanLabel = scanning ? (scanJob ? (scanJob.phase || tr("扫描中")) + ' ' + pct + '%' : tr("启动中...")) : tr("立即扫描");

  let page = null;
  if (route.path === '/') {
    page = <HomePage refreshKey={refreshKey} authed={authed} />;
  } else if (route.path === '/movies' || route.path === '/tv') {
    page = <LibraryPage key={route.path} type={route.path === '/tv' ? 'tv' : 'movie'} route={route} refreshKey={refreshKey} />;
  } else if (route.path.startsWith('/movie/')) {
    const id = decodeURIComponent(route.path.slice('/movie/'.length));
    const from = route.params.get('from') || '';
    page = <MovieDetailPage key={id} id={id} refreshKey={refreshKey} authed={authed} from={from} />;
  } else if (route.path.startsWith('/tv/') && route.path !== '/tv/') {
    const id = decodeURIComponent(route.path.slice('/tv/'.length));
    const from = route.params.get('from') || '';
    page = <TvDetailPage key={'tv-' + id} id={id} refreshKey={refreshKey} authed={authed} from={from} />;
  } else if (route.path.startsWith('/item/')) {
    // 兼容旧地址：#/item/<id>，按 id 前缀分发到对应的独立详情页
    const id = decodeURIComponent(route.path.slice('/item/'.length));
    const from = route.params.get('from') || '';
    page = id.startsWith('tv_')
      ? <TvDetailPage key={'tv-' + id} id={id} refreshKey={refreshKey} authed={authed} from={from} />
      : <MovieDetailPage key={'mv-' + id} id={id} refreshKey={refreshKey} authed={authed} from={from} />;
  } else if (route.path === '/collections') {
    page = <CollectionsPage route={route} refreshKey={refreshKey} />;
  } else if (route.path.startsWith('/collection/')) {
    const id = decodeURIComponent(route.path.slice('/collection/'.length));
    page = <CollectionDetailPage key={'collection-' + id} id={id} refreshKey={refreshKey} />;
  } else if (route.path.startsWith('/person/')) {
    const id = decodeURIComponent(route.path.slice('/person/'.length));
    page = <PersonDetailPage key={'person-' + id} id={id} refreshKey={refreshKey} authed={authed} />;
  } else if (route.path === '/pending') {
    page = authed ? (
      isAdmin ? (
        <PendingPage route={route} refreshKey={refreshKey} onManaged={handleManaged} onDialogActive={handleDialogActive} />
      ) : (
        <div className="page"><div className="empty-state"><div className="empty-title">{tr("需要管理员权限")}</div><div className="empty-hint">{tr("待整理管理仅管理员网页会话可用")}</div><a className="btn primary" href="#/account">{tr("前往账号设置")}</a></div></div>
      )
    ) : (
      <LoginPage onLoggedIn={onLoggedIn} siteTitle={site.title} />
    );
  } else if (route.path === '/search') {
    page = <SearchPage route={route} refreshKey={refreshKey} />;
  } else if (route.path === '/settings') {
    page = authed ? (isAdmin ? <SettingsPage /> : <AccountPage />) : <LoginPage onLoggedIn={onLoggedIn} siteTitle={site.title} />;
  } else if (route.path === '/account') {
    page = authed ? <AccountPage /> : <LoginPage onLoggedIn={onLoggedIn} siteTitle={site.title} />;
  } else if (route.path === '/login') {
    page = authed ? <HomePage refreshKey={refreshKey} authed={authed} /> : <LoginPage onLoggedIn={(u) => { onLoggedIn(u); navigate('/'); }} siteTitle={site.title} />;
  } else {
    page = (
      <div className="page">
        <div className="empty-state">
          <div className="empty-title">{tr("页面不存在")}</div>
          <div className="empty-hint">{tr("地址：")}{route.path}</div>
          <a className="btn primary" href="#/">{tr("返回主页")}</a>
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand-block">
            <a className="brand" href="#/">{site.title || 'myMediaManager'}</a>
            {site.subtitle ? (
              <span className="brand-desc" title={site.subtitle}>{site.subtitle}</span>
            ) : null}
          </div>
          <nav className="nav">
            <NavLink href="#/" label={tr("主页")} active={route.path === '/'} />
            <NavLink href="#/movies" label={tr("电影")} active={route.path === '/movies' || route.path.startsWith('/movie/') || (route.path.startsWith('/item/mv_'))} />
            <NavLink href="#/tv" label={tr("电视剧")} active={route.path === '/tv' || route.path.startsWith('/tv/') || route.path.startsWith('/item/tv_')} />
            <NavLink
              href="#/collections"
              label={tr("系列电影")}
              active={route.path === '/collections' || route.path.startsWith('/collection/')}
            />
            {isAdmin ? (
              <NavLink
                href="#/pending"
                label={tr("待整理")}
                active={route.path === '/pending'}
                badge={pendingCount}
              />
            ) : null}
            {authed ? (
              <NavLink href="#/account" label={tr("我的")} active={route.path === '/account'} />
            ) : null}
          </nav>
        </div>
        <div className="topbar-right">
          <form className="top-search" onSubmit={submitGlobalSearch}>
            <input
              className="input"
              type="search"
              placeholder={tr("搜索电影 / 电视剧...")}
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              aria-label={tr("全局搜索")}
            />
          </form>
          {authed ? (
            <>
              {isAdmin ? (
                <button className="btn primary scan-btn" onClick={() => void startScan()} disabled={scanning}>
                  {scanning && scanJob && scanJob.total > 0 ? (
                    <span>{scanLabel}</span>
                  ) : (
                    <span>{scanLabel}</span>
                  )}
                </button>
              ) : null}
              <button
                type="button"
                className="btn ghost theme-toggle"
                onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
                title={theme === 'light' ? tr("切换到深色模式") : tr("切换到浅色模式")}
                aria-label={theme === 'light' ? tr("切换到深色模式") : tr("切换到浅色模式")}
              >
                {theme === 'light' ? tr("☾ 深色") : tr("☀ 浅色")}
              </button>
              {isAdmin ? <a className={'btn ghost' + (route.path === '/settings' ? ' active-btn' : '')} href="#/settings">{tr("设置")}</a> : null}
              <button
                className="btn ghost"
                onClick={() => {
                  onLogout();
                  if (route.path === '/pending' || route.path === '/settings' || route.path === '/account') navigate('/');
                }}
              >{tr("退出")}</button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn ghost theme-toggle"
                onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
                title={theme === 'light' ? tr("切换到深色模式") : tr("切换到浅色模式")}
                aria-label={theme === 'light' ? tr("切换到深色模式") : tr("切换到浅色模式")}
              >
                {theme === 'light' ? tr("☾ 深色") : tr("☀ 浅色")}
              </button>
              <a className={'btn primary' + (route.path === '/login' ? ' active-btn' : '')} href="#/login">{tr("登录")}</a>
            </>
          )}
        </div>
      </header>
      {authed && scanning ? (
        <div className="scan-progress" title={scanJob ? scanJob.phase || '' : ''}>
          <div className="scan-progress-inner" style={{ width: (pct > 0 ? pct : 4) + '%' }} />
        </div>
      ) : null}
      <main className="content">
        {authed && notice ? (
          <div className="notice-box">
            <span>{notice}</span>
            <button className="btn ghost small" onClick={() => setNotice(null)}>{tr("关闭")}</button>
          </div>
        ) : null}
        {authed && scanError ? (
          <div className="error-box">
            <span>{tr("扫描失败：")}{scanError}</span>
            <button className="btn" onClick={() => setScanError('')}>{tr("关闭")}</button>
          </div>
        ) : null}
        {page}
      </main>
      {site.footer ? <footer className="site-footer">{site.footer}</footer> : null}
    </div>
  );
}

export default function App() {
  useI18n();
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [site, setSite] = useState<SiteInfo>({ title: 'myMediaManager', subtitle: '', intro: '', footer: '' });

  useEffect(() => {
    let alive = true;
    authStatus()
      .then((j) => {
        if (!alive) return;
        setAuthed(!!j.authenticated);
        setUser(j.authenticated && j.user ? j.user : null);
      })
      .catch(() => {
        if (alive) {
          setAuthed(false);
          setUser(null);
        }
      });
    apiGet<{ ok: boolean; site?: SiteInfo }>('site.php')
      .then((r) => {
        if (alive && r.site) setSite(r.site);
      })
      .catch(() => undefined);
    const onSiteUpdated = (e: Event) => {
      const detail = (e as CustomEvent<SiteInfo>).detail;
      if (detail && typeof detail.title === 'string') setSite(detail);
    };
    const onUnauthorized = () => {
      setAuthed(false);
      setUser(null);
    };
    window.addEventListener('mm-unauthorized', onUnauthorized);
    window.addEventListener('mm-site-updated', onSiteUpdated);
    return () => {
      alive = false;
      window.removeEventListener('mm-unauthorized', onUnauthorized);
      window.removeEventListener('mm-site-updated', onSiteUpdated);
    };
  }, []);

  useEffect(() => {
    document.title = site.title || 'myMediaManager';
    const title = site.title || 'myMediaManager';
    const intro = (site.intro || site.subtitle || '').trim();
    const setMeta = (attr: 'name' | 'property', key: string, value: string): void => {
      let el = document.head.querySelector<HTMLMetaElement>('meta[' + attr + '="' + key + '"]');
      if (!el) {
        el = document.createElement('meta');
        el.setAttribute(attr, key);
        document.head.appendChild(el);
      }
      el.setAttribute('content', value);
    };
    if (intro) setMeta('name', 'description', intro);
    else {
      const desc = document.head.querySelector<HTMLMetaElement>('meta[name="description"]');
      if (desc) desc.setAttribute('content', '');
    }
    setMeta('property', 'og:title', title);
    setMeta('property', 'og:site_name', title);
    if (intro) setMeta('property', 'og:description', intro);
    setMeta('name', 'twitter:title', title);
    if (intro) setMeta('name', 'twitter:description', intro);
    setMeta('name', 'apple-mobile-web-app-title', title);
  }, [site.title, site.intro, site.subtitle]);

  const doLogout = useCallback(async () => {
    await logout();
    setAuthed(false);
    setUser(null);
  }, []);

  if (authed === null) {
    return <div className="center-page">{tr("正在检查登录状态...")}</div>;
  }
  return (
    <Shell
      authed={authed}
      user={user}
      onLoggedIn={(u) => {
        setUser(u);
        setAuthed(true);
      }}
      onLogout={() => void doLogout()}
      site={site}
    />
  );
}
