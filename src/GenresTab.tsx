import { useMemo, useRef, useState } from 'react';
import { tr, getCurrentLocale } from './i18n';
import type { FormEvent } from 'react';
import { apiGet, apiPost, useFetch } from './api';
import { ErrorBox, Loading } from './components';
import type { GenreManageData, GenreMappingItem } from './types';

const SOURCE_LABEL: Record<GenreMappingItem['source'], string> = {
  builtin: "内置",
  overridden: "已修改",
  custom: "自定义",
};

const SOURCE_RANK: Record<GenreMappingItem['source'], number> = {
  overridden: 0,
  custom: 1,
  builtin: 2,
};

type GenreGroup = {
  name: string;
  count: number;
  movieCount: number;
  tvCount: number;
  sources: GenreMappingItem[];
};

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function formatTime(value: string | null): string {
  if (!value) return '';
  const t = Date.parse(value);
  if (!Number.isFinite(t)) return value;
  try {
    return new Date(t).toLocaleString(getCurrentLocale(), { hour12: false });
  } catch {
    return value;
  }
}

export function GenresTab() {
  const dataQuery = useFetch(() => apiGet<GenreManageData>('genres.php'), []);
  const d = dataQuery.data;
  const [query, setQuery] = useState('');
  const [onlyChanged, setOnlyChanged] = useState(false);
  const [original, setOriginal] = useState('');
  const [name, setName] = useState('');
  const [editingOriginal, setEditingOriginal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const originalInputRef = useRef<HTMLInputElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);

  const mappings = useMemo(() => d?.mappings || [], [d]);
  const genres = useMemo(() => d?.genres || [], [d]);
  const stats = d?.stats;

  const groups = useMemo<GenreGroup[]>(() => {
    const map = new Map<string, GenreGroup>();
    for (const m of mappings) {
      let g = map.get(m.name);
      if (!g) {
        g = { name: m.name, count: 0, movieCount: 0, tvCount: 0, sources: [] };
        map.set(m.name, g);
      }
      g.sources.push(m);
    }
    for (const lg of genres) {
      let g = map.get(lg.name);
      if (!g) {
        g = { name: lg.name, count: 0, movieCount: 0, tvCount: 0, sources: [] };
        map.set(lg.name, g);
      }
      g.count = lg.count;
      g.movieCount = lg.movieCount;
      g.tvCount = lg.tvCount;
    }
    for (const g of map.values()) {
      g.sources.sort(
        (a, b) => SOURCE_RANK[a.source] - SOURCE_RANK[b.source] || a.original.localeCompare(b.original, 'en'),
      );
    }
    return Array.from(map.values()).sort(
      (a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'),
    );
  }, [mappings, genres]);

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    return groups.filter((g) => {
      if (onlyChanged && !g.sources.some((s) => s.source !== 'builtin')) return false;
      if (!q) return true;
      return (
        g.name.toLowerCase().includes(q) ||
        g.sources.some(
          (s) =>
            s.original.toLowerCase().includes(q) ||
            (s.defaultName || '').toLowerCase().includes(q),
        )
      );
    });
  }, [groups, query, onlyChanged]);

  const nameOptions = useMemo(
    () => Array.from(new Set(groups.map((g) => g.name))).sort((a, b) => a.localeCompare(b, 'zh-CN')),
    [groups],
  );

  function startEdit(m: GenreMappingItem): void {
    setEditingOriginal(m.original);
    setOriginal(m.original);
    setName(m.name);
    setError('');
    setMessage('');
    requestAnimationFrame(() => nameInputRef.current?.focus());
  }

  function startAddAlias(targetName?: string): void {
    setEditingOriginal(null);
    setOriginal('');
    setName(targetName || '');
    setError('');
    setMessage('');
    requestAnimationFrame(() => originalInputRef.current?.focus());
  }

  function cancelEdit(): void {
    setEditingOriginal(null);
    setOriginal('');
    setName('');
    setError('');
  }

  async function save(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (busy) return;
    const o = original.trim();
    const n = name.trim();
    if (!o) {
      setError(tr("请输入原类型名（例如 Drama）"));
      return;
    }
    if (!n) {
      setError(tr("请输入中文类型名（例如 剧情）"));
      return;
    }
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await apiPost('genres.php', { action: 'save', original: o, name: n });
      const wasEdit = editingOriginal !== null;
      setMessage((wasEdit ? tr("已保存修改：") : tr("已新增映射：")) + o + ' → ' + n);
      setEditingOriginal(null);
      setOriginal('');
      setName('');
      dataQuery.reload();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  async function removeMapping(m: GenreMappingItem): Promise<void> {
    if (busy) return;
    if (!window.confirm(tr("将删除自定义映射：") + m.original + ' → ' + m.name + tr("？删除后该原类型不再映射。"))) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await apiPost('genres.php', { action: 'delete', original: m.original });
      setMessage(tr("已删除自定义映射：") + m.original + ' → ' + m.name);
      if (editingOriginal === m.original) cancelEdit();
      dataQuery.reload();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  async function resetMapping(m: GenreMappingItem): Promise<void> {
    if (busy) return;
    const def = m.defaultName || '';
    if (!window.confirm(tr("将恢复内置默认映射：") + m.original + ' → ' + def + '？')) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await apiPost('genres.php', { action: 'reset', original: m.original });
      setMessage(tr("已恢复内置默认映射：") + m.original + ' → ' + def);
      if (editingOriginal === m.original) cancelEdit();
      dataQuery.reload();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  if (dataQuery.loading && !d) return <Loading text={tr("正在读取类型映射...")} />;
  if (dataQuery.error && !d) return <ErrorBox message={dataQuery.error} onRetry={dataQuery.reload} />;
  if (!d) return null;
  if (d.initialized === false) {
    return (
      <section className="panel">
        <div className="panel-head"><h2>{tr("类型映射")}</h2></div>
        <div className="hint">{tr("类型映射表尚未初始化，请先运行扫描或等待引擎完成数据库迁移。")}</div>
      </section>
    );
  }

  return (
    <div className="genre-manage">
      <div className="rule-banner">
        <strong>{tr("中文类型管理")}</strong>
        <span>{tr("展示库内中文类型与原始类型名的映射关系。内置映射来自引擎标准表；修改或新增映射保存在数据库")}{' '}
          <code>genre_map</code>{tr("表，扫描 NFO、重建 NFO 与刮削下次运行即按新映射写入中文类型；已入库条目的类型不会被自动改写。")}</span>
      </div>

      <div className="genre-stats">
        <div className="genre-stat">
          <div className="genre-stat-label">{tr("映射总数")}</div>
          <div className="genre-stat-num">{stats?.mappingCount ?? 0}</div>
          <div className="genre-stat-sub">{tr("内置 ")}{stats?.defaultCount ?? 0}{tr(" 条")}</div>
        </div>
        <div className="genre-stat">
          <div className="genre-stat-label">{tr("内置映射")}</div>
          <div className="genre-stat-num">{stats?.builtinCount ?? 0}</div>
          <div className="genre-stat-sub">{tr("未修改")}</div>
        </div>
        <div className="genre-stat">
          <div className="genre-stat-label">{tr("已修改")}</div>
          <div className="genre-stat-num">{stats?.overriddenCount ?? 0}</div>
          <div className="genre-stat-sub">{tr("覆盖内置映射")}</div>
        </div>
        <div className="genre-stat">
          <div className="genre-stat-label">{tr("自定义")}</div>
          <div className="genre-stat-num">{stats?.customCount ?? 0}</div>
          <div className="genre-stat-sub">{tr("新增原类型映射")}</div>
        </div>
        <div className="genre-stat">
          <div className="genre-stat-label">{tr("库内中文类型")}</div>
          <div className="genre-stat-num">{stats?.libraryTypeCount ?? 0}</div>
          <div className="genre-stat-sub">{tr("映射中文名 ")}{stats?.mappedNameCount ?? 0}{tr(" 个")}</div>
        </div>
      </div>

      {message ? (
        <div className="notice-box">
          <span>{message}</span>
          <button type="button" className="btn ghost small" onClick={() => setMessage('')}>{tr("关闭")}</button>
        </div>
      ) : null}
      {error ? (
        <div className="error-box">
          <span>{error}</span>
        </div>
      ) : null}

      <section className="panel">
        <div className="panel-head">
          <h2>{editingOriginal ? tr("编辑映射") : tr("新增映射")}</h2>
          <span className="hint">
            {editingOriginal
              ? tr("正在编辑：") + editingOriginal + tr("（原类型名不可修改）")
              : tr("将原类型名映射为中文规范类型；同一原类型名不区分大小写")}
          </span>
        </div>
        <form className="genre-form" onSubmit={save}>
          <div className="field">
            <label className="field-label" htmlFor="genre-original">{tr("原类型名")}</label>
            <input
              id="genre-original"
              ref={originalInputRef}
              className="input"
              value={original}
              onChange={(e) => setOriginal(e.target.value)}
              placeholder={tr("如 Drama / Science Fiction")}
              readOnly={editingOriginal !== null}
              disabled={busy}
              spellCheck={false}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="genre-name">{tr("中文类型名")}</label>
            <input
              id="genre-name"
              ref={nameInputRef}
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={tr("如 剧情 / 科幻")}
              list="genre-name-options"
              disabled={busy}
              spellCheck={false}
            />
            <datalist id="genre-name-options">
              {nameOptions.map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
          </div>
          <div className="field actions genre-form-actions">
            <button type="submit" className="btn primary" disabled={busy}>
              {busy ? tr("保存中...") : editingOriginal ? tr("保存修改") : tr("保存映射")}
            </button>
            {editingOriginal ? (
              <button type="button" className="btn" onClick={cancelEdit} disabled={busy}>{tr("取消编辑")}</button>
            ) : null}
            {!editingOriginal && (original || name) ? (
              <button
                type="button"
                className="btn ghost"
                onClick={() => {
                  setOriginal('');
                  setName('');
                  setError('');
                }}
                disabled={busy}
              >{tr("清空")}</button>
            ) : null}
          </div>
        </form>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>{tr("映射关系")}{' '}
            <span className="hint">
              ({filteredGroups.length} / {groups.length}{tr(" 个中文类型 · ")}{stats?.mappingCount ?? 0}{tr("条映射)")}</span>
          </h2>
          <div className="genre-toolbar">
            <input
              className="input genre-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={tr("搜索中文类型或原类型名...")}
              aria-label={tr("搜索类型映射")}
            />
            <label className="genre-check">
              <input
                type="checkbox"
                checked={onlyChanged}
                onChange={(e) => setOnlyChanged(e.target.checked)}
              />{tr("仅看已修改/自定义")}</label>
          </div>
        </div>
        {filteredGroups.length === 0 ? (
          <div className="hint">{tr("没有匹配的类型映射。")}</div>
        ) : (
          <div className="genre-grid">
            {filteredGroups.map((group) => {
              const changedCount = group.sources.filter((s) => s.source !== 'builtin').length;
              return (
                <article className="genre-card" key={group.name}>
                  <div className="genre-card-head">
                    <div className="genre-card-title">
                      <h3>{group.name}</h3>
                      <span className="genre-count">
                        {group.count > 0 ? tr("库内 ") + group.count + tr(" 部/剧") : tr("库内暂未使用")}
                      </span>
                    </div>
                    {group.count > 0 ? (
                      <span className="genre-split">{tr("电影 ")}{group.movieCount}{tr(" · 电视剧 ")}{group.tvCount}</span>
                    ) : null}
                  </div>
                  {group.sources.length === 0 ? (
                    <div className="hint genre-empty">{tr("库内直接写入的中文类型，暂无原类型映射。")}</div>
                  ) : (
                    <div className="genre-source-list">
                      {group.sources.map((m) => (
                        <div className={'genre-source-row source-' + m.source} key={m.original}>
                          <div className="genre-source-line">
                            <code className="genre-original">{m.original}</code>
                            <span className="genre-arrow">→</span>
                            <span className="genre-target">{m.name}</span>
                            <span className={'genre-badge ' + m.source}>{tr(SOURCE_LABEL[m.source])}</span>
                          </div>
                          <div className="genre-source-side">
                            {m.source !== 'builtin' && m.defaultName ? (
                              <span className="genre-default-hint" title={tr("内置默认映射")}>{tr("默认")}{m.defaultName}
                              </span>
                            ) : null}
                            <button type="button" className="btn small" onClick={() => startEdit(m)} disabled={busy}>{tr("编辑")}</button>
                            {m.source === 'overridden' ? (
                              <button type="button" className="btn small" onClick={() => void resetMapping(m)} disabled={busy}>{tr("恢复默认")}</button>
                            ) : null}
                            {m.source === 'custom' ? (
                              <button
                                type="button"
                                className="btn small danger-outline"
                                onClick={() => void removeMapping(m)}
                                disabled={busy}
                              >{tr("删除")}</button>
                            ) : null}
                          </div>
                          {m.updatedAt && m.source !== 'builtin' ? (
                            <div className="genre-updated">{tr("更新于 ")}{formatTime(m.updatedAt)}</div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="genre-card-foot">
                    <button
                      type="button"
                      className="btn ghost small"
                      onClick={() => startAddAlias(group.name)}
                      disabled={busy}
                    >{tr("+ 新增映射到此中文类型")}</button>
                    {changedCount > 0 ? (
                      <span className="hint">{changedCount}{tr(" 条已修改/自定义")}</span>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
