import { spawn, spawnSync } from 'node:child_process';
import { promises as fs, closeSync, existsSync, openSync, readFileSync, readdirSync, statSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseFfmpegInfo } from './mediaProbe';
import { errMsg } from './util';

export interface PlaybackWorkerConfig {
  sessionId: string;
  sessionDir: string;
  inputPath: string;
  mode: 'remux' | 'transcode';
  startMs: number;
  durationMs: number;
  ffmpegBin: string;
  maxHeight?: number;
  segmentSeconds?: number;
  audioIndex?: number | null;
  hasAudio?: boolean;
  subtitleFile?: string | null;
  subtitleFormat?: string | null;
  videoBitrate?: string;
  audioBitrate?: string;
  maxTempBytes?: number;
  idleTimeoutSec?: number;
  ttlSec?: number;
  createdAtMs?: number;
}

interface WorkerState {
  sessionId: string;
  mode: 'remux' | 'transcode';
  videoMode: 'copy' | 'encode';
  status: 'starting' | 'running' | 'exited' | 'failed' | 'stopped';
  pid: number;
  ffmpegPid: number | null;
  startedAt: string;
  updatedAt: string;
  error: string | null;
  errorCode: string | null;
  exitCode: number | null;
  playlistReady: boolean;
  segments: number;
  output: {
    container: string;
    video: { codec: string; profile: string | null; pixFmt: string | null; bitDepth: number | null; width: number | null; height: number | null } | null;
    audio: Array<{ codec: string; profile: string | null; channels: number | null }>;
    probedAt: string;
  } | null;
}

function nowIso(): string {
  return new Date().toISOString();
}

export function buildPlaybackFfmpegArgs(cfg: PlaybackWorkerConfig): string[] {
  const maxHeight = Math.min(Math.max(Number(cfg.maxHeight) || 1080, 144), 2160);
  const segSeconds = Math.min(Math.max(Number(cfg.segmentSeconds) || 4, 2), 15);
  const audioBitrate = String(cfg.audioBitrate || '160k');
  const videoBitrate = String(cfg.videoBitrate || '4M');
  const startSec = Math.max(0, Number(cfg.startMs) || 0) / 1000;
  const audioIndex = cfg.hasAudio ? Math.max(0, Number(cfg.audioIndex ?? 0) || 0) : null;
  const args: string[] = [
    '-hide_banner',
    '-loglevel',
    'warning',
    '-nostdin',
    '-y',
    '-re',
    '-ss',
    startSec.toFixed(3),
    '-i',
    cfg.inputPath,
    '-map',
    '0:v:0',
  ];
  if (audioIndex !== null) {
    args.push('-map', '0:a:' + audioIndex);
  }
  args.push('-sn', '-dn', '-map_metadata', '-1');

  if (cfg.mode === 'remux') {
    args.push('-c:v', 'copy');
  } else {
    const maxW = Math.round((maxHeight * 16) / 9);
    let vf = `scale=w='min(${maxW},iw)':h='min(${maxHeight},ih)':force_original_aspect_ratio=decrease,pad=ceil(iw/2)*2:ceil(ih/2)*2,format=yuv420p`;
    const subFile = String(cfg.subtitleFile || '').trim();
    if (subFile) {
      const ext = path.extname(subFile).toLowerCase();
      const safeName = path.basename(subFile);
      if (ext === '.ass' || ext === '.ssa') vf += `,ass=${safeName}`;
      else vf += `,subtitles=${safeName}`;
    }
    args.push(
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '23',
      '-maxrate',
      videoBitrate,
      '-bufsize',
      videoBitrate === '4M' ? '8M' : videoBitrate,
      '-pix_fmt',
      'yuv420p',
      '-profile:v',
      'high',
      '-g',
      '48',
      '-keyint_min',
      '48',
      '-sc_threshold',
      '0',
      '-force_key_frames',
      `expr:gte(t,n_forced*${segSeconds})`,
      '-vf',
      vf,
    );
  }

  if (audioIndex !== null) {
    args.push('-c:a', 'aac', '-profile:a', 'aac_low', '-b:a', audioBitrate, '-ac', '2', '-ar', '48000');
  } else {
    args.push('-an');
  }
  args.push(
    '-f',
    'hls',
    '-hls_time',
    String(segSeconds),
    '-hls_list_size',
    '0',
    '-hls_playlist_type',
    'event',
    '-hls_segment_type',
    'mpegts',
    '-hls_segment_filename',
    'seg_%05d.ts',
    'index.m3u8',
  );
  return args;
}

