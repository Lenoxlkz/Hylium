import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import yts from 'yt-search';
import { Innertube, ClientType, Platform } from 'youtubei.js';

const execFileAsync = promisify(execFile);

/**
 * youtubei.js v18 ships a throwing stub for Platform.shim.eval.
 * Register a restricted node:vm sandbox (no process/fs/require/fetch, bounded timeout)
 * so YouTube `n`-parameter and `signature_cipher` URL deciphering works natively on Node.
 */
let jsEvaluatorReady = false;
function ensureYouTubeJsEvaluator(): void {
  if (jsEvaluatorReady) return;
  jsEvaluatorReady = true;

  Platform.shim.eval = async (data: { output?: string }, env: Record<string, unknown>) => {
    const rawOutput = String(data?.output || '');
    if (!rawOutput) {
      throw new Error('Script vacío del reproductor de YouTube.');
    }

    const argsCall = `process(${JSON.stringify(env?.n ?? '')}, ${JSON.stringify(
      env?.sp ?? ''
    )}, ${JSON.stringify(env?.sig ?? '')})`;

    // youtubei.js v18 appends `return process(...)` at the end of `data.output`.
    const wrapped = /\breturn\s+process\s*\(/.test(rawOutput)
      ? `(function() {\n${rawOutput}\n})();`
      : `(function() {\n${rawOutput}\nreturn typeof process === "function" ? ${argsCall} : {};\n})();`;

    const sandbox: Record<string, unknown> = {
      URL,
      URLSearchParams,
      encodeURI,
      decodeURI,
      encodeURIComponent,
      decodeURIComponent,
      TextEncoder,
      TextDecoder,
      atob: globalThis.atob,
      btoa: globalThis.btoa,
      Date,
      Math,
      RegExp,
      JSON,
      Object,
      Array,
      String,
      Number,
      Boolean,
      Error,
      TypeError,
      RangeError,
      SyntaxError,
      parseInt,
      parseFloat,
      isNaN,
      isFinite,
      Map,
      Set,
      WeakMap,
      WeakSet,
      Symbol,
      ArrayBuffer,
      DataView,
      Uint8Array,
      Uint16Array,
      Uint32Array,
      Int8Array,
      Int16Array,
      Int32Array,
      Float32Array,
      Float64Array,
      console: { log() {}, warn() {}, error() {}, info() {} },
    };

    const result = vm.runInNewContext(wrapped, sandbox, { timeout: 3000 });
    return result;
  };
}

ensureYouTubeJsEvaluator();

const ALLOWED_YT_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtu.be',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);

const ALLOWED_THUMB_SUFFIXES = ['.ytimg.com', '.ggpht.com', '.googleusercontent.com'];
const VIDEO_ID_REGEX = /^[A-Za-z0-9_-]{11}$/;

const MAX_VIDEO_SECONDS = Math.max(60, Number(process.env.YT_MAX_VIDEO_SECONDS) || 900); // 15 min
const MAX_AUDIO_SECONDS = Math.max(60, Number(process.env.YT_MAX_AUDIO_SECONDS) || 1500); // 25 min
const MAX_MEDIA_MB = Math.max(10, Math.min(95, Number(process.env.YT_MAX_MEDIA_MB) || 55));
const MAX_MEDIA_BYTES = MAX_MEDIA_MB * 1024 * 1024;

export interface YouTubeSearchItem {
  videoId: string;
  url: string;
  title: string;
  author: string;
  durationSeconds: number;
  timestamp: string;
  views: number;
  thumbnailUrl: string;
}

export interface DownloadedVideoMedia {
  kind: 'video';
  meta: YouTubeSearchItem;
  buffer: Buffer;
  mimetype: 'video/mp4';
  seconds: number;
  width: number;
  height: number;
  jpegThumbnail?: Buffer;
  engine: 'yt-dlp' | 'innertube';
}

export interface DownloadedVoiceMedia {
  kind: 'voice';
  meta: YouTubeSearchItem;
  buffer: Buffer;
  mimetype: 'audio/ogg; codecs=opus';
  ptt: true;
  seconds: number;
  waveform?: Uint8Array;
  engine: 'yt-dlp' | 'innertube';
}

export interface MediaCapabilities {
  ffmpeg: boolean;
  ffprobe: boolean;
  ytDlp: boolean;
}

let cachedCaps: { at: number; caps: MediaCapabilities } | null = null;

async function checkBinary(cmd: string, arg: string = '-version'): Promise<boolean> {
  try {
    await execFileAsync(cmd, [arg], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

export async function getMediaCapabilities(): Promise<MediaCapabilities> {
  if (cachedCaps && Date.now() - cachedCaps.at < 30_000) {
    return cachedCaps.caps;
  }
  const ytDlpBin = getYtDlpBinary();
  const [ffmpeg, ffprobe, ytDlp] = await Promise.all([
    checkBinary('ffmpeg', '-version'),
    checkBinary('ffprobe', '-version'),
    checkBinary(ytDlpBin, '--version'),
  ]);
  const caps = { ffmpeg, ffprobe, ytDlp };
  cachedCaps = { at: Date.now(), caps };
  return caps;
}

function getYtDlpBinary(): string {
  const configured = process.env.YT_DLP_PATH?.trim();
  if (configured && !/[;&|`$<>]/.test(configured)) {
    return configured;
  }
  return 'yt-dlp';
}

function getValidatedCookiesPath(): string | null {
  const raw = process.env.YT_COOKIES_PATH?.trim();
  if (!raw) return null;
  // Ignore raw Authorization/header strings mistakenly pasted into YT_COOKIES_PATH
  if (raw.includes('\n') || raw.includes(';')) return null;
  const resolved = path.resolve(process.cwd(), raw);
  if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
    return resolved;
  }
  return null;
}

interface ParsedCookieInfo {
  header: string | null;
  rawNetscape: string | null;
  source: 'YT_COOKIES_B64' | 'YT_COOKIES' | 'YT_COOKIES_PATH' | 'none';
  looksLikeHashOnly: boolean;
  hasSessionCookies: boolean;
  hasSapisid: boolean;
}

function normalizeEscapedNewlines(raw: string): string {
  const trimmed = raw.trim();
  // Support env values pasted with literal "\n" or "\t" escapes
  if (!trimmed.includes('\n') && (trimmed.includes('\\n') || trimmed.includes('\\t'))) {
    return trimmed.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n').replace(/\\t/g, '\t');
  }
  return trimmed;
}

function maybeDecodeBase64CookiePayload(raw: string): string | null {
  const compact = raw.replace(/\s+/g, '');
  if (compact.length < 40 || compact.includes(';') || compact.includes('=')) {
    // Base64 often ends with "=" padding only; reject cookie headers that have "=" in the middle
    const eqIndex = compact.indexOf('=');
    if (compact.includes(';') || (eqIndex !== -1 && eqIndex < compact.length - 2)) {
      return null;
    }
  }
  if (!/^[A-Za-z0-9+/=_-]+$/.test(compact)) return null;
  try {
    const normalized = compact.replace(/-/g, '+').replace(/_/g, '/');
    const decoded = Buffer.from(normalized, 'base64').toString('utf8').trim();
    if (
      decoded.includes('# Netscape') ||
      decoded.includes('youtube.com\t') ||
      /(?:^|;\s*)(?:SAPISID|SID|__Secure-3PSID|__Secure-3PAPISID|LOGIN_INFO)=/i.test(decoded)
    ) {
      return decoded;
    }
  } catch {
    return null;
  }
  return null;
}

function parseNetscapeCookiesToHeader(content: string): string {
  const pairs: string[] = [];
  const seen = new Set<string>();
  const nowSec = Math.floor(Date.now() / 1000);

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || (line.startsWith('#') && !line.startsWith('#HttpOnly_'))) continue;
    const clean = line.startsWith('#HttpOnly_') ? line.slice('#HttpOnly_'.length) : line;
    const parts = clean.split('\t');
    if (parts.length < 7) continue;

    const domain = parts[0].toLowerCase();
    if (!domain.includes('youtube.com') && !domain.includes('google.com')) continue;

    const expires = Number(parts[4] || 0);
    if (expires > 0 && expires < nowSec) continue;

    const name = parts[5].trim();
    const value = parts[6].trim();
    if (!name || !value || /[\r\n\t]/.test(name) || /[\r\n\t]/.test(value) || seen.has(name)) {
      continue;
    }

    seen.add(name);
    pairs.push(`${name}=${value}`);
  }

  return pairs.join('; ');
}

function parseCookieHeaderValue(header: string, name: string): string | null {
  const parts = header.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) {
      return part.slice(idx + 1).trim() || null;
    }
  }
  return null;
}

function ensureSapisidForInnertube(cookieHeader: string): string {
  if (parseCookieHeaderValue(cookieHeader, 'SAPISID')) return cookieHeader;
  const fallback =
    parseCookieHeaderValue(cookieHeader, '__Secure-1PAPISID') ||
    parseCookieHeaderValue(cookieHeader, '__Secure-3PAPISID') ||
    parseCookieHeaderValue(cookieHeader, 'APISID');
  if (fallback) {
    return `${cookieHeader}; SAPISID=${fallback}`;
  }
  return cookieHeader;
}

function analyzeParsedCookie(
  rawText: string,
  source: 'YT_COOKIES_B64' | 'YT_COOKIES' | 'YT_COOKIES_PATH'
): ParsedCookieInfo {
  const text = normalizeEscapedNewlines(rawText);
  const checkHashOnly = (val: string) =>
    /^(?:SAPISID(?:1P|3P)?HASH)\b/i.test(val.trim()) && !val.includes(';');

  if (!text) {
    return {
      header: null,
      rawNetscape: null,
      source,
      looksLikeHashOnly: false,
      hasSessionCookies: false,
      hasSapisid: false,
    };
  }

  if (checkHashOnly(text)) {
    return {
      header: null,
      rawNetscape: null,
      source,
      looksLikeHashOnly: true,
      hasSessionCookies: false,
      hasSapisid: false,
    };
  }

  const netscapeHeader = parseNetscapeCookiesToHeader(text);
  const isNetscape = Boolean(netscapeHeader);
  const header = (isNetscape ? netscapeHeader : text.replace(/^cookie:\s*/i, '').trim()) || null;
  const hasSessionCookies = Boolean(
    header &&
      /(?:^|;\s*)(?:SAPISID|SID|__Secure-1PSID|__Secure-3PSID|__Secure-1PAPISID|__Secure-3PAPISID)=/i.test(
        header
      )
  );
  const hasSapisid = Boolean(
    header &&
      /(?:^|;\s*)(?:SAPISID|__Secure-1PAPISID|__Secure-3PAPISID)=/i.test(header)
  );

  return {
    header,
    rawNetscape: isNetscape ? text : null,
    source,
    looksLikeHashOnly: false,
    hasSessionCookies,
    hasSapisid,
  };
}

function loadYouTubeCookies(): ParsedCookieInfo {
  const rawB64Env = process.env.YT_COOKIES_B64?.trim() || '';
  const rawHeaderEnv = process.env.YT_COOKIES?.trim() || '';
  const rawPathEnv = process.env.YT_COOKIES_PATH?.trim() || '';

  if (rawB64Env) {
    const decoded = maybeDecodeBase64CookiePayload(rawB64Env);
    if (decoded) {
      return analyzeParsedCookie(decoded, 'YT_COOKIES_B64');
    }
    return analyzeParsedCookie(rawB64Env, 'YT_COOKIES_B64');
  }

  if (rawHeaderEnv) {
    const decoded = maybeDecodeBase64CookiePayload(rawHeaderEnv);
    if (decoded) {
      return analyzeParsedCookie(decoded, 'YT_COOKIES');
    }
    return analyzeParsedCookie(rawHeaderEnv, 'YT_COOKIES');
  }

  if (rawPathEnv) {
    const cookiesFile = getValidatedCookiesPath();
    if (cookiesFile) {
      try {
        const content = fs.readFileSync(cookiesFile, 'utf8');
        return analyzeParsedCookie(content, 'YT_COOKIES_PATH');
      } catch {
        return {
          header: null,
          rawNetscape: null,
          source: 'YT_COOKIES_PATH',
          looksLikeHashOnly: false,
          hasSessionCookies: false,
          hasSapisid: false,
        };
      }
    }
    // Fall back to analyzing raw text in case the user pasted cookies directly into YT_COOKIES_PATH
    const decoded = maybeDecodeBase64CookiePayload(rawPathEnv);
    if (decoded) {
      return analyzeParsedCookie(decoded, 'YT_COOKIES_PATH');
    }
    if (
      /^(?:SAPISID(?:1P|3P)?HASH)\b/i.test(rawPathEnv) ||
      rawPathEnv.includes(';') ||
      rawPathEnv.includes('\t')
    ) {
      return analyzeParsedCookie(rawPathEnv, 'YT_COOKIES_PATH');
    }
  }

  return {
    header: null,
    rawNetscape: null,
    source: 'none',
    looksLikeHashOnly: false,
    hasSessionCookies: false,
    hasSapisid: false,
  };
}

function writeTempNetscapeCookies(jobDir: string, cookieInfo: ParsedCookieInfo): string | null {
  if (!cookieInfo.header && !cookieInfo.rawNetscape) return null;
  const outPath = path.join(jobDir, 'cookies.tmp.txt');

  if (cookieInfo.rawNetscape) {
    const cleanLines = ['# Netscape HTTP Cookie File'];
    for (const rawLine of cookieInfo.rawNetscape.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || (line.startsWith('#') && !line.startsWith('#HttpOnly_'))) continue;
      const clean = line.startsWith('#HttpOnly_') ? line.slice('#HttpOnly_'.length) : line;
      const parts = clean.split('\t');
      if (parts.length < 7) continue;
      const domain = parts[0].toLowerCase();
      if (!domain.includes('youtube.com') && !domain.includes('google.com')) continue;
      cleanLines.push(rawLine.trim());
    }
    fs.writeFileSync(outPath, cleanLines.join('\n') + '\n', { mode: 0o600 });
    return outPath;
  }

  const expires = Math.floor(Date.now() / 1000) + 86_400;
  const lines = ['# Netscape HTTP Cookie File'];
  for (const chunk of (cookieInfo.header || '').split(';')) {
    const eq = chunk.indexOf('=');
    if (eq === -1) continue;
    const name = chunk.slice(0, eq).trim();
    const value = chunk.slice(eq + 1).trim();
    if (!name || !value || /[\r\n\t]/.test(name) || /[\r\n\t]/.test(value)) continue;
    lines.push(`.youtube.com\tTRUE\t/\tTRUE\t${expires}\t${name}\t${value}`);
  }
  fs.writeFileSync(outPath, lines.join('\n') + '\n', { mode: 0o600 });
  return outPath;
}

function hasPlayableUrl(fmt: any): boolean {
  return Boolean(fmt && (fmt.url || fmt.signature_cipher || fmt.cipher));
}

async function safeDecipherFormat(fmt: any, player: any): Promise<string | null> {
  if (!hasPlayableUrl(fmt)) return null;
  ensureYouTubeJsEvaluator();
  if (typeof fmt.decipher === 'function') {
    try {
      const resolved = await fmt.decipher(player);
      if (typeof resolved === 'string' && /^https?:\/\//i.test(resolved)) {
        return resolved;
      }
    } catch (err: any) {
      console.warn('[YouTube] decipher fallo:', err?.message || err);
      if (typeof fmt.url === 'string' && /^https?:\/\//i.test(fmt.url)) {
        return fmt.url;
      }
      return null;
    }
  }
  return typeof fmt.url === 'string' && /^https?:\/\//i.test(fmt.url) ? fmt.url : null;
}

/**
 * Extracts and strictly validates an 11-character YouTube video ID from a YouTube URL.
 * Rejects non-YouTube URLs to prevent SSRF.
 */
export function extractYouTubeVideoId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (/^https?:\/\//i.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return null;
    }

    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_YT_HOSTS.has(host)) {
      throw new Error('Solo se permiten enlaces oficiales de YouTube (youtube.com o youtu.be).');
    }

    let id: string | null = null;
    if (host.includes('youtu.be')) {
      const seg = parsed.pathname.split('/').filter(Boolean)[0] || '';
      id = seg;
    } else {
      const vParam = parsed.searchParams.get('v');
      if (vParam) {
        id = vParam;
      } else {
        const parts = parsed.pathname.split('/').filter(Boolean);
        // Handle /shorts/<id>, /live/<id>, /embed/<id>
        if (parts.length >= 2 && ['shorts', 'live', 'embed', 'v'].includes(parts[0])) {
          id = parts[1];
        }
      }
    }

    if (!id || !VIDEO_ID_REGEX.test(id)) {
      throw new Error('No se encontró un ID de video válido en el enlace de YouTube.');
    }
    return id;
  }

  return null;
}

function formatDurationClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }
  return `${m}:${String(sec).padStart(2, '0')}`;
}

export async function searchYouTube(query: string, limit: number = 5): Promise<YouTubeSearchItem[]> {
  const clean = query.trim();
  if (!clean) {
    throw new Error('Escribe el nombre del video o canción que deseas buscar.');
  }
  if (clean.length > 200) {
    throw new Error('La búsqueda es demasiado larga (máximo 200 caracteres).');
  }

  const res = await yts(clean);
  const videos = (res?.videos || [])
    .filter((v: { videoId?: string; liveNow?: boolean }) => Boolean(v.videoId) && !v.liveNow)
    .slice(0, limit);

  return videos.map((v: any) => ({
    videoId: v.videoId,
    url: `https://www.youtube.com/watch?v=${v.videoId}`,
    title: v.title || 'Video de YouTube',
    author: v.author?.name || 'YouTube',
    durationSeconds: Number(v.seconds || v.duration?.seconds || 0),
    timestamp: v.timestamp || v.duration?.timestamp || formatDurationClock(Number(v.seconds || 0)),
    views: Number(v.views || 0),
    thumbnailUrl: v.thumbnail || v.image || `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
  }));
}

export async function resolveYouTubeTarget(queryOrUrl: string): Promise<YouTubeSearchItem> {
  const trimmed = queryOrUrl.trim();
  if (!trimmed) {
    throw new Error('Debes indicar un enlace de YouTube o un término de búsqueda.');
  }

  const directId = extractYouTubeVideoId(trimmed);
  if (directId) {
    const canonicalUrl = `https://www.youtube.com/watch?v=${directId}`;
    try {
      const meta = await yts({ videoId: directId });
      if (meta && meta.videoId) {
        return {
          videoId: meta.videoId,
          url: canonicalUrl,
          title: meta.title || 'Video de YouTube',
          author: meta.author?.name || 'YouTube',
          durationSeconds: Number(meta.seconds || meta.duration?.seconds || 0),
          timestamp: meta.timestamp || formatDurationClock(Number(meta.seconds || 0)),
          views: Number(meta.views || 0),
          thumbnailUrl:
            meta.thumbnail || meta.image || `https://i.ytimg.com/vi/${directId}/hqdefault.jpg`,
        };
      }
    } catch {
      // Fall back to minimal metadata if yts videoId lookup is rate-limited
    }

    return {
      videoId: directId,
      url: canonicalUrl,
      title: `YouTube (${directId})`,
      author: 'YouTube',
      durationSeconds: 0,
      timestamp: '0:00',
      views: 0,
      thumbnailUrl: `https://i.ytimg.com/vi/${directId}/hqdefault.jpg`,
    };
  }

  const results = await searchYouTube(trimmed, 1);
  if (results.length === 0) {
    throw new Error(`No encontré resultados en YouTube para "${trimmed}".`);
  }
  return results[0];
}

async function fetchSafeThumbnail(url?: string): Promise<Buffer | undefined> {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return undefined;
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_THUMB_SUFFIXES.some((s) => host.endsWith(s))) return undefined;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(parsed.toString(), { signal: controller.signal });
      if (!res.ok) return undefined;
      const arr = await res.arrayBuffer();
      const buf = Buffer.from(arr);
      return buf.length > 0 && buf.length < 2 * 1024 * 1024 ? buf : undefined;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return undefined;
  }
}

async function probeMediaInfo(filePath: string): Promise<{
  durationSeconds: number;
  width: number;
  height: number;
  videoCodec: string;
  audioCodec: string;
}> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        filePath,
      ],
      { timeout: 10_000 }
    );
    const parsed = JSON.parse(stdout || '{}');
    const streams: any[] = Array.isArray(parsed.streams) ? parsed.streams : [];
    const vStream = streams.find((s) => s.codec_type === 'video');
    const aStream = streams.find((s) => s.codec_type === 'audio');
    const duration = Number(parsed?.format?.duration || vStream?.duration || aStream?.duration || 0);
    return {
      durationSeconds: Number.isFinite(duration) ? Math.max(1, Math.round(duration)) : 0,
      width: Number(vStream?.width || 0),
      height: Number(vStream?.height || 0),
      videoCodec: String(vStream?.codec_name || '').toLowerCase(),
      audioCodec: String(aStream?.codec_name || '').toLowerCase(),
    };
  } catch {
    return {
      durationSeconds: 0,
      width: 0,
      height: 0,
      videoCodec: '',
      audioCodec: '',
    };
  }
}

