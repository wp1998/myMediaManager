import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export type ProbeStatus = 'pass' | 'fail' | 'warn' | 'skip';

export interface ProbeCheck {
  id: string;
  group: string;
  name: string;
  status: ProbeStatus;
  detail: string;
}

export interface ProbeConfig {
  dataDir: string;
  roots: { movie?: string; tv?: string };
  tmdbKey?: string;
  jellyfinUrl?: string;
  jellyfinKey?: string;
  probeFile?: string;
}

function errMsg(e: unknown): string {
  if (e && typeof e === 'object') {
    const anyE = e as { message?: string; code?: string; cause?: { code?: string; message?: string } };
    return String(anyE.cause?.code || anyE.cause?.message || anyE.message || anyE.code || e);
  }
  return String(e);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

interface FetchResult {
  reachable: boolean;
  status: number;
  ms: number;
  text: string;
  error?: string;
}

async function probeFetch(url: string, init: RequestInit = {}, timeoutMs = 15000): Promise<FetchResult> {
  const started = Date.now();
  try {
    const res = await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text().catch(() => '');
    return { reachable: true, status: res.status, ms: Date.now() - started, text };
  } catch (e) {
    return { reachable: false, status: 0, ms: Date.now() - started, text: '', error: errMsg(e) };
  }
}

async function probeFetchRetry(url: string, init: RequestInit = {}, timeoutMs = 15000, attempts = 3): Promise<FetchResult> {
  let last = await probeFetch(url, init, timeoutMs);
  for (let i = 1; i < attempts && !last.reachable; i++) {
    last = await probeFetch(url, init, timeoutMs);
  }
  return last;
}

function tmdbRequest(key: string, pathname: string, params: Record<string, string> = {}): Promise<FetchResult> {
  const url = new URL('https://api.tmdb.org/3' + pathname);
  const headers: Record<string, string> = { accept: 'application/json' };
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  if (key.startsWith('eyJ')) headers.Authorization = 'Bearer ' + key;
  else url.searchParams.set('api_key', key);
  return probeFetch(url.toString(), { headers });
}

export async function runProbe(cfg: ProbeConfig): Promise<{ ok: boolean; node: Record<string, unknown>; checks: ProbeCheck[] }> {
  const checks: ProbeCheck[] = [];
  const add = (id: string, group: string, name: string, status: ProbeStatus, detail = '') => {
    checks.push({ id, group, name, status, detail });
  };

  // --- node:sqlite ---
  try {
    await fs.mkdir(cfg.dataDir, { recursive: true });
    const dbPath = path.join(cfg.dataDir, 'probe-node.db');
    const db = new DatabaseSync(dbPath);
    const jm = db.prepare('PRAGMA journal_mode=WAL').get() as { journal_mode?: string };
    db.exec('CREATE TABLE IF NOT EXISTS probe(id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT)');
    db.exec('CREATE TABLE IF NOT EXISTS probe_fts_meta(id INTEGER PRIMARY KEY)');
    db.exec('DELETE FROM probe');
    db.prepare('INSERT INTO probe(v) VALUES (?)').run('ok');
    const cnt = (db.prepare('SELECT COUNT(*) AS c FROM probe').get() as { c: number }).c;
    db.exec('DROP TABLE IF EXISTS probe_fts');
    db.exec('CREATE VIRTUAL TABLE probe_fts USING fts5(v)');
    db.prepare('INSERT INTO probe_fts(v) VALUES (?)').run('hello world');
    const fts = (db.prepare("SELECT COUNT(*) AS c FROM probe_fts WHERE probe_fts MATCH 'hello'").get() as { c: number }).c;
    db.close();
    const mode = jm.journal_mode ?? 'unknown';
    add('node_sqlite', 'node-sqlite', 'node:sqlite 打开数据库', 'pass', 'journal_mode=' + mode + ', rows=' + cnt + ', db=' + dbPath);
    add('node_fts5', 'node-sqlite', 'FTS5 全文检索', fts === 1 ? 'pass' : 'fail', 'match rows=' + fts);
  } catch (e) {
    add('node_sqlite', 'node-sqlite', 'node:sqlite 打开数据库', 'fail', errMsg(e));
  }

  // --- cross-engine: Node reads a database created by PHP ---
  try {
    const phpDbPath = path.join(cfg.dataDir, 'probe-php.db');
    if (await fs.access(phpDbPath).then(() => true).catch(() => false)) {
      const phpDb = new DatabaseSync(phpDbPath);
      const row = phpDb.prepare('SELECT COUNT(*) AS c FROM probe_php').get() as { c: number };
      phpDb.close();
      add('node_read_php_db', 'node-sqlite', 'Node 可读取 PHP 创建的数据库', 'pass', 'probe-php.db rows=' + row.c);
    } else {
      add('node_read_php_db', 'node-sqlite', 'Node 可读取 PHP 创建的数据库', 'skip', 'probe-php.db 不存在');
    }
  } catch (e) {
    add('node_read_php_db', 'node-sqlite', 'Node 可读取 PHP 创建的数据库', 'fail', errMsg(e));
  }

  // --- media tools ---
  try {
    const ff = spawnSync('/usr/bin/ffmpeg', ['-version'], { encoding: 'utf8', timeout: 15000 });
    const line = (String(ff.stdout || '') + String(ff.stderr || '')).split('\n')[0] || '';
    add('ffmpeg', 'media-tools', 'ffmpeg 可用（分辨率/音频探测）', ff.status === 0 ? 'pass' : 'fail', line.trim() || 'ffmpeg 执行失败');
  } catch (e) {
    add('ffmpeg', 'media-tools', 'ffmpeg 可用（分辨率/音频探测）', 'fail', errMsg(e));
  }

  // --- network reachability (from NAS) ---
  const tmdbNoKey = await probeFetch('https://api.tmdb.org/3/configuration');
  add('net_tmdb_api', 'network', 'api.tmdb.org 可达', tmdbNoKey.reachable ? 'pass' : 'fail',
    tmdbNoKey.reachable ? 'HTTP ' + tmdbNoKey.status + ' (' + tmdbNoKey.ms + 'ms)' : tmdbNoKey.error || 'unreachable');

  const img = await probeFetchRetry('https://image.tmdb.org/t/p/w92/wwemzKWzjKYJFfCeiB57q3r4Bcm.png');
  const imgOk = img.reachable && img.status === 200;
  add('net_tmdb_image', 'network', 'image.tmdb.org 可达（重试 3 次）', imgOk ? 'pass' : 'warn',
    imgOk
      ? 'HTTP ' + img.status + ' (' + img.ms + 'ms)'
      : (img.error || 'unreachable') + '（CDN 偶发超时，下载图片时会自动重试）');

  const tmdbWeb = await probeFetch('https://www.themoviedb.org/');
  add('net_tmdb_web', 'network', 'www.themoviedb.org 可达', tmdbWeb.reachable ? 'pass' : 'warn',
    tmdbWeb.reachable ? 'HTTP ' + tmdbWeb.status + ' (' + tmdbWeb.ms + 'ms)' : tmdbWeb.error || 'unreachable');

  // --- TMDB key ---
  const tmdbKey = (cfg.tmdbKey || '').trim();
  if (!tmdbKey) {
    add('tmdb_key', 'tmdb', 'TMDB API Key 验证', 'skip', '未配置 TMDB Key（在下方设置中填写）');
  } else {
    const conf = await tmdbRequest(tmdbKey, '/configuration');
    if (!conf.reachable) {
      add('tmdb_key', 'tmdb', 'TMDB API Key 验证', 'fail', '请求失败: ' + (conf.error || 'unreachable'));
    } else if (conf.status === 200) {
      let imgBase = '';
      try {
        const j = JSON.parse(conf.text) as { images?: { secure_base_url?: string } };
        imgBase = j.images?.secure_base_url || '';
      } catch {}
      add('tmdb_key', 'tmdb', 'TMDB API Key 验证', 'pass', 'HTTP 200' + (imgBase ? ', images=' + imgBase : ''));
    } else if (conf.status === 401) {
      add('tmdb_key', 'tmdb', 'TMDB API Key 验证', 'fail', 'HTTP 401：API Key 无效或未被接受');
    } else {
      add('tmdb_key', 'tmdb', 'TMDB API Key 验证', 'warn', 'HTTP ' + conf.status + ' ' + conf.text.slice(0, 120));
    }
  }

  // --- Jellyfin ---
  const jfUrl = (cfg.jellyfinUrl || '').trim().replace(/\/+$/, '');
  if (!jfUrl) {
    add('jellyfin_public', 'jellyfin', 'Jellyfin 可达', 'skip', '未配置 Jellyfin URL');
  } else {
    const info = await probeFetch(jfUrl + '/System/Info/Public');
    let server = '';
    if (info.reachable && info.status === 200) {
      try {
        const j = JSON.parse(info.text) as { ServerName?: string; Version?: string };
        server = (j.ServerName || '') + ' ' + (j.Version || '');
      } catch {}
      add('jellyfin_public', 'jellyfin', 'Jellyfin 可达', 'pass', 'HTTP 200 ' + server.trim() + ' (' + info.ms + 'ms)');
    } else {
      add('jellyfin_public', 'jellyfin', 'Jellyfin 可达', 'fail', info.reachable ? 'HTTP ' + info.status : (info.error || 'unreachable'));
    }

    const jfKey = (cfg.jellyfinKey || '').trim();
    if (!jfKey) {
      add('jellyfin_key', 'jellyfin', 'Jellyfin API Key 鉴权', 'skip', '未配置 Jellyfin API Key');
    } else {
      const auth = await probeFetch(jfUrl + '/System/Info', { headers: { 'X-Emby-Token': jfKey, accept: 'application/json' } });
      if (auth.reachable && auth.status === 200) {
        let name = '';
        try {
          const j = JSON.parse(auth.text) as { ServerName?: string; Version?: string };
          name = (j.ServerName || '') + ' ' + (j.Version || '');
        } catch {}
        add('jellyfin_key', 'jellyfin', 'Jellyfin API Key 鉴权', 'pass', 'HTTP 200 ' + name.trim());
        const items = await probeFetch(
          jfUrl + '/Items?Recursive=true&IncludeItemTypes=Movie&Limit=2&Fields=ProviderIds,UserData',
          { headers: { 'X-Emby-Token': jfKey, accept: 'application/json' } },
        );
        if (items.reachable && items.status === 200) {
          try {
            const j = JSON.parse(items.text) as { TotalRecordCount?: number; Items?: Array<{ Name?: string; ProductionYear?: number; ProviderIds?: { Tmdb?: string } }> };
            const first = j.Items && j.Items[0];
            add('jellyfin_items', 'jellyfin', '读取 Jellyfin 媒体库', 'pass',
              '电影总数=' + (j.TotalRecordCount ?? '?') + (first ? ', 示例=' + (first.Name || '') + '(' + (first.ProductionYear || '') + ') tmdb=' + (first.ProviderIds?.Tmdb || '?') : ''));
          } catch (e) {
            add('jellyfin_items', 'jellyfin', '读取 Jellyfin 媒体库', 'warn', '响应解析失败: ' + errMsg(e));
          }
        } else {
          add('jellyfin_items', 'jellyfin', '读取 Jellyfin 媒体库', 'fail',
            items.reachable ? 'HTTP ' + items.status + ' ' + items.text.slice(0, 160) : (items.error || 'unreachable'));
        }
      } else {
        add('jellyfin_key', 'jellyfin', 'Jellyfin API Key 鉴权', 'fail',
          auth.reachable ? 'HTTP ' + auth.status + ' ' + auth.text.slice(0, 160) : (auth.error || 'unreachable'));
      }
    }
  }

  // --- filesystem permissions on media roots (engine process identity) ---
  const roots = cfg.roots || {};
  for (const [kind, root] of Object.entries(roots)) {
    if (!root) continue;
    const label = kind === 'movie' ? '电影' : kind === 'tv' ? '电视剧' : kind;
    try {
      const st = await fs.stat(root);
      if (!st.isDirectory()) {
        add('root_' + kind, 'fsperm', label + ' 根目录可访问', 'fail', root + ' 不是目录');
        continue;
      }
      const entries = await fs.readdir(root);
      add('root_' + kind, 'fsperm', label + ' 根目录可访问', 'pass', root + '，顶层 ' + entries.length + ' 项');
    } catch (e) {
      add('root_' + kind, 'fsperm', label + ' 根目录可访问', 'fail', root + '：' + errMsg(e));
      continue;
    }
    const tmpDir = path.join(root, '.mm_probe_' + Date.now().toString(36));
    try {
      await fs.mkdir(tmpDir);
      await fs.writeFile(path.join(tmpDir, 'a.txt'), 'mm-probe');
      await fs.rename(path.join(tmpDir, 'a.txt'), path.join(tmpDir, 'b.txt'));
      const txt = await fs.readFile(path.join(tmpDir, 'b.txt'), 'utf8');
      await fs.rm(tmpDir, { recursive: true, force: true });
      add('root_write_' + kind, 'fsperm', label + ' 根目录可写（建目录/写入/改名/删除）', txt === 'mm-probe' ? 'pass' : 'warn', 'ok');
    } catch (e) {
      try { await fs.rm(tmpDir, { recursive: true, force: true }); } catch {}
      add('root_write_' + kind, 'fsperm', label + ' 根目录可写（建目录/写入/改名/删除）', 'fail', errMsg(e));
    }
  }

  // --- SMB-created probe file (ownership/permission test) ---
  const pf = (cfg.probeFile || '').trim();
  if (!pf) {
    add('probe_file', 'fsperm', 'SMB 复制文件权限测试', 'skip', '未配置 probe_file');
  } else {
    let pfCreated = false;
    try {
      await fs.stat(pf);
    } catch {
      try {
        await fs.mkdir(path.dirname(pf), { recursive: true });
        await fs.writeFile(pf, Buffer.alloc(4096, 7));
        pfCreated = true;
      } catch {
        // 交给下面的读取检查报错
      }
    }
    try {
      const st = await fs.stat(pf);
      await fs.readFile(pf);
      add('probe_file_read', 'fsperm', 'SMB 复制文件可读', 'pass',
        pf + ' (' + st.size + ' bytes' + (pfCreated ? '，原文件不存在，已自动重建' : '') + ')');
    } catch (e) {
      add('probe_file_read', 'fsperm', 'SMB 复制文件可读', 'fail', pf + '：' + errMsg(e));
    }
    const sibling = pf + '.mm-probe.txt';
    try {
      await fs.writeFile(sibling, 'ok');
      await fs.unlink(sibling);
      add('probe_file_write', 'fsperm', '可在 SMB 文件旁写入（NFO/图片）', 'pass', 'sibling write ok');
    } catch (e) {
      try { await fs.unlink(sibling); } catch {}
      add('probe_file_write', 'fsperm', '可在 SMB 文件旁写入（NFO/图片）', 'fail', errMsg(e));
    }
    const renamed = pf + '.mm-renamed';
    try {
      await fs.rename(pf, renamed);
      await fs.rename(renamed, pf);
      add('probe_file_rename', 'fsperm', '可移动/改名 SMB 文件', 'pass', 'rename and restore ok');
    } catch (e) {
      try { await fs.rename(renamed, pf); } catch {}
      add('probe_file_rename', 'fsperm', '可移动/改名 SMB 文件', 'fail', errMsg(e));
    }
  }

  return {
    ok: true,
    node: {
      version: process.version,
      uid: typeof process.getuid === 'function' ? process.getuid() : null,
      execPath: process.execPath,
      platform: os.platform() + '/' + os.arch(),
      dataDir: cfg.dataDir,
    },
    checks,
  };
}

export async function probeCli(): Promise<void> {
  try {
    const raw = await readStdin();
    const cfg = JSON.parse(raw || '{}') as ProbeConfig;
    const result = await runProbe(cfg);
    process.stdout.write(JSON.stringify(result));
  } catch (e) {
    process.stdout.write(JSON.stringify({ ok: false, error: errMsg(e) }));
    process.exitCode = 1;
  }
}
