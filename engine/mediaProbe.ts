import { spawnSync } from 'node:child_process';
import { promises as fs, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { AppDb } from './db';
import { errMsg, pathExists } from './util';

export interface AudioTrackInfo {
  index: number;
  streamIndex: number;
  codec: string;
  profile: string | null;
  channels: number | null;
  channelLayout: string | null;
  language: string | null;
  title: string | null;
  default: boolean;
  bitrate: number | null;
}

export interface SubtitleTrackInfo {
  id: string;
  source: 'external' | 'embedded';
  format: string;
  language: string | null;
  title: string | null;
  fileName?: string;
  streamIndex?: number | null;
  image: boolean;
  forced: boolean;
  default: boolean;
  /** 首版仅完整转码时可烧录外挂/内嵌文本字幕（依赖 FFmpeg libass 滤镜） */
  burnable: boolean;
}

export interface VideoTrackInfo {
  codec: string;
  profile: string | null;
  level: number | null;
  pixFmt: string | null;
  bitDepth: number | null;
  width: number | null;
  height: number | null;
  hdr: boolean;
  hdrType: string | null;
  colorTransfer: string | null;
  colorPrimaries: string | null;
  frameRate: string | null;
}

export interface MediaProbeResult {
  durationMs: number;
  container: string;
  formatLong: string | null;
  video: VideoTrackInfo | null;
  audioTracks: AudioTrackInfo[];
  subtitles: SubtitleTrackInfo[];
  bitrate: number | null;
  probedBy: string;
  probedAt: string;
}

export interface MediaProbeConfig {
  dataDir: string;
  mediaKind?: string;
  mediaId?: string;
  filePath?: string;
  ffmpegBin?: string;
  force?: boolean;
}

const FFMPEG_FALLBACKS = [
  '/volume1/@appstore/CodecPack/pack/bin/ffmpeg41',
  '/usr/local/bin/ffmpeg',
  '/usr/bin/ffmpeg',
  'ffmpeg',
];

const SUBTITLE_EXTS = new Set(['.srt', '.ass', '.ssa', '.vtt', '.sub', '.idx', '.sup']);
const IMAGE_SUBTITLE_FORMATS = new Set(['sup', 'idx', 'sub', 'vobsub', 'dvdsub']);

const LANG_MAP: Record<string, string> = {
  zh: 'zh', chs: 'zh', cht: 'zh', chi: 'zh', zho: 'zh', 'zh-cn': 'zh', 'zh-tw': 'zh', 'zh-hk': 'zh',
  cmn: 'zh', yue: 'zh',
  en: 'en', eng: 'en',
  ja: 'ja', jpn: 'ja', jp: 'ja',
  ko: 'ko', kor: 'ko', kr: 'ko',
  fr: 'fr', fre: 'fr', fra: 'fr',
  de: 'de', ger: 'de', deu: 'de',
  es: 'es', spa: 'es',
  it: 'it', ita: 'it',
  ru: 'ru', rus: 'ru',
  pt: 'pt', por: 'pt',
  th: 'th', tha: 'th',
  vi: 'vi', vie: 'vi',
  ar: 'ar', ara: 'ar',
  nl: 'nl', dut: 'nl', nld: 'nl',
  pl: 'pl', pol: 'pl',
  tr: 'tr', tur: 'tr',
  sv: 'sv', swe: 'sv',
  no: 'no', nor: 'no',
  da: 'da', dan: 'da',
  fi: 'fi', fin: 'fi',
  el: 'el', gre: 'el', ell: 'el',
  he: 'he', heb: 'he',
  hi: 'hi', hin: 'hi',
  id: 'id', ind: 'id',
  ms: 'ms', may: 'ms', msa: 'ms',
  cs: 'cs', cze: 'cs', ces: 'cs',
  hu: 'hu', hun: 'hu',
  ro: 'ro', rum: 'ro', ron: 'ro',
  uk: 'uk', ukr: 'uk',
  bg: 'bg', bul: 'bg',
  hr: 'hr', hrv: 'hr',
  sr: 'sr', srp: 'sr',
  sk: 'sk', slo: 'sk', slk: 'sk',
  sl: 'sl', slv: 'sl',
};

const LANG_LABEL: Record<string, string> = {
  zh: '中文', en: 'English', ja: '日本語', ko: '한국어', fr: 'Français', de: 'Deutsch',
  es: 'Español', it: 'Italiano', ru: 'Русский', pt: 'Português', th: 'ไทย', vi: 'Tiếng Việt',
  ar: 'العربية', nl: 'Nederlands', pl: 'Polski', tr: 'Türkçe', sv: 'Svenska', no: 'Norsk',
  da: 'Dansk', fi: 'Suomi', el: 'Ελληνικά', he: 'עברית', hi: 'हिन्दी', id: 'Bahasa Indonesia',
  ms: 'Bahasa Melayu', cs: 'Čeština', hu: 'Magyar', ro: 'Română', uk: 'Українська',
  bg: 'Български', hr: 'Hrvatski', sr: 'Српски', sk: 'Slovenčina', sl: 'Slovenščina',
};

export function normalizeLanguage(raw: string | null | undefined): string | null {
  const s = String(raw || '').trim().toLowerCase().replace(/_/g, '-');
  if (!s) return null;
  if (LANG_MAP[s]) return LANG_MAP[s];
  const first = s.split('-')[0];
  return LANG_MAP[first] || (first.length === 2 || first.length === 3 ? first : null);
}

function parseProfile(text: string): string | null {
  const m = /^[^\s,(]+\s*\(([^)]+)\)/.exec(String(text || '').trim());
  if (!m) return null;
  const p = m[1].trim();
  if (!p || /^\d+$/.test(p)) return null;
  return p;
}

function parseChannels(detail: string): { channels: number | null; layout: string | null } {
  const c = /(\d+)\s+channels?\b/i.exec(detail);
  if (c) return { channels: Number(c[1]), layout: null };
  const m = /\b(mono|stereo|quad|2\.0|2\.1|3\.0|3\.1|4\.0|4\.1|5\.0|5\.1(?:\([a-z]+\))?|6\.1(?:\([a-z]+\))?|7\.1(?:\([a-z]+\))?)\b/i.exec(detail);
  if (!m) return { channels: null, layout: null };
  const layout = m[1];
  const lower = layout.toLowerCase();
  let channels = 2;
  if (lower === 'mono') channels = 1;
  else if (lower === 'quad') channels = 4;
  else if (lower.startsWith('7.1')) channels = 8;
  else if (lower.startsWith('6.1')) channels = 7;
  else if (lower.startsWith('5.')) channels = 6;
  else if (lower.startsWith('4.')) channels = 4;
  else if (lower.startsWith('3.')) channels = 3;
  else if (lower.startsWith('2.')) channels = 2;
  return { channels, layout };
}

function parsePixFmt(detail: string): string | null {
  const m = /\b(yuvj?\d{3}p(?:\d{1,2}(?:le|be)?)?|p0\d{2}(?:le|be)?|nv12|nv16|rgb\w*|bgr\w*|gray\w*)\b/i.exec(detail);
  return m ? m[1].toLowerCase() : null;
}

function bitDepthFromPixFmt(pixFmt: string | null, profile: string | null, detail: string): number | null {
  const raw = /\b(\d{2})\s*bits?\b/i.exec(detail);
  if (raw) return Number(raw[1]);
  if (pixFmt) {
    const p = /\bp0(\d{2})|(?:yuv\w*?)(10|12|16)(?:le|be)?$/.exec(pixFmt);
    if (p) {
      const n = Number(p[1] || p[2]);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  if (profile && /main\s*10/i.test(profile)) return 10;
  return 8;
}

function looksImageSubtitle(format: string, detail: string): boolean {
  const f = format.toLowerCase();
  if (IMAGE_SUBTITLE_FORMATS.has(f)) return true;
  return /\b(dvd_subtitle|dvb_subtitle|hdmv_pgs_subtitle|xsub|dvdsub|dvbsub|pgssub)\b/i.test(detail);
}

export function parseFfmpegInfo(stderr: string): Omit<MediaProbeResult, 'probedBy' | 'probedAt'> {
  const text = String(stderr || '');
  const lines = text.split(/\r?\n/);
  let container = '';
  let formatLong: string | null = null;
  let durationMs = 0;
  let bitrate: number | null = null;
  const video: VideoTrackInfo | null = null;
  let videoOut: VideoTrackInfo | null = null;
  const audioTracks: AudioTrackInfo[] = [];
  const embeddedSubs: SubtitleTrackInfo[] = [];
  let current: { kind: 'video' | 'audio' | 'subtitle'; obj: Record<string, unknown> } | null = null;
  let inMetadata = false;
  let audioIndex = 0;
  let subIndex = 0;

  for (const line of lines) {
    const input = /^Input #0,\s*(.+?),\s*from\s+'/.exec(line);
    if (input) {
      container = input[1].trim();
      continue;
    }
    const dur = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(line);
    if (dur) {
      durationMs = Math.round((Number(dur[1]) * 3600 + Number(dur[2]) * 60 + Number(dur[3])) * 1000);
      const br = /bitrate:\s*(\d+)\s*kb\/s/i.exec(line);
      if (br) bitrate = Number(br[1]);
      continue;
    }
    const sm = /^\s*Stream #0:(\d+)(?:\[[^\]]+\])?(?:\(([^)]*)\))?:\s*(Video|Audio|Subtitle):\s*(.*)$/.exec(line);
    if (sm) {
      const streamIndex = Number(sm[1]);
      const lang = sm[2] ? normalizeLanguage(sm[2]) : null;
      const kind = sm[3].toLowerCase();
      const detail = sm[4].trim();
      inMetadata = false;
      if (kind === 'video') {
        const codec = (detail.split(/[\s,(]/)[0] || '').toLowerCase();
        const profile = parseProfile(detail);
        const pixFmt = parsePixFmt(detail);
        const dim = /(\d{2,5})x(\d{2,5})/.exec(detail);
        const levelM = /\blevel\s*([0-9.]+)/i.exec(detail);
        const lower = detail.toLowerCase();
        let hdrType: string | null = null;
        if (/\bdovi\b|dolby vision/.test(lower)) hdrType = 'dolby_vision';
        else if (/smpte2084|smpte-st-2084|pq\b/.test(lower) || /mastering display metadata/.test(lower)) hdrType = 'hdr10';
        else if (/arib-std-b67|hlg\b/.test(lower)) hdrType = 'hlg';
        else if (/hdr10\+/.test(lower)) hdrType = 'hdr10plus';
        else if (/\bbt2020\b/.test(lower) && /10le|p010/.test(pixFmt || '')) hdrType = 'hdr10';
        const transferM = /\b(smpte2084|arib-std-b67|bt709|bt2020-10|bt2020-12|bt2020|gamma22|gamma28)\b/i.exec(detail);
        const primariesM = /\b(bt2020|bt709|bt601|smpte170m|smpte240m)\b/i.exec(detail);
        const fpsM = /(\d+(?:\.\d+)?)\s*fps/.exec(detail);
        videoOut = {
          codec,
          profile,
          level: levelM ? Number(levelM[1]) : null,
          pixFmt,
          bitDepth: bitDepthFromPixFmt(pixFmt, profile, detail),
          width: dim ? Number(dim[1]) : null,
          height: dim ? Number(dim[2]) : null,
          hdr: hdrType !== null,
          hdrType,
          colorTransfer: transferM ? transferM[1].toLowerCase() : null,
          colorPrimaries: primariesM ? primariesM[1].toLowerCase() : null,
          frameRate: fpsM ? fpsM[1] : null,
        };
        current = { kind: 'video', obj: {} };
      } else if (kind === 'audio') {
        const codec = (detail.split(/[\s,(]/)[0] || '').toLowerCase();
        const ch = parseChannels(detail);
        const br = /(\d+)\s*kb\/s/i.exec(detail);
        const track: AudioTrackInfo = {
          index: audioIndex++,
          streamIndex,
          codec,
          profile: parseProfile(detail),
          channels: ch.channels,
          channelLayout: ch.layout,
          language: lang,
          title: null,
          default: /\(default\)/i.test(detail),
          bitrate: br ? Number(br[1]) : null,
        };
        audioTracks.push(track);
        current = { kind: 'audio', obj: track as unknown as Record<string, unknown> };
      } else if (kind === 'subtitle') {
        const codec = (detail.split(/[\s,(]/)[0] || '').toLowerCase();
        const format = /hdmv_pgs_subtitle/.test(codec) ? 'sup' : /dvd_subtitle/.test(codec) ? 'sub' : codec;
        embeddedSubs.push({
          id: 'emb-' + subIndex++,
          source: 'embedded',
          format,
          language: lang,
          title: null,
          streamIndex,
          image: looksImageSubtitle(format, detail),
          forced: /\(forced\)/i.test(detail),
          default: /\(default\)/i.test(detail),
          burnable: false,
        });
        current = { kind: 'subtitle', obj: embeddedSubs[embeddedSubs.length - 1] as unknown as Record<string, unknown> };
      }
      continue;
    }
    if (/^\s*Metadata:\s*$/.test(line)) {
      inMetadata = true;
      continue;
    }
    if (inMetadata && current) {
      const kv = /^\s{4,}([A-Za-z0-9_ -]+)\s*:\s*(.*)$/.exec(line);
      if (kv) {
        const key = kv[1].trim().toLowerCase();
        const val = kv[2].trim();
        if (key === 'language' && (current.kind === 'audio' || current.kind === 'subtitle')) {
          current.obj.language = normalizeLanguage(val) || val || null;
        } else if (key === 'title' && (current.kind === 'audio' || current.kind === 'subtitle')) {
          if (!current.obj.title) current.obj.title = val;
        }
        continue;
      }
      if (line.trim() === '' || /^\s*(Chapter|Stream|Duration|Input|Output)/.test(line)) {
        inMetadata = false;
      }
    }
  }

  // Fallback: some older ffmpeg builds emit "Video: h264 (High), yuv420p..." without matching our stream header
  if (!videoOut) {
    const v = /Stream #0:\d+.*?: Video: ([^\r\n]+)/.exec(text);
    if (v) {
      const detail = v[1];
      const codec = (detail.split(/[\s,(]/)[0] || '').toLowerCase();
      const profile = parseProfile(detail);
      const pixFmt = parsePixFmt(detail);
      const dim = /(\d{2,5})x(\d{2,5})/.exec(detail);
      videoOut = {
        codec,
        profile,
        level: null,
        pixFmt,
        bitDepth: bitDepthFromPixFmt(pixFmt, profile, detail),
        width: dim ? Number(dim[1]) : null,
        height: dim ? Number(dim[2]) : null,
        hdr: /smpte2084|arib-std-b67|dovi|bt2020/i.test(detail),
        hdrType: /dovi/i.test(detail) ? 'dolby_vision' : /smpte2084|mastering display/i.test(detail) ? 'hdr10' : /arib-std-b67/i.test(detail) ? 'hlg' : null,
        colorTransfer: null,
        colorPrimaries: null,
        frameRate: null,
      };
    }
  }
  const longLine = /^\s+encoder\s*:\s*(.+)$/m.exec(text);
  if (longLine) formatLong = longLine[1].trim();
  void video;
  return {
    durationMs,
    container,
    formatLong,
    video: videoOut,
    audioTracks,
    subtitles: embeddedSubs,
    bitrate,
  };
}

function subtitleLanguageFromTokens(tokens: string[]): { language: string | null; title: string | null; forced: boolean } {
  let language: string | null = null;
  let forced = false;
  const rest: string[] = [];
  for (const raw of tokens) {
    const t = raw.toLowerCase();
    if (!t) continue;
    if (t === 'forced' || t === 'sdh' || t === 'cc') {
      forced = true;
      continue;
    }
    if (/^(default|zh|chi|zho|chs|cht|en|eng|ja|jpn|jp|ko|kor|fr|fre|fra|de|ger|deu|es|spa|it|ita|ru|rus|pt|por|th|tha|vi|vie|ar|ara|nl|dut|nld|pl|pol|tr|tur|sv|swe|no|nor|da|dan|fi|fin|el|gre|ell|he|heb|hi|hin|id|ind|ms|may|msa|cs|cze|ces|hu|hun|ro|rum|ron|uk|ukr|bg|bul|hr|hrv|sr|srp|sk|slo|slk|sl|slv)$/.test(t)) {
      if (!language) language = normalizeLanguage(t);
      continue;
    }
    rest.push(raw);
  }
  const title = rest.length > 0 ? rest.join(' ') : language ? LANG_LABEL[language] || language : null;
  return { language, title, forced };
}

export function discoverExternalSubtitles(filePath: string): SubtitleTrackInfo[] {
  const out: SubtitleTrackInfo[] = [];
  try {
    const dir = path.dirname(filePath);
    const base = path.basename(filePath);
    const stem = base.replace(/\.[^.]+$/, '');
    const stemLower = stem.toLowerCase();
    const names = readdirSync(dir).filter((name) => {
      const ext = path.extname(name).toLowerCase();
      if (!SUBTITLE_EXTS.has(ext)) return false;
      const subStem = name.slice(0, -ext.length);
      const low = subStem.toLowerCase();
      return low === stemLower || low.startsWith(stemLower + '.') || low.startsWith(stemLower + '_') || low.startsWith(stemLower + '-');
    });
    names.sort((a, b) => a.localeCompare(b));
    const lowerNames = new Set(names.map((n) => n.toLowerCase()));
    let idx = 0;
    for (const name of names) {
      const ext = path.extname(name).toLowerCase();
      const format = ext.replace(/^\./, '');
      // VobSub 的 .idx 配套 .sub 只列一次（列 .idx）
      if (format === 'sub' && lowerNames.has(name.slice(0, -ext.length).toLowerCase() + '.idx')) continue;
      const subStem = name.slice(0, -ext.length);
      const suffix = subStem.slice(stem.length).replace(/^[._-]+/, '');
      const tokens = suffix ? suffix.split(/[._-]+/).filter(Boolean) : [];
      const meta = subtitleLanguageFromTokens(tokens);
      const exact = subStem.toLowerCase() === stemLower;
      const image = IMAGE_SUBTITLE_FORMATS.has(format);
      const label = meta.title || (meta.language ? LANG_LABEL[meta.language] || meta.language : '字幕');
      const track: SubtitleTrackInfo = {
        id: 'ext-' + idx++,
        source: 'external',
        format,
        language: meta.language,
        title: exact && !meta.forced ? '默认字幕' : label + (meta.forced ? ' (强制)' : ''),
        fileName: name,
        image,
        forced: meta.forced,
        default: exact,
        burnable: !image,
      };
      out.push(track);
    }
    out.sort((a, b) => Number(b.default) - Number(a.default) || String(a.fileName || '').localeCompare(String(b.fileName || '')));
    // 重新分配 id 以保持稳定排序后的顺序
    out.forEach((t, i) => {
      t.id = 'ext-' + i;
    });
  } catch {
    return [];
  }
  return out;
}

function resolveFfmpeg(override?: string): string {
  const custom = String(override || '').trim();
  if (custom) return custom;
  for (const c of FFMPEG_FALLBACKS) {
    if (c === 'ffmpeg') return c;
    if (pathExistsSync(c)) return c;
  }
  return 'ffmpeg';
}

function pathExistsSync(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

export function probeFileWithFfmpeg(filePath: string, ffmpegBin: string): { ok: boolean; probe?: Omit<MediaProbeResult, 'probedBy' | 'probedAt'>; error?: string } {
  try {
    const r = spawnSync(ffmpegBin, ['-hide_banner', '-nostdin', '-i', filePath], {
      encoding: 'utf8',
      timeout: 30000,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
    });
    const text = String(r.stderr || '') + '\n' + String(r.stdout || '');
    if (!/Stream #0:/.test(text)) {
      return { ok: false, error: (String(r.stderr || '').split(/\r?\n/).slice(0, 3).join(' ').trim() || '无法解析媒体信息').slice(0, 300) };
    }
    const parsed = parseFfmpegInfo(text);
    if (!parsed.video) return { ok: false, error: '未找到视频流' };
    return { ok: true, probe: parsed };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
}

export async function mediaProbeCommand(cfg: MediaProbeConfig): Promise<{ ok: boolean; cached?: boolean; probe?: MediaProbeResult; error?: string; code?: string }> {
  try {
    const dataDir = String(cfg?.dataDir || '').trim();
    const filePath = path.resolve(String(cfg?.filePath || ''));
    const mediaKind = String(cfg?.mediaKind || '').trim();
    const mediaId = String(cfg?.mediaId || '').trim();
    if (!dataDir) return { ok: false, code: 'bad_request', error: '缺少 dataDir' };
    if (!filePath || !(await pathExists(filePath))) return { ok: false, code: 'file_missing', error: '媒体文件不存在' };
    if (!mediaKind || !mediaId) return { ok: false, code: 'bad_request', error: '缺少 mediaKind/mediaId' };
    const st = await fs.stat(filePath);
    const size = Number(st.size) || 0;
    const mtime = Math.floor(Number(st.mtimeMs) || 0);
    const realPath = await fs.realpath(filePath).catch(() => filePath);
    const db = new AppDb(dataDir);
    try {
      db.raw.exec(`
        CREATE TABLE IF NOT EXISTS media_probe (
          media_kind TEXT NOT NULL,
          media_id TEXT NOT NULL,
          file_path TEXT NOT NULL,
          file_size INTEGER,
          file_mtime INTEGER,
          probe_json TEXT NOT NULL,
          probed_at TEXT NOT NULL,
          PRIMARY KEY (media_kind, media_id)
        );
      `);
      if (!cfg.force) {
        const row = db.raw
          .prepare('SELECT file_path, file_size, file_mtime, probe_json, probed_at FROM media_probe WHERE media_kind = ? AND media_id = ?')
          .get(mediaKind, mediaId) as { file_path?: string; file_size?: number; file_mtime?: number; probe_json?: string; probed_at?: string } | undefined;
        if (row && row.file_path === realPath && Number(row.file_size) === size && Number(row.file_mtime) === mtime && row.probe_json) {
          try {
            const cached = JSON.parse(String(row.probe_json)) as MediaProbeResult;
            if (cached && cached.video && Array.isArray(cached.audioTracks)) {
              // 重新扫描外挂字幕，避免新增字幕文件不刷新
              const external = discoverExternalSubtitles(realPath);
              const embedded = cached.subtitles.filter((s) => s.source === 'embedded');
              cached.subtitles = [...external, ...embedded];
              return { ok: true, cached: true, probe: cached };
            }
          } catch {
            // ignore corrupt cache and probe again
          }
        }
      }
      const ffmpegBin = resolveFfmpeg(cfg.ffmpegBin);
      const probed = probeFileWithFfmpeg(realPath, ffmpegBin);
      if (!probed.ok || !probed.probe) return { ok: false, code: 'probe_failed', error: probed.error || '媒体探测失败' };
      const external = discoverExternalSubtitles(realPath);
      const embedded = probed.probe.subtitles.filter((s) => s.source === 'embedded');
      const durationMs = Math.max(0, Math.round(probed.probe.durationMs || 0));
      const result: MediaProbeResult = {
        ...probed.probe,
        durationMs,
        subtitles: [...external, ...embedded],
        probedBy: path.basename(ffmpegBin),
        probedAt: new Date().toISOString(),
      };
      db.raw
        .prepare(
          'INSERT OR REPLACE INTO media_probe(media_kind, media_id, file_path, file_size, file_mtime, probe_json, probed_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(mediaKind, mediaId, realPath, size, mtime, JSON.stringify(result), result.probedAt);
      return { ok: true, cached: false, probe: result };
    } finally {
      db.close();
    }
  } catch (e) {
    return { ok: false, code: 'probe_failed', error: errMsg(e) };
  }
}

/** 供播放控制面清理/按目录刷新媒体探测缓存 */
export function invalidateMediaProbeUnderDir(db: AppDb, dirPath: string): void {
  try {
    const norm = dirPath.replace(/\\/g, '/').replace(/\/+$/, '');
    const rows = db.raw.prepare('SELECT media_kind, media_id, file_path FROM media_probe').all() as Array<{ media_kind?: string; media_id?: string; file_path?: string }>;
    const del = db.raw.prepare('DELETE FROM media_probe WHERE media_kind = ? AND media_id = ?');
    for (const row of rows) {
      const fp = String(row.file_path || '').replace(/\\/g, '/');
      if (fp === norm || fp.startsWith(norm + '/')) {
        del.run(String(row.media_kind || ''), String(row.media_id || ''));
      }
    }
  } catch {
    // ignore
  }
}

export function invalidateAllMediaProbe(db: AppDb): void {
  try {
    db.raw.exec('DELETE FROM media_probe');
  } catch {
    // ignore
  }
}

export function parseFfmpegCapabilitiesOutput(encodersText: string, muxersText: string, filtersText: string): {
  h264: boolean;
  aac: boolean;
  hls: boolean;
  subtitles: boolean;
} {
  const enc = String(encodersText || '');
  const mux = String(muxersText || '');
  const filt = String(filtersText || '');
  return {
    h264: /\blibx264\b[^\n]*\(codec h264\)/i.test(enc) || /\bV\S*\s+h264\b/i.test(enc),
    aac: /^\s*A\S*\s+(?:aac|libfdk_aac)\b/im.test(enc),
    hls: /^\s*E\s+hls\b/im.test(mux),
    subtitles: /^\s*[.A-Z]{3}\s+(?:subtitles|ass)\s+/im.test(filt),
  };
}
