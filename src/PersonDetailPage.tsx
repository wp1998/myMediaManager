import { useEffect, useRef, useState } from 'react';
import { tr, getCurrentLocale } from './i18n';
import { apiGet, apiPost, avatarUrl, useFetch } from './api';
import { EmptyState, ErrorBox, Loading, Poster, RatingPair } from './components';
import { navigate } from './router';
import type { PersonCreditItem, PersonData } from './types';

const ROLE_LABELS: Record<string, string> = {
  director: "导演",
  writer: "编剧",
  actor: "演员",
};

const DEPARTMENT_LABELS: Record<string, string> = {
  Acting: "表演",
  Directing: "导演",
  Writing: "编剧",
  Production: "制片",
  Crew: "剧组",
  Sound: "音效",
  Camera: "摄影",
  Art: "美术",
  Editing: "剪辑",
  'Costume & Make-Up': "服装化妆",
  'Visual Effects': "视觉效果",
  Lighting: "灯光",
  Creator: "创作者",
};

const GENDER_LABELS: Record<number, string> = {
  1: "女",
  2: "男",
  3: "非二元性别",
};

function formatDetailsTime(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(getCurrentLocale(), { hour12: false });
}

function PersonAvatar({ id, name, hasPhoto }: { id: string; name: string; hasPhoto: boolean }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [id, hasPhoto]);
  if (hasPhoto && !failed) {
    return <img className="person-avatar" src={avatarUrl(id)} alt={name} loading="lazy" onError={() => setFailed(true)} />;
  }
  return (
    <div className="person-avatar person-avatar-fallback" aria-hidden="true">
      {(name || '?').slice(0, 1)}
    </div>
  );
}

function CreditCard({ item }: { item: PersonCreditItem }) {
  return (
    <a className="credit-card" href={'#/' + (item.type === 'tv' ? 'tv/' : 'movie/') + item.id} title={item.title}>
      <Poster path={item.poster_path} title={item.title} className="credit-poster" width={160} />
      <div className="credit-card-body">
        <div className="credit-card-title">{item.title}</div>
        <div className="credit-card-sub">
          {item.year ? <span>{item.year}</span> : null}
          <RatingPair item={item} compact mainOnly />
          {item.type === 'tv' && item.episode_count ? <span>{item.episode_count}{tr(" 集")}</span> : null}
          {item.type === 'movie' && item.resolution ? <span>{item.resolution}</span> : null}
        </div>
        <div className="credit-card-roles">
          {item.roles.map((r, i) => {
            const label = tr(ROLE_LABELS[r.role] || r.role);
            return (
              <span className="pill role-pill" key={r.role + ':' + i}>
                {label}
                {r.character ? ' · ' + r.character : ''}
              </span>
            );
          })}
        </div>
      </div>
    </a>
  );
}

