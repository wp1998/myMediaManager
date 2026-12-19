import { promises as fs } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function errMsg(e: unknown): string {
  if (e && typeof e === 'object') {
    const anyE = e as { message?: string; code?: string; cause?: { code?: string; message?: string } };
    return String(anyE.cause?.code || anyE.cause?.message || anyE.message || anyE.code || e);
  }
  return String(e);
}

export async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

export async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
}

export async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

export function timestamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    d.getFullYear() +
    pad(d.getMonth() + 1) +
    pad(d.getDate()) +
    '-' +
    pad(d.getHours()) +
    pad(d.getMinutes()) +
    pad(d.getSeconds())
  );
}

export function shortId(prefix = 'op'): string {
  return prefix + '_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex');
}

export function safeFilename(name: string): string {
  return name
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
    .trim();
}

export function extLower(file: string): string {
  return path.extname(file).toLowerCase();
}

export function isVideoFile(file: string): boolean {
  return ['.mkv', '.mp4', '.avi', '.ts', '.m2ts', '.mov', '.wmv', '.flv', '.webm'].includes(extLower(file));
}

export async function copyFileAtomic(src: string, dst: string): Promise<void> {
  await ensureDir(path.dirname(dst));
  const tmp = dst + '.tmp-' + crypto.randomBytes(3).toString('hex');
  await fs.copyFile(src, tmp);
  await fs.rename(tmp, dst);
}

export async function writeFileAtomic(dst: string, data: string | Uint8Array): Promise<void> {
  await ensureDir(path.dirname(dst));
  const tmp = dst + '.tmp-' + crypto.randomBytes(3).toString('hex');
  await fs.writeFile(tmp, data);
  await fs.rename(tmp, dst);
}

export async function moveFile(src: string, dst: string): Promise<void> {
  await ensureDir(path.dirname(dst));
  try {
    await fs.rename(src, dst);
  } catch (e) {
    if ((e as { code?: string }).code !== 'EXDEV') throw e;
    const tmp = dst + '.tmp-' + crypto.randomBytes(3).toString('hex');
    await fs.copyFile(src, tmp);
    await fs.rename(tmp, dst);
    await fs.unlink(src);
  }
}

export async function removeIfExists(p: string): Promise<void> {
  try {
    await fs.unlink(p);
  } catch (e) {
    if ((e as { code?: string }).code !== 'ENOENT') throw e;
  }
}

export async function listDir(dir: string): Promise<Array<{ name: string; isDir: boolean; size: number }>> {
  const out: Array<{ name: string; isDir: boolean; size: number }> = [];
  for (const ent of await fs.readdir(dir, { withFileTypes: true })) {
    let size = 0;
    if (ent.isFile()) {
      try {
        size = (await fs.stat(path.join(dir, ent.name))).size;
      } catch {
        size = 0;
      }
    }
    out.push({ name: ent.name, isDir: ent.isDirectory(), size });
  }
  return out;
}
