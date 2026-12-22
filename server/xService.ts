import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseCookiesInput, readCookieFileSafe } from './cookieUtils.js';
import {
  createTempJobDir,
  removeTempJobDir,
  downloadBufferChunked,
  downloadToFileChunked,
  MAX_DOC_MEDIA_BYTES,
  MAX_DOC_MEDIA_MB,
  sanitizeMp4Filename,
} from './chunkedDownload.js';

const execFileAsync = promisify(execFile);

const ALLOWED_X_HOSTS = new Set([
  'x.com',
  'www.x.com',
  'mobile.x.com',
  'twitter.com',
  'www.twitter.com',
  'mobile.twitter.com',
  'fxtwitter.com',
  'www.fxtwitter.com',
  'vxtwitter.com',
  'www.vxtwitter.com',
  'fixupx.com',
  'fixvx.com',
]);

const ALLOWED_X_MEDIA_SUFFIXES = [
  'twimg.com',
  'x.com',
  'twitter.com',
  'fxtwitter.com',
  'vxtwitter.com',
];

const API_UA = 'HydrogenBot/1.0 (+https://github.com/Lenoxlkz/Hydrogen-bot)';
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MAX_AUDIO_SECONDS = Math.max(60, Number(process.env.YT_MAX_AUDIO_SECONDS) || 1500);
const MAX_MEDIA_MB = Math.max(10, Math.min(95, Number(process.env.YT_MAX_MEDIA_MB) || 55));
const MAX_MEDIA_BYTES = MAX_MEDIA_MB * 1024 * 1024;
const MAX_CAROUSEL_ITEM_BYTES = 18 * 1024 * 1024;

export interface XMeta {
  url: string;
  statusId: string;
  title: string;
  author: string;
  photosCount: number;
  videosCount: number;
  itemsCount: number;
  durationSeconds: number;
}

export interface DownloadedXMediaItem {
  index: number;
  mediaType: 'image' | 'video';
  isGif?: boolean;
  buffer: Buffer;
  filePath?: string;
  fileName?: string;
  sizeBytes?: number;
  asDocument?: boolean;
  cleanup?: () => void;
  mimetype: string;
  width: number;
  height: number;
  seconds: number;
  jpegThumbnail?: Buffer;
}

export interface DownloadedXPost {
  kind: 'media';
  meta: XMeta;
  items: DownloadedXMediaItem[];
  engine: 'fxtwitter' | 'vxtwitter' | 'yt-dlp';
}

export interface DownloadedXVoice {
  kind: 'voice';
  meta: XMeta;
  buffer: Buffer;
  mimetype: 'audio/ogg; codecs=opus';
  ptt: true;
  seconds: number;
  waveform?: Uint8Array;
  engine: 'fxtwitter' | 'vxtwitter' | 'yt-dlp';
}

interface ResolvedXMediaSpec {
  type: 'image' | 'video';
  isGif?: boolean;
  url: string;
  fallbackUrl?: string;
  candidateUrls?: string[];
  width: number;
  height: number;
  durationSeconds: number;
}

interface ResolvedXPost {
  meta: XMeta;
  items: ResolvedXMediaSpec[];
  engine: 'fxtwitter' | 'vxtwitter';
}

interface ParsedCookieInfo {
  rawNetscape: string | null;
  header: string | null;
  source: 'X_COOKIES_B64' | 'X_COOKIES' | 'X_COOKIES_PATH' | 'none';
  format: 'netscape' | 'json' | 'header' | 'none';
  count: number;
  hasAuth: boolean;
  configuredVar?: string;
}

