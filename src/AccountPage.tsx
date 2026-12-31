import { Fragment, useCallback, useEffect, useState } from 'react';
import { tr } from './i18n';
import type { FormEvent } from 'react';
import { apiGet, apiPost } from './api';
import { Poster, episodeCode } from './components';
import type {
  AccountOverview,
  ApiKeyRecord,
  MediaFavoriteItem,
  PlaybackProgressItem,
} from './types';

const ALL_SCOPES = ['catalog:read', 'playback:play', 'personal:read', 'personal:write'];

function fmtPlaybackTime(ms: number): string {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return h + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  return m + ':' + String(s).padStart(2, '0');
}

function mediaHref(type: string, id: string): string {
  return '#/' + (type === 'tv' ? 'tv/' : 'movie/') + encodeURIComponent(id);
}

function fmtTime(v?: string | null): string {
  if (!v) return '—';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return v;
  return d.toLocaleString();
}

function keyStatusLabel(status: string): string {
  switch (status) {
    case 'active':
      return tr("有效");
    case 'expired':
      return tr("已过期");
    case 'revoked':
      return tr("已撤销");
    case 'disabled':
      return tr("已禁用");
    case 'user_disabled':
      return tr("账号已禁用");
    default:
      return status;
  }
}

export function KeyRevealBox({ plainKey }: { plainKey: string }) {
  const [copied, setCopied] = useState('');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(plainKey);
      setCopied(tr("已复制到剪贴板"));
    } catch {
      setCopied(tr("复制失败，请手动选择复制"));
    }
  };
  return (
    <div className="key-reveal-box">
      <div className="key-reveal-title">{tr("请立即保存此 API Key（只显示这一次，关闭后无法再次查看）")}</div>
      <div className="key-reveal-row">
        <code className="key-reveal-value">{plainKey}</code>
        <button type="button" className="btn small" onClick={() => void copy()}>{tr("复制")}</button>
        {copied ? <span className="hint">{copied}</span> : null}
      </div>
    </div>
  );
}

interface KeyFormProps {
  users?: Array<{ id: number; username: string; display_name: string }>;
  fixedUserId?: number;
  endpoint: 'account.php' | 'users.php';
  scopes: Record<string, string>;
  onCreated: (plainKey: string) => void;
}

function ScopeOptionLabel({ scope, description }: { scope: string; description: string }) {
  return (
    <span className="scope-option-text">
      <code>{scope}</code>
      <span
        className="info-tip"
        role="img"
        title={description}
        aria-label={description}
        onClick={(e) => e.preventDefault()}
      >
        i
      </span>
    </span>
  );
}