async function computeAudioWaveform(audioFilePath: string): Promise<Uint8Array | undefined> {
  try {
    const { stdout } = await execFileAsync(
      'ffmpeg',
      ['-i', audioFilePath, '-ac', '1', '-ar', '2000', '-f', 's16le', 'pipe:1'],
      { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024, timeout: 15_000 }
    );
    const totalSamples = Math.floor(stdout.length / 2);
    if (totalSamples < 64) return undefined;

    const samplesCount = 64;
    const blockSize = Math.max(1, Math.floor(totalSamples / samplesCount));
    const filtered: number[] = [];
    for (let i = 0; i < samplesCount; i++) {
      const start = i * blockSize;
      let sum = 0;
      let count = 0;
      for (let j = 0; j < blockSize && start + j < totalSamples; j++) {
        sum += Math.abs(stdout.readInt16LE((start + j) * 2));
        count++;
      }
      filtered.push(count > 0 ? sum / count : 0);
    }

    const maxPeak = Math.max(...filtered, 1);
    return new Uint8Array(filtered.map((n) => Math.min(100, Math.max(2, Math.round((n / maxPeak) * 100)))));
  } catch {
    return undefined;
  }
}

async function extractVideoFrameJpeg(mp4Path: string, thumbPath: string): Promise<Buffer | undefined> {
  try {
    await execFileAsync(
      'ffmpeg',
      ['-y', '-ss', '1', '-i', mp4Path, '-vframes', '1', '-vf', 'scale=320:-1', '-q:v', '6', thumbPath],
      { timeout: 10_000 }
    );
    if (fs.existsSync(thumbPath)) {
      return fs.readFileSync(thumbPath);
    }
  } catch {
    // Ignore frame extraction failure
  }
  return undefined;
}