async function checkBinary(cmd: string, arg: string = '-version'): Promise<boolean> {
  try {
    await execFileAsync(cmd, [arg], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

function getYtDlpBinary(): string {
  const configured = process.env.YT_DLP_PATH?.trim();
  if (configured && !/[;&|`$<>]/.test(configured)) {
    return configured;
  }
  return 'yt-dlp';
}

function formatDurationClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${m}:${String(sec).padStart(2, '0')}`;
}

export function extractXStatusUrl(input: string): {
  url: string;
  username: string;
  statusId: string;
} {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('Debes indicar un enlace público de X (Twitter).');
  }
  const match = trimmed.match(/https?:\/\/[^\s]+/i);
  const candidate = match ? match[0] : trimmed;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('El enlace de X (Twitter) no es válido.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Solo se permiten enlaces HTTPS/HTTP oficiales de X (Twitter).');
  }
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_X_HOSTS.has(host)) {
    throw new Error('Solo se permiten enlaces oficiales de X/Twitter (x.com o twitter.com).');
  }

  const pathMatch = parsed.pathname.match(/^\/(?:([A-Za-z0-9_]{1,30})\/status|i\/web\/status)\/(\d{5,25})/);
  if (!pathMatch) {
    throw new Error('El enlace debe apuntar a una publicación de X con "/status/<id>".');
  }
  const username = pathMatch[1] || 'i';
  const statusId = pathMatch[2];
  return {
    url: `https://x.com/${username}/status/${statusId}`,
    username,
    statusId,
  };
}

function isAllowedXMediaHost(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_X_MEDIA_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
  } catch {
    return false;
  }
}

function formatXCookieDiag(info: ParsedCookieInfo): string {
  if (!info.header) {
    return info.configuredVar ? `none(invalid:${info.configuredVar},${info.format})` : 'none';
  }
  return `${info.source}(${info.format},${info.count},auth=${info.hasAuth})`;
}

function loadXCookies(): ParsedCookieInfo {
  const rawB64 = process.env.X_COOKIES_B64?.trim() || '';
  const rawHdr = process.env.X_COOKIES?.trim() || '';
  const rawPath = process.env.X_COOKIES_PATH?.trim() || '';

  const parseText = (raw: string, source: ParsedCookieInfo['source']): ParsedCookieInfo => {
    const parsed = parseCookiesInput(raw, ['x.com', 'twitter.com'], '.x.com', ['auth_token', 'ct0']);
    const header = parsed.header;
    const hasAuth = Boolean(header && /(?:^|;\s*)auth_token=/.test(header));
    return {
      header,
      rawNetscape: parsed.rawNetscape,
      source: header ? source : 'none',
      format: parsed.format,
      count: parsed.count,
      hasAuth,
      configuredVar: header ? undefined : source,
    };
  };

  let firstInvalid: ParsedCookieInfo | null = null;
  if (rawB64) {
    const res = parseText(rawB64, 'X_COOKIES_B64');
    if (res.header) return res;
    firstInvalid = firstInvalid || res;
  }
  if (rawHdr) {
    const res = parseText(rawHdr, 'X_COOKIES');
    if (res.header) return res;
    firstInvalid = firstInvalid || res;
  }
  if (rawPath) {
    const fileText = readCookieFileSafe(rawPath);
    if (fileText) {
      const res = parseText(fileText, 'X_COOKIES_PATH');
      if (res.header) return res;
      firstInvalid = firstInvalid || res;
    }
  }
  return (
    firstInvalid || {
      header: null,
      rawNetscape: null,
      source: 'none',
      format: 'none',
      count: 0,
      hasAuth: false,
    }
  );
}

function writeTempXCookies(jobDir: string, info: ParsedCookieInfo): string | null {
  if (!info.header && !info.rawNetscape) return null;
  const outPath = path.join(jobDir, 'x-cookies.tmp.txt');
  if (info.rawNetscape) {
    const lines = ['# Netscape HTTP Cookie File'];
    for (const rawLine of info.rawNetscape.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || /[\r\n\0]/.test(line) || (line.startsWith('#') && !line.startsWith('#HttpOnly_'))) continue;
      const clean = line.startsWith('#HttpOnly_') ? line.slice('#HttpOnly_'.length) : line;
      const parts = clean.split('\t');
      if (parts.length < 7) continue;
      const d = parts[0].toLowerCase();
      if (/[\r\n\t\s;\0]/.test(parts[0]) || (!d.includes('x.com') && !d.includes('twitter.com'))) continue;
      if (/[\r\n\t\0]/.test(parts[2]) || !parts[5] || /[\r\n\t;=\s\0]/.test(parts[5]) || !parts[6] || /[\r\n\t;\0]/.test(parts[6])) continue;
      lines.push(line);
    }
    fs.writeFileSync(outPath, lines.join('\n') + '\n', { mode: 0o600 });
    return outPath;
  }
  const expires = Math.floor(Date.now() / 1000) + 86_400;
  const lines = ['# Netscape HTTP Cookie File'];
  for (const chunk of (info.header || '').split(';')) {
    const eq = chunk.indexOf('=');
    if (eq === -1) continue;
    const name = chunk.slice(0, eq).trim();
    const value = chunk.slice(eq + 1).trim();
    if (!name || !value || /[\r\n\t;=\s\0]/.test(name) || /[\r\n\t;\0]/.test(value)) continue;
    lines.push(`.x.com\tTRUE\t/\tTRUE\t${expires}\t${name}\t${value}`);
  }
  fs.writeFileSync(outPath, lines.join('\n') + '\n', { mode: 0o600 });
  return outPath;
}

