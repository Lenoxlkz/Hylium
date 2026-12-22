import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseCookiesInput, readCookieFileSafe } from './cookieUtils.js';
import {
  createTempJobDir,
  removeTempJobDir,
  downloadToFileChunked,
  MAX_DOC_MEDIA_BYTES,
  MAX_DOC_MEDIA_MB,
  sanitizeMp4Filename,
} from './chunkedDownload.js';

const execFileAsync = promisify(execFile);

const ALLOWED_TT_HOSTS = new Set([
  'tiktok.com',
  'www.tiktok.com',
  'm.tiktok.com',
  'vm.tiktok.com',
  'vt.tiktok.com',
]);

const ALLOWED_MEDIA_HOST_SUFFIXES = [
  'tiktok.com',
  'tiktokcdn.com',
  'tiktokcdn-us.com',
  'tiktokcdn-eu.com',
  'tiktokv.com',
  'byteoversea.com',
  'ibytedtos.com',
  'ibyteimg.com',
  'muscdn.com',
  'tikwm.com',
];

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MAX_VIDEO_SECONDS = Math.max(60, Number(process.env.YT_MAX_VIDEO_SECONDS) || 900);
const MAX_AUDIO_SECONDS = Math.max(60, Number(process.env.YT_MAX_AUDIO_SECONDS) || 1500);
const MAX_MEDIA_MB = Math.max(10, Math.min(95, Number(process.env.YT_MAX_MEDIA_MB) || 55));
const MAX_MEDIA_BYTES = MAX_MEDIA_MB * 1024 * 1024;

export interface TikTokMeta {
  url: string;
  title: string;
  author: string;
  durationSeconds: number;
  width: number;
  height: number;
  coverUrl?: string;
  postType?: 'video' | 'photos';
  imagesCount?: number;
  liveCount?: number;
}

export interface DownloadedTikTokPhotoItem {
  index: number;
  mediaType: 'image' | 'video';
  buffer: Buffer;
  mimetype: string;
  width: number;
  height: number;
}

export interface DownloadedTikTokPhotos {
  kind: 'photos';
  meta: TikTokMeta;
  images: DownloadedTikTokPhotoItem[];
  liveCount: number;
  engine: 'tiktok-direct' | 'tikwm';
}

export interface DownloadedTikTokVideo {
  kind: 'video';
  meta: TikTokMeta;
  buffer: Buffer;
  filePath?: string;
  fileName?: string;
  sizeBytes?: number;
  asDocument?: boolean;
  cleanup?: () => void;
  mimetype: 'video/mp4';
  seconds: number;
  width: number;
  height: number;
  jpegThumbnail?: Buffer;
  engine: 'tiktok-direct' | 'tikwm' | 'yt-dlp';
}

export interface DownloadedTikTokVoice {
  kind: 'voice';
  meta: TikTokMeta;
  buffer: Buffer;
  mimetype: 'audio/ogg; codecs=opus';
  ptt: true;
  seconds: number;
  waveform?: Uint8Array;
  engine: 'tiktok-direct' | 'tikwm' | 'yt-dlp';
}

interface ParsedCookieInfo {
  header: string | null;
  rawNetscape: string | null;
  source: 'TIKTOK_COOKIES_B64' | 'TIKTOK_COOKIES' | 'TIKTOK_COOKIES_PATH' | 'none';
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

export function extractTikTokUrl(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('Debes indicar un enlace público de TikTok.');
  }
  const match = trimmed.match(/https?:\/\/[^\s]+/i);
  const candidate = match ? match[0] : trimmed;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('El enlace de TikTok no es válido.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Solo se permiten enlaces HTTPS/HTTP oficiales de TikTok.');
  }
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_TT_HOSTS.has(host)) {
    throw new Error('Solo se permiten enlaces oficiales de TikTok (tiktok.com, vm.tiktok.com, vt.tiktok.com).');
  }
  return parsed.toString();
}

function isAllowedMediaHost(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_MEDIA_HOST_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
  } catch {
    return false;
  }
}

function maybeDecodeBase64Cookies(raw: string): string | null {
  const compact = raw.replace(/\s+/g, '');
  if (compact.length < 30 || compact.includes(';')) return null;
  const eqIndex = compact.indexOf('=');
  if (eqIndex !== -1 && eqIndex < compact.length - 2) return null;
  if (!/^[A-Za-z0-9+/=_-]+$/.test(compact)) return null;
  try {
    const normalized = compact.replace(/-/g, '+').replace(/_/g, '/');
    const decoded = Buffer.from(normalized, 'base64').toString('utf8').trim();
    if (decoded.includes('tiktok.com\t') || decoded.includes('sessionid') || decoded.includes('# Netscape')) {
      return decoded;
    }
  } catch {
    return null;
  }
  return null;
}

