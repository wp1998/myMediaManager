import { promises as fs } from 'node:fs';
import { AppDb } from './db';
import { probeMedia } from './media';
import { errMsg } from './util';

export interface EpisodeMediaInfo {
  resolution: string | null;
  aspect: string | null;
  video_codec: string | null;
  audio_codec: string | null;
  channels: number | null;
}

export interface EpisodeMediaConfig {
  dataDir?: string;
  itemId?: string;
  episodeIds?: string[];
  concurrency?: number;
}

export interface EpisodeMediaResult {
  ok: boolean;
  action: string;
  media?: Record<string, EpisodeMediaInfo | null>;
  errors?: Record<string, string>;
  error?: string;
}

interface CachedMediaRow {
  video_path?: unknown;
  video_size?: unknown;
  video_mtime?: unknown;
  media_json?: unknown;
}

function normalizeMedia(m: {
  resolution?: string | null;
  aspect?: string | null;
  videoCodec?: string | null;
  audioCodec?: string | null;
  channels?: number | null;
}): EpisodeMediaInfo {
  return {
    resolution: m.resolution ? String(m.resolution).toLowerCase() : null,
    aspect: m.aspect ? String(m.aspect) : null,
    video_codec: m.videoCodec ? String(m.videoCodec).toLowerCase() : null,
    audio_codec: m.audioCodec ? String(m.audioCodec).toLowerCase() : null,
    channels: m.channels != null && Number.isFinite(Number(m.channels)) && Number(m.channels) > 0 ? Number(m.channels) : null,
  };
}

/**
 * 按需探测分集视频信息（分辨率 / 宽高比 / 视频编码 / 音频编码 / 声道），结果缓存到 episode_media。
 * 只读媒体文件（ffmpeg -i），只写应用数据库缓存表，不修改媒体。
 */
export async function episodeMediaCommand(cfg: EpisodeMediaConfig): Promise<EpisodeMediaResult> {
  const action = 'episode-media';
  try {
    const dataDir = String(cfg?.dataDir || '').trim();
    if (!dataDir) throw new Error('缺少 dataDir');
    const itemId = String(cfg?.itemId || '').trim();
    if (!itemId) throw new Error('缺少 itemId');
    const ids = Array.isArray(cfg?.episodeIds)
      ? [...new Set(cfg.episodeIds.map((x) => String(x || '').trim()).filter((x) => x !== ''))].slice(0, 100)
      : [];
    if (ids.length === 0) return { ok: true, action, media: {}, errors: {} };
    const db = new AppDb(dataDir);
    try {
      const show = db.raw.prepare("SELECT id FROM items WHERE id = ? AND type = 'tv'").get(itemId) as { id?: string } | undefined;
      if (!show) throw new Error('未找到电视剧条目：' + itemId);
      const getEp = db.raw.prepare('SELECT id, video_path FROM episodes WHERE id = ? AND show_id = ?');
      const getCache = db.raw.prepare('SELECT video_path, video_size, video_mtime, media_json FROM episode_media WHERE episode_id = ?');
      const upsertCache = db.raw.prepare(
        'INSERT INTO episode_media(episode_id, show_id, video_path, video_size, video_mtime, media_json, probed_at) VALUES (?, ?, ?, ?, ?, ?, ?) ' +
          'ON CONFLICT(episode_id) DO UPDATE SET show_id = excluded.show_id, video_path = excluded.video_path, video_size = excluded.video_size, video_mtime = excluded.video_mtime, media_json = excluded.media_json, probed_at = excluded.probed_at',
      );
      const media: Record<string, EpisodeMediaInfo | null> = {};
      const errors: Record<string, string> = {};
      const concurrency = Math.max(1, Math.min(4, Number(cfg.concurrency) || 2));
      let next = 0;
      const worker = async (): Promise<void> => {
        while (true) {
          const i = next++;
          if (i >= ids.length) return;
          const eid = ids[i];
          try {
            const row = getEp.get(eid, itemId) as { video_path?: string | null } | undefined;
            if (!row) {
              media[eid] = null;
              errors[eid] = '未找到分集';
              continue;
            }
            const videoPath = String(row.video_path || '').trim();
            if (!videoPath) {
              media[eid] = null;
              errors[eid] = '缺少视频路径';
              continue;
            }
            let st;
            try {
              st = await fs.stat(videoPath);
            } catch {
              media[eid] = null;
              errors[eid] = '视频文件不存在';
              continue;
            }
            if (!st.isFile()) {
              media[eid] = null;
              errors[eid] = '视频路径不是文件';
              continue;
            }
            const size = st.size;
            const mtime = Math.trunc(st.mtimeMs);
            const cached = getCache.get(eid) as CachedMediaRow | undefined;
            if (cached && String(cached.video_path || '') === videoPath && Number(cached.video_size) === size && Number(cached.video_mtime) === mtime) {
              try {
                const parsed = JSON.parse(String(cached.media_json || 'null')) as EpisodeMediaInfo | null;
                if (parsed && typeof parsed === 'object') {
                  media[eid] = {
                    resolution: parsed.resolution ?? null,
                    aspect: parsed.aspect ?? null,
                    video_codec: parsed.video_codec ?? null,
                    audio_codec: parsed.audio_codec ?? null,
                    channels: parsed.channels != null && Number(parsed.channels) > 0 ? Number(parsed.channels) : null,
                  };
                  continue;
                }
              } catch {
                // 缓存损坏时重新探测
              }
            }
            const probed = await probeMedia(videoPath);
            const info = normalizeMedia(probed);
            media[eid] = info;
            // 仅在 ffmpeg 成功解析到流信息时写缓存；失败/仅文件名回退不缓存，便于下次重试
            if (probed.source === 'ffmpeg' || info.video_codec || info.aspect != null || info.channels != null) {
              upsertCache.run(eid, itemId, videoPath, size, mtime, JSON.stringify(info), new Date().toISOString());
            }
          } catch (e) {
            media[eid] = null;
            errors[eid] = errMsg(e);
          }
        }
      };
      const runners: Array<Promise<void>> = [];
      for (let i = 0; i < Math.min(concurrency, ids.length); i++) runners.push(worker());
      await Promise.all(runners);
      return { ok: true, action, media, errors };
    } finally {
      db.close();
    }
  } catch (e) {
    return { ok: false, action, error: errMsg(e) };
  }
}