function pickBestMp4Variant(
  variants: any[] | undefined,
  fallbackUrl: string,
  preferCompact: boolean,
  durationSeconds: number = 0
): { url: string; fallbackUrl?: string; candidateUrls: string[] } {
  const mp4s = Array.isArray(variants)
    ? variants
        .filter(
          (v) =>
            typeof v?.url === 'string' &&
            v.url.startsWith('http') &&
            (v.content_type === 'video/mp4' || /\.mp4(\?|$)/i.test(v.url)) &&
            isAllowedXMediaHost(v.url)
        )
        .sort((a, b) => Number(b.bitrate || 0) - Number(a.bitrate || 0))
    : [];

  if (mp4s.length === 0) {
    return { url: fallbackUrl, candidateUrls: [fallbackUrl] };
  }

  // Account for long videos so we pick the highest quality MP4 estimated to fit inside MAX_MEDIA_BYTES
  const durationBudgetBps =
    durationSeconds >= 30
      ? Math.floor(((MAX_MEDIA_BYTES * 8) / durationSeconds) * 0.9)
      : Number.POSITIVE_INFINITY;
  const targetMaxBitrate = Math.min(
    preferCompact ? 2_600_000 : 4_500_000,
    durationBudgetBps
  );

  const ideal = mp4s.find(
    (v) => Number(v.bitrate || 0) > 0 && Number(v.bitrate) <= targetMaxBitrate
  );
  const chosen = ideal || mp4s[mp4s.length - 1];
  const chosenIdx = mp4s.indexOf(chosen);

  // Order candidates: chosen first, then progressively lower bitrates (for fast size-cap fallback)
  const ordered = [chosen, ...mp4s.slice(chosenIdx + 1)];
  const candidateUrls: string[] = [];
  const seen = new Set<string>();
  for (const v of ordered) {
    if (v?.url && !seen.has(v.url)) {
      seen.add(v.url);
      candidateUrls.push(v.url);
    }
  }
  const fallback = candidateUrls.length > 1 ? candidateUrls[1] : undefined;
  return {
    url: candidateUrls[0],
    fallbackUrl: fallback,
    candidateUrls,
  };
}

function formatXAuthor(name?: string, handle?: string): string {
  const cleanName = (name || '').trim();
  const cleanHandle = (handle || '').replace(/^@/, '').trim();
  if (cleanName && cleanHandle && cleanName.toLowerCase() !== cleanHandle.toLowerCase()) {
    return `${cleanName} (@${cleanHandle})`;
  }
  return cleanHandle ? `@${cleanHandle}` : cleanName || 'X';
}

function buildXTitle(rawText: string | undefined, photosCount: number, videosCount: number): string {
  const cleaned = String(rawText || '')
    .replace(/https?:\/\/t\.co\/\S+/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned) return cleaned.slice(0, 160);
  if (videosCount > 0 && photosCount > 0) return 'Publicación multimedia de X';
  if (videosCount > 1) return `${videosCount} videos de X`;
  if (videosCount === 1) return 'Video de X';
  if (photosCount > 1) return `${photosCount} fotos de X`;
  return 'Publicación de X';
}

