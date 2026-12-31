import { useEffect, useState } from 'react';
import { tr } from './i18n';

const BASE = new URL('api/', document.baseURI).toString();
let csrfToken = '';

export function setCsrf(token: string): void {
  csrfToken = token;
}

export function getCsrf(): string {
  return csrfToken;
}

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status = 0, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

type QueryValue = string | number | boolean | undefined | null;

function qs(params?: Record<string, QueryValue>): string {
  if (!params) return '';
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? '?' + s : '';
}

async function parseResponse<T>(r: Response, raw = false): Promise<T> {
  if (r.status === 401) {
    window.dispatchEvent(new CustomEvent('mm-unauthorized'));
    throw new ApiError(tr("未登录或会话已过期"), 401, 'unauthorized');
  }
  let j: unknown;
  try {
    j = await r.json();
  } catch {
    // NAS Web Station 会把部分 4xx 响应替换为 HTML 错误页；按状态码给出可读提示
    if (r.status >= 400) {
      const fallback: Record<number, string> = {
        400: tr("请求参数无效（HTTP 400）"),
        403: tr("请求被拒绝（HTTP 403）：安全校验失败或会话已变化，请刷新页面后重试"),
        404: tr("接口不存在（HTTP 404）"),
        405: tr("不支持的操作（HTTP 405）"),
        409: tr("操作被拒绝（HTTP 409）：扫描可能正在进行，或另一个人工管理操作尚未结束，请稍后重试"),
        429: tr("请求过于频繁，请稍后重试（HTTP 429）"),
      };
      throw new ApiError(fallback[r.status] || tr("请求失败（HTTP ") + r.status + '）', r.status);
    }
    throw new ApiError(tr("响应无法解析（HTTP ") + r.status + '）', r.status);
  }
  const obj = (j && typeof j === 'object' ? j : {}) as { ok?: boolean; error?: string; code?: string };
  if (raw) {
    if (r.status >= 400) throw new ApiError(String(obj.error || 'HTTP ' + r.status), r.status, obj.code);
    return j as T;
  }
  if (r.status >= 400 || obj.ok === false) {
    throw new ApiError(String(obj.error || tr("请求失败（HTTP ") + r.status + '）'), r.status, obj.code);
  }
  return j as T;
}

export async function apiGet<T>(file: string, params?: Record<string, QueryValue>): Promise<T> {
  const r = await fetch(BASE + file + qs(params), { credentials: 'same-origin' });
  return parseResponse<T>(r);
}

export async function apiPost<T>(file: string, body?: unknown, params?: Record<string, QueryValue>): Promise<T> {
  const r = await fetch(BASE + file + qs(params), {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
    body: JSON.stringify(body ?? {}),
  });
  return parseResponse<T>(r);
}

export async function apiUpload<T>(file: string, form: FormData, params?: Record<string, QueryValue>): Promise<T> {
  const r = await fetch(BASE + file + qs(params), {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'X-CSRF-Token': csrfToken },
    body: form,
  });
  return parseResponse<T>(r);
}

/** 返回 JSON 而不因 ok=false 抛错（用于 P0 这类需要展示步骤的报告） */
export async function apiPostRaw<T>(file: string, body?: unknown, params?: Record<string, QueryValue>): Promise<T> {
  const r = await fetch(BASE + file + qs(params), {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
    body: JSON.stringify(body ?? {}),
  });
  return parseResponse<T>(r, true);
}

export function imageUrl(path?: string | null, width?: number | string | null): string {
  if (!path) return '';
  return BASE + 'image.php?path=' + encodeURIComponent(path) + (width ? '&w=' + encodeURIComponent(String(width)) : '') + '&iv=2';
}

export function themeUrl(id: string): string {
  return BASE + 'theme.php?id=' + encodeURIComponent(id);
}

export function videoUrl(id: string, episodeId?: string): string {
  if (episodeId) return BASE + 'video.php?episodeId=' + encodeURIComponent(episodeId);
  return BASE + 'video.php?id=' + encodeURIComponent(id);
}

export function avatarUrl(id: string): string {
  return BASE + 'avatar.php?id=' + encodeURIComponent(id);
}

export interface AuthUser {
  id: number;
  username: string;
  display_name: string;
  role: 'admin' | 'member' | string;
}

export interface AuthStatus {
  ok: boolean;
  authenticated: boolean;
  csrf: string | null;
  user?: AuthUser | null;
}

export async function authStatus(): Promise<AuthStatus> {
  const r = await fetch(BASE + 'auth.php?action=status', { credentials: 'same-origin' });
  const j = (await r.json()) as AuthStatus;
  if (j && j.csrf) setCsrf(j.csrf);
  return j;
}

export async function login(
  username: string,
  password: string,
): Promise<{ ok: boolean; error?: string; code?: string; csrf?: string; user?: AuthUser }> {
  const r = await fetch(BASE + 'auth.php?action=login', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const j = (await r.json()) as { ok: boolean; error?: string; code?: string; csrf?: string; user?: AuthUser };
  if (j && j.csrf) setCsrf(j.csrf);
  return j;
}

export async function logout(): Promise<void> {
  try {
    await fetch(BASE + 'auth.php?action=logout', { method: 'POST', credentials: 'same-origin' });
  } catch {
    // ignore
  }
  setCsrf('');
}

export function useFetch<T>(loader: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{ data: T | null; error: string; loading: boolean }>({ data: null, error: '', loading: true });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let alive = true;
    setState((s) => ({ ...s, loading: true, error: '' }));
    loader()
      .then((data) => {
        if (alive) setState({ data, error: '', loading: false });
      })
      .catch((e: unknown) => {
        if (alive) setState((s) => ({ data: s.data, error: e instanceof Error ? e.message : String(e), loading: false }));
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce]);
  return { ...state, reload: () => setNonce((n) => n + 1) };
}