function getUserAgentForClient(clientType?: ClientType): string {
  if (clientType === ClientType.IOS) {
    return 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
  }
  if (clientType === ClientType.WEB || clientType === ClientType.TV) {
    return 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  }
  return 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
}

async function downloadStreamToFile(
  url: string,
  outPath: string,
  maxBytes: number,
  clientType?: ClientType
): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90_000);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': getUserAgentForClient(clientType),
        Accept: '*/*',
      },
    });
    if (!res.ok || !res.body) {
      throw new Error(`HTTP ${res.status} descargando stream de medios`);
    }

    const contentLen = Number(res.headers.get('content-length') || 0);
    if (contentLen > maxBytes) {
      throw new Error(
        `El archivo supera el límite permitido para WhatsApp (${MAX_MEDIA_MB} MB).`
      );
    }

    const writer = fs.createWriteStream(outPath);
    let total = 0;
    const reader = res.body.getReader();

    await new Promise<void>((resolve, reject) => {
      writer.on('error', reject);
      writer.on('finish', resolve);

      (async () => {
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) {
              writer.end();
              break;
            }
            if (value) {
              total += value.byteLength;
              if (total > maxBytes) {
                writer.destroy();
                reader.cancel().catch(() => {});
                reject(
                  new Error(
                    `El archivo supera el límite máximo configurado (${MAX_MEDIA_MB} MB).`
                  )
                );
                return;
              }
              if (!writer.write(Buffer.from(value))) {
                await new Promise<void>((r) => writer.once('drain', r));
              }
            }
          }
        } catch (err) {
          writer.destroy();
          reject(err);
        }
      })();
    });
  } finally {
    clearTimeout(timer);
  }
}