async function fetchFxTwitterJson(username: string, statusId: string): Promise<Response> {
  return fetch(`https://api.fxtwitter.com/${username}/status/${statusId}`, {
    headers: { 'User-Agent': API_UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(12_000),
  });
}

async function resolveViaFxTwitter(
  canonicalUrl: string,
  username: string,
  statusId: string
): Promise<ResolvedXPost> {
  let res = await fetchFxTwitterJson(username, statusId);
  // Retry with generic /i/status/<id> on 404 (handles renamed/wrong @username in shared links)
  if (res.status === 404 && username !== 'i') {
    res = await fetchFxTwitterJson('i', statusId);
  }
  if (!res.ok) {
    if (res.status === 404) {
      throw new Error('fxtwitter respondió HTTP 404 (no disponible en fxtwitter)');
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error(`fxtwitter respondió HTTP ${res.status} (puede requerir sesión en yt-dlp)`);
    }
    throw new Error(`fxtwitter respondió HTTP ${res.status}`);
  }
  const json: any = await res.json();
  const tweet = json?.tweet;
  if (!tweet) {
    throw new Error('fxtwitter no devolvió datos para esta publicación.');
  }

  let rawMedia: any[] = Array.isArray(tweet.media?.all) ? tweet.media.all : [];
  if (rawMedia.length === 0 && Array.isArray(tweet.quote?.media?.all)) {
    rawMedia = tweet.quote.media.all;
  }
  if (rawMedia.length === 0) {
    throw new Error('Esta publicación de X no contiene fotos ni videos.');
  }

  const videoTotal = rawMedia.filter((m) => m?.type === 'video' || m?.type === 'gif').length;
  const preferCompact = videoTotal > 1;

  const items: ResolvedXMediaSpec[] = [];
  for (const m of rawMedia) {
    const type = String(m?.type || '').toLowerCase();
    const url = typeof m?.url === 'string' ? m.url : '';
    if (!url || !isAllowedXMediaHost(url)) continue;

    if (type === 'photo') {
      items.push({
        type: 'image',
        url,
        width: Number(m.width || 0),
        height: Number(m.height || 0),
        durationSeconds: 0,
      });
    } else if (type === 'video' || type === 'gif') {
      const durationSeconds = Math.max(0, Math.round(Number(m.duration || 0)));
      const picked = pickBestMp4Variant(m.variants, url, preferCompact, durationSeconds);
      items.push({
        type: 'video',
        isGif: type === 'gif',
        url: picked.url,
        fallbackUrl: picked.fallbackUrl,
        candidateUrls: picked.candidateUrls,
        width: Number(m.width || 0),
        height: Number(m.height || 0),
        durationSeconds,
      });
    }
  }

  if (items.length === 0) {
    throw new Error('No se encontraron archivos multimedia descargables en la publicación de X.');
  }

  const photosCount = items.filter((x) => x.type === 'image').length;
  const videosCount = items.length - photosCount;
  const durationSeconds = items.reduce((max, it) => Math.max(max, it.durationSeconds), 0);

  return {
    meta: {
      url: canonicalUrl,
      statusId,
      title: buildXTitle(tweet.text, photosCount, videosCount),
      author: formatXAuthor(tweet.author?.name, tweet.author?.screen_name),
      photosCount,
      videosCount,
      itemsCount: items.length,
      durationSeconds,
    },
    items,
    engine: 'fxtwitter',
  };
}

async function resolveViaVxTwitter(
  canonicalUrl: string,
  username: string,
  statusId: string
): Promise<ResolvedXPost> {
  const res = await fetch(`https://api.vxtwitter.com/${username}/status/${statusId}`, {
    headers: { 'User-Agent': API_UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) {
    throw new Error(`vxtwitter respondió HTTP ${res.status}`);
  }
  const json: any = await res.json();
  const rawMedia: any[] = Array.isArray(json?.media_extended) ? json.media_extended : [];
  if (rawMedia.length === 0) {
    throw new Error('Esta publicación de X no contiene fotos ni videos.');
  }

  const items: ResolvedXMediaSpec[] = [];
  for (const m of rawMedia) {
    const type = String(m?.type || '').toLowerCase();
    const url = typeof m?.url === 'string' ? m.url : '';
    if (!url || !isAllowedXMediaHost(url)) continue;

    if (type === 'image' || type === 'photo') {
      const highResUrl = url.includes('pbs.twimg.com') && !url.includes('name=') ? `${url}?name=orig` : url;
      items.push({
        type: 'image',
        url: highResUrl,
        fallbackUrl: url !== highResUrl ? url : undefined,
        width: Number(m.size?.width || 0),
        height: Number(m.size?.height || 0),
        durationSeconds: 0,
      });
    } else if (type === 'video' || type === 'gif') {
      items.push({
        type: 'video',
        isGif: type === 'gif',
        url,
        width: Number(m.size?.width || 0),
        height: Number(m.size?.height || 0),
        durationSeconds: Math.max(0, Math.round(Number(m.duration_millis || 0) / 1000)),
      });
    }
  }

  if (items.length === 0) {
    throw new Error('No se encontraron archivos multimedia descargables en X.');
  }

  const photosCount = items.filter((x) => x.type === 'image').length;
  const videosCount = items.length - photosCount;
  const durationSeconds = items.reduce((max, it) => Math.max(max, it.durationSeconds), 0);

  return {
    meta: {
      url: canonicalUrl,
      statusId,
      title: buildXTitle(json.text, photosCount, videosCount),
      author: formatXAuthor(json.user_name, json.user_screen_name),
      photosCount,
      videosCount,
      itemsCount: items.length,
      durationSeconds,
    },
    items,
    engine: 'vxtwitter',
  };
}

async function resolveXPost(rawInput: string): Promise<ResolvedXPost> {
  const { url, username, statusId } = extractXStatusUrl(rawInput);
  try {
    return await resolveViaFxTwitter(url, username, statusId);
  } catch (fxErr: any) {
    const fxMsg = fxErr?.message || String(fxErr);
    try {
      const vxResult = await resolveViaVxTwitter(url, username, statusId);
      console.log(`[X] fxtwitter sin resultado (${fxMsg}) -> resuelto con vxtwitter`);
      return vxResult;
    } catch (vxErr: any) {
      const vxMsg = vxErr?.message || String(vxErr);
      console.warn(
        `[X] fxtwitter y vxtwitter fallaron (fx: ${fxMsg} | vx: ${vxMsg} | cookies=${formatXCookieDiag(loadXCookies())})`
      );
      throw new Error(
        `No se pudo obtener la publicación de X desde fxtwitter/vxtwitter (puede ser privada, restringida o eliminada).`
      );
    }
  }
}

export async function resolveXMeta(rawInput: string): Promise<XMeta> {
  const resolved = await resolveXPost(rawInput);
  return resolved.meta;
}

async function downloadXBuffer(
  url: string,
  expectedType: 'image' | 'video',
  maxBytes: number
): Promise<{ buffer: Buffer; mimetype: string }> {
  const res = await downloadBufferChunked(url, {
    maxBytes,
    headers: {
      'User-Agent': BROWSER_UA,
      Accept: expectedType === 'video' ? 'video/mp4,video/*;q=0.9,*/*;q=0.8' : 'image/*,*/*;q=0.8',
    },
    timeoutMs: expectedType === 'video' ? 75_000 : 25_000,
    validateUrl: isAllowedXMediaHost,
  });
  if (res.usedChunks) {
    console.log(
      `[X] descarga por bloques OK chunks=${res.chunksCount} sizeMB=${(res.buffer.length / 1024 / 1024).toFixed(2)}`
    );
  }
  const rawCt = res.contentType;
  const mimetype =
    expectedType === 'video'
      ? 'video/mp4'
      : rawCt.startsWith('image/')
      ? rawCt
      : 'image/jpeg';
  return { buffer: res.buffer, mimetype };
}

async function downloadXVideoToFile(
  url: string,
  destPath: string,
  maxBytes: number
): Promise<{ totalBytes: number; mimetype: string; usedChunks: boolean; chunksCount: number }> {
  const res = await downloadToFileChunked(url, destPath, {
    maxBytes,
    headers: {
      'User-Agent': BROWSER_UA,
      Accept: 'video/mp4,video/*;q=0.9,*/*;q=0.8',
    },
    timeoutMs: 90_000,
    validateUrl: isAllowedXMediaHost,
    logLabel: 'X',
  });
  if (res.usedChunks) {
    console.log(
      `[X] video por bloques OK chunks=${res.chunksCount} sizeMB=${(res.totalBytes / 1024 / 1024).toFixed(2)}`
    );
  }
  return {
    totalBytes: res.totalBytes,
    mimetype: 'video/mp4',
    usedChunks: res.usedChunks,
    chunksCount: res.chunksCount,
  };
}

async function probeMediaInfo(filePath: string): Promise<{
  durationSeconds: number;
  width: number;
  height: number;
  hasAudio: boolean;
}> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { timeout: 10_000 }
    );
    const parsed = JSON.parse(stdout || '{}');
    const streams: any[] = Array.isArray(parsed.streams) ? parsed.streams : [];
    const v = streams.find((s) => s.codec_type === 'video');
    const a = streams.find((s) => s.codec_type === 'audio');
    const dur = Number(parsed?.format?.duration || v?.duration || a?.duration || 0);
    return {
      durationSeconds: Number.isFinite(dur) ? Math.max(1, Math.round(dur)) : 0,
      width: Number(v?.width || 0),
      height: Number(v?.height || 0),
      hasAudio: Boolean(a),
    };
  } catch {
    return { durationSeconds: 0, width: 0, height: 0, hasAudio: false };
  }
}