function parseNetscapeToHeader(content: string): string {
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
    if (!domain.includes('tiktok.com')) continue;
    const expires = Number(parts[4] || 0);
    if (expires > 0 && expires < nowSec) continue;
    const name = parts[5].trim();
    const value = parts[6].trim();
    if (!name || !value || /[\r\n\t]/.test(name) || /[\r\n\t]/.test(value) || seen.has(name)) continue;
    seen.add(name);
    pairs.push(`${name}=${value}`);
  }
  return pairs.join('; ');
}

function loadTikTokCookies(): ParsedCookieInfo {
  const rawB64 = process.env.TIKTOK_COOKIES_B64?.trim() || '';
  const rawHdr = process.env.TIKTOK_COOKIES?.trim() || '';
  const rawPath = process.env.TIKTOK_COOKIES_PATH?.trim() || '';

  const parseText = (
    raw: string,
    source: 'TIKTOK_COOKIES_B64' | 'TIKTOK_COOKIES' | 'TIKTOK_COOKIES_PATH'
  ): ParsedCookieInfo => {
    const parsed = parseCookiesInput(raw, ['tiktok.com'], '.tiktok.com', ['sessionid', 'ttwid', 'msToken']);
    return {
      header: parsed.header,
      rawNetscape: parsed.rawNetscape,
      source: parsed.header ? source : 'none',
    };
  };

  if (rawB64) {
    const res = parseText(rawB64, 'TIKTOK_COOKIES_B64');
    if (res.header) return res;
  }
  if (rawHdr) {
    const res = parseText(rawHdr, 'TIKTOK_COOKIES');
    if (res.header) return res;
  }
  if (rawPath) {
    const fileText = readCookieFileSafe(rawPath);
    if (fileText) {
      const res = parseText(fileText, 'TIKTOK_COOKIES_PATH');
      if (res.header) return res;
    }
  }
  return { header: null, rawNetscape: null, source: 'none' };
}

function writeTempCookies(jobDir: string, info: ParsedCookieInfo): string | null {
  if (!info.header && !info.rawNetscape) return null;
  const outPath = path.join(jobDir, 'tt-cookies.tmp.txt');
  if (info.rawNetscape) {
    const lines = ['# Netscape HTTP Cookie File'];
    for (const rawLine of info.rawNetscape.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || /[\r\n\0]/.test(line) || (line.startsWith('#') && !line.startsWith('#HttpOnly_'))) continue;
      const clean = line.startsWith('#HttpOnly_') ? line.slice('#HttpOnly_'.length) : line;
      const parts = clean.split('\t');
      if (parts.length < 7) continue;
      if (/[\r\n\t\s;\0]/.test(parts[0]) || !parts[0].toLowerCase().includes('tiktok.com')) continue;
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
    lines.push(`.tiktok.com\tTRUE\t/\tTRUE\t${expires}\t${name}\t${value}`);
  }
  fs.writeFileSync(outPath, lines.join('\n') + '\n', { mode: 0o600 });
  return outPath;
}

