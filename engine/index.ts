import { promises as fs } from 'node:fs';
import { probeCli } from './probe';
import { p0Command } from './p0';
import type { P0Config } from './p0';
import { refreshPaths, runScan } from './scan';
import type { RefreshConfig, ScanConfig } from './scan';
import { searchCommand } from './search';
import type { SearchConfig } from './search';
import { manageCommand } from './manage';
import { genreManageCommand } from './genreManage';
import { collectionSyncCommand } from './collections';
import type { CollectionSyncConfig } from './collections';
import { dbBackupCommand } from './database';
import { episodeMediaCommand } from './episodeMedia';
import { imageResizeCommand } from './imageResize';
import { companiesBackfillCommand } from './companiesBackfill';
import { normalizeSeasonDirsCommand } from './seasonDirs';
import { imdbSyncCommand, omdbTestCommand } from './omdb';
import type { ImdbSyncConfig } from './omdb';
import { tvSeasonsBackfillCommand } from './tvSeasons';
import type { TvSeasonsBackfillConfig } from './tvSeasons';
import type { ManageConfig } from './manage';
import { personAvatarCommand } from './avatar';
import { personScrapeCommand } from './person';
import type { PersonScrapeConfig } from './person';
import type { AvatarConfig } from './avatar';
import { mediaProbeCommand } from './mediaProbe';
import type { MediaProbeConfig } from './mediaProbe';
import { playbackWorkerCommand } from './playbackWorker';
import { errMsg, readStdin } from './util';