async function extractVideoFrameJpeg(mp4Path: string, thumbPath: string): Promise<Buffer | undefined> {
  try {
    await execFileAsync(
      'ffmpeg',
      ['-y', '-ss', '0.5', '-i', mp4Path, '-vframes', '1', '-vf', 'scale=320:-1', '-q:v', '6', thumbPath],
      { timeout: 10_000 }
    );
    if (fs.existsSync(thumbPath)) return fs.readFileSync(thumbPath);
  } catch {
    // Ignore thumbnail extraction errors
  }
  return undefined;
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
    return new Uint8Array(
      filtered.map((n) => Math.min(100, Math.max(2, Math.round((n / maxPeak) * 100))))
    );
  } catch {
    return undefined;
  }
}

async function runYtDlpX(url: string, jobDir: string, mode: 'video' | 'audio'): Promise<string> {
  const bin = getYtDlpBinary();
  const cookiesPath = writeTempXCookies(jobDir, loadXCookies());
  const outTpl = path.join(jobDir, 'x-source.%(ext)s');
  const args = [
    '--no-playlist',
    '--no-warnings',
    '--restrict-filenames',
    '--max-filesize',
    `${mode === 'video' ? MAX_DOC_MEDIA_MB : MAX_MEDIA_MB}M`,
    '-o',
    outTpl,
  ];
  if (cookiesPath) {
    args.push('--cookies', cookiesPath);
  }
  if (mode === 'video') {
    args.push('-f', 'best[ext=mp4]/best', '--merge-output-format', 'mp4');
  } else {
    args.push('-f', 'bestaudio/best');
  }
  args.push('--', url);

  await execFileAsync(bin, args, { timeout: mode === 'video' ? 180_000 : 90_000, maxBuffer: 4 * 1024 * 1024 });
  const files = fs
    .readdirSync(jobDir)
    .filter((f) => f.startsWith('x-source.') && !f.endsWith('.part') && !f.endsWith('.ytdl'));
  if (files.length === 0) {
    throw new Error('yt-dlp terminó sin generar archivo de X.');
  }
  return path.join(jobDir, files[0]);
}

