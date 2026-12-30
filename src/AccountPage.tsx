import { Fragment, useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { apiGet, apiPost } from './api';
import type { AccountOverview, ApiKeyRecord } from './types';

const ALL_SCOPES = ['catalog:read', 'playback:play', 'personal:read', 'personal:write'];

function fmtTime(v?: string | null): string {
  if (!v) return '—';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return v;
  return d.toLocaleString();
}

function keyStatusLabel(status: string): string {
  switch (status) {
    case 'active':
      return '有效';
    case 'expired':
      return '已过期';
    case 'revoked':
      return '已撤销';
    case 'disabled':
      return '已禁用';
    case 'user_disabled':
      return '账号已禁用';
    default:
      return status;
  }
}

export function KeyRevealBox({ plainKey }: { plainKey: string }) {
  const [copied, setCopied] = useState('');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(plainKey);
      setCopied('已复制到剪贴板');
    } catch {
      setCopied('复制失败，请手动选择复制');
    }
  };
  return (
    <div className="key-reveal-box">
      <div className="key-reveal-title">请立即保存此 API Key（只显示这一次，关闭后无法再次查看）</div>
      <div className="key-reveal-row">
        <code className="key-reveal-value">{plainKey}</code>
        <button type="button" className="btn small" onClick={() => void copy()}>复制</button>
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
      setError('请填写 Key 名称');
      return;
    }
    if (selectedScopes.length === 0) {
      setError('请至少选择一个 Scope');
      return;
    }
    let expiresAt: string | null = null;
    if (expires) {
      const d = new Date(expires);
      if (Number.isNaN(d.getTime())) {
        setError('过期时间格式不正确');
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
      if (!r.ok || !r.key) throw new Error('创建失败');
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
          <label className="field-label" htmlFor="key-user">所属用户</label>
          <select id="key-user" className="input" value={userId} onChange={(e) => setUserId(Number(e.target.value))}>
            {users.map((u) => (
              <option key={u.id} value={u.id}>{u.username}（{u.display_name || u.username}）</option>
            ))}
          </select>
        </div>
      ) : null}
      <div className="field">
        <label className="field-label" htmlFor="key-name">Key 名称</label>
        <input
          id="key-name"
          className="input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="例如：客厅 Go 客户端"
          maxLength={80}
          disabled={busy}
        />
      </div>
      <div className="field">
        <span className="field-label">权限 Scope</span>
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
        <label className="field-label" htmlFor="key-expires">过期时间（留空表示永久有效）</label>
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
      <button className="btn primary" type="submit" disabled={busy}>{busy ? '创建中...' : '创建 API Key'}</button>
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
    return <div className="empty-state compact">暂无 API Key</div>;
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
      setEditorError('请至少选择一个 Scope');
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
            {showUser ? <th>用户</th> : null}
            <th>名称</th>
            <th>识别字符</th>
            <th>Scope</th>
            <th>状态</th>
            <th>创建 / 过期</th>
            <th>最近使用</th>
            <th>操作</th>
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
                    <div className="hint">过期：{k.expires_at ? fmtTime(k.expires_at) : '永久'}</div>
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
                          {editing ? '收起' : '修改权限'}
                        </button>
                      ) : null}
                      {canDisable ? (
                        <button
                          type="button"
                          className="btn small"
                          disabled={busy || savingScopes}
                          onClick={() => onToggleDisable(k)}
                        >
                          {k.disabled ? '启用' : '禁用'}
                        </button>
                      ) : null}
                      {!k.revoked_at ? (
                        <button
                          type="button"
                          className="btn small danger-outline"
                          disabled={busy || savingScopes}
                          onClick={() => onRevoke(k)}
                        >
                          撤销
                        </button>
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
                            {savingScopes ? '保存中...' : '保存权限'}
                          </button>
                          <button
                            type="button"
                            className="btn small"
                            disabled={savingScopes}
                            onClick={() => {
                              setEditingId(null);
                              setEditorError('');
                            }}
                          >
                            取消
                          </button>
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

  useEffect(() => {
    void load();
  }, [load]);

  async function revoke(k: ApiKeyRecord) {
    if (!window.confirm('确认撤销 API Key「' + k.name + '」？撤销后客户端将立即无法使用。')) return;
    setBusyId(k.id);
    setNotice('');
    try {
      await apiPost('account.php', { action: 'key_revoke', id: k.id });
      setNotice('已撤销 API Key「' + k.name + '」');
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
      setNotice((k.disabled ? '已启用' : '已禁用') + ' API Key「' + k.name + '」');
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
      setNotice('已更新 API Key「' + k.name + '」的权限');
      await load();
    } finally {
      setBusyId(null);
    }
  }

  async function changePassword(e: FormEvent) {
    e.preventDefault();
    setPasswordMessage('');
    if (newPassword.length < 6) {
      setPasswordMessage('新密码至少 6 位');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordMessage('两次输入的新密码不一致');
      return;
    }
    setPasswordBusy(true);
    try {
      await apiPost('account.php', { action: 'password_change', current_password: currentPassword, new_password: newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordMessage('密码已修改');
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
          <h1>账号设置</h1>
          <p className="page-sub">管理当前账号的 API Key 与登录密码；API Key 仅用于客户端 Bearer 鉴权，不能调用管理接口</p>
        </div>
      </div>

      {loading && !data ? <div className="empty-state">加载中...</div> : null}
      {error ? <div className="error-box">{error}</div> : null}
      {notice ? <div className="notice-box"><span>{notice}</span><button className="btn ghost small" onClick={() => setNotice('')}>关闭</button></div> : null}

      {data ? (
        <>
          <section className="panel">
            <div className="panel-head">
              <h2>账号信息</h2>
              <span className="hint">角色：{data.user.role === 'admin' ? '管理员' : '成员'}</span>
            </div>
            <div className="kv-list">
              <div className="kv-row"><span className="kv-key">用户名</span><span className="kv-val">{data.user.username}</span></div>
              <div className="kv-row"><span className="kv-key">显示名</span><span className="kv-val">{data.user.display_name}</span></div>
              <div className="kv-row"><span className="kv-key">最近登录</span><span className="kv-val">{fmtTime(data.user.last_login_at)}</span></div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2>我的 API Key</h2>
              <span className="hint">明文仅在创建时显示一次，服务端仅保存不可逆摘要</span>
            </div>
            {plainKey ? <KeyRevealBox plainKey={plainKey} /> : null}
            <div className="key-create-wrap">
              <ApiKeyCreateForm
                fixedUserId={data.user.id}
                endpoint="account.php"
                scopes={data.scopes}
                onCreated={(k) => {
                  setPlainKey(k);
                  setNotice('API Key 创建成功，请立即复制保存');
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
              <h2>修改密码</h2>
              <span className="hint">至少 6 位</span>
            </div>
            <form className="password-form" onSubmit={changePassword}>
              <div className="field">
                <label className="field-label" htmlFor="acct-cur">当前密码</label>
                <input id="acct-cur" className="input" type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} autoComplete="current-password" />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="acct-new">新密码</label>
                <input id="acct-new" className="input" type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} autoComplete="new-password" />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="acct-confirm">确认新密码</label>
                <input id="acct-confirm" className="input" type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} autoComplete="new-password" />
              </div>
              {passwordMessage ? <div className="hint">{passwordMessage}</div> : null}
              <div>
                <button className="btn primary" type="submit" disabled={passwordBusy}>{passwordBusy ? '保存中...' : '修改密码'}</button>
              </div>
            </form>
          </section>
        </>
      ) : null}
    </div>
  );
}