async function runWithInnertubeClients<T>(
  videoId: string,
  handler: (yt: Innertube, info: any, clientType: ClientType) => Promise<T | null>
): Promise<T> {
  ensureYouTubeJsEvaluator();
  const cookieInfo = loadYouTubeCookies();
  const cookie = cookieInfo.header ? ensureSapisidForInnertube(cookieInfo.header) : undefined;
  console.log(
    `[YouTube] init videoId=${videoId} cookieSource=${cookieInfo.source} hasSession=${cookieInfo.hasSessionCookies} hasSapisid=${cookieInfo.hasSapisid}`
  );

  const clients: ClientType[] = cookie
    ? [
        ClientType.WEB,
        ClientType.TV,
        ClientType.MWEB,
        ClientType.ANDROID_VR,
        ClientType.IOS,
        ClientType.ANDROID,
      ]
    : [
        ClientType.ANDROID_VR,
        ClientType.TV,
        ClientType.IOS,
        ClientType.ANDROID,
        ClientType.MWEB,
        ClientType.WEB,
      ];

  let lastError = 'No se pudo obtener información del video en YouTube.';
  let sawUnplayableFormatList = false;
  let sawCompatibleCandidate = false;

  for (const clientType of clients) {
    try {
      const useCookie =
        Boolean(cookie) &&
        (clientType === ClientType.WEB ||
          clientType === ClientType.MWEB ||
          clientType === ClientType.TV);
      const yt = await Innertube.create({
        client_type: clientType,
        generate_session_locally: true,
        ...(useCookie ? { cookie } : {}),
      });
      const info = await yt.getBasicInfo(videoId);
      const status = info.playability_status?.status;
      if (status && status !== 'OK') {
        lastError = info.playability_status?.reason || `YouTube devolvió estado: ${status}`;
        console.warn(`[YouTube] client=${clientType} status=${status} reason=${lastError}`);
        continue;
      }

      const formats: any[] = info.streaming_data?.formats || [];
      const adaptive: any[] = info.streaming_data?.adaptive_formats || [];
      const allFormats = [...formats, ...adaptive];
      if (allFormats.length === 0) {
        console.warn(`[YouTube] client=${clientType} sin streaming_data`);
        continue;
      }

      const playable = allFormats.filter(hasPlayableUrl);
      console.log(
        `[YouTube] client=${clientType} status=OK combined=${formats.length} adaptive=${adaptive.length} playable=${playable.length}`
      );
      if (playable.length === 0) {
        sawUnplayableFormatList = true;
        continue;
      }

      sawCompatibleCandidate = true;
      const result = await handler(yt, info, clientType);
      if (result !== null) {
        return result;
      }
      console.warn(`[YouTube] client=${clientType} no devolvió un archivo descargable`);
    } catch (err: any) {
      lastError = err?.message || lastError;
      console.warn(`[YouTube] client=${clientType} error=${lastError}`);
    }
  }

  if (sawUnplayableFormatList && !sawCompatibleCandidate) {
    throw new Error(
      'YouTube devolvió formatos protegidos sin URL directa (requiere yt-dlp o cookies de sesión válidas de www.youtube.com).'
    );
  }

  if (sawCompatibleCandidate) {
    throw new Error(
      'YouTube devolvió formatos que no se pudieron descifrar o descargar desde este servidor. Instala yt-dlp o exporta cookies frescas desde www.youtube.com (no solo LOGIN_INFO).'
    );
  }

  throw new Error(lastError);
}