export async function downloadXMedia(rawInput: string): Promise<DownloadedXPost> {
  const target = extractXStatusUrl(rawInput);
  const [hasFfmpeg, hasFfprobe, hasYtDlp] = await Promise.all([
    checkBinary('ffmpeg', '-version'),
    checkBinary('ffprobe', '-version'),
    checkBinary(getYtDlpBinary(), '--version'),
  ]);

  let resolved: ResolvedXPost | null = null;
  let lastError = 'No se pudo obtener la publicación de X.';

  try {
    resolved = await resolveXPost(target.url);
  } catch (err: any) {
    lastError = err?.message || lastError;
    console.warn('[X] resolve fallo:', lastError);
  }

  if (resolved) {
    const isSingle = resolved.items.length === 1;
    const maxItemBytes = isSingle ? MAX_DOC_MEDIA_BYTES : MAX_CAROUSEL_ITEM_BYTES;
    const results: Array<DownloadedXMediaItem | null> = new Array(resolved.items.length).fill(null);
    let lastItemError = '';

    const concurrency = 4;
    let nextIdx = 0;
    const workers = Array.from({ length: Math.min(concurrency, resolved.items.length) }, async () => {
      while (true) {
        const idx = nextIdx++;
        if (idx >= resolved!.items.length) break;
        const spec = resolved!.items[idx];
        try {
          const candidates =
            spec.candidateUrls && spec.candidateUrls.length > 0
              ? spec.candidateUrls
              : spec.fallbackUrl
              ? [spec.url, spec.fallbackUrl]
              : [spec.url];

          let jpegThumbnail: Buffer | undefined;
          let width = spec.width;
          let height = spec.height;
          let seconds = spec.durationSeconds;
          let finalBuffer: Buffer = Buffer.alloc(0);
          let finalMime = spec.type === 'video' ? 'video/mp4' : 'image/jpeg';
          let filePath: string | undefined;
          let fileName: string | undefined;
          let sizeBytes: number | undefined;
          let asDocument = false;
          let cleanup: (() => void) | undefined;
          let lastCandErr: any = null;

          if (isSingle && spec.type === 'video') {
            const jobDir = createTempJobDir('wa-xv-');
            let keepJobDir = false;
            try {
              const tmpMp4 = path.join(jobDir, 'v.mp4');
              let downloadedBytes = 0;
              for (const candUrl of candidates) {
                try {
                  const dl = await downloadXVideoToFile(candUrl, tmpMp4, maxItemBytes);
                  finalMime = dl.mimetype;
                  downloadedBytes = dl.totalBytes;
                  lastCandErr = null;
                  break;
                } catch (candErr: any) {
                  lastCandErr = candErr;
                  if (candidates.length > 1) {
                    console.warn(
                      `[X] variante de video no usable -> siguiente calidad:`,
                      candErr?.message || candErr
                    );
                  }
                }
              }
              if (lastCandErr) throw lastCandErr;

              const [probe, thumb] = await Promise.all([
                hasFfprobe ? probeMediaInfo(tmpMp4) : Promise.resolve(null),
                hasFfmpeg ? extractVideoFrameJpeg(tmpMp4, path.join(jobDir, 't.jpg')) : Promise.resolve(undefined),
              ]);
              if (probe?.width) width = probe.width;
              if (probe?.height) height = probe.height;
              if (probe?.durationSeconds) seconds = probe.durationSeconds;
              jpegThumbnail = thumb;
              sizeBytes = downloadedBytes || fs.statSync(tmpMp4).size;

              if (sizeBytes > MAX_MEDIA_BYTES) {
                // Keep on disk and stream via Baileys document upload (no RAM spike)
                asDocument = true;
                filePath = tmpMp4;
                fileName = sanitizeMp4Filename(resolved!.meta.title, `x-${resolved!.meta.statusId}`);
                keepJobDir = true;
                cleanup = () => {
                  removeTempJobDir(jobDir);
                };
              } else {
                finalBuffer = fs.readFileSync(tmpMp4);
              }
            } finally {
              if (!keepJobDir) {
                removeTempJobDir(jobDir);
              }
            }
          } else {
            for (const candUrl of candidates) {
              try {
                const downloaded = await downloadXBuffer(candUrl, spec.type, maxItemBytes);
                finalBuffer = downloaded.buffer;
                finalMime = downloaded.mimetype;
                sizeBytes = downloaded.buffer.length;
                lastCandErr = null;
                break;
              } catch (candErr: any) {
                lastCandErr = candErr;
              }
            }
            if (lastCandErr || finalBuffer.length === 0) {
              throw lastCandErr || new Error('No se pudo descargar el archivo de X.');
            }
          }

          results[idx] = {
            index: idx + 1,
            mediaType: spec.type,
            isGif: spec.isGif,
            buffer: finalBuffer,
            filePath,
            fileName,
            sizeBytes,
            asDocument,
            cleanup,
            mimetype: finalMime,
            width,
            height,
            seconds,
            jpegThumbnail,
          };
        } catch (err: any) {
          lastItemError = err?.message || String(err);
          console.warn(`[X] item #${idx + 1} (${spec.type}) fallo:`, lastItemError);
        }
      }
    });

    await Promise.all(workers);
    const items = results.filter((x): x is DownloadedXMediaItem => Boolean(x));
    if (items.length === 0) {
      throw new Error(
        lastItemError || 'No se pudo descargar ningún archivo multimedia de la publicación de X.'
      );
    }

    const videosCount = items.filter((x) => x.mediaType === 'video').length;
    const photosCount = items.length - videosCount;
    const docCount = items.filter((x) => x.asDocument).length;
    console.log(
      `[X] media OK engine=${resolved.engine} count=${items.length}/${resolved.items.length} videos=${videosCount} photos=${photosCount}` +
        (docCount > 0 ? ` asDocument=${docCount}` : '')
    );

    return {
      kind: 'media',
      meta: {
        ...resolved.meta,
        photosCount,
        videosCount,
        itemsCount: items.length,
      },
      items,
      engine: resolved.engine,
    };
  }

  // Optional fallback via yt-dlp for protected/age-gated posts when cookies are configured
  if (hasYtDlp) {
    const jobDir = createTempJobDir('wa-xyt-');
    let keepJobDir = false;
    try {
      const sourcePath = await runYtDlpX(target.url, jobDir, 'video');
      const stats = fs.statSync(sourcePath);
      if (stats.size > MAX_DOC_MEDIA_BYTES) {
        throw new Error(
          `El video pesa ${(stats.size / 1024 / 1024).toFixed(1)} MB y supera el límite máximo (${MAX_DOC_MEDIA_MB} MB).`
        );
      }
      const [probe, thumb] = await Promise.all([
        hasFfprobe ? probeMediaInfo(sourcePath) : Promise.resolve(null),
        hasFfmpeg ? extractVideoFrameJpeg(sourcePath, path.join(jobDir, 't.jpg')) : Promise.resolve(undefined),
      ]);
      const asDocument = stats.size > MAX_MEDIA_BYTES;
      let buffer: Buffer = Buffer.alloc(0);
      let filePath: string | undefined;
      let fileName: string | undefined;
      let cleanup: (() => void) | undefined;
      if (asDocument) {
        keepJobDir = true;
        filePath = sourcePath;
        fileName = sanitizeMp4Filename(`x-${target.statusId}`, 'x-video');
        cleanup = () => removeTempJobDir(jobDir);
      } else {
        buffer = fs.readFileSync(sourcePath);
      }
      console.log(
        `[X] media OK engine=yt-dlp count=1/1 sizeMB=${(stats.size / 1024 / 1024).toFixed(2)}` +
          (asDocument ? ' asDocument=true' : '')
      );
      return {
        kind: 'media',
        meta: {
          url: target.url,
          statusId: target.statusId,
          title: 'Video de X',
          author: `@${target.username}`,
          photosCount: 0,
          videosCount: 1,
          itemsCount: 1,
          durationSeconds: probe?.durationSeconds || 1,
        },
        items: [
          {
            index: 1,
            mediaType: 'video',
            buffer,
            filePath,
            fileName,
            sizeBytes: stats.size,
            asDocument,
            cleanup,
            mimetype: 'video/mp4',
            width: probe?.width || 0,
            height: probe?.height || 0,
            seconds: probe?.durationSeconds || 1,
            jpegThumbnail: thumb,
          },
        ],
        engine: 'yt-dlp',
      };
    } finally {
      if (!keepJobDir) {
        removeTempJobDir(jobDir);
      }
    }
  }

  throw new Error(lastError);
}