export function ApiKeyCreateForm({ users, fixedUserId, endpoint, scopes, onCreated }: KeyFormProps) {
  const [userId, setUserId] = useState<number>(fixedUserId ?? users?.[0]?.id ?? 0);
  const [name, setName] = useState('');
  const [selectedScopes, setSelectedScopes] = useState<string[]>(ALL_SCOPES);
  const [expires, setExpires] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (fixedUserId) setUserId(fixedUserId);
    else if (!userId && users && users.length > 0) setUserId(users[0].id);
  }, [fixedUserId, users, userId]);

  const toggleScope = (scope: string) => {
    setSelectedScopes((prev) => (prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]));
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (!name.trim()) {
      setError(tr("请填写 Key 名称"));
      return;
    }
    if (selectedScopes.length === 0) {
      setError(tr("请至少选择一个 Scope"));
      return;
    }
    let expiresAt: string | null = null;
    if (expires) {
      const d = new Date(expires);
      if (Number.isNaN(d.getTime())) {
        setError(tr("过期时间格式不正确"));
        return;
      }
      expiresAt = d.toISOString();
    }
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        action: 'key_create',
        name: name.trim(),
        scopes: selectedScopes,
        expiresAt,
      };
      if (endpoint === 'users.php') body.userId = userId;
      const r = await apiPost<{ ok: boolean; key: string }>(endpoint, body);
      if (!r.ok || !r.key) throw new Error(tr("创建失败"));
      setName('');
      setExpires('');
      setSelectedScopes(ALL_SCOPES);
      onCreated(r.key);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="key-create-form" onSubmit={submit}>
      {endpoint === 'users.php' && users && users.length > 0 ? (
        <div className="field">
          <label className="field-label" htmlFor="key-user">{tr("所属用户")}</label>
          <select id="key-user" className="input" value={userId} onChange={(e) => setUserId(Number(e.target.value))}>
            {users.map((u) => (
              <option key={u.id} value={u.id}>{u.username}（{u.display_name || u.username}）</option>
            ))}
          </select>
        </div>
      ) : null}
      <div className="field">
        <label className="field-label" htmlFor="key-name">{tr("Key 名称")}</label>
        <input
          id="key-name"
          className="input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={tr("例如：客厅 Go 客户端")}
          maxLength={80}
          disabled={busy}
        />
      </div>
      <div className="field">
        <span className="field-label">{tr("权限 Scope")}</span>
        <div className="scope-options">
          {ALL_SCOPES.map((sc) => (
            <label key={sc} className="scope-option">
              <input
                type="checkbox"
                checked={selectedScopes.includes(sc)}
                onChange={() => toggleScope(sc)}
                disabled={busy}
              />
              <ScopeOptionLabel scope={sc} description={scopes[sc] || ''} />
            </label>
          ))}
        </div>
      </div>
      <div className="field">
        <label className="field-label" htmlFor="key-expires">{tr("过期时间（留空表示永久有效）")}</label>
        <input
          id="key-expires"
          className="input"
          type="datetime-local"
          value={expires}
          onChange={(e) => setExpires(e.target.value)}
          disabled={busy}
        />
      </div>
      {error ? <div className="error-text">{error}</div> : null}
      <button className="btn primary" type="submit" disabled={busy}>{busy ? tr("创建中...") : tr("创建 API Key")}</button>
    </form>
  );
}