function mergeCookieHeaders(a?: string | null, b?: string | null): string {
  const map = new Map<string, string>();
  for (const src of [a, b]) {
    if (!src) continue;
    for (const chunk of src.split(';')) {
      const eq = chunk.indexOf('=');
      if (eq === -1) continue;
      const k = chunk.slice(0, eq).trim();
      const v = chunk.slice(eq + 1).trim();
      if (k && v) map.set(k, v);
    }
  }
  return Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

interface ResolvedTikTokImageSpec {
  url: string;
  liveVideoUrl?: string;
  width: number;
  height: number;
}

interface ResolvedTikTokDirect {
  meta: TikTokMeta;
  videoUrl: string | null;
  audioUrl: string | null;
  images: ResolvedTikTokImageSpec[];
  cookieHeader: string;
  engine: 'tiktok-direct' | 'tikwm';
}

function rewritePhotoUrlToVideo(urlStr: string): string {
  try {
    const parsed = new URL(urlStr);
    if (parsed.pathname.includes('/photo/')) {
      parsed.pathname = parsed.pathname.replace('/photo/', '/video/');
    }
    return parsed.toString();
  } catch {
    return urlStr;
  }
}

async function fetchWithValidatedRedirects(
  initialUrl: string,
  baseHeaders: Record<string, string>,
  cookieHeader: string | null | undefined,
  timeoutMs: number,
  validateHop: (url: string) => void,
  keepCookiesOnHop?: (fromHost: string, toHost: string) => boolean
): Promise<{ res: Response; finalUrl: string }> {
  let currentUrl = initialUrl;
  let activeCookies = cookieHeader || '';
  const maxHops = 5;

  for (let hop = 0; hop <= maxHops; hop++) {
    validateHop(currentUrl);
    const headers: Record<string, string> = { ...baseHeaders };
    if (activeCookies) {
      headers.Cookie = activeCookies;
    }
    const res = await fetch(currentUrl, {
      redirect: 'manual',
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc || hop === maxHops) {
        return { res, finalUrl: currentUrl };
      }
      const nextUrl = new URL(loc, currentUrl).toString();
      const fromHost = new URL(currentUrl).hostname.toLowerCase();
      const toHost = new URL(nextUrl).hostname.toLowerCase();
      validateHop(nextUrl);
      if (activeCookies) {
        const allowCookie = keepCookiesOnHop
          ? keepCookiesOnHop(fromHost, toHost)
          : fromHost === toHost;
        if (!allowCookie) activeCookies = '';
      }
      currentUrl = nextUrl;
      continue;
    }
    return { res, finalUrl: currentUrl };
  }
  throw new Error('Demasiadas redirecciones al conectar con TikTok.');
}

async function fetchTikTokPageHtml(
  targetUrl: string,
  cookieHeader: string | null
): Promise<{ html: string; finalUrl: string; mergedCookies: string }> {
  const { res, finalUrl } = await fetchWithValidatedRedirects(
    targetUrl,
    {
      'User-Agent': BROWSER_UA,
      'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
    cookieHeader,
    12_000,
    (hopUrl) => {
      extractTikTokUrl(hopUrl);
    },
    (fromHost, toHost) =>
      fromHost === toHost ||
      ((fromHost === 'tiktok.com' || fromHost.endsWith('.tiktok.com')) &&
        (toHost === 'tiktok.com' || toHost.endsWith('.tiktok.com')))
  );

  if (!res.ok) {
    throw new Error(`TikTok respondió HTTP ${res.status}`);
  }

  const setCookies =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie().map((c) => c.split(';')[0])
      : [];
  const mergedCookies = mergeCookieHeaders(cookieHeader, setCookies.join('; '));
  const html = await res.text();
  return { html, finalUrl, mergedCookies };
}

function parseItemFromTikTokHtml(html: string): { detail: any; item: any } {
  const match = html.match(
    /<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/
  );
  if (!match || !match[1]) {
    throw new Error('No se encontró metadata pública en la página de TikTok.');
  }
  const parsed = JSON.parse(match[1]);
  const detail = parsed?.__DEFAULT_SCOPE__?.['webapp.video-detail'];
  const item = detail?.itemInfo?.itemStruct;
  return { detail, item };
}

async function resolveTikTokPageDirect(rawUrl: string): Promise<ResolvedTikTokDirect> {
  const cookieInfo = loadTikTokCookies();
  // First fetch the target URL (rewriting /photo/ -> /video/ directly when already known)
  const initialTarget = rewritePhotoUrlToVideo(rawUrl);
  let page = await fetchTikTokPageHtml(initialTarget, cookieInfo.header);
  let { detail, item } = parseItemFromTikTokHtml(page.html);

  // Short links (vt.tiktok.com / vm.tiktok.com) often redirect to /photo/<id>, where
  // TikTok omits webapp.video-detail. Re-fetch using /video/<id> to get full imagePost JSON.
  if (!item && page.finalUrl.includes('/photo/')) {
    const videoAliasUrl = rewritePhotoUrlToVideo(page.finalUrl);
    const retryPage = await fetchTikTokPageHtml(videoAliasUrl, page.mergedCookies || cookieInfo.header);
    page = { ...retryPage, finalUrl: page.finalUrl };
    ({ detail, item } = parseItemFromTikTokHtml(retryPage.html));
  }

  if (!item) {
    const code = detail?.statusCode;
    if (code === 10204 || code === 10216) {
      throw new Error('La publicación de TikTok es privada, fue eliminada o no existe.');
    }
    throw new Error('TikTok no devolvió información (puede requerir verificación o cookies).');
  }

  const videoObj = item.video || {};
  const musicObj = item.music || {};
  const authorHandle = item.author?.uniqueId ? `@${item.author.uniqueId}` : '';
  const authorName = item.author?.nickname || authorHandle || 'TikTok';

  // Detect TikTok Photo Mode carousels (fotos animadas, banners, publicaciones con fotos)
  const rawImages: any[] = Array.isArray(item.imagePost?.images) ? item.imagePost.images : [];
  const images: ResolvedTikTokImageSpec[] = rawImages
    .map((img: any) => {
      const urlList: string[] = Array.isArray(img?.imageURL?.urlList) ? img.imageURL.urlList : [];
      const bestUrl = urlList.find((u) => typeof u === 'string' && u.startsWith('http')) || '';
      if (!bestUrl) return null;
      return {
        url: bestUrl,
        width: Number(img?.imageWidth || 0),
        height: Number(img?.imageHeight || 0),
      };
    })
    .filter((x): x is ResolvedTikTokImageSpec => Boolean(x));

  // Prefer bitrateInfo H.264 / highest quality playAddr (no watermark)
  let videoUrl: string | null = videoObj.playAddr || videoObj.downloadAddr || null;
  if (Array.isArray(videoObj.bitrateInfo) && videoObj.bitrateInfo.length > 0) {
    const sorted = [...videoObj.bitrateInfo]
      .filter((b: any) => Array.isArray(b?.PlayAddr?.UrlList) && b.PlayAddr.UrlList.length > 0)
      .sort((a: any, b: any) => Number(b.Bitrate || 0) - Number(a.Bitrate || 0));
    const best = sorted.find((b: any) => String(b.CodecType || '').includes('h264')) || sorted[0];
    if (best?.PlayAddr?.UrlList?.[0]) {
      videoUrl = best.PlayAddr.UrlList[0];
    }
  }

  const audioUrl: string | null = musicObj.playUrl || null;
  const coverUrl: string | undefined = videoObj.cover || videoObj.originCover || undefined;
  const isPhotos = images.length > 0;
  const titleText =
    String(item.imagePost?.title || item.desc || (isPhotos ? 'Publicación de fotos TikTok' : 'Video de TikTok'))
      .trim()
      .slice(0, 160);

  return {
    meta: {
      url: page.finalUrl || rawUrl,
      title: titleText,
      author: authorHandle && authorName !== authorHandle ? `${authorName} (${authorHandle})` : authorName,
      durationSeconds: Math.max(0, Number(videoObj.duration || 0)),
      width: Number(videoObj.width || images[0]?.width || 0),
      height: Number(videoObj.height || images[0]?.height || 0),
      coverUrl,
      postType: isPhotos ? 'photos' : 'video',
      imagesCount: images.length,
    },
    videoUrl: isPhotos ? null : videoUrl,
    audioUrl,
    images,
    cookieHeader: page.mergedCookies,
    engine: 'tiktok-direct',
  };
}

async function resolveTikTokViaTikWm(rawUrl: string): Promise<ResolvedTikTokDirect> {
  const res = await fetch('https://www.tikwm.com/api/', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
      'User-Agent': BROWSER_UA,
    },
    body: new URLSearchParams({ url: rawUrl, hd: '1' }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`tikwm HTTP ${res.status}`);
  }
  const json: any = await res.json();
  if (!json || json.code !== 0 || !json.data) {
    throw new Error(json?.msg || 'No se pudo obtener la publicación vía tikwm.');
  }
  const d = json.data;
  const rawImages: unknown[] = Array.isArray(d.images) ? d.images : [];
  const rawLiveImages: unknown[] = Array.isArray(d.live_images) ? d.live_images : [];
  const totalSlides = Math.max(rawImages.length, rawLiveImages.length);
  const images: ResolvedTikTokImageSpec[] = [];
  for (let idx = 0; idx < totalSlides; idx++) {
    const imgCandidate = rawImages[idx];
    const imgUrl =
      typeof imgCandidate === 'string' && imgCandidate.startsWith('http') ? imgCandidate : '';
    const liveCandidate = rawLiveImages[idx];
    const liveVideoUrl =
      typeof liveCandidate === 'string' &&
      liveCandidate.startsWith('http') &&
      isAllowedMediaHost(liveCandidate)
        ? liveCandidate
        : undefined;
    if (!imgUrl && !liveVideoUrl) continue;
    images.push({
      url: imgUrl,
      liveVideoUrl,
      width: 0,
      height: 0,
    });
  }
  const liveCount = images.filter((x) => Boolean(x.liveVideoUrl)).length;
  const isPhotos = images.length > 0;
  const videoUrl = isPhotos ? null : d.hdplay || d.play || null;
  const audioUrl = d.music || d.music_info?.play || null;
  const authorNick = d.author?.nickname || d.author?.unique_id || 'TikTok';
  const authorId = d.author?.unique_id ? `@${d.author.unique_id}` : '';
  return {
    meta: {
      url: rawUrl,
      title: String(d.title || (isPhotos ? 'Publicación de fotos TikTok' : 'Video de TikTok'))
        .trim()
        .slice(0, 160),
      author: authorId && authorNick !== authorId ? `${authorNick} (${authorId})` : authorNick,
      durationSeconds: Math.max(0, Number(d.duration || 0)),
      width: 0,
      height: 0,
      coverUrl: d.cover || undefined,
      postType: isPhotos ? 'photos' : 'video',
      imagesCount: images.length,
      liveCount,
    },
    videoUrl,
    audioUrl,
    images,
    cookieHeader: '',
    engine: 'tikwm',
  };
}

/**
 * TikTok desktop HTML omits Live Photo / animated banner MP4 streams from imagePost.images[].
 * Enrich Photo Mode posts via tikwm so animated slides and video banners are delivered as MP4 videos.
 */
async function enrichPhotoPostWithLiveImages(
  rawUrl: string,
  resolved: ResolvedTikTokDirect
): Promise<ResolvedTikTokDirect> {
  if (resolved.images.length === 0) return resolved;
  const existingLive = resolved.images.filter((x) => Boolean(x.liveVideoUrl)).length;
  if (existingLive > 0) return resolved;

  try {
    const wm = await resolveTikTokViaTikWm(rawUrl);
    const wmLiveCount = wm.images.filter((x) => Boolean(x.liveVideoUrl)).length;
    if (wmLiveCount === 0) {
      return resolved;
    }

    const merged = resolved.images.map((item, idx) => ({
      ...item,
      liveVideoUrl: wm.images[idx]?.liveVideoUrl || item.liveVideoUrl,
    }));
    const totalLive = merged.filter((x) => Boolean(x.liveVideoUrl)).length;
    console.log(`[TikTok] live_images detectados: ${totalLive}/${merged.length}`);

    return {
      ...resolved,
      images: merged,
      meta: {
        ...resolved.meta,
        liveCount: totalLive,
      },
      engine: 'tikwm',
    };
  } catch (err: any) {
    console.warn('[TikTok] live_images check (tikwm) fallo:', err?.message || err);
    return resolved;
  }
}

async function downloadMediaFile(
  url: string,
  outPath: string,
  cookieHeader: string,
  maxBytes: number
): Promise<void> {
  const res = await downloadToFileChunked(url, outPath, {
    maxBytes,
    headers: {
      'User-Agent': BROWSER_UA,
      Referer: 'https://www.tiktok.com/',
      Accept: '*/*',
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
    },
    timeoutMs: 90_000,
    validateUrl: isAllowedMediaHost,
    logLabel: 'TikTok',
  });
  if (res.usedChunks) {
    console.log(
      `[TikTok] descarga por bloques OK chunks=${res.chunksCount} sizeMB=${(res.totalBytes / 1024 / 1024).toFixed(2)}`
    );
  }
}

async function runYtDlpTikTok(url: string, jobDir: string, mode: 'video' | 'audio'): Promise<string> {
  const bin = getYtDlpBinary();
  const cookieInfo = loadTikTokCookies();
  const cookiesPath = writeTempCookies(jobDir, cookieInfo);
  const outTpl = path.join(jobDir, 'tt-source.%(ext)s');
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
    .filter((f) => f.startsWith('tt-source.') && !f.endsWith('.part') && !f.endsWith('.ytdl'));
  if (files.length === 0) {
    throw new Error('yt-dlp terminó sin generar archivo de TikTok.');
  }
  return path.join(jobDir, files[0]);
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
      videoCodec: String(v?.codec_name || '').toLowerCase(),
      audioCodec: String(a?.codec_name || '').toLowerCase(),
    };
  } catch {
    return { durationSeconds: 0, width: 0, height: 0, videoCodec: '', audioCodec: '' };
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
      ['-y', '-ss', '0.5', '-i', mp4Path, '-vframes', '1', '-vf', 'scale=320:-1', '-q:v', '6', thumbPath],
      { timeout: 10_000 }
    );
    if (fs.existsSync(thumbPath)) return fs.readFileSync(thumbPath);
  } catch {
    // Ignore thumbnail error
  }
  return undefined;
}

