import { spawnSync } from 'node:child_process';
import { extLower, pathExists } from './util';

export interface MediaInfo {
  width: number | null;
  height: number | null;
  resolution: string | null;
  videoCodec: string | null;
  audioCodec: string | null;
  aspect: string | null;
  channels: number | null;
  durationSeconds: number | null;
  source: 'ffmpeg' | 'filename';
}

function channelsFromAudioLine(line: string): number | null {
  const chCount = /(\d+)\s+channels?\b/i.exec(line);
  if (chCount) return Number(chCount[1]);
  const lower = line.toLowerCase();
  if (/\bmono\b/.test(lower)) return 1;
  if (/\bstereo\b/.test(lower)) return 2;
  if (/\b7\.1\b/.test(lower)) return 8;
  if (/\b6\.1\b/.test(lower)) return 7;
  if (/\b5\.1\b/.test(lower)) return 6;
  if (/\b3\.1\b/.test(lower)) return 4;
  if (/\b4\.0\b/.test(lower)) return 4;
  if (/\b2\.1\b/.test(lower)) return 3;
  if (/\bquad\b/.test(lower)) return 4;
  return null;
}

function aspectFromVideoLine(line: string, width: number | null, height: number | null): string | null {
  const dar = /DAR\s+(\d+):(\d+)/i.exec(line);
  if (dar) {
    const a = Number(dar[1]);
    const b = Number(dar[2]);
    if (a > 0 && b > 0) return (a / b).toFixed(2);
  }
  const sar = /SAR\s+(\d+):(\d+)/i.exec(line);
  if (sar && width && height) {
    const a = Number(sar[1]);
    const b = Number(sar[2]);
    if (a > 0 && b > 0) return ((width * a) / (height * b)).toFixed(2);
  }
  if (width && height && height > 0) return (width / height).toFixed(2);
  return null;
}

function resolutionFromHeight(height: number): string {
  if (height >= 2000) return '2160p';
  if (height >= 1000) return '1080p';
  if (height >= 700) return '720p';
  if (height >= 460) return '480p';
  if (height >= 340) return '360p';
  return height + 'p';
}

function audioFromName(name: string): string {
  const n = name.toLowerCase();
  const map: Record<string, string> = {
    aac: 'AAC',
    ac3: 'AC3',
    eac3: 'EAC3',
    dts: 'DTS',
    truehd: 'TrueHD',
    flac: 'FLAC',
    opus: 'Opus',
    mp3: 'MP3',
    vorbis: 'Vorbis',
    pcm_s16le: 'PCM',
    pcm_s24le: 'PCM',
  };
  return map[n] || name.toUpperCase();
}

export async function probeMedia(filePath: string): Promise<MediaInfo> {
  const info: MediaInfo = {
    width: null,
    height: null,
    resolution: null,
    videoCodec: null,
    audioCodec: null,
    aspect: null,
    channels: null,
    durationSeconds: null,
    source: 'filename',
  };

  try {
    const r = spawnSync('/usr/bin/ffmpeg', ['-hide_banner', '-i', filePath], {
      encoding: 'utf8',
      timeout: 30000,
      env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
    });
    const text = String(r.stderr || '') + '\n' + String(r.stdout || '');
    const video = text.match(/Stream #\d+:\d+.*?: Video: ([a-zA-Z0-9_]+).*?(\d{2,5})x(\d{2,5})/s);
    if (video) {
      info.videoCodec = video[1].toLowerCase();
      info.width = Number(video[2]);
      info.height = Number(video[3]);
      info.resolution = resolutionFromHeight(info.height);
      info.source = 'ffmpeg';
    }
    const videoLine = text.match(/Stream #\d+:\d+[^\n]*?: Video: [^\n]+/);
    if (videoLine) {
      info.aspect = aspectFromVideoLine(videoLine[0], info.width, info.height);
    }
    const audioLine = text.match(/Stream #\d+:\d+[^\n]*?: Audio: [^\n]+/);
    const audio = audioLine ? audioLine[0].match(/Audio: ([a-zA-Z0-9_]+)/) : null;
    if (audio) info.audioCodec = audioFromName(audio[1]);
    if (audioLine) info.channels = channelsFromAudioLine(audioLine[0]);
    const duration = text.match(/Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/);
    if (duration) {
      info.durationSeconds = Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]);
    }
  } catch {
    // fall through to filename parsing
  }

  const base = filePath.split(/[\\/]/).pop() || filePath;
  if (!info.resolution) {
    const m = base.match(/(2160p|1080p|720p|480p|360p)/i);
    if (m) info.resolution = m[1].toLowerCase();
  }
  if (!info.audioCodec) {
    const m = base.match(/(AAC|AC3|EAC3|DTS|TrueHD|FLAC|Opus|MP3|Vorbis)/i);
    if (m) info.audioCodec = audioFromName(m[1]);
  }
  return info;
}

export async function generateFixture(filePath: string): Promise<{ ok: boolean; stderr: string }> {
  const args = [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=c=black:s=1920x1080:d=2:r=1',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=2',
    '-c:v',
    'mpeg4',
    '-q:v',
    '5',
    '-c:a',
    'aac',
    '-b:a',
    '96k',
    '-shortest',
    filePath,
  ];
  const r = spawnSync('/usr/bin/ffmpeg', args, {
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
  });
  return {
    ok: r.status === 0 && (await pathExists(filePath)),
    stderr: String(r.stderr || '') + String(r.stdout || ''),
  };
}

export function fixtureExt(file: string): string {
  return extLower(file) || '.mp4';
}