async function runYtDlpDownload(
  videoUrl: string,
  jobDir: string,
  mode: 'video' | 'audio'
): Promise<string> {
  const bin = getYtDlpBinary();
  let cookiesPath = getValidatedCookiesPath();
  if (!cookiesPath) {
    const cookieInfo = loadYouTubeCookies();
    cookiesPath = writeTempNetscapeCookies(jobDir, cookieInfo);
  }
  const outputTemplate = path.join(jobDir, 'source.%(ext)s');

  const args: string[] = [
    '--no-playlist',
    '--no-warnings',
    '--restrict-filenames',
    '--max-filesize',
    `${MAX_MEDIA_MB}M`,
    '-o',
    outputTemplate,
  ];

  if (cookiesPath) {
    args.push('--cookies', cookiesPath);
  }

  if (mode === 'video') {
    args.push(
      '-f',
      'bestvideo[vcodec^=avc1][height<=720][ext=mp4]+bestaudio[acodec^=mp4a]/best[vcodec^=avc1][height<=720][ext=mp4]/best[height<=480][ext=mp4]/best[height<=720]',
      '--merge-output-format',
      'mp4'
    );
  } else {
    args.push('-f', 'bestaudio[ext=m4a]/bestaudio/best');
  }

  args.push('--', videoUrl);

  await execFileAsync(bin, args, { timeout: 110_000, maxBuffer: 4 * 1024 * 1024 });

  const files = fs
    .readdirSync(jobDir)
    .filter((f) => f.startsWith('source.') && !f.endsWith('.part') && !f.endsWith('.ytdl'));
  if (files.length === 0) {
    throw new Error('yt-dlp terminó sin generar archivo descargado.');
  }
  return path.join(jobDir, files[0]);
}