async function main(): Promise<void> {
  const cmd = process.argv[2] || '';
  if (cmd === 'probe') {
    await probeCli();
    return;
  }
  if (cmd === 'p0') {
    try {
      const raw = await readStdin();
      const cfg = JSON.parse(raw || '{}') as P0Config;
      const result = await p0Command(cfg);
      process.stdout.write(JSON.stringify(result));
    } catch (e) {
      process.stdout.write(JSON.stringify({ ok: false, action: 'unknown', error: errMsg(e), steps: [] }));
      process.exitCode = 1;
    }
    return;
  }
  if (cmd === 'scan') {
    const jobId = process.argv[3] || '';
    const configFile = process.argv[4] || '';
    try {
      if (!configFile) throw new Error('缺少配置文件参数');
      const raw = await fs.readFile(configFile, 'utf8');
      const cfg = JSON.parse(raw) as ScanConfig;
      cfg.jobId = jobId || cfg.jobId;
      const result = await runScan(cfg);
      process.stdout.write(JSON.stringify(result));
      if (!result.ok) process.exitCode = 1;
    } catch (e) {
      process.stdout.write(JSON.stringify({ ok: false, jobId, error: errMsg(e) }));
      process.exitCode = 1;
    }
    return;
  }
  if (cmd === 'manage') {
    try {
      const raw = await readStdin();
      const cfg = JSON.parse(raw || '{}') as ManageConfig;
      const result = await manageCommand(cfg);
      process.stdout.write(JSON.stringify(result));
      if (!result.ok) process.exitCode = 1;
    } catch (e) {
      process.stdout.write(JSON.stringify({ ok: false, action: 'unknown', error: errMsg(e) }));
      process.exitCode = 1;
    }
    return;
  }
  if (cmd === 'refresh') {
    try {
      const raw = await readStdin();
      const cfg = JSON.parse(raw || '{}') as RefreshConfig;
      const result = await refreshPaths(cfg);
      process.stdout.write(JSON.stringify(result));
      if (!result.ok) process.exitCode = 1;
    } catch (e) {
      process.stdout.write(JSON.stringify({ ok: false, refreshed: [], error: errMsg(e) }));
      process.exitCode = 1;
    }
    return;
  }
  if (cmd === 'genres') {
    try {
      const raw = await readStdin();
      const cfg = JSON.parse(raw || '{}');
      const result = await genreManageCommand(cfg);
      process.stdout.write(JSON.stringify(result));
      if (!result.ok) process.exitCode = 1;
    } catch (e) {
      process.stdout.write(JSON.stringify({ ok: false, action: 'unknown', error: errMsg(e) }));
      process.exitCode = 1;
    }
    return;
  }
  if (cmd === 'collections') {
    const jobId = process.argv[3] || '';
    const configFile = process.argv[4] || '';
    try {
      if (!configFile) throw new Error('缺少系列同步配置文件');
      const raw = await fs.readFile(configFile, 'utf8');
      const cfg = JSON.parse(raw) as CollectionSyncConfig;
      cfg.jobId = jobId || cfg.jobId;
      await fs.unlink(configFile).catch(() => undefined);
      const result = await collectionSyncCommand(cfg);
      process.stdout.write(JSON.stringify(result));
      if (!result.ok) process.exitCode = 1;
    } catch (e) {
      process.stdout.write(JSON.stringify({ ok: false, jobId, error: errMsg(e) }));
      process.exitCode = 1;
    }
    return;
  }
  if (cmd === 'db-backup') {
    try {
      const raw = await readStdin();
      const cfg = JSON.parse(raw || '{}') as { dataDir?: string };
      const result = await dbBackupCommand(cfg);
      process.stdout.write(JSON.stringify(result));
      if (!result.ok) process.exitCode = 1;
    } catch (e) {
      process.stdout.write(JSON.stringify({ ok: false, action: 'db-backup', error: errMsg(e) }));
      process.exitCode = 1;
    }
    return;
  }
  if (cmd === 'episode-media') {
    try {
      const raw = await readStdin();
      const cfg = JSON.parse(raw || '{}') as { dataDir?: string; itemId?: string; episodeIds?: string[]; concurrency?: number };
      const result = await episodeMediaCommand(cfg);
      process.stdout.write(JSON.stringify(result));
      if (!result.ok) process.exitCode = 1;
    } catch (e) {
      process.stdout.write(JSON.stringify({ ok: false, action: 'episode-media', error: errMsg(e) }));
      process.exitCode = 1;
    }
    return;
  }
  if (cmd === 'image-resize') {
    try {
      const raw = await readStdin();
      const cfg = JSON.parse(raw || '{}') as { dataDir?: string; sourcePath?: string; targetWidth?: number | string; cacheKey?: string; ffmpegBin?: string };
      const result = await imageResizeCommand(cfg);
      process.stdout.write(JSON.stringify(result));
      if (!result.ok) process.exitCode = 1;
    } catch (e) {
      process.stdout.write(JSON.stringify({ ok: false, action: 'image-resize', error: errMsg(e) }));
      process.exitCode = 1;
    }
    return;
  }
  if (cmd === 'omdb-test') {
    try {
      const raw = await readStdin();
      const cfg = JSON.parse(raw || '{}') as { omdbKey?: string };
      const result = await omdbTestCommand(cfg);
      process.stdout.write(JSON.stringify(result));
      if (!result.ok) process.exitCode = 1;
    } catch (e) {
      process.stdout.write(JSON.stringify({ ok: false, error: errMsg(e) }));
      process.exitCode = 1;
    }
    return;
  }
  if (cmd === 'imdb-sync') {
    const jobId = process.argv[3] || '';
    const configFile = process.argv[4] || '';
    try {
      if (!configFile) throw new Error('缺少 IMDb 同步配置文件参数');
      const raw = await fs.readFile(configFile, 'utf8');
      // 配置文件中包含 OMDb Key，读取后立即删除，避免长期留在数据目录
      await fs.unlink(configFile).catch(() => undefined);
      const cfg = JSON.parse(raw) as ImdbSyncConfig;
      cfg.jobId = jobId || cfg.jobId;
      const result = await imdbSyncCommand(cfg);
      process.stdout.write(JSON.stringify(result));
      if (!result.ok) process.exitCode = 1;
    } catch (e) {
      process.stdout.write(JSON.stringify({ ok: false, jobId, error: errMsg(e) }));
      process.exitCode = 1;
    }
    return;
  }
  if (cmd === 'tv-seasons-backfill') {
    try {
      const raw = await readStdin();
      const cfg = JSON.parse(raw || '{}') as TvSeasonsBackfillConfig;
      const result = await tvSeasonsBackfillCommand(cfg);
      process.stdout.write(JSON.stringify(result));
      if (!result.ok) process.exitCode = 1;
    } catch (e) {
      process.stdout.write(JSON.stringify({ ok: false, action: 'tv-seasons-backfill', error: errMsg(e) }));
      process.exitCode = 1;
    }
    return;
  }
  if (cmd === 'companies-backfill') {
    try {
      const raw = await readStdin();
      const cfg = JSON.parse(raw || '{}') as import('./companiesBackfill').CompaniesBackfillConfig;
      const result = await companiesBackfillCommand(cfg);
      process.stdout.write(JSON.stringify(result));
      if (!result.ok) process.exitCode = 1;
    } catch (e) {
      process.stdout.write(JSON.stringify({ ok: false, action: 'companies-backfill', error: errMsg(e) }));
      process.exitCode = 1;
    }
    return;
  }
  if (cmd === 'normalize-season-dirs') {
    try {
      const raw = await readStdin();
      const cfg = JSON.parse(raw || '{}') as import('./seasonDirs').NormalizeSeasonDirsConfig;
      const result = await normalizeSeasonDirsCommand(cfg);
      process.stdout.write(JSON.stringify(result));
      if (!result.ok) process.exitCode = 1;
    } catch (e) {
      process.stdout.write(JSON.stringify({ ok: false, action: 'normalize-season-dirs', error: errMsg(e) }));
      process.exitCode = 1;
    }
    return;
  }
  if (cmd === 'person-scrape') {
    try {
      const raw = await readStdin();
      const cfg = JSON.parse(raw || '{}') as PersonScrapeConfig;
      const result = await personScrapeCommand(cfg);
      process.stdout.write(JSON.stringify(result));
      if (!result.ok) process.exitCode = 1;
    } catch (e) {
      process.stdout.write(JSON.stringify({ ok: false, error: errMsg(e) }));
      process.exitCode = 1;
    }
    return;
  }
  if (cmd === 'person-avatar') {
    try {
      const raw = await readStdin();
      const cfg = JSON.parse(raw || '{}') as AvatarConfig;
      const result = await personAvatarCommand(cfg);
      process.stdout.write(JSON.stringify(result));
      if (!result.ok) process.exitCode = 1;
    } catch (e) {
      process.stdout.write(JSON.stringify({ ok: false, error: errMsg(e) }));
      process.exitCode = 1;
    }
    return;
  }
  if (cmd === 'media-probe') {
    try {
      const raw = await readStdin();
      const cfg = JSON.parse(raw || '{}') as MediaProbeConfig;
      const result = await mediaProbeCommand(cfg);
      process.stdout.write(JSON.stringify(result));
      if (!result.ok) process.exitCode = 1;
    } catch (e) {
      process.stdout.write(JSON.stringify({ ok: false, code: 'probe_failed', error: errMsg(e) }));
      process.exitCode = 1;
    }
    return;
  }
  if (cmd === 'playback-worker') {
    const configFile = process.argv[3] || '';
    try {
      if (!configFile) throw new Error('缺少播放工作进程配置文件参数');
      await playbackWorkerCommand(configFile);
    } catch (e) {
      process.stderr.write('playback-worker failed: ' + errMsg(e) + '\n');
      process.exitCode = 1;
    }
    return;
  }
  if (cmd === 'search') {
    try {
      const raw = await readStdin();
      const cfg = JSON.parse(raw || '{}') as SearchConfig;
      const result = searchCommand(cfg);
      process.stdout.write(JSON.stringify(result));
      if (!result.ok) process.exitCode = 1;
    } catch (e) {
      process.stdout.write(JSON.stringify({ ok: false, query: '', match: '', total: 0, items: [], episodes: [], error: errMsg(e) }));
      process.exitCode = 1;
    }
    return;
  }
  process.stderr.write('unknown command: ' + cmd + '\n');
  process.exitCode = 2;
}

void main();