export async function resolveTikTokMeta(rawInput: string): Promise<TikTokMeta> {
  const url = extractTikTokUrl(rawInput);
  try {
    const direct = await resolveTikTokPageDirect(url);
    const enriched =
      direct.images.length > 0 ? await enrichPhotoPostWithLiveImages(url, direct) : direct;
    return enriched.meta;
  } catch {
    try {
      const wm = await resolveTikTokViaTikWm(url);
      return wm.meta;
    } catch (err: any) {
      throw new Error(err?.message || 'No se pudo obtener información del enlace de TikTok.');
    }
  }
}

async function downloadImageBuffer(
  url: string,
  cookieHeader: string,
  maxBytes: number = 15 * 1024 * 1024
): Promise<{ buffer: Buffer; mimetype: string }> {
  const { res } = await fetchWithValidatedRedirects(
    url,
    {
      'User-Agent': BROWSER_UA,
      Referer: 'https://www.tiktok.com/',
      Accept: 'image/*,*/*;q=0.8',
    },
    cookieHeader,
    25_000,
    (hopUrl) => {
      if (!isAllowedMediaHost(hopUrl)) {
        throw new Error('La URL de imagen no pertenece a un CDN permitido de TikTok.');
      }
    }
  );
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} descargando imagen de TikTok`);
  }
  const contentLen = Number(res.headers.get('content-length') || 0);
  if (contentLen > maxBytes) {
    throw new Error('Una imagen supera el límite de tamaño permitido (15 MB).');
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length === 0 || buffer.length > maxBytes) {
    throw new Error('Imagen vacía o demasiado grande.');
  }
  const contentType = (res.headers.get('content-type') || 'image/jpeg').split(';')[0].trim();
  return {
    buffer,
    mimetype: contentType.startsWith('image/') ? contentType : 'image/jpeg',
  };
}

async function downloadLiveVideoBuffer(
  url: string,
  cookieHeader: string,
  maxBytes: number = 15 * 1024 * 1024
): Promise<{ buffer: Buffer; mimetype: string }> {
  const { res } = await fetchWithValidatedRedirects(
    url,
    {
      'User-Agent': BROWSER_UA,
      Referer: 'https://www.tiktok.com/',
      Accept: 'video/mp4,video/*;q=0.9,*/*;q=0.8',
    },
    cookieHeader,
    30_000,
    (hopUrl) => {
      if (!isAllowedMediaHost(hopUrl)) {
        throw new Error('La URL de video animado no pertenece a un CDN permitido de TikTok.');
      }
    }
  );
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} descargando video animado de TikTok`);
  }
  const contentLen = Number(res.headers.get('content-length') || 0);
  if (contentLen > maxBytes) {
    throw new Error('Un video animado supera el límite de tamaño permitido (15 MB).');
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length === 0 || buffer.length > maxBytes) {
    throw new Error('Video animado vacío o demasiado grande.');
  }
  return {
    buffer,
    mimetype: 'video/mp4',
  };
}

