import { useCallback, useEffect, useState } from 'react';
import { tr } from './i18n';
import type { FormEvent } from 'react';
import { apiGet, apiPost } from './api';
import { ApiKeyCreateForm, ApiKeyTable, KeyRevealBox } from './AccountPage';
import type { AccountUser, ApiKeyRecord, UsersAdminData } from './types';

function fmtTime(v?: string | null): string {
  if (!v) return '—';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return v;
  return d.toLocaleString();
}

function UserRow({
  u,
  isSelf,
  onChanged,
}: {
  u: AccountUser;
  isSelf: boolean;
  onChanged: (message: string) => Promise<void>;
}) {
  const [displayName, setDisplayName] = useState(u.display_name || '');
  const [role, setRole] = useState<'admin' | 'member'>(u.role === 'admin' ? 'admin' : 'member');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setDisplayName(u.display_name || '');
    setRole(u.role === 'admin' ? 'admin' : 'member');
  }, [u.id, u.display_name, u.role]);

  async function save() {
    setError('');
    setBusy(true);
    try {
      await apiPost('users.php', { action: 'user_update', id: u.id, display_name: displayName, role });
      await onChanged(tr("已更新用户 ") + u.username);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function toggleDisabled() {
    setError('');
    setBusy(true);
    try {
      await apiPost('users.php', { action: 'user_disable', id: u.id, disabled: !u.disabled });
      await onChanged((u.disabled ? tr("已启用") : tr("已禁用")) + tr("用户 ") + u.username);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function resetPassword() {
    setError('');
    if (password.length < 6) {
      setError(tr("新密码至少 6 位"));
      return;
    }
    setBusy(true);
    try {
      await apiPost('users.php', { action: 'user_reset_password', id: u.id, password });
      setPassword('');
      await onChanged(tr("已重置用户 ") + u.username + tr(" 的密码"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const changed = displayName !== (u.display_name || '') || role !== (u.role === 'admin' ? 'admin' : 'member');

  return (
    <tr>
      <td>
        <div className="user-name-cell">{u.username}{isSelf ? <span className="tag-pill">{tr("当前账号")}</span> : null}</div>
        <div className="hint">{tr("创建 ")}{fmtTime(u.created_at)}</div>
      </td>
      <td>
        <input className="input input-sm" value={displayName} onChange={(e) => setDisplayName(e.target.value)} disabled={busy} maxLength={60} aria-label={tr("显示名 ") + u.username} />
      </td>
      <td>
        <select className="input input-sm" value={role} onChange={(e) => setRole(e.target.value === 'admin' ? 'admin' : 'member')} disabled={busy} aria-label={tr("角色 ") + u.username}>
          <option value="member">{tr("成员")}</option>
          <option value="admin">{tr("管理员")}</option>
        </select>
      </td>
      <td>
        <span className={'key-status ' + (u.disabled ? 'key-status-disabled' : 'key-status-active')}>{u.disabled ? tr("已禁用") : tr("启用")}</span>
        <div className="hint">Key {u.active_key_count ?? 0}/{u.key_count ?? 0}</div>
      </td>
      <td>{fmtTime(u.last_login_at)}</td>
      <td>
        <div className="user-actions">
          <div className="user-action-row">
            <button type="button" className="btn small primary" disabled={busy || !changed} onClick={() => void save()}>{tr("保存")}</button>
            <button type="button" className="btn small danger-outline" disabled={busy || isSelf} onClick={() => void toggleDisabled()}>
              {u.disabled ? tr("启用") : tr("禁用")}
            </button>
          </div>
          <div className="reset-pw-row">
            <input
              className="input input-sm"
              type="password"
              placeholder={tr("新密码")}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={busy}
              aria-label={tr("重置密码 ") + u.username}
            />
            <button type="button" className="btn small" disabled={busy || password.length === 0} onClick={() => void resetPassword()}>{tr("重置密码")}</button>
          </div>
          {error ? <div className="error-text">{error}</div> : null}
        </div>
      </td>
    </tr>
  );
}

export default function UsersTab() {
  const [data, setData] = useState<UsersAdminData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [plainKey, setPlainKey] = useState('');
  const [busyKeyId, setBusyKeyId] = useState<number | null>(null);

  // 新建用户表单
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'member' | 'admin'>('member');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const r = await apiGet<UsersAdminData>('users.php');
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

  async function refreshWithMessage(message: string) {
    setNotice(message);
    await load();
  }

  async function createUser(e: FormEvent) {
    e.preventDefault();
    setCreateError('');
    if (!username.trim() || password.length < 6) {
      setCreateError(tr("请填写用户名且密码至少 6 位"));
      return;
    }
    setCreating(true);
    try {
      await apiPost('users.php', {
        action: 'user_create',
        username: username.trim(),
        display_name: displayName.trim(),
        password,
        role,
      });
      setUsername('');
      setDisplayName('');
      setPassword('');
      setRole('member');
      await refreshWithMessage(tr("用户创建成功"));
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  }

  async function revokeKey(k: ApiKeyRecord) {
    if (!window.confirm(tr("确认撤销 API Key「") + k.name + tr("」？撤销后客户端将立即无法使用。"))) return;
    setBusyKeyId(k.id);
    setError('');
    try {
      await apiPost('users.php', { action: 'key_revoke', id: k.id });
      await refreshWithMessage(tr("已撤销 API Key「") + k.name + '」');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKeyId(null);
    }
  }

  async function updateKeyScopes(k: ApiKeyRecord, keyScopes: string[]) {
    setBusyKeyId(k.id);
    setError('');
    try {
      await apiPost('users.php', { action: 'key_update_scopes', id: k.id, scopes: keyScopes });
      await refreshWithMessage(tr("已更新 API Key「") + k.name + tr("」的权限"));
    } finally {
      setBusyKeyId(null);
    }
  }

  async function toggleKeyDisable(k: ApiKeyRecord) {
    setBusyKeyId(k.id);
    setError('');
    try {
      await apiPost('users.php', { action: 'key_disable', id: k.id, disabled: !k.disabled });
      await refreshWithMessage((k.disabled ? tr("已启用") : tr("已禁用")) + ' API Key「' + k.name + '」');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKeyId(null);
    }
  }

  const users = data?.users || [];
  const keys = data?.keys || [];
  const scopes = data?.scopes || {};

  return (
    <div className="users-tab">
      {loading && !data ? <div className="empty-state">{tr("加载中...")}</div> : null}
      {error ? <div className="error-box">{error}</div> : null}
      {notice ? <div className="notice-box"><span>{notice}</span><button className="btn ghost small" onClick={() => setNotice('')}>{tr("关闭")}</button></div> : null}

      {data ? (
        <>
          <section className="panel">
            <div className="panel-head">
              <h2>{tr("新增用户")}</h2>
              <span className="hint">{tr("角色：管理员可登录网页管理；成员仅可浏览与使用客户端 API Key")}</span>
            </div>
            <form className="user-create-form" onSubmit={createUser}>
              <div className="field">
                <label className="field-label" htmlFor="new-username">{tr("用户名")}</label>
                <input id="new-username" className="input" value={username} onChange={(e) => setUsername(e.target.value)} placeholder={tr("2-32 位字母/数字/._-")} disabled={creating} />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="new-display">{tr("显示名")}</label>
                <input id="new-display" className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder={tr("留空使用用户名")} disabled={creating} />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="new-role">{tr("角色")}</label>
                <select id="new-role" className="input" value={role} onChange={(e) => setRole(e.target.value === 'admin' ? 'admin' : 'member')} disabled={creating}>
                  <option value="member">{tr("成员")}</option>
                  <option value="admin">{tr("管理员")}</option>
                </select>
              </div>
              <div className="field">
                <label className="field-label" htmlFor="new-user-pw">{tr("初始密码")}</label>
                <input id="new-user-pw" className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={tr("至少 6 位")} disabled={creating} />
              </div>
              <div className="form-actions">
                <button className="btn primary" type="submit" disabled={creating}>{creating ? tr("创建中...") : tr("新增用户")}</button>
              </div>
            </form>
            {createError ? <div className="error-text">{createError}</div> : null}
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2>{tr("用户列表")}</h2>
              <span className="hint">{tr("至少保留一个可用的管理员；不能禁用自己；禁用用户后其会话与 API Key 立即失效")}</span>
            </div>
            <div className="table-wrap">
              <table className="data-table user-table">
                <thead>
                  <tr>
                    <th>{tr("用户名")}</th>
                    <th>{tr("显示名")}</th>
                    <th>{tr("角色")}</th>
                    <th>{tr("状态 / Key")}</th>
                    <th>{tr("最近登录")}</th>
                    <th>{tr("操作")}</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => (
                    <UserRow
                      key={u.id}
                      u={u}
                      isSelf={u.id === data.current_user_id}
                      onChanged={refreshWithMessage}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2>{tr("API Key 管理")}</h2>
              <span className="hint">{tr("管理员可创建/查看识别字符/禁用/撤销任意用户的 Key；明文只在创建时显示一次")}</span>
            </div>
            {plainKey ? <KeyRevealBox plainKey={plainKey} /> : null}
            <div className="key-create-wrap">
              <ApiKeyCreateForm
                endpoint="users.php"
                users={users.map((u) => ({ id: u.id, username: u.username, display_name: u.display_name || '' }))}
                scopes={scopes}
                onCreated={(k) => {
                  setPlainKey(k);
                  setNotice(tr("API Key 创建成功，请立即复制保存"));
                  void load();
                }}
              />
            </div>
            <ApiKeyTable
              keys={keys}
              scopes={scopes}
              showUser
              busyId={busyKeyId}
              onRevoke={(k) => void revokeKey(k)}
              onToggleDisable={(k) => void toggleKeyDisable(k)}
              onUpdateScopes={updateKeyScopes}
            />
          </section>
        </>
      ) : null}
    </div>
  );
}