function writeState(sessionDir: string, state: WorkerState): void {
  try {
    const file = path.join(sessionDir, 'state.json');
    const tmp = file + '.tmp';
    state.updatedAt = nowIso();
    writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    renameSync(tmp, file);
  } catch {
    // ignore
  }
}

function segStats(sessionDir: string): { count: number; bytes: number } {
  let count = 0;
  let bytes = 0;
  try {
    for (const name of readdirSync(sessionDir)) {
      if (!/^seg_\d+\.ts$/.test(name)) continue;
      try {
        const st = statSync(path.join(sessionDir, name));
        if (st.isFile()) {
          count++;
          bytes += st.size;
        }
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
  return { count, bytes };
}

function probeFirstSegment(cfg: PlaybackWorkerConfig, sessionDir: string): WorkerState['output'] | null {
  try {
    const seg = path.join(sessionDir, 'seg_00000.ts');
    if (!existsSync(seg)) return null;
    const r = spawnSync(cfg.ffmpegBin, ['-hide_banner', '-nostdin', '-i', seg], {
      encoding: 'utf8',
      timeout: 15000,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
    });
    const text = String(r.stderr || '') + '\n' + String(r.stdout || '');
    if (!/Stream #0:/.test(text)) return null;
    const parsed = parseFfmpegInfo(text);
    return {
      container: parsed.container,
      video: parsed.video
        ? {
            codec: parsed.video.codec,
            profile: parsed.video.profile,
            pixFmt: parsed.video.pixFmt,
            bitDepth: parsed.video.bitDepth,
            width: parsed.video.width,
            height: parsed.video.height,
          }
        : null,
      audio: parsed.audioTracks.map((a) => ({ codec: a.codec, profile: a.profile, channels: a.channels })),
      probedAt: nowIso(),
    };
  } catch {
    return null;
  }
}

function tailLog(logFile: string, maxLines = 8): string {
  try {
    const raw = readFileSync(logFile, 'utf8');
    const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-maxLines);
    return lines.join(' | ').slice(0, 500);
  } catch {
    return '';
  }
}

export async function playbackWorkerCommand(configFile: string): Promise<void> {
  let cfg: PlaybackWorkerConfig;
  try {
    cfg = JSON.parse(await fs.readFile(configFile, 'utf8')) as PlaybackWorkerConfig;
  } catch (e) {
    process.stderr.write('playback-worker: 无法读取配置 ' + errMsg(e) + '\n');
    process.exitCode = 1;
    return;
  }
  const sessionDir = path.resolve(cfg.sessionDir);
  const logFile = path.join(sessionDir, 'ffmpeg.log');
  const createdAtMs = Number(cfg.createdAtMs) || Date.now();
  const idleTimeoutMs = Math.max(2, Number(cfg.idleTimeoutSec) || 120) * 1000;
  const ttlMs = Math.max(10, Number(cfg.ttlSec) || 7200) * 1000;
  const maxTempBytes = Math.max(16 * 1024 * 1024, Number(cfg.maxTempBytes) || 2 * 1024 * 1024 * 1024);
  const state: WorkerState = {
    sessionId: cfg.sessionId,
    mode: cfg.mode,
    videoMode: cfg.mode === 'remux' ? 'copy' : 'encode',
    status: 'starting',
    pid: process.pid,
    ffmpegPid: null,
    startedAt: nowIso(),
    updatedAt: nowIso(),
    error: null,
    errorCode: null,
    exitCode: null,
    playlistReady: false,
    segments: 0,
    output: null,
  };
  writeState(sessionDir, state);

  let logFd = -1;
  try {
    logFd = openSync(logFile, 'a');
  } catch {
    logFd = -1;
  }
  const args = buildPlaybackFfmpegArgs(cfg);
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(cfg.ffmpegBin, args, {
      cwd: sessionDir,
      stdio: ['ignore', 'ignore', logFd >= 0 ? logFd : 'ignore'],
      windowsHide: true,
    });
  } catch (e) {
    if (logFd >= 0) try { closeSync(logFd); } catch { /* ignore */ }
    state.status = 'failed';
    state.error = 'FFmpeg 启动失败：' + errMsg(e);
    state.errorCode = 'transcoder_unavailable';
    writeState(sessionDir, state);
    process.exitCode = 1;
    return;
  }
  if (logFd >= 0) {
    try { closeSync(logFd); } catch { /* ignore */ }
  }
  state.ffmpegPid = child.pid ?? null;
  state.status = 'running';
  writeState(sessionDir, state);

  let finished = false;
  let stopping = false;
  let timer: NodeJS.Timeout | null = null;

  const cleanupDir = (): void => {
    try {
      process.chdir(os.tmpdir());
    } catch {
      // ignore
    }
    try {
      rmSync(sessionDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {
      // ignore
    }
  };

  const killChild = (): void => {
    if (!child || child.killed) return;
    try {
      child.kill('SIGTERM');
    } catch {
      // ignore
    }
    setTimeout(() => {
      try {
        if (!child.killed) child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }, 2000).unref();
  };

  const stopAndCleanup = (reason: string, status: WorkerState['status'], errorCode: string | null): void => {
    if (stopping) return;
    stopping = true;
    state.status = status;
    state.errorCode = errorCode;
    state.error = reason;
    writeState(sessionDir, state);
    killChild();
    // 给 FFmpeg 短暂退出时间后回收临时目录
    setTimeout(() => {
      cleanupDir();
      process.exit(0);
    }, 500).unref();
  };

  const onSignal = (): void => {
    if (finished || stopping) return;
    stopping = true;
    state.status = 'stopped';
    state.errorCode = 'stopped';
    state.error = '会话已停止';
    writeState(sessionDir, state);
    killChild();
    setTimeout(() => {
      cleanupDir();
      process.exit(0);
    }, 300).unref();
  };
  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);

  timer = setInterval(() => {
    if (finished || stopping) return;
    try {
      const now = Date.now();
      if (now - createdAtMs > ttlMs) {
        stopAndCleanup('会话已过期', 'stopped', 'session_expired');
        return;
      }
      const accessFile = path.join(sessionDir, 'access');
      let lastAccess = createdAtMs;
      try {
        lastAccess = statSync(accessFile).mtimeMs;
      } catch {
        // keep created time fallback? use now to avoid immediate kill
        lastAccess = now;
      }
      if (now - lastAccess > idleTimeoutMs) {
        stopAndCleanup('空闲超时已回收', 'stopped', 'idle_timeout');
        return;
      }
      const st = segStats(sessionDir);
      if (st.bytes > maxTempBytes) {
        stopAndCleanup('临时分片超过上限', 'failed', 'temp_limit_exceeded');
        return;
      }
      const playlist = path.join(sessionDir, 'index.m3u8');
      if (existsSync(playlist)) {
        state.playlistReady = true;
        state.segments = st.count;
        if (!state.output) {
          const out = probeFirstSegment(cfg, sessionDir);
          if (out) state.output = out;
        }
        writeState(sessionDir, state);
      }
    } catch {
      // ignore monitor errors
    }
  }, 1000);
  timer.unref?.();

  child.on('error', (e) => {
    if (finished) return;
    finished = true;
    if (timer) clearInterval(timer);
    state.status = 'failed';
    state.errorCode = 'transcoder_unavailable';
    state.error = 'FFmpeg 启动失败：' + errMsg(e);
    writeState(sessionDir, state);
    process.exit(1);
  });

  child.on('exit', (code, signal) => {
    if (finished) return;
    finished = true;
    if (timer) clearInterval(timer);
    if (stopping) {
      cleanupDir();
      process.exit(0);
      return;
    }
    const st = segStats(sessionDir);
    state.exitCode = code;
    state.segments = st.count;
    state.playlistReady = existsSync(path.join(sessionDir, 'index.m3u8'));
    if (!state.output) {
      const out = probeFirstSegment(cfg, sessionDir);
      if (out) state.output = out;
    }
    if (code === 0 && state.playlistReady) {
      state.status = 'exited';
      state.error = null;
      state.errorCode = null;
    } else {
      state.status = 'failed';
      state.errorCode = 'transcode_failed';
      const msg = tailLog(logFile);
      state.error = (signal ? 'FFmpeg 被信号终止 ' + signal : 'FFmpeg 退出码 ' + code) + (msg ? '：' + msg : '');
    }
    writeState(sessionDir, state);
    // 工作进程退出，状态保留供会话接口读取
    process.exit(state.status === 'exited' ? 0 : 1);
  });
}