async function downloadAllTikTokPhotos(
  resolved: ResolvedTikTokDirect
): Promise<DownloadedTikTokPhotos> {
  const MAX_PHOTOS = 35; // TikTok Photo Mode upper bound
  const specs = resolved.images.slice(0, MAX_PHOTOS);
  const results: Array<DownloadedTikTokPhotoItem | null> = new Array(specs.length).fill(null);

  const concurrency = 4;
  let nextIdx = 0;
  const workers = Array.from({ length: Math.min(concurrency, specs.length) }, async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= specs.length) break;
      const spec = specs[idx];

      // 1. Prefer animated MP4 Live Photo / banner stream when available
      if (spec.liveVideoUrl) {
        try {
          const { buffer, mimetype } = await downloadLiveVideoBuffer(spec.liveVideoUrl, '');
          results[idx] = {
            index: idx + 1,
            mediaType: 'video',
            buffer,
            mimetype,
            width: spec.width,
            height: spec.height,
          };
          continue;
        } catch (err: any) {
          console.warn(
            `[TikTok] live video #${idx + 1} fallo -> fallback imagen:`,
            err?.message || err
          );
        }
      }

      // 2. Static JPEG image (or fallback if live MP4 failed)
      if (!spec.url) continue;
      try {
        const { buffer, mimetype } = await downloadImageBuffer(spec.url, resolved.cookieHeader);
        results[idx] = {
          index: idx + 1,
          mediaType: 'image',
          buffer,
          mimetype,
          width: spec.width,
          height: spec.height,
        };
      } catch (err: any) {
        console.warn(`[TikTok] foto #${idx + 1} fallo:`, err?.message || err);
      }
    }
  });

  await Promise.all(workers);
  const downloaded = results.filter((x): x is DownloadedTikTokPhotoItem => Boolean(x));
  if (downloaded.length === 0) {
    throw new Error('No se pudo descargar ningún elemento de la publicación de TikTok.');
  }

  const liveCount = downloaded.filter((x) => x.mediaType === 'video').length;
  const imageCount = downloaded.length - liveCount;
  console.log(
    `[TikTok] slides OK engine=${resolved.engine} count=${downloaded.length}/${specs.length} liveVideos=${liveCount} images=${imageCount}`
  );

  return {
    kind: 'photos',
    meta: {
      ...resolved.meta,
      postType: 'photos',
      imagesCount: downloaded.length,
      liveCount,
    },
    images: downloaded,
    liveCount,
    engine: resolved.engine,
  };
}