function buildFriendlyDownloadError(rawMessage: string, caps: MediaCapabilities): string {
  const msg = rawMessage || 'Error descargando medio de YouTube.';
  const cookieInfo = loadYouTubeCookies();

  if (cookieInfo.looksLikeHashOnly) {
    return (
      'El valor configurado en `YT_COOKIES` / `YT_COOKIES_PATH` parece ser un header `SAPISIDHASH`, no cookies reales. ' +
      'Usa el convertidor de `cookies.txt` en la pestaña *Ajustes* del panel para generar una sola línea `YT_COOKIES` o `YT_COOKIES_B64` lista para Altare.'
    );
  }

  if (cookieInfo.source !== 'none' && cookieInfo.header && !cookieInfo.hasSessionCookies) {
    return (
      'Las cookies configuradas parecen incompletas (por ejemplo solo `LOGIN_INFO` o cookies sin sesión). ' +
      'Exporta las cookies completas desde *www.youtube.com* en escritorio (incluyendo `SAPISID` / `__Secure-3PAPISID`, `SID` / `__Secure-3PSID` y `LOGIN_INFO`).'
    );
  }

  if (
    msg.includes('No valid URL to decipher') ||
    msg.includes('formatos protegidos sin URL directa') ||
    msg.includes('no se pudieron descifrar o descargar')
  ) {
    return (
      'YouTube no entregó una URL descargable para este servidor (suele ocurrir cuando falta `yt-dlp` o las cookies son parciales/expiradas). ' +
      'Exporta `cookies.txt` desde *www.youtube.com* y pégalo en `YT_COOKIES_B64` (usando el convertidor de la pestaña *Ajustes*), o instala `yt-dlp`.'
    );
  }

  if (msg.includes('Sign in to confirm') || msg.includes('LOGIN_REQUIRED') || msg.includes('bot')) {
    if (!caps.ytDlp) {
      return (
        'YouTube bloqueó la petición desde esta IP como verificación anti-bot. ' +
        'Exporta tus cookies desde *www.youtube.com* (con `SAPISID`, `SID` y `LOGIN_INFO`), conviértelas en *Ajustes* a `YT_COOKIES_B64` para Altare, o ejecuta el bot en Termux con `pkg install -y ffmpeg yt-dlp`.'
      );
    }
    return (
      'YouTube solicitó verificación anti-bot para esta IP. Verifica que `YT_COOKIES_B64`, `YT_COOKIES` o `YT_COOKIES_PATH` tengan cookies vigentes de *www.youtube.com*.'
    );
  }
  return msg;
}

/**
 * Downloads a YouTube video and ensures H.264 + AAC MP4 output with faststart
 * so Baileys sends it strictly as a native inline WhatsApp video (never as a document).
 */
