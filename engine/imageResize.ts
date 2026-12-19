import { promises as fs } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { errMsg } from './util';

export interface ImageResizeConfig {
  dataDir?: string;
  sourcePath?: string;
  targetWidth?: number | string;
  cacheKey?: string;
  ffmpegBin?: string;
}

export interface ImageResizeResult {
  ok: boolean;
  action: string;
  file?: string;
  format?: 'webp' | 'jpeg';
  bytes?: number;
  error?: string;
}

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp']);

async function validFileSize(file: string): Promise<number> {
  try {
    const st = await fs.stat(file);
    return st.isFile() && st.size > 0 ? st.size : 0;
  } catch {
    return 0;
  }
}

/**
 * 网页图片缩略图生成（GD 不可用时的 ffmpeg 回退）：读取媒体原图，等比缩放到目标宽度，
 * 优先 WebP（libwebp），失败则 JPEG（mjpeg），写入 data/cache/images/<cacheKey>.(webp|jpg)。
 * 只读原图，不修改媒体文件。
 */
export async function imageResizeCommand(cfg: ImageResizeConfig): Promise<ImageResizeResult> {
  const action = 'image-resize';
  try {
    const dataDir = String(cfg?.dataDir || '').trim();
    if (!dataDir) throw new Error('缺少 dataDir');
    const sourcePath = String(cfg?.sourcePath || '').trim();
    if (!sourcePath || !IMAGE_EXTS.has(path.extname(sourcePath).toLowerCase())) throw new Error('无效的图片源路径');
    const cacheKey = String(cfg?.cacheKey || '').trim();
    if (!/^[a-f0-9]{40}$/.test(cacheKey)) throw new Error('无效的缓存键');
    const targetW = Math.trunc(Number(cfg?.targetWidth));
    if (!Number.isFinite(targetW) || targetW < 64 || targetW > 2560) throw new Error('无效的目标宽度');
    let st;
    try {
      st = await fs.stat(sourcePath);
    } catch {
      throw new Error('图片文件不存在');
    }
    if (!st.isFile() || st.size <= 0) throw new Error('图片文件无效');
    const cacheDir = path.join(dataDir, 'cache', 'images');
    await fs.mkdir(cacheDir, { recursive: true });
    const webpDest = path.join(cacheDir, cacheKey + '.webp');
    const jpgDest = path.join(cacheDir, cacheKey + '.jpg');
    const existingWebp = await validFileSize(webpDest);
    if (existingWebp > 0) return { ok: true, action, file: cacheKey + '.webp', format: 'webp', bytes: existingWebp };
    const existingJpg = await validFileSize(jpgDest);
    if (existingJpg > 0) return { ok: true, action, file: cacheKey + '.jpg', format: 'jpeg', bytes: existingJpg };

    const ffmpeg = String(cfg?.ffmpegBin || process.env.MM_FFMPEG || '/usr/bin/ffmpeg');
    const scale = targetW + ':-2:flags=lanczos';
    const run = (out: string, codecArgs: string[]) =>
      spawnSync(
        ffmpeg,
        ['-y', '-hide_banner', '-loglevel', 'error', '-i', sourcePath, '-vf', 'scale=' + scale, '-frames:v', '1', ...codecArgs, out],
        { encoding: 'utf8', timeout: 25000, maxBuffer: 1024 * 1024 },
      );

    // 优先 WebP
    const tmpW = webpDest + '.tmp-' + process.pid + '-' + Date.now().toString(36) + '.webp';
    try {
      const r = run(tmpW, ['-c:v', 'libwebp', '-quality', '80', '-f', 'webp']);
      if (r.status === 0) {
        const b = await fs.readFile(tmpW).catch(() => null);
        if (b && b.length > 32 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') {
          await fs.rename(tmpW, webpDest);
          return { ok: true, action, file: cacheKey + '.webp', format: 'webp', bytes: b.length };
        }
      }
    } finally {
      await fs.unlink(tmpW).catch(() => undefined);
    }

    // 回退 JPEG
    const tmpJ = jpgDest + '.tmp-' + process.pid + '-' + Date.now().toString(36) + '.jpg';
    try {
      const r = run(tmpJ, ['-c:v', 'mjpeg', '-q:v', '3', '-f', 'mjpeg']);
      if (r.status === 0) {
        const b = await fs.readFile(tmpJ).catch(() => null);
        if (b && b.length > 100 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
          await fs.rename(tmpJ, jpgDest);
          return { ok: true, action, file: cacheKey + '.jpg', format: 'jpeg', bytes: b.length };
        }
      }
    } finally {
      await fs.unlink(tmpJ).catch(() => undefined);
    }
    return { ok: false, action, error: 'ffmpeg 生成缩略图失败（WebP/JPEG 均不可用）' };
  } catch (e) {
    return { ok: false, action, error: errMsg(e) };
  }
}