/**
 * Resolves and downloads any TikTok post:
 * - Video posts -> native WhatsApp MP4 H.264/AAC (no watermark)
 * - Photo Mode posts (fotos, fotos animadas Live Photo, banners en movimiento) -> images/MP4s for WhatsApp carousel cards
 */
export async function downloadTikTokMedia(
  rawInput: string
): Promise<DownloadedTikTokVideo | DownloadedTikTokPhotos> {
  const url = extractTikTokUrl(rawInput);
  let lastError = 'No se pudo obtener la publicación de TikTok.';

  // 1. Try direct TikTok rehydration first (automatically rewrites /photo/ -> /video/)
  //    and enrich Photo Mode posts with tikwm live_images for animated/banner MP4 streams.
  try {
    const resolved = await resolveTikTokPageDirect(url);
    if (resolved.images.length > 0) {
      const enriched = await enrichPhotoPostWithLiveImages(url, resolved);
      return await downloadAllTikTokPhotos(enriched);
    }
    return await downloadTikTokVideo(url);
  } catch (err: any) {
    lastError = err?.message || lastError;
    console.warn('[TikTok] media direct fallo:', lastError);
  }

  // 2. Fallback to tikwm (handles photo posts, live_images & videos)
  try {
    const resolved = await resolveTikTokViaTikWm(url);
    if (resolved.images.length > 0) {
      return await downloadAllTikTokPhotos(resolved);
    }
    return await downloadTikTokVideo(url);
  } catch (err: any) {
    lastError = err?.message || lastError;
    console.warn('[TikTok] media tikwm fallo:', lastError);
  }

  // 3. Final fallback to video downloader (includes yt-dlp)
  return downloadTikTokVideo(url);
}