export async function downloadYouTubeVideo(queryOrUrl: string): Promise<DownloadedVideoMedia> {
  const caps = await getMediaCapabilities();
  const meta = await resolveYouTubeTarget(queryOrUrl);

  if (meta.durationSeconds > MAX_VIDEO_SECONDS) {
    throw new Error(
      `El video "${meta.title}" dura ${meta.timestamp} y supera el límite de ${Math.round(
        MAX_VIDEO_SECONDS / 60
      )} minutos para enviarlo como video nativo en WhatsApp.`
    );
  }

  const jobDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-ytv-'));
  try {
    let sourcePath = '';
    let engine: 'yt-dlp' | 'innertube' = 'innertube';

    if (caps.ytDlp) {
      try {
        sourcePath = await runYtDlpDownload(meta.url, jobDir, 'video');
        engine = 'yt-dlp';
      } catch (ytDlpErr: any) {
        // Fallback to Innertube if yt-dlp fails for transient reason
        try {
          sourcePath = await downloadVideoWithInnertube(meta.videoId, jobDir, caps.ffmpeg);
          engine = 'innertube';
        } catch {
          throw new Error(buildFriendlyDownloadError(ytDlpErr?.message, caps));
        }
      }
    } else {
      try {
        sourcePath = await downloadVideoWithInnertube(meta.videoId, jobDir, caps.ffmpeg);
        engine = 'innertube';
      } catch (innerErr: any) {
        throw new Error(buildFriendlyDownloadError(innerErr?.message, caps));
      }
    }

    const finalMp4Path = path.join(jobDir, 'whatsapp-native.mp4');
    if (caps.ffmpeg) {
      const probe = await probeMediaInfo(sourcePath);
      const isAlreadyWhatsAppSafe =
        sourcePath.toLowerCase().endsWith('.mp4') &&
        probe.videoCodec === 'h264' &&
        (probe.audioCodec === 'aac' || probe.audioCodec === '');

      if (isAlreadyWhatsAppSafe) {
        await execFileAsync(
          'ffmpeg',
          ['-y', '-i', sourcePath, '-c', 'copy', '-movflags', '+faststart', finalMp4Path],
          { timeout: 45_000 }
        );
      } else {
        await execFileAsync(
          'ffmpeg',
          [
            '-y',
            '-i',
            sourcePath,
            '-vf',
            'scale=trunc(iw/2)*2:trunc(ih/2)*2',
            '-c:v',
            'libx264',
            '-preset',
            'veryfast',
            '-crf',
            '26',
            '-pix_fmt',
            'yuv420p',
            '-c:a',
            'aac',
            '-b:a',
            '128k',
            '-movflags',
            '+faststart',
            finalMp4Path,
          ],
          { timeout: 110_000 }
        );
      }
    } else {
      fs.copyFileSync(sourcePath, finalMp4Path);
    }

    const stats = fs.statSync(finalMp4Path);
    if (stats.size > MAX_MEDIA_BYTES) {
      throw new Error(
        `El video procesado pesa ${(stats.size / 1024 / 1024).toFixed(
          1
        )} MB y supera el límite configurado (${MAX_MEDIA_MB} MB).`
      );
    }

    const finalProbe = caps.ffprobe ? await probeMediaInfo(finalMp4Path) : null;
    const thumbPath = path.join(jobDir, 'thumb.jpg');
    const jpegThumbnail =
      (caps.ffmpeg ? await extractVideoFrameJpeg(finalMp4Path, thumbPath) : undefined) ||
      (await fetchSafeThumbnail(meta.thumbnailUrl));

    return {
      kind: 'video',
      meta,
      buffer: fs.readFileSync(finalMp4Path),
      mimetype: 'video/mp4',
      seconds: finalProbe?.durationSeconds || meta.durationSeconds || 1,
      width: finalProbe?.width || 640,
      height: finalProbe?.height || 360,
      jpegThumbnail,
      engine,
    };
  } finally {
    fs.rmSync(jobDir, { recursive: true, force: true });
  }
}

async function downloadVideoWithInnertube(
  videoId: string,
  jobDir: string,
  hasFfmpeg: boolean
): Promise<string> {
  return runWithInnertubeClients(videoId, async (yt, info, clientType) => {
    const basicDur = Number(info.basic_info?.duration || 0);
    if (basicDur > MAX_VIDEO_SECONDS) {
      throw new Error(
        `El video supera el límite de ${Math.round(MAX_VIDEO_SECONDS / 60)} minutos.`
      );
    }

    const combinedFormats: any[] = (info.streaming_data?.formats || []).filter(hasPlayableUrl);
    const adaptiveFormats: any[] = (info.streaming_data?.adaptive_formats || []).filter(hasPlayableUrl);

    if (hasFfmpeg) {
      const sortByHeight = (a: any, b: any) => {
        const ah = Number(a.height || 0);
        const bh = Number(b.height || 0);
        const aOk = ah > 0 && ah <= 720 ? 0 : 1;
        const bOk = bh > 0 && bh <= 720 ? 0 : 1;
        if (aOk !== bOk) return aOk - bOk;
        return aOk === 0 ? bh - ah : ah - bh;
      };

      const preferredVideos = [
        ...adaptiveFormats
          .filter(
            (f) =>
              f.has_video &&
              !f.has_audio &&
              String(f.mime_type || '').includes('video/mp4') &&
              String(f.mime_type || '').includes('avc1')
          )
          .sort(sortByHeight),
        ...adaptiveFormats
          .filter((f) => f.has_video && !f.has_audio)
          .sort(sortByHeight),
      ];

      const preferredAudios = [
        ...adaptiveFormats
          .filter(
            (f) => !f.has_video && f.has_audio && String(f.mime_type || '').includes('audio/mp4')
          )
          .sort((a, b) => Number(b.bitrate || 0) - Number(a.bitrate || 0)),
        ...adaptiveFormats
          .filter((f) => !f.has_video && f.has_audio)
          .sort((a, b) => Number(b.bitrate || 0) - Number(a.bitrate || 0)),
      ];

      const topVideos = preferredVideos.slice(0, 3);
      const topAudios = preferredAudios.slice(0, 2);

      for (const adaptiveVideo of topVideos) {
        const vUrl = await safeDecipherFormat(adaptiveVideo, yt.session.player);
        if (!vUrl) continue;

        for (const adaptiveAudio of topAudios) {
          const aUrl = await safeDecipherFormat(adaptiveAudio, yt.session.player);
          if (!aUrl) continue;

          try {
            const vExt = String(adaptiveVideo.mime_type || '').includes('webm') ? 'webm' : 'mp4';
            const aExt = String(adaptiveAudio.mime_type || '').includes('webm') ? 'webm' : 'm4a';
            const vPath = path.join(jobDir, `v.${vExt}`);
            const aPath = path.join(jobDir, `a.${aExt}`);
            await Promise.all([
              downloadStreamToFile(vUrl, vPath, MAX_MEDIA_BYTES, clientType),
              downloadStreamToFile(aUrl, aPath, MAX_MEDIA_BYTES, clientType),
            ]);
            const bothMp4Avc =
              vExt === 'mp4' &&
              aExt === 'm4a' &&
              String(adaptiveVideo.mime_type || '').includes('avc1');
            const muxPath = path.join(jobDir, bothMp4Avc ? 'mux.mp4' : 'mux.mkv');
            await execFileAsync(
              'ffmpeg',
              bothMp4Avc
                ? ['-y', '-i', vPath, '-i', aPath, '-c', 'copy', '-movflags', '+faststart', muxPath]
                : ['-y', '-i', vPath, '-i', aPath, '-c', 'copy', muxPath],
              { timeout: 60_000 }
            );
            return muxPath;
          } catch (dlErr: any) {
            console.warn(`[YouTube] client=${clientType} adaptive dl fallo:`, dlErr?.message || dlErr);
          }
        }
      }
    }

    const sortedCombined = [
      ...combinedFormats.filter((f) => String(f.mime_type || '').includes('video/mp4')),
      ...combinedFormats.filter((f) => !String(f.mime_type || '').includes('video/mp4')),
    ];

    for (const fmt of sortedCombined) {
      const url = await safeDecipherFormat(fmt, yt.session.player);
      if (!url) continue;
      try {
        const ext = String(fmt.mime_type || '').includes('webm') ? 'webm' : 'mp4';
        const out = path.join(jobDir, `combined.${ext}`);
        await downloadStreamToFile(url, out, MAX_MEDIA_BYTES, clientType);
        return out;
      } catch (dlErr: any) {
        console.warn(`[YouTube] client=${clientType} combined dl fallo:`, dlErr?.message || dlErr);
      }
    }

    return null;
  });
}