export function ApiKeyTable({
  keys,
  scopes,
  onRevoke,
  onToggleDisable,
  onUpdateScopes,
  busyId,
  showUser,
}: {
  keys: ApiKeyRecord[];
  scopes: Record<string, string>;
  onRevoke: (key: ApiKeyRecord) => void;
  onToggleDisable: (key: ApiKeyRecord) => void;
  onUpdateScopes: (key: ApiKeyRecord, scopes: string[]) => Promise<void>;
  busyId: number | null;
  showUser?: boolean;
}) {
  const [editingId, setEditingId] = useState<number | null>(null);
  const [draftScopes, setDraftScopes] = useState<string[]>([]);
  const [savingScopes, setSavingScopes] = useState(false);
  const [editorError, setEditorError] = useState('');

  useEffect(() => {
    if (editingId !== null && !keys.some((k) => k.id === editingId && !k.revoked_at)) {
      setEditingId(null);
    }
  }, [keys, editingId]);

  if (keys.length === 0) {
    return <div className="empty-state compact">{tr("暂无 API Key")}</div>;
  }

  const startEdit = (k: ApiKeyRecord) => {
    if (editingId === k.id) {
      setEditingId(null);
      setEditorError('');
      return;
    }
    setEditingId(k.id);
    setDraftScopes(k.scopes.slice());
    setEditorError('');
  };

  const toggleDraft = (scope: string) => {
    setDraftScopes((prev) => (prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]));
  };

  const saveScopes = async (k: ApiKeyRecord) => {
    if (draftScopes.length === 0) {
      setEditorError(tr("请至少选择一个 Scope"));
      return;
    }
    setSavingScopes(true);
    setEditorError('');
    try {
      await onUpdateScopes(k, draftScopes);
      setEditingId(null);
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingScopes(false);
    }
  };

  return (
    <div className="table-wrap">
      <table className="data-table key-table">
        <thead>
          <tr>
            {showUser ? <th>{tr("用户")}</th> : null}
            <th>{tr("名称")}</th>
            <th>{tr("识别字符")}</th>
            <th>Scope</th>
            <th>{tr("状态")}</th>
            <th>{tr("创建 / 过期")}</th>
            <th>{tr("最近使用")}</th>
            <th>{tr("操作")}</th>
          </tr>
        </thead>
        <tbody>
          {keys.map((k) => {
            const canDisable = !k.revoked_at;
            const editing = editingId === k.id;
            const busy = busyId === k.id;
            return (
              <Fragment key={k.id}>
                <tr>
                  {showUser ? <td>{k.username || ('#' + k.user_id)}</td> : null}
                  <td>{k.name}</td>
                  <td><code>{k.masked || (k.prefix + '...' + k.suffix)}</code></td>
                  <td>{k.scopes.map((s) => <span key={s} className="tag-pill">{s}</span>)}</td>
                  <td><span className={'key-status key-status-' + k.status}>{keyStatusLabel(k.status)}</span></td>
                  <td>
                    <div>{fmtTime(k.created_at)}</div>
                    <div className="hint">{tr("过期：")}{k.expires_at ? fmtTime(k.expires_at) : tr("永久")}</div>
                  </td>
                  <td>{fmtTime(k.last_used_at)}</td>
                  <td>
                    <div className="row-actions">
                      {canDisable ? (
                        <button
                          type="button"
                          className="btn small"
                          disabled={busy || savingScopes}
                          onClick={() => startEdit(k)}
                        >
                          {editing ? tr("收起") : tr("修改权限")}
                        </button>
                      ) : null}
                      {canDisable ? (
                        <button
                          type="button"
                          className="btn small"
                          disabled={busy || savingScopes}
                          onClick={() => onToggleDisable(k)}
                        >
                          {k.disabled ? tr("启用") : tr("禁用")}
                        </button>
                      ) : null}
                      {!k.revoked_at ? (
                        <button
                          type="button"
                          className="btn small danger-outline"
                          disabled={busy || savingScopes}
                          onClick={() => onRevoke(k)}
                        >{tr("撤销")}</button>
                      ) : null}
                    </div>
                  </td>
                </tr>
                {editing ? (
                  <tr className="key-row-editing">
                    <td colSpan={showUser ? 8 : 7}>
                      <div className="key-scope-editor">
                        <div className="scope-options">
                          {ALL_SCOPES.map((sc) => (
                            <label key={sc} className="scope-option">
                              <input
                                type="checkbox"
                                checked={draftScopes.includes(sc)}
                                onChange={() => toggleDraft(sc)}
                                disabled={savingScopes}
                              />
                              <ScopeOptionLabel scope={sc} description={scopes[sc] || ''} />
                            </label>
                          ))}
                        </div>
                        {editorError ? <div className="error-text">{editorError}</div> : null}
                        <div className="row-actions">
                          <button
                            type="button"
                            className="btn small primary"
                            disabled={savingScopes || draftScopes.length === 0}
                            onClick={() => void saveScopes(k)}
                          >
                            {savingScopes ? tr("保存中...") : tr("保存权限")}
                          </button>
                          <button
                            type="button"
                            className="btn small"
                            disabled={savingScopes}
                            onClick={() => {
                              setEditingId(null);
                              setEditorError('');
                            }}
                          >{tr("取消")}</button>
                        </div>
                      </div>
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default function AccountPage() {
  const [tab, setTab] = useState<'likes' | 'progress' | 'settings'>('likes');
  const [data, setData] = useState<AccountOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [plainKey, setPlainKey] = useState('');
  const [busyId, setBusyId] = useState<number | null>(null);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordMessage, setPasswordMessage] = useState('');

  const [favItems, setFavItems] = useState<MediaFavoriteItem[]>([]);
  const [favTotal, setFavTotal] = useState(0);
  const [favLoading, setFavLoading] = useState(false);
  const [favError, setFavError] = useState('');
  const [progressItems, setProgressItems] = useState<PlaybackProgressItem[]>([]);
  const [progressLoading, setProgressLoading] = useState(false);
  const [progressError, setProgressError] = useState('');
  const [progressDeletingKey, setProgressDeletingKey] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const r = await apiGet<AccountOverview>('account.php', { action: 'overview' });
      setData(r);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  const loadLikes = useCallback(async () => {
    setFavLoading(true);
    setProgressLoading(true);
    setFavError('');
    setProgressError('');
    const [favResult, progressResult] = await Promise.allSettled([
      apiGet<{ ok: boolean; items: MediaFavoriteItem[]; total: number }>('favorite.php', { action: 'list', pageSize: 100 }),
      apiGet<{ ok: boolean; items: PlaybackProgressItem[] }>('progress.php', { action: 'list', limit: 100 }),
    ]);
    if (favResult.status === 'fulfilled') {
      setFavItems(favResult.value.items || []);
      setFavTotal(Number(favResult.value.total) || 0);
    } else {
      setFavError(favResult.reason instanceof Error ? favResult.reason.message : String(favResult.reason));
    }
    if (progressResult.status === 'fulfilled') {
      setProgressItems(progressResult.value.items || []);
    } else {
      setProgressError(progressResult.reason instanceof Error ? progressResult.reason.message : String(progressResult.reason));
    }
    setFavLoading(false);
    setProgressLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (tab === 'likes' || tab === 'progress') void loadLikes();
  }, [tab, loadLikes]);

  async function revoke(k: ApiKeyRecord) {
    if (!window.confirm(tr("确认撤销 API Key「") + k.name + tr("」？撤销后客户端将立即无法使用。"))) return;
    setBusyId(k.id);
    setNotice('');
    try {
      await apiPost('account.php', { action: 'key_revoke', id: k.id });
      setNotice(tr("已撤销 API Key「") + k.name + '」');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function toggleDisable(k: ApiKeyRecord) {
    setBusyId(k.id);
    setNotice('');
    try {
      await apiPost('account.php', { action: 'key_disable', id: k.id, disabled: !k.disabled });
      setNotice((k.disabled ? tr("已启用") : tr("已禁用")) + ' API Key「' + k.name + '」');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function updateKeyScopes(k: ApiKeyRecord, scopes: string[]) {
    setBusyId(k.id);
    setNotice('');
    setError('');
    try {
      await apiPost('account.php', { action: 'key_update_scopes', id: k.id, scopes });
      setNotice(tr("已更新 API Key「") + k.name + tr("」的权限"));
      await load();
    } finally {
      setBusyId(null);
    }
  }

  async function deleteProgress(p: PlaybackProgressItem) {
    const key = p.kind + ':' + p.media_id;
    if (progressDeletingKey) return;
    if (!window.confirm(tr("确定删除该播放记录吗？删除后将不再显示在播放待完成列表。"))) return;
    setProgressDeletingKey(key);
    setProgressError('');
    try {
      await apiPost('progress.php', {
        action: 'delete',
        mediaKind: p.kind === 'tv' ? 'episode' : 'movie',
        mediaId: p.media_id,
      });
      setProgressItems((prev) => prev.filter((x) => x.kind + ':' + x.media_id !== key));
    } catch (err) {
      setProgressError(err instanceof Error ? err.message : String(err));
    } finally {
      setProgressDeletingKey('');
    }
  }

  async function changePassword(e: FormEvent) {
    e.preventDefault();
    setPasswordMessage('');
    if (newPassword.length < 6) {
      setPasswordMessage(tr("新密码至少 6 位"));
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordMessage(tr("两次输入的新密码不一致"));
      return;
    }
    setPasswordBusy(true);
    try {
      await apiPost('account.php', { action: 'password_change', current_password: currentPassword, new_password: newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordMessage(tr("密码已修改"));
    } catch (err) {
      setPasswordMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setPasswordBusy(false);
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>{tr("我的")}</h1>
          <p className="page-sub">{tr("管理账号设置与 API Key，并查看播放进度未完成和喜欢的影视")}</p>
        </div>
      </div>

      <div className="tabs">
        <button
          type="button"
          className={'tab' + (tab === 'likes' ? ' active' : '')}
          onClick={() => setTab('likes')}
        >{tr("我的喜欢")}</button>
        <button
          type="button"
          className={'tab' + (tab === 'progress' ? ' active' : '')}
          onClick={() => setTab('progress')}
        >{tr("播放待完成")}</button>
        <button
          type="button"
          className={'tab' + (tab === 'settings' ? ' active' : '')}
          onClick={() => setTab('settings')}
        >{tr("我的账号")}</button>
      </div>

      {tab === 'settings' && loading && !data ? <div className="empty-state">{tr("加载中...")}</div> : null}
      {tab === 'settings' && error ? <div className="error-box">{error}</div> : null}
      {notice ? <div className="notice-box"><span>{notice}</span><button className="btn ghost small" onClick={() => setNotice('')}>{tr("关闭")}</button></div> : null}

      {tab === 'settings' && data ? (
        <>
          <section className="panel">
            <div className="panel-head">
              <h2>{tr("账号信息")}</h2>
              <span className="hint">{tr("角色：")}{data.user.role === 'admin' ? tr("管理员") : tr("成员")}</span>
            </div>
            <div className="kv-list">
              <div className="kv-row"><span className="kv-key">{tr("用户名")}</span><span className="kv-val">{data.user.username}</span></div>
              <div className="kv-row"><span className="kv-key">{tr("显示名")}</span><span className="kv-val">{data.user.display_name}</span></div>
              <div className="kv-row"><span className="kv-key">{tr("最近登录")}</span><span className="kv-val">{fmtTime(data.user.last_login_at)}</span></div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2>{tr("我的 API Key")}</h2>
              <span className="hint">{tr("明文仅在创建时显示一次，服务端仅保存不可逆摘要")}</span>
            </div>
            {plainKey ? <KeyRevealBox plainKey={plainKey} /> : null}
            <div className="key-create-wrap">
              <ApiKeyCreateForm
                fixedUserId={data.user.id}
                endpoint="account.php"
                scopes={data.scopes}
                onCreated={(k) => {
                  setPlainKey(k);
                  setNotice(tr("API Key 创建成功，请立即复制保存"));
                  void load();
                }}
              />
            </div>
            <ApiKeyTable
              keys={data.keys}
              scopes={data.scopes}
              busyId={busyId}
              onRevoke={(k) => void revoke(k)}
              onToggleDisable={(k) => void toggleDisable(k)}
              onUpdateScopes={updateKeyScopes}
            />
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2>{tr("修改密码")}</h2>
              <span className="hint">{tr("至少 6 位")}</span>
            </div>
            <form className="password-form" onSubmit={changePassword}>
              <div className="field">
                <label className="field-label" htmlFor="acct-cur">{tr("当前密码")}</label>
                <input id="acct-cur" className="input" type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} autoComplete="current-password" />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="acct-new">{tr("新密码")}</label>
                <input id="acct-new" className="input" type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} autoComplete="new-password" />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="acct-confirm">{tr("确认新密码")}</label>
                <input id="acct-confirm" className="input" type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} autoComplete="new-password" />
              </div>
              {passwordMessage ? <div className="hint">{passwordMessage}</div> : null}
              <div>
                <button className="btn primary" type="submit" disabled={passwordBusy}>{passwordBusy ? tr("保存中...") : tr("修改密码")}</button>
              </div>
            </form>
          </section>
        </>
      ) : tab === 'progress' ? (
        <div className="account-likes">
          <section className="panel">
            <div className="panel-head">
              <h2>{tr("播放进度未完成")}</h2>
              <span className="hint">{tr("共 ")}{progressItems.length}{tr(" 项")}</span>
            </div>
            {progressLoading ? <div className="empty-state compact">{tr("加载中...")}</div> : null}
            {progressError ? <div className="error-box">{progressError}</div> : null}
            {!progressLoading && !progressError && progressItems.length === 0 ? (
              <div className="empty-state compact">{tr("暂无未完成的播放进度")}</div>
            ) : null}
            {progressItems.length > 0 ? (
              <div className="like-progress-list">
                {progressItems.map((p) => {
                  const pct = p.duration_ms > 0
                    ? Math.min(100, Math.max(0, Math.round((p.position_ms / p.duration_ms) * 100)))
                    : 0;
                  const epCode = p.kind === 'tv' ? episodeCode(p.season ?? 0, p.episode ?? 0) : '';
                  const epLabel = p.kind === 'tv'
                    ? epCode + (p.episode_title ? ' · ' + p.episode_title : '')
                    : '';
                  const rowKey = p.kind + ':' + p.media_id;
                  return (
                    <div className="like-progress-row" key={rowKey}>
                      <a
                        className="like-progress-link"
                        href={mediaHref(p.kind, p.item_id)}
                        title={p.title}
                      >
                        <div className="like-progress-poster">
                          <Poster path={p.poster_path || p.image_path} title={p.title} width={160} />
                        </div>
                        <div className="like-progress-main">
                          <div className="like-progress-title">
                            <span>{p.title}</span>
                            <span className="tag-pill">{p.kind === 'tv' ? tr("电视剧") : tr("电影")}</span>
                          </div>
                          {epLabel ? <div className="like-progress-sub">{epLabel}</div> : null}
                          <div className="like-progress-bar">
                            <span style={{ width: pct + '%' }} />
                          </div>
                          <div className="like-progress-meta">
                            <span>{tr("已观看 ")}{pct}%</span>
                            <span>{fmtPlaybackTime(p.position_ms)} / {fmtPlaybackTime(p.duration_ms)}</span>
                            <span>{tr("更新于 ")}{fmtTime(p.updated_at)}</span>
                          </div>
                        </div>
                      </a>
                      <button
                        type="button"
                        className="btn small danger-outline like-progress-delete"
                        disabled={progressDeletingKey !== ''}
                        onClick={() => void deleteProgress(p)}
                        title={tr("删除播放记录")}
                        aria-label={tr("删除播放记录")}
                      >
                        {progressDeletingKey === rowKey ? tr("删除中...") : tr("删除")}
                      </button>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </section>
        </div>
      ) : tab === 'likes' ? (
        <div className="account-likes">
          <section className="panel">
            <div className="panel-head">
              <h2>{tr("我喜欢的影视")}</h2>
              <span className="hint">{tr("共 ")}{favTotal}{tr(" 部")}</span>
            </div>
            {favLoading ? <div className="empty-state compact">{tr("加载中...")}</div> : null}
            {favError ? <div className="error-box">{favError}</div> : null}
            {!favLoading && !favError && favItems.length === 0 ? (
              <div className="empty-state compact">{tr("还没有喜欢的影视")}</div>
            ) : null}
            {favItems.length > 0 ? (
              <div className="poster-grid">
                {favItems.map((f) => (
                  <a
                    className="item-card"
                    key={f.type + ':' + f.id}
                    href={mediaHref(f.type, f.id)}
                    title={f.title}
                  >
                    <div className="poster-wrap">
                      <Poster path={f.poster_path} title={f.title} />
                    </div>
                    <div className="item-card-title">{f.title}</div>
                    <div className="item-card-sub">
                      {f.year ? <span>{f.year}</span> : null}
                      <span>{f.type === 'tv' ? tr("电视剧") : tr("电影")}</span>
                      {f.rating != null ? <span>★ {Number(f.rating).toFixed(1)}</span> : null}
                    </div>
                  </a>
                ))}
              </div>
            ) : null}
          </section>
        </div>
      ) : null}
    </div>
  );
}