export async function downloadTikTokVideo(rawInput: string): Promise<DownloadedTikTokVideo> {
  const url = extractTikTokUrl(rawInput);
  const [hasFfmpeg, hasFfprobe, hasYtDlp] = await Promise.all([
    checkBinary('ffmpeg', '-version'),
    checkBinary('ffprobe', '-version'),
    checkBinary(getYtDlpBinary(), '--version'),
  ]);

  const jobDir = createTempJobDir('wa-ttv-');
  let keepJobDir = false;
  try {
    let sourcePath = '';
    let meta: TikTokMeta = {
      url,
      title: 'Video de TikTok',
      author: 'TikTok',
      durationSeconds: 0,
      width: 0,
      height: 0,
    };
    let engine: 'tiktok-direct' | 'tikwm' | 'yt-dlp' = 'tiktok-direct';
    let lastError = 'No se pudo descargar el video de TikTok.';

    // 1. Direct TikTok HTML rehydration
    try {
      const resolved = await resolveTikTokPageDirect(url);
      meta = resolved.meta;
      if (meta.durationSeconds > MAX_VIDEO_SECONDS) {
        throw new Error(`El video supera el límite de ${Math.round(MAX_VIDEO_SECONDS / 60)} minutos.`);
      }
      if (!resolved.videoUrl) throw new Error('Sin URL de video directa en TikTok.');
      sourcePath = path.join(jobDir, 'raw.mp4');
      await downloadMediaFile(resolved.videoUrl, sourcePath, resolved.cookieHeader, MAX_DOC_MEDIA_BYTES);
      engine = 'tiktok-direct';
    } catch (err: any) {
      lastError = err?.message || lastError;
      console.warn('[TikTok] direct fallo:', lastError);
      sourcePath = '';
    }

    // 2. Fallback to tikwm public endpoint
    if (!sourcePath) {
      try {
        const resolved = await resolveTikTokViaTikWm(url);
        meta = resolved.meta;
        if (meta.durationSeconds > MAX_VIDEO_SECONDS) {
          throw new Error(`El video supera el límite de ${Math.round(MAX_VIDEO_SECONDS / 60)} minutos.`);
        }
        if (!resolved.videoUrl) throw new Error('tikwm no devolvió URL de video.');
        sourcePath = path.join(jobDir, 'raw.mp4');
        await downloadMediaFile(resolved.videoUrl, sourcePath, '', MAX_DOC_MEDIA_BYTES);
        engine = 'tikwm';
      } catch (err: any) {
        lastError = err?.message || lastError;
        console.warn('[TikTok] tikwm fallo:', lastError);
        sourcePath = '';
      }
    }

    // 3. Fallback to yt-dlp if available
    if (!sourcePath && hasYtDlp) {
      try {
        sourcePath = await runYtDlpTikTok(url, jobDir, 'video');
        engine = 'yt-dlp';
      } catch (err: any) {
        lastError = err?.message || lastError;
        console.warn('[TikTok] yt-dlp fallo:', lastError);
        sourcePath = '';
      }
    }

    if (!sourcePath) {
      throw new Error(lastError);
    }

    const rawStats = fs.statSync(sourcePath);
    if (rawStats.size > MAX_DOC_MEDIA_BYTES) {
      throw new Error(
        `El video pesa ${(rawStats.size / 1024 / 1024).toFixed(1)} MB y supera el límite máximo (${MAX_DOC_MEDIA_MB} MB).`
      );
    }

    // Large videos (> MAX_MEDIA_BYTES) skip heavy re-encoding and stream directly as MP4 documents
    let finalMp4Path = sourcePath;
    if (rawStats.size <= MAX_MEDIA_BYTES) {
      const remuxedPath = path.join(jobDir, 'whatsapp-tt.mp4');
      if (hasFfmpeg) {
        const probe = hasFfprobe ? await probeMediaInfo(sourcePath) : null;
        const isAlreadySafe =
          probe && probe.videoCodec === 'h264' && (probe.audioCodec === 'aac' || probe.audioCodec === '');
        if (isAlreadySafe) {
          await execFileAsync(
            'ffmpeg',
            ['-y', '-i', sourcePath, '-c', 'copy', '-movflags', '+faststart', remuxedPath],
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
              remuxedPath,
            ],
            { timeout: 90_000 }
          );
        }
        finalMp4Path = remuxedPath;
      }
    }

    const stats = fs.statSync(finalMp4Path);
    if (stats.size > MAX_DOC_MEDIA_BYTES) {
      throw new Error(
        `El video pesa ${(stats.size / 1024 / 1024).toFixed(1)} MB y supera el límite máximo (${MAX_DOC_MEDIA_MB} MB).`
      );
    }

    const finalProbe = hasFfprobe ? await probeMediaInfo(finalMp4Path) : null;
    const jpegThumbnail = hasFfmpeg
      ? await extractVideoFrameJpeg(finalMp4Path, path.join(jobDir, 'thumb.jpg'))
      : undefined;

    const asDocument = stats.size > MAX_MEDIA_BYTES;
    let buffer: Buffer = Buffer.alloc(0);
    let filePath: string | undefined;
    let fileName: string | undefined;
    let cleanup: (() => void) | undefined;
    if (asDocument) {
      keepJobDir = true;
      filePath = finalMp4Path;
      fileName = sanitizeMp4Filename(meta.title, 'tiktok-video');
      cleanup = () => removeTempJobDir(jobDir);
    } else {
      buffer = fs.readFileSync(finalMp4Path);
    }

    console.log(
      `[TikTok] video OK engine=${engine} sizeMB=${(stats.size / 1024 / 1024).toFixed(2)}` +
        (asDocument ? ' asDocument=true' : '')
    );

    return {
      kind: 'video',
      meta: {
        ...meta,
        durationSeconds: finalProbe?.durationSeconds || meta.durationSeconds || 1,
      },
      buffer,
      filePath,
      fileName,
      sizeBytes: stats.size,
      asDocument,
      cleanup,
      mimetype: 'video/mp4',
      seconds: finalProbe?.durationSeconds || meta.durationSeconds || 1,
      width: finalProbe?.width || meta.width || 576,
      height: finalProbe?.height || meta.height || 1024,
      jpegThumbnail,
      engine,
    };
  } finally {
    if (!keepJobDir) {
      removeTempJobDir(jobDir);
    }
  }
}