/**
 * Downloads YouTube audio and converts it to OGG/Opus PTT voice note with
 * exact duration & 64-sample waveform so WhatsApp always renders a real Voice Note (never an MP3 file).
 */
export async function downloadYouTubeVoiceNote(queryOrUrl: string): Promise<DownloadedVoiceMedia> {
  const caps = await getMediaCapabilities();
  if (!caps.ffmpeg) {
    throw new Error(
      'Falta "ffmpeg" en el sistema para convertir el audio a Nota de Voz OGG/Opus. Instálalo en Termux con: pkg install -y ffmpeg'
    );
  }

  const meta = await resolveYouTubeTarget(queryOrUrl);
  if (meta.durationSeconds > MAX_AUDIO_SECONDS) {
    throw new Error(
      `El audio "${meta.title}" dura ${meta.timestamp} y supera el límite de ${Math.round(
        MAX_AUDIO_SECONDS / 60
      )} minutos para enviarlo como Nota de Voz.`
    );
  }

  const jobDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-yta-'));
  try {
    let sourcePath = '';
    let engine: 'yt-dlp' | 'innertube' = 'innertube';

    if (caps.ytDlp) {
      try {
        sourcePath = await runYtDlpDownload(meta.url, jobDir, 'audio');
        engine = 'yt-dlp';
      } catch (ytDlpErr: any) {
        try {
          sourcePath = await downloadAudioWithInnertube(meta.videoId, jobDir);
          engine = 'innertube';
        } catch {
          throw new Error(buildFriendlyDownloadError(ytDlpErr?.message, caps));
        }
      }
    } else {
      try {
        sourcePath = await downloadAudioWithInnertube(meta.videoId, jobDir);
        engine = 'innertube';
      } catch (innerErr: any) {
        throw new Error(buildFriendlyDownloadError(innerErr?.message, caps));
      }
    }

    const oggPath = path.join(jobDir, 'voice-note.ogg');
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-i',
        sourcePath,
        '-vn',
        '-c:a',
        'libopus',
        '-b:a',
        '48k',
        '-ac',
        '1',
        '-ar',
        '48000',
        '-application',
        'audio',
        oggPath,
      ],
      { timeout: 90_000 }
    );

    const stats = fs.statSync(oggPath);
    if (stats.size > MAX_MEDIA_BYTES) {
      throw new Error(
        `La nota de voz supera el límite máximo configurado (${MAX_MEDIA_MB} MB).`
      );
    }

    const [probe, waveform] = await Promise.all([
      caps.ffprobe ? probeMediaInfo(oggPath) : Promise.resolve(null),
      computeAudioWaveform(oggPath),
    ]);

    return {
      kind: 'voice',
      meta,
      buffer: fs.readFileSync(oggPath),
      mimetype: 'audio/ogg; codecs=opus',
      ptt: true,
      seconds: probe?.durationSeconds || meta.durationSeconds || 1,
      waveform,
      engine,
    };
  } finally {
    fs.rmSync(jobDir, { recursive: true, force: true });
  }
}

async function downloadAudioWithInnertube(videoId: string, jobDir: string): Promise<string> {
  return runWithInnertubeClients(videoId, async (yt, info, clientType) => {
    const basicDur = Number(info.basic_info?.duration || 0);
    if (basicDur > MAX_AUDIO_SECONDS) {
      throw new Error(
        `El audio supera el límite de ${Math.round(MAX_AUDIO_SECONDS / 60)} minutos.`
      );
    }

    const adaptiveFormats: any[] = (info.streaming_data?.adaptive_formats || []).filter(hasPlayableUrl);
    const combinedFormats: any[] = (info.streaming_data?.formats || []).filter(hasPlayableUrl);

    const audioCandidates = [
      ...adaptiveFormats
        .filter((f) => f.has_audio && !f.has_video && String(f.mime_type || '').includes('audio/mp4'))
        .sort((a, b) => Number(b.bitrate || 0) - Number(a.bitrate || 0)),
      ...adaptiveFormats
        .filter((f) => f.has_audio && !f.has_video)
        .sort((a, b) => Number(b.bitrate || 0) - Number(a.bitrate || 0)),
      ...combinedFormats.filter((f) => f.has_audio !== false),
    ];

    for (const fmt of audioCandidates) {
      const url = await safeDecipherFormat(fmt, yt.session.player);
      if (!url) continue;
      try {
        const outPath = path.join(jobDir, 'audio-source.bin');
        await downloadStreamToFile(url, outPath, MAX_MEDIA_BYTES, clientType);
        return outPath;
      } catch (dlErr: any) {
        console.warn(`[YouTube] client=${clientType} audio dl fallo:`, dlErr?.message || dlErr);
      }
    }

    return null;
  });
}
