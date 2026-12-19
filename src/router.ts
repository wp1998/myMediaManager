import { useEffect, useState } from 'react';

export interface Route {
  path: string;
  params: URLSearchParams;
  hash: string;
}

export function parseHash(): Route {
  const raw = window.location.hash.replace(/^#/, '') || '/';
  const idx = raw.indexOf('?');
  const path = idx >= 0 ? raw.slice(0, idx) : raw;
  const params = new URLSearchParams(idx >= 0 ? raw.slice(idx + 1) : '');
  return { path: path || '/', params, hash: raw };
}

export function navigate(to: string): void {
  const target = to.startsWith('#') ? to : '#' + to;
  if (window.location.hash === target) {
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    window.location.hash = target;
  }
}

export function buildUrl(path: string, params: Record<string, string | undefined | null>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') sp.set(k, v);
  }
  const s = sp.toString();
  return s ? path + '?' + s : path;
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHash());
  useEffect(() => {
    const onChange = () => setRoute(parseHash());
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}