export async function downloadTikTokVoiceNote(rawInput: string): Promise<DownloadedTikTokVoice> {
  const url = extractTikTokUrl(rawInput);
  const [hasFfmpeg, hasFfprobe, hasYtDlp] = await Promise.all([
    checkBinary('ffmpeg', '-version'),
    checkBinary('ffprobe', '-version'),
    checkBinary(getYtDlpBinary(), '--version'),
  ]);
  if (!hasFfmpeg) {
    throw new Error('Falta "ffmpeg" en el servidor para convertir el audio de TikTok a Nota de Voz OGG/Opus.');
  }

  const jobDir = createTempJobDir('wa-tta-');
  try {
    let sourcePath = '';
    let meta: TikTokMeta = {
      url,
      title: 'Audio de TikTok',
      author: 'TikTok',
      durationSeconds: 0,
      width: 0,
      height: 0,
    };
    let engine: 'tiktok-direct' | 'tikwm' | 'yt-dlp' = 'tiktok-direct';
    let lastError = 'No se pudo descargar el audio de TikTok.';

    try {
      const resolved = await resolveTikTokPageDirect(url);
      meta = resolved.meta;
      if (meta.durationSeconds > MAX_AUDIO_SECONDS) {
        throw new Error(`El audio supera el límite de ${Math.round(MAX_AUDIO_SECONDS / 60)} minutos.`);
      }
      const targetUrl = resolved.audioUrl || resolved.videoUrl;
      if (!targetUrl) throw new Error('Sin URL de audio en TikTok.');
      sourcePath = path.join(jobDir, 'audio-raw.bin');
      await downloadMediaFile(targetUrl, sourcePath, resolved.cookieHeader, MAX_MEDIA_BYTES);
      engine = 'tiktok-direct';
    } catch (err: any) {
      lastError = err?.message || lastError;
      console.warn('[TikTok] audio direct fallo:', lastError);
      sourcePath = '';
    }

    if (!sourcePath) {
      try {
        const resolved = await resolveTikTokViaTikWm(url);
        meta = resolved.meta;
        if (meta.durationSeconds > MAX_AUDIO_SECONDS) {
          throw new Error(`El audio supera el límite de ${Math.round(MAX_AUDIO_SECONDS / 60)} minutos.`);
        }
        const targetUrl = resolved.audioUrl || resolved.videoUrl;
        if (!targetUrl) throw new Error('tikwm no devolvió URL de audio.');
        sourcePath = path.join(jobDir, 'audio-raw.bin');
        await downloadMediaFile(targetUrl, sourcePath, '', MAX_MEDIA_BYTES);
        engine = 'tikwm';
      } catch (err: any) {
        lastError = err?.message || lastError;
        console.warn('[TikTok] audio tikwm fallo:', lastError);
        sourcePath = '';
      }
    }

    if (!sourcePath && hasYtDlp) {
      try {
        sourcePath = await runYtDlpTikTok(url, jobDir, 'audio');
        engine = 'yt-dlp';
      } catch (err: any) {
        lastError = err?.message || lastError;
        console.warn('[TikTok] audio yt-dlp fallo:', lastError);
        sourcePath = '';
      }
    }

    if (!sourcePath) {
      throw new Error(lastError);
    }

    const oggPath = path.join(jobDir, 'voice-tt.ogg');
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

    console.log(`[TikTok] audio OK engine=${engine} sizeKB=${Math.round(stats.size / 1024)} dur=${formatDurationClock(probe?.durationSeconds || meta.durationSeconds || 1)}`);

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
    removeTempJobDir(jobDir);
  }
}