export function PersonDetailPage({ id, refreshKey, authed }: { id: string; refreshKey: number; authed: boolean }) {
  const { data, error, loading, reload } = useFetch(
    () => apiGet<PersonData>('library.php', { action: 'person', id }),
    [id, refreshKey],
  );
  const [scraping, setScraping] = useState(false);
  const [scrapeError, setScrapeError] = useState('');
  const [scrapeMsg, setScrapeMsg] = useState('');
  const autoAttempted = useRef(false);
  const aliveRef = useRef(true);
  useEffect(() => {
    setScrapeError('');
    setScrapeMsg('');
    setScraping(false);
    autoAttempted.current = false;
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, [id]);

  async function scrapePerson(auto = false): Promise<void> {
    if (scraping) return;
    setScraping(true);
    setScrapeError('');
    setScrapeMsg(auto ? tr("首次打开，正在从 TMDB 自动刮削人物详情...") : '');
    try {
      await apiPost('person.php', { id });
      if (!aliveRef.current) return;
      setScrapeMsg(auto ? tr("已从 TMDB 自动刮削人物详情并保存到本地") : tr("已从 TMDB 刮削人物详情并保存到本地"));
      reload();
    } catch (e) {
      if (!aliveRef.current) return;
      setScrapeMsg('');
      setScrapeError(e instanceof Error ? e.message : String(e));
    } finally {
      if (aliveRef.current) setScraping(false);
    }
  }

  // 第一次打开人物详情页且本地尚无详细资料时，自动刮削一次
  useEffect(() => {
    if (!data || data.person.details_updated_at) return;
    if (autoAttempted.current) return;
    autoAttempted.current = true;
    void scrapePerson(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, id]);

  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorBox message={error} onRetry={reload} />;
  if (!data) return null;
  const p = data.person;
  const movies = data.movies || [];
  const tv = data.tv || [];
  const aliases = p.also_known_as || [];
  const hasDetails = !!(
    p.biography ||
    p.birthday ||
    p.deathday ||
    p.place_of_birth ||
    p.gender ||
    p.known_for_department ||
    aliases.length > 0 ||
    p.homepage ||
    p.imdb_id ||
    p.details_updated_at
  );
  const department = p.known_for_department
    ? tr(DEPARTMENT_LABELS[p.known_for_department] || p.known_for_department)
    : '';
  const gender = p.gender ? tr(GENDER_LABELS[p.gender] || '') : '';
  return (
    <div className="page person-page">
      <div className="detail-nav">
        <button
          type="button"
          className="link link-btn"
          onClick={() => {
            if (window.history.length > 1) window.history.back();
            else navigate('/');
          }}
        >{tr("← 返回")}</button>
      </div>

      <section className="panel person-hero">
        <PersonAvatar id={p.id} name={p.name} hasPhoto={!!p.photo_url} />
        <div className="person-info">
          <div className="detail-type"><span className="chip">{tr("演职人员")}</span></div>
          <h1>{p.name}</h1>
          <div className="detail-meta">
            <span>{tr("关联电影 ")}{p.movie_count}{tr(" 部")}</span>
            <span>{tr("关联电视剧 ")}{p.tv_count}{tr(" 部")}</span>
            {p.tmdb_id ? (
              <a
                className="link"
                href={'https://www.themoviedb.org/person/' + encodeURIComponent(String(p.tmdb_id).trim())}
                target="_blank"
                rel="noopener noreferrer"
                title={tr("在 TMDB 打开人物页")}
              >
                TMDB {p.tmdb_id}
              </a>
            ) : null}
          </div>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>{tr("人物资料")}</h2>
          {authed || !hasDetails ? (
            <button
              type="button"
              className="btn small"
              onClick={() => void scrapePerson(false)}
              disabled={scraping}
              title={tr("从 TMDB 刮削人物详情并保存到本地 SQLite")}
            >
              {scraping ? tr("刮削中...") : hasDetails ? tr("刷新详情") : tr("从 TMDB 刮削")}
            </button>
          ) : null}
        </div>
        {scrapeError ? <div className="error-text person-scrape-msg">{scrapeError}</div> : null}
        {scrapeMsg ? <div className="hint person-scrape-msg">{scrapeMsg}</div> : null}
        {hasDetails ? (
          <>
            <dl className="rule-kv person-kv">
              {department ? (
                <>
                  <dt>{tr("知名领域")}</dt>
                  <dd>{department}</dd>
                </>
              ) : null}
              {p.birthday ? (
                <>
                  <dt>{tr("出生日期")}</dt>
                  <dd>{p.birthday}</dd>
                </>
              ) : null}
              {p.deathday ? (
                <>
                  <dt>{tr("逝世日期")}</dt>
                  <dd>{p.deathday}</dd>
                </>
              ) : null}
              {p.place_of_birth ? (
                <>
                  <dt>{tr("出生地")}</dt>
                  <dd>{p.place_of_birth}</dd>
                </>
              ) : null}
              {gender ? (
                <>
                  <dt>{tr("性别")}</dt>
                  <dd>{gender}</dd>
                </>
              ) : null}
              {aliases.length > 0 ? (
                <>
                  <dt>{tr("别名")}</dt>
                  <dd>{aliases.join(' / ')}</dd>
                </>
              ) : null}
              {p.imdb_id ? (
                <>
                  <dt>IMDb</dt>
                  <dd>
                    <a
                      className="person-link"
                      href={'https://www.imdb.com/name/' + encodeURIComponent(p.imdb_id.trim()) + '/'}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      IMDb {p.imdb_id}
                    </a>
                  </dd>
                </>
              ) : null}
              {p.homepage ? (
                <>
                  <dt>{tr("个人主页")}</dt>
                  <dd>
                    <a className="person-link" href={p.homepage} target="_blank" rel="noopener noreferrer">
                      {p.homepage}
                    </a>
                  </dd>
                </>
              ) : null}
              {p.details_updated_at ? (
                <>
                  <dt>{tr("刮削时间")}</dt>
                  <dd>{formatDetailsTime(p.details_updated_at)}</dd>
                </>
              ) : null}
            </dl>
            {p.biography ? (
              <div className="person-bio">
                <div className="person-bio-title">{tr("简介")}</div>
                <div className="person-bio-text">{p.biography}</div>
              </div>
            ) : null}
          </>
        ) : (
          <p className="hint">{tr("尚未刮削人物详情（简介、出生日期、出生地等）。点击右上角按钮从 TMDB 刮削并保存到本地 SQLite。")}</p>
        )}
      </section>

      {movies.length > 0 ? (
        <section className="panel">
          <div className="panel-head"><h2>{tr("关联电影（")}{movies.length}）</h2></div>
          <div className="credit-grid">
            {movies.map((it) => (
              <CreditCard item={it} key={it.id} />
            ))}
          </div>
        </section>
      ) : null}

      {tv.length > 0 ? (
        <section className="panel">
          <div className="panel-head"><h2>{tr("关联电视剧（")}{tv.length}）</h2></div>
          <div className="credit-grid">
            {tv.map((it) => (
              <CreditCard item={it} key={it.id} />
            ))}
          </div>
        </section>
      ) : null}

      {movies.length === 0 && tv.length === 0 ? (
        <EmptyState title={tr("暂无关联影视")} hint={tr("该演职人员尚未关联到电影或电视剧。")} />
      ) : null}
    </div>
  );
}