export async function downloadXVoiceNote(rawInput: string): Promise<DownloadedXVoice> {
  const target = extractXStatusUrl(rawInput);
  const [hasFfmpeg, hasFfprobe, hasYtDlp] = await Promise.all([
    checkBinary('ffmpeg', '-version'),
    checkBinary('ffprobe', '-version'),
    checkBinary(getYtDlpBinary(), '--version'),
  ]);
  if (!hasFfmpeg) {
    throw new Error('Falta "ffmpeg" en el servidor para convertir el audio de X a Nota de Voz OGG/Opus.');
  }

  const jobDir = createTempJobDir('wa-xa-');
  try {
    let sourcePath = '';
    let meta: XMeta = {
      url: target.url,
      statusId: target.statusId,
      title: 'Audio de X',
      author: `@${target.username}`,
      photosCount: 0,
      videosCount: 0,
      itemsCount: 0,
      durationSeconds: 0,
    };
    let engine: 'fxtwitter' | 'vxtwitter' | 'yt-dlp' = 'fxtwitter';
    let lastError = 'No se pudo obtener un video con audio en esta publicación de X.';

    try {
      const resolved = await resolveXPost(target.url);
      meta = resolved.meta;
      engine = resolved.engine;
      const firstVideo = resolved.items.find((x) => x.type === 'video');
      if (!firstVideo) {
        throw new Error('Esta publicación de X solo contiene fotos (sin pista de audio).');
      }
      if (firstVideo.durationSeconds > MAX_AUDIO_SECONDS) {
        throw new Error(`El audio supera el límite de ${Math.round(MAX_AUDIO_SECONDS / 60)} minutos.`);
      }
      const downloaded = await downloadXBuffer(firstVideo.url, 'video', MAX_MEDIA_BYTES);
      sourcePath = path.join(jobDir, 'x-raw.mp4');
      fs.writeFileSync(sourcePath, downloaded.buffer);
    } catch (err: any) {
      lastError = err?.message || lastError;
      console.warn('[X] audio resolve fallo:', lastError);
      sourcePath = '';
    }

    if (!sourcePath && hasYtDlp) {
      try {
        sourcePath = await runYtDlpX(target.url, jobDir, 'audio');
        engine = 'yt-dlp';
      } catch (err: any) {
        lastError = err?.message || lastError;
        console.warn('[X] audio yt-dlp fallo:', lastError);
        sourcePath = '';
      }
    }

    if (!sourcePath) {
      throw new Error(lastError);
    }

    if (hasFfprobe) {
      const srcProbe = await probeMediaInfo(sourcePath);
      if (!srcProbe.hasAudio) {
        throw new Error('Este video de X no contiene pista de audio.');
      }
    }

    const oggPath = path.join(jobDir, 'voice-x.ogg');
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
      throw new Error(`La nota de voz supera el límite máximo (${MAX_MEDIA_MB} MB).`);
    }

    const [probe, waveform] = await Promise.all([
      hasFfprobe ? probeMediaInfo(oggPath) : Promise.resolve(null),
      computeAudioWaveform(oggPath),
    ]);

    const durSec = probe?.durationSeconds || meta.durationSeconds || 1;
    console.log(
      `[X] audio OK engine=${engine} sizeKB=${Math.round(stats.size / 1024)} dur=${formatDurationClock(durSec)}`
    );

    return {
      kind: 'voice',
      meta,
      buffer: fs.readFileSync(oggPath),
      mimetype: 'audio/ogg; codecs=opus',
      ptt: true,
      seconds: durSec,
      waveform,
      engine,
    };
  } finally {
    removeTempJobDir(jobDir);
  }
}
