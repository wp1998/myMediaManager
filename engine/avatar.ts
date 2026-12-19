import { promises as fs } from 'node:fs';
import path from 'node:path';
import { AppDb } from './db';
import { ensureDir, errMsg, writeFileAtomic } from './util';

export interface AvatarConfig {
  dataDir: string;
  personId: string;
}

export interface AvatarResult {
  ok: boolean;
  file?: string;
  contentType?: string;
  cached?: boolean;
  error?: string;
}

function detectImage(buf: Uint8Array): { ext: string; contentType: string } | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', contentType: 'image/jpeg' };
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return { ext: 'png', contentType: 'image/png' };
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    return { ext: 'webp', contentType: 'image/webp' };
  }
  return null;
}

function contentTypeForExt(ext: string): string {
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  return 'image/jpeg';
}

/** 演员头像本地缓存：优先使用 data/avatars/<personId>.*，不存在时从 people.photo_url 下载一次 */
export async function personAvatarCommand(cfg: AvatarConfig): Promise<AvatarResult> {
  const id = String(cfg.personId || '').trim();
  if (!/^[A-Za-z0-9_-]+$/.test(id)) return { ok: false, error: 'bad_person_id' };
  const dir = path.join(cfg.dataDir, 'avatars');
  await ensureDir(dir);
  for (const ext of ['jpg', 'jpeg', 'png', 'webp']) {
    const f = path.join(dir, id + '.' + ext);
    try {
      const st = await fs.stat(f);
      if (st.isFile() && st.size > 100) {
        return { ok: true, file: path.basename(f), contentType: contentTypeForExt(ext), cached: true };
      }
    } catch {
      // not cached
    }
  }
  const db = new AppDb(cfg.dataDir);
  let photoUrl = '';
  try {
    const row = db.raw.prepare('SELECT photo_url FROM people WHERE id = ?').get(id) as { photo_url?: string | null } | undefined;
    photoUrl = String(row?.photo_url || '').trim();
  } finally {
    db.close();
  }
  if (!photoUrl) return { ok: false, error: 'no_photo' };
  let lastErr = '';
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(photoUrl, {
        signal: AbortSignal.timeout(15000),
        headers: { 'User-Agent': 'myMediaManager/1.0' },
      });
      if (!res.ok) {
        lastErr = 'HTTP ' + res.status;
        if (res.status === 404) break;
      } else {
        const buf = new Uint8Array(await res.arrayBuffer());
        if (buf.length < 100 || buf.length > 5 * 1024 * 1024) {
          lastErr = 'bad_size';
        } else {
          const kind = detectImage(buf);
          if (!kind) {
            lastErr = 'bad_format';
          } else {
            const file = id + '.' + kind.ext;
            await writeFileAtomic(path.join(dir, file), buf);
            return { ok: true, file, contentType: kind.contentType, cached: false };
          }
        }
      }
    } catch (e) {
      lastErr = errMsg(e);
    }
    if (i < 2) await new Promise((resolve) => setTimeout(resolve, 500 * (i + 1)));
  }
  return { ok: false, error: lastErr || 'download_failed' };
}
