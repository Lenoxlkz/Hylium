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

const ALLOWED_IG_HOSTS = new Set([
  'instagram.com',
  'www.instagram.com',
  'm.instagram.com',
  'instagr.am',
  'www.instagr.am',
]);

const ALLOWED_IG_MEDIA_SUFFIXES = [
  'cdninstagram.com',
  'fbcdn.net',
  'instagram.com',
];

const EMBED_BOT_UA = 'curl/8.5.0';
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const IG_APP_ID = '936619743392459';
const SHORTCODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

const MAX_AUDIO_SECONDS = Math.max(60, Number(process.env.YT_MAX_AUDIO_SECONDS) || 1500);
const MAX_MEDIA_MB = Math.max(10, Math.min(95, Number(process.env.YT_MAX_MEDIA_MB) || 55));
const MAX_MEDIA_BYTES = MAX_MEDIA_MB * 1024 * 1024;
const MAX_CAROUSEL_ITEM_BYTES = 18 * 1024 * 1024;

export interface InstagramMeta {
  url: string;
  shortcode: string;
  title: string;
  author: string;
  photosCount: number;
  videosCount: number;
  itemsCount: number;
  durationSeconds: number;
  hasBackgroundAudio?: boolean;
  silentVideosNotice?: boolean;
}

export interface DownloadedInstagramMediaItem {
  index: number;
  mediaType: 'image' | 'video';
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

export interface DownloadedInstagramPost {
  kind: 'media';
  meta: InstagramMeta;
  items: DownloadedInstagramMediaItem[];
  engine: 'ig-api' | 'ig-polaris' | 'ig-embed' | 'ig-embed-dom' | 'yt-dlp';
}

export interface DownloadedInstagramVoice {
  kind: 'voice';
  meta: InstagramMeta;
  buffer: Buffer;
  mimetype: 'audio/ogg; codecs=opus';
  ptt: true;
  seconds: number;
  waveform?: Uint8Array;
  engine: 'ig-api' | 'ig-polaris' | 'ig-embed' | 'ig-embed-dom' | 'yt-dlp';
}

interface ResolvedIGMediaSpec {
  type: 'image' | 'video';
  url: string;
  width: number;
  height: number;
  durationSeconds: number;
  hasAudio?: boolean;
}

interface ResolvedIGPost {
  meta: InstagramMeta;
  items: ResolvedIGMediaSpec[];
  musicUrl?: string;
  engine: 'ig-api' | 'ig-polaris' | 'ig-embed' | 'ig-embed-dom';
}

interface ParsedCookieInfo {
  rawNetscape: string | null;
  header: string | null;
  csrfToken: string | null;
  source: 'IG_COOKIES_B64' | 'IG_COOKIES' | 'IG_COOKIES_PATH' | 'none';
  format: 'netscape' | 'json' | 'header' | 'none';
  count: number;
  hasSessionId: boolean;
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

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

function shortcodeToMediaId(shortcode: string): string {
  let id = 0n;
  for (const ch of shortcode) {
    const idx = SHORTCODE_ALPHABET.indexOf(ch);
    if (idx === -1) {
      throw new Error('Shortcode de Instagram inválido.');
    }
    id = id * 64n + BigInt(idx);
  }
  return id.toString();
}

export function extractInstagramUrl(input: string): {
  url: string;
  shortcode: string;
  kindHint: 'p' | 'reel' | 'tv';
} {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('Debes indicar un enlace público de Instagram.');
  }
  const match = trimmed.match(/https?:\/\/[^\s]+/i);
  const candidate = match ? match[0] : trimmed;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('El enlace de Instagram no es válido.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Solo se permiten enlaces HTTPS/HTTP oficiales de Instagram.');
  }
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_IG_HOSTS.has(host)) {
    throw new Error('Solo se permiten enlaces oficiales de Instagram (instagram.com).');
  }

  // Matches /p/<code>, /reel/<code>, /reels/<code>, /tv/<code>, and optional /<username>/p/<code>
  const pathMatch = parsed.pathname.match(
    /^\/(?:[A-Za-z0-9._]{1,35}\/)?(p|reels?|tv)\/([A-Za-z0-9_-]{5,30})/i
  );
  if (!pathMatch) {
    throw new Error(
      'El enlace debe apuntar a una publicación o reel de Instagram (/p/..., /reel/... o /tv/...).'
    );
  }
  const rawKind = pathMatch[1].toLowerCase();
  const kindHint: 'p' | 'reel' | 'tv' =
    rawKind === 'tv' ? 'tv' : rawKind.startsWith('reel') ? 'reel' : 'p';
  const shortcode = pathMatch[2];
  return {
    url: `https://www.instagram.com/${kindHint}/${shortcode}/`,
    shortcode,
    kindHint,
  };
}

function isAllowedIgMediaHost(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_IG_MEDIA_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
  } catch {
    return false;
  }
}

function formatIgCookieDiag(info: ParsedCookieInfo): string {
  if (!info.header) {
    return info.configuredVar ? `none(invalid:${info.configuredVar},${info.format})` : 'none';
  }
  return `${info.source}(${info.format},${info.count},sid=${info.hasSessionId},csrf=${Boolean(info.csrfToken)})`;
}

function loadInstagramCookies(): ParsedCookieInfo {
  const rawB64 = process.env.IG_COOKIES_B64?.trim() || '';
  const rawHdr = process.env.IG_COOKIES?.trim() || '';
  const rawPath = process.env.IG_COOKIES_PATH?.trim() || '';

  const parseText = (
    raw: string,
    source: ParsedCookieInfo['source']
  ): ParsedCookieInfo => {
    const parsed = parseCookiesInput(raw, ['instagram.com'], '.instagram.com', [
      'sessionid',
      'csrftoken',
      'ds_user_id',
    ]);
    const header = parsed.header;
    const csrfMatch = header?.match(/(?:^|;\s*)csrftoken=([^;]+)/);
    const hasSessionId = Boolean(header && /(?:^|;\s*)sessionid=[^;\s]+/.test(header));
    return {
      header,
      rawNetscape: parsed.rawNetscape,
      csrfToken: csrfMatch ? csrfMatch[1] : null,
      source: header ? source : 'none',
      format: parsed.format,
      count: parsed.count,
      hasSessionId,
      configuredVar: header ? undefined : source,
    };
  };

  let firstInvalid: ParsedCookieInfo | null = null;
  if (rawB64) {
    const res = parseText(rawB64, 'IG_COOKIES_B64');
    if (res.header) return res;
    firstInvalid = firstInvalid || res;
  }
  if (rawHdr) {
    const res = parseText(rawHdr, 'IG_COOKIES');
    if (res.header) return res;
    firstInvalid = firstInvalid || res;
  }
  if (rawPath) {
    const fileText = readCookieFileSafe(rawPath);
    if (fileText) {
      const res = parseText(fileText, 'IG_COOKIES_PATH');
      if (res.header) return res;
      firstInvalid = firstInvalid || res;
    }
  }
  return (
    firstInvalid || {
      header: null,
      rawNetscape: null,
      csrfToken: null,
      source: 'none',
      format: 'none',
      count: 0,
      hasSessionId: false,
    }
  );
}

function writeTempIgCookies(jobDir: string, info: ParsedCookieInfo): string | null {
  if (!info.header && !info.rawNetscape) return null;
  const outPath = path.join(jobDir, 'ig-cookies.tmp.txt');
  if (info.rawNetscape) {
    const lines = ['# Netscape HTTP Cookie File'];
    for (const rawLine of info.rawNetscape.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || /[\r\n\0]/.test(line) || (line.startsWith('#') && !line.startsWith('#HttpOnly_'))) continue;
      const clean = line.startsWith('#HttpOnly_') ? line.slice('#HttpOnly_'.length) : line;
      const parts = clean.split('\t');
      if (parts.length < 7) continue;
      if (/[\r\n\t\s;\0]/.test(parts[0]) || !parts[0].toLowerCase().includes('instagram.com')) continue;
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
    lines.push(`.instagram.com\tTRUE\t/\tTRUE\t${expires}\t${name}\t${value}`);
  }
  fs.writeFileSync(outPath, lines.join('\n') + '\n', { mode: 0o600 });
  return outPath;
}

function buildIgTitle(rawText: string | undefined, photosCount: number, videosCount: number): string {
  const cleaned = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (cleaned) return cleaned.slice(0, 160);
  if (videosCount > 0 && photosCount > 0) return 'Publicación multimedia de Instagram';
  if (videosCount > 1) return `${videosCount} videos de Instagram`;
  if (videosCount === 1) return 'Video de Instagram';
  if (photosCount > 1) return `${photosCount} fotos de Instagram`;
  return 'Publicación de Instagram';
}

function pickBestCandidate(list: any[] | undefined): { url: string; width: number; height: number } | null {
  if (!Array.isArray(list) || list.length === 0) return null;
  const valid = list
    .filter((c) => typeof c?.url === 'string' && c.url.startsWith('http') && isAllowedIgMediaHost(c.url))
    .sort((a, b) => Number(b.width || 0) * Number(b.height || 0) - Number(a.width || 0) * Number(a.height || 0));
  if (valid.length === 0) return null;
  return {
    url: valid[0].url,
    width: Number(valid[0].width || 0),
    height: Number(valid[0].height || 0),
  };
}

function extractDashAudioUrl(manifest: unknown): string | undefined {
  if (typeof manifest !== 'string' || !manifest.includes('contentType="audio"')) {
    return undefined;
  }
  const setMatch = manifest.match(/<AdaptationSet[^>]*contentType="audio"[\s\S]*?<\/AdaptationSet>/i);
  if (!setMatch) return undefined;
  const baseMatch = setMatch[0].match(/<BaseURL>([^<]+)<\/BaseURL>/i);
  if (!baseMatch?.[1]) return undefined;
  const url = decodeHtmlEntities(baseMatch[1].trim());
  return isAllowedIgMediaHost(url) ? url : undefined;
}

function extractMusicUrlFromRoot(root: any): string | undefined {
  const candidates = [
    root?.clips_metadata?.music_info?.music_asset_info?.progressive_download_url,
    root?.clips_metadata?.music_info?.music_asset_info?.fast_start_progressive_download_url,
    root?.music_metadata?.music_info?.music_asset_info?.progressive_download_url,
    root?.music_metadata?.music_info?.music_asset_info?.fast_start_progressive_download_url,
    root?.clips_metadata?.original_sound_info?.progressive_download_url,
    root?.music_metadata?.original_sound_info?.progressive_download_url,
    root?.seo_original_audio?.progressive_download_url,
    root?.carousel_media_audio?.progressive_download_url,
    root?.audio_asset_info?.progressive_download_url,
    root?.music_info?.music_asset_info?.progressive_download_url,
    root?.music_info?.music_asset_info?.fast_start_progressive_download_url,
    root?.audio_src,
    root?.audio_url,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.startsWith('http') && isAllowedIgMediaHost(c)) {
      return c;
    }
  }
  return undefined;
}

function unescapeJsonUrlLiteral(raw: string): string {
  return raw
    .replace(/\\\//g, '/')
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function extractRawIgMusicUrlFromHtml(html: string): string | undefined {
  const keys = [
    'fast_start_progressive_download_url',
    'progressive_download_url',
    'audio_src',
    'audio_url',
  ];
  for (const key of keys) {
    const re = new RegExp(`"${key}"\\s*:\\s*"(https?:\\\\?/\\\\?/[^"]+)"`, 'gi');
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) !== null) {
      const candidate = decodeHtmlEntities(unescapeJsonUrlLiteral(m[1]));
      if (isAllowedIgMediaHost(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

function parseMediaObjectToPost(
  root: any,
  canonicalUrl: string,
  shortcode: string,
  engine: 'ig-api' | 'ig-polaris'
): ResolvedIGPost {
  // Always inspect per-item media fields (never rely on /p/ vs /reel/ URL shape)
  const rawChildren: any[] = Array.isArray(root.carousel_media) ? root.carousel_media : [root];
  const items: ResolvedIGMediaSpec[] = [];
  let dashAudioFallback: string | undefined;

  for (const child of rawChildren) {
    const isVideo =
      child?.media_type === 2 ||
      (Array.isArray(child?.video_versions) && child.video_versions.length > 0);
    if (isVideo) {
      const best = pickBestCandidate(child.video_versions);
      if (best) {
        if (!dashAudioFallback && child?.has_audio !== false) {
          dashAudioFallback = extractDashAudioUrl(child?.video_dash_manifest);
        }
        items.push({
          type: 'video',
          url: best.url,
          width: best.width || Number(child.original_width || 0),
          height: best.height || Number(child.original_height || 0),
          durationSeconds: Math.max(0, Math.round(Number(child.video_duration || 0))),
          hasAudio: typeof child?.has_audio === 'boolean' ? child.has_audio : undefined,
        });
        continue;
      }
    }
    const bestImg = pickBestCandidate(child?.image_versions2?.candidates);
    if (bestImg) {
      items.push({
        type: 'image',
        url: bestImg.url,
        width: bestImg.width || Number(child?.original_width || 0),
        height: bestImg.height || Number(child?.original_height || 0),
        durationSeconds: 0,
      });
    }
  }

  if (items.length === 0) {
    throw new Error('No se encontraron fotos ni videos descargables en Instagram.');
  }

  const musicUrl = extractMusicUrlFromRoot(root) || dashAudioFallback;
  const photosCount = items.filter((x) => x.type === 'image').length;
  const videosCount = items.length - photosCount;
  const author = root.user?.username ? `@${root.user.username}` : 'Instagram';
  const durationSeconds = items.reduce((m, it) => Math.max(m, it.durationSeconds), 0);
  const allVideosMarkedSilent =
    videosCount > 0 && items.filter((x) => x.type === 'video').every((x) => x.hasAudio === false);

  return {
    meta: {
      url: canonicalUrl,
      shortcode,
      title: buildIgTitle(root.caption?.text, photosCount, videosCount),
      author,
      photosCount,
      videosCount,
      itemsCount: items.length,
      durationSeconds,
      hasBackgroundAudio: Boolean(musicUrl),
      silentVideosNotice: allVideosMarkedSilent && !musicUrl ? true : undefined,
    },
    items,
    musicUrl,
    engine,
  };
}

/**
 * Tier 1: Authenticated Instagram API (only attempted when IG_COOKIES_* is configured).
 * Unlocks restricted/age-gated reels, full carousels, and background audio URLs on feed/carousel posts.
 */
async function resolveViaAuthenticatedApi(
  canonicalUrl: string,
  shortcode: string,
  cookies: ParsedCookieInfo
): Promise<ResolvedIGPost> {
  if (!cookies.header) {
    throw new Error('Sin cookies de Instagram configuradas.');
  }
  const mediaId = shortcodeToMediaId(shortcode);
  const res = await fetch(`https://www.instagram.com/api/v1/media/${mediaId}/info/`, {
    headers: {
      'User-Agent': BROWSER_UA,
      Accept: '*/*',
      'Accept-Language': 'es-ES,es;q=0.9,en-US;q=0.8,en;q=0.7',
      'X-IG-App-ID': IG_APP_ID,
      'X-ASBD-ID': '129477',
      'X-IG-WWW-Claim': '0',
      'X-Requested-With': 'XMLHttpRequest',
      'Sec-Fetch-Site': 'same-origin',
      'Sec-Fetch-Mode': 'cors',
      'Sec-Fetch-Dest': 'empty',
      Origin: 'https://www.instagram.com',
      ...(cookies.csrfToken ? { 'X-CSRFToken': cookies.csrfToken } : {}),
      Cookie: cookies.header,
      Referer: canonicalUrl,
    },
    redirect: 'manual',
    signal: AbortSignal.timeout(12_000),
  });
  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get('location') || '';
    const reason = /login/i.test(loc)
      ? 'redirigió a inicio de sesión (cookies vencidas o bloqueadas)'
      : /challenge|checkpoint/i.test(loc)
        ? 'redirigió a verificación de seguridad/challenge'
        : `redirigió (HTTP ${res.status})`;
    throw new Error(`Instagram API ${reason}`);
  }
  if (!res.ok) {
    throw new Error(`Instagram API respondió HTTP ${res.status}`);
  }
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  const text = await res.text();
  if (!ct.includes('json') && text.trimStart().startsWith('<')) {
    const isChallenge = /challenge|checkpoint/i.test(text);
    const isLogin = /"login_page"|accounts\/login/i.test(text);
    throw new Error(
      isChallenge
        ? 'Instagram API devolvió página de verificación/challenge'
        : isLogin
          ? 'Instagram API devolvió pantalla de login (cookies vencidas o bloqueadas por IP)'
          : 'Instagram API devolvió HTML en lugar de JSON (posible bloqueo temporal de IP o sesión)'
    );
  }
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('Instagram API devolvió una respuesta no-JSON inválida.');
  }
  const root = Array.isArray(json?.items) ? json.items[0] : null;
  if (!root) {
    throw new Error('Instagram API no devolvió la publicación.');
  }

  return parseMediaObjectToPost(root, canonicalUrl, shortcode, 'ig-api');
}

function findMediaObjectInJson(node: any, shortcode: string, depth = 0): any | null {
  if (!node || typeof node !== 'object' || depth > 40) return null;
  if (Array.isArray(node)) {
    for (const el of node) {
      const found = findMediaObjectInJson(el, shortcode, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (
    node.xig_polaris_media?.if_not_gated_logged_out &&
    typeof node.xig_polaris_media.if_not_gated_logged_out === 'object'
  ) {
    return node.xig_polaris_media.if_not_gated_logged_out;
  }
  if (
    (node.code === shortcode || node.shortcode === shortcode) &&
    (Array.isArray(node.carousel_media) ||
      Array.isArray(node.video_versions) ||
      Array.isArray(node.image_versions2?.candidates))
  ) {
    return node;
  }
  for (const val of Object.values(node)) {
    if (val && typeof val === 'object') {
      const found = findMediaObjectInJson(val, shortcode, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Tier 1B: Authenticated Instagram web page SSR (when /api/v1/media/{id}/info/ returns HTML/redirect).
 */
async function resolveViaAuthenticatedWebPage(
  canonicalUrl: string,
  shortcode: string,
  cookies: ParsedCookieInfo
): Promise<ResolvedIGPost> {
  if (!cookies.header) {
    throw new Error('Sin cookies de Instagram configuradas.');
  }
  const res = await fetch(`https://www.instagram.com/p/${shortcode}/`, {
    headers: {
      'User-Agent': BROWSER_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'es-ES,es;q=0.9,en-US;q=0.8,en;q=0.7',
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'none',
      'Sec-Fetch-User': '?1',
      'Upgrade-Insecure-Requests': '1',
      Cookie: cookies.header,
    },
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get('location') || '';
    throw new Error(
      /login|challenge|checkpoint/i.test(loc)
        ? 'Instagram web redirigió a login/verificación (cookies vencidas o bloqueadas)'
        : `Instagram web redirigió (HTTP ${res.status})`
    );
  }
  if (!res.ok) {
    throw new Error(`Instagram web respondió HTTP ${res.status}`);
  }
  const html = await res.text();
  const rawMusic = extractRawIgMusicUrlFromHtml(html);

  const scriptRe = /<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = scriptRe.exec(html)) !== null) {
    const raw = match[1];
    if (
      !raw.includes('xig_polaris_media') &&
      !raw.includes('music_metadata') &&
      !raw.includes('clips_metadata') &&
      !raw.includes(shortcode)
    ) {
      continue;
    }
    try {
      const parsed = JSON.parse(raw);
      const root = findMediaObjectInJson(parsed, shortcode);
      if (root) {
        const post = parseMediaObjectToPost(root, canonicalUrl, shortcode, 'ig-api');
        if (!post.musicUrl && rawMusic) {
          post.musicUrl = rawMusic;
          post.meta.hasBackgroundAudio = true;
        }
        return post;
      }
    } catch {
      // Try next script block
    }
  }

  if (rawMusic) {
    return {
      meta: {
        url: canonicalUrl,
        shortcode,
        title: 'Audio de Instagram',
        author: 'Instagram',
        photosCount: 0,
        videosCount: 0,
        itemsCount: 0,
        durationSeconds: 0,
        hasBackgroundAudio: true,
      },
      items: [],
      musicUrl: rawMusic,
      engine: 'ig-api',
    };
  }

  const isLogin = /accounts\/login|"login_page"|LoginForm/i.test(html);
  const isChallenge = /challenge|checkpoint/i.test(html);
  throw new Error(
    isChallenge
      ? 'Instagram web devolvió verificación/challenge'
      : isLogin
        ? 'Instagram web devolvió pantalla de login'
        : 'Instagram web autenticado no expuso datos del post'
  );
}

function findPolarisMediaObject(node: any): any | null {
  if (!node || typeof node !== 'object') return null;
  if (node.xig_polaris_media?.if_not_gated_logged_out) {
    return node.xig_polaris_media.if_not_gated_logged_out;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findPolarisMediaObject(item);
      if (found) return found;
    }
    return null;
  }
  for (const val of Object.values(node)) {
    if (val && typeof val === 'object') {
      const found = findPolarisMediaObject(val);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Tier 2: Public Instagram main page SSR (`xig_polaris_media.if_not_gated_logged_out`).
 * Works without cookies and resolves even reels that return EmbedBrokenMedia on /embed/captioned/.
 */
async function resolveViaPublicPolarisPage(
  canonicalUrl: string,
  shortcode: string
): Promise<ResolvedIGPost> {
  const res = await fetch(`https://www.instagram.com/p/${shortcode}/`, {
    headers: { 'User-Agent': EMBED_BOT_UA, Accept: 'text/html' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`Instagram SSR respondió HTTP ${res.status}`);
  }
  const html = await res.text();
  if (!html.includes('xig_polaris_media')) {
    throw new Error('Instagram no incluyó datos públicos Polaris en el HTML.');
  }

  const scriptRe = /<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = scriptRe.exec(html)) !== null) {
    const raw = match[1];
    if (!raw.includes('xig_polaris_media')) continue;
    try {
      const parsed = JSON.parse(raw);
      const root = findPolarisMediaObject(parsed);
      if (root) {
        return parseMediaObjectToPost(root, canonicalUrl, shortcode, 'ig-polaris');
      }
    } catch {
      // Try next script block
    }
  }

  throw new Error('No se encontró xig_polaris_media desbloqueado en la página pública.');
}

async function fetchOembedInfo(canonicalUrl: string): Promise<{ title?: string; author?: string }> {
  try {
    const res = await fetch(
      `https://www.instagram.com/api/v1/oembed/?url=${encodeURIComponent(canonicalUrl)}`,
      {
        headers: { 'User-Agent': EMBED_BOT_UA, Accept: 'application/json' },
        signal: AbortSignal.timeout(8_000),
      }
    );
    if (!res.ok) return {};
    const j: any = await res.json();
    return {
      title: typeof j?.title === 'string' ? j.title : undefined,
      author: typeof j?.author_name === 'string' ? `@${j.author_name.replace(/^@/, '')}` : undefined,
    };
  } catch {
    return {};
  }
}

/**
 * Tier 2: Public Instagram embed endpoint (no cookies needed).
 * Using a non-browser User-Agent yields legacy contextJSON with full GraphSidecar / GraphVideo / GraphImage media.
 * Strictly inspects EACH child node's is_video/video_url instead of trusting /p/ vs /reel/ in the URL.
 */
async function resolveViaPublicEmbed(
  canonicalUrl: string,
  shortcode: string
): Promise<ResolvedIGPost> {
  const res = await fetch(`https://www.instagram.com/p/${shortcode}/embed/captioned/`, {
    headers: { 'User-Agent': EMBED_BOT_UA, Accept: 'text/html' },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) {
    throw new Error(`Instagram respondió HTTP ${res.status}`);
  }
  const html = await res.text();

  // 2A. Try parsing contextJSON -> gql_data.shortcode_media
  const ctxMatch = html.match(/"contextJSON":\s*"((?:\\.|[^"\\])*)"/);
  if (ctxMatch && ctxMatch[1]) {
    let parsed: any = null;
    try {
      parsed = JSON.parse(JSON.parse(`"${ctxMatch[1]}"`));
    } catch {
      parsed = null;
    }
    const sm = parsed?.gql_data?.shortcode_media;
    if (sm) {
      const edges: any[] = Array.isArray(sm.edge_sidecar_to_children?.edges)
        ? sm.edge_sidecar_to_children.edges
        : [{ node: sm }];

      const items: ResolvedIGMediaSpec[] = [];
      for (const edge of edges) {
        const node = edge?.node;
        if (!node) continue;

        // CRITICAL: check node.is_video & node.video_url on EACH child node individually
        // (carousel video posts under /p/ have parent is_video=false!).
        const videoUrl =
          typeof node.video_url === 'string' && node.video_url.startsWith('http')
            ? node.video_url
            : '';
        if ((node.is_video || videoUrl) && videoUrl && isAllowedIgMediaHost(videoUrl)) {
          items.push({
            type: 'video',
            url: videoUrl,
            width: Number(node.dimensions?.width || 0),
            height: Number(node.dimensions?.height || 0),
            durationSeconds: Math.max(0, Math.round(Number(node.video_duration || 0))),
          });
          continue;
        }

        const displayUrl =
          typeof node.display_url === 'string' && node.display_url.startsWith('http')
            ? node.display_url
            : '';
        if (displayUrl && isAllowedIgMediaHost(displayUrl)) {
          items.push({
            type: 'image',
            url: displayUrl,
            width: Number(node.dimensions?.width || 0),
            height: Number(node.dimensions?.height || 0),
            durationSeconds: 0,
          });
        }
      }

      if (items.length > 0) {
        const photosCount = items.filter((x) => x.type === 'image').length;
        const videosCount = items.length - photosCount;
        const caption = sm.edge_media_to_caption?.edges?.[0]?.node?.text || '';
        const author = sm.owner?.username ? `@${sm.owner.username}` : 'Instagram';
        const durationSeconds = items.reduce((m, it) => Math.max(m, it.durationSeconds), 0);

        return {
          meta: {
            url: canonicalUrl,
            shortcode,
            title: buildIgTitle(caption, photosCount, videosCount),
            author,
            photosCount,
            videosCount,
            itemsCount: items.length,
            durationSeconds,
          },
          items,
          engine: 'ig-embed',
        };
      }
    }
  }

  // 2B. Fallback DOM extraction when contextJSON is null (common on single photo posts with audio)
  const imgMatch = html.match(/class="EmbeddedMediaImage"[^>]*src="([^"]+)"/);
  if (imgMatch && imgMatch[1]) {
    const imgUrl = decodeHtmlEntities(imgMatch[1]);
    if (isAllowedIgMediaHost(imgUrl)) {
      const oembed = await fetchOembedInfo(canonicalUrl);
      const userMatch = html.match(/class="UsernameText"[^>]*>([^<]+)</);
      const author = oembed.author || (userMatch ? `@${decodeHtmlEntities(userMatch[1]).trim()}` : 'Instagram');
      return {
        meta: {
          url: canonicalUrl,
          shortcode,
          title: buildIgTitle(oembed.title, 1, 0),
          author,
          photosCount: 1,
          videosCount: 0,
          itemsCount: 1,
          durationSeconds: 0,
        },
        items: [{ type: 'image', url: imgUrl, width: 0, height: 0, durationSeconds: 0 }],
        engine: 'ig-embed-dom',
      };
    }
  }

  // 2C. Detect restricted / embed-disabled / private media clearly
  if (html.includes('EmbedBrokenMedia')) {
    throw new Error(
      'Instagram bloqueó la vista pública de esta publicación (puede ser privada, restringida por edad o tener embeds desactivados). Configura IG_COOKIES_B64 para descargarla.'
    );
  }

  throw new Error(
    'No se pudo extraer el contenido público de Instagram. Si es restringido o privado, configura IG_COOKIES_B64.'
  );
}

async function resolveInstagramPost(
  rawInput: string,
  options: { allowAudioOnly?: boolean } = {}
): Promise<{
  post: ResolvedIGPost;
  authFailureReason?: string;
  cookieDiag: string;
}> {
  const { url, shortcode } = extractInstagramUrl(rawInput);
  const cookies = loadInstagramCookies();
  const cookieDiag = formatIgCookieDiag(cookies);
  let authFailureReason: string | undefined;

  if (cookies.header) {
    try {
      return {
        post: await resolveViaAuthenticatedApi(url, shortcode, cookies),
        cookieDiag,
      };
    } catch (apiErr: any) {
      authFailureReason = apiErr?.message || String(apiErr);
      console.warn(
        `[Instagram] API autenticada (${cookieDiag}) fallo -> web autenticada:`,
        authFailureReason
      );
    }
    try {
      const authWeb = await resolveViaAuthenticatedWebPage(url, shortcode, cookies);
      if (authWeb.items.length > 0 || (options.allowAudioOnly && authWeb.musicUrl)) {
        return { post: authWeb, authFailureReason, cookieDiag };
      }
    } catch (webErr: any) {
      const webMsg = webErr?.message || String(webErr);
      authFailureReason = authFailureReason ? `${authFailureReason} | ${webMsg}` : webMsg;
      console.warn(
        `[Instagram] web autenticada (${cookieDiag}) fallo -> Polaris público:`,
        webMsg
      );
    }
  }

  try {
    return {
      post: await resolveViaPublicPolarisPage(url, shortcode),
      authFailureReason,
      cookieDiag,
    };
  } catch (polarisErr: any) {
    console.warn('[Instagram] Polaris público fallo -> embed público:', polarisErr?.message || polarisErr);
  }

  return {
    post: await resolveViaPublicEmbed(url, shortcode),
    authFailureReason,
    cookieDiag,
  };
}

export async function resolveInstagramMeta(rawInput: string): Promise<InstagramMeta> {
  const { post } = await resolveInstagramPost(rawInput);
  return post.meta;
}

async function downloadIgBuffer(
  url: string,
  expectedType: 'image' | 'video' | 'audio',
  maxBytes: number
): Promise<{ buffer: Buffer; mimetype: string }> {
  const accept =
    expectedType === 'video'
      ? 'video/mp4,video/*;q=0.9,*/*;q=0.8'
      : expectedType === 'audio'
      ? 'audio/*,*/*;q=0.8'
      : 'image/*,*/*;q=0.8';
  const res = await downloadBufferChunked(url, {
    maxBytes,
    headers: {
      'User-Agent': EMBED_BOT_UA,
      Accept: accept,
    },
    timeoutMs: expectedType === 'video' ? 75_000 : 25_000,
    validateUrl: isAllowedIgMediaHost,
  });
  const rawCt = res.contentType;
  const mimetype =
    expectedType === 'video'
      ? 'video/mp4'
      : expectedType === 'audio'
      ? rawCt.startsWith('audio/')
        ? rawCt
        : 'audio/mp4'
      : rawCt.startsWith('image/')
      ? rawCt
      : 'image/jpeg';
  return { buffer: res.buffer, mimetype };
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

async function runYtDlpInstagram(url: string, jobDir: string, mode: 'video' | 'audio'): Promise<string> {
  const bin = getYtDlpBinary();
  const cookiesPath = writeTempIgCookies(jobDir, loadInstagramCookies());
  const outTpl = path.join(jobDir, 'ig-source.%(ext)s');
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
    .filter((f) => f.startsWith('ig-source.') && !f.endsWith('.part') && !f.endsWith('.ytdl'));
  if (files.length === 0) {
    throw new Error('yt-dlp terminó sin generar archivo de Instagram.');
  }
  return path.join(jobDir, files[0]);
}

export async function downloadInstagramMedia(rawInput: string): Promise<DownloadedInstagramPost> {
  const target = extractInstagramUrl(rawInput);
  const [hasFfmpeg, hasFfprobe, hasYtDlp] = await Promise.all([
    checkBinary('ffmpeg', '-version'),
    checkBinary('ffprobe', '-version'),
    checkBinary(getYtDlpBinary(), '--version'),
  ]);

  let resolved: ResolvedIGPost | null = null;
  let lastError = 'No se pudo obtener la publicación de Instagram.';

  try {
    const res = await resolveInstagramPost(target.url, { allowAudioOnly: false });
    resolved = res.post;
  } catch (err: any) {
    lastError = err?.message || lastError;
    console.warn('[Instagram] resolve fallo:', lastError);
  }

  if (resolved && resolved.items.length > 0) {
    const isSingle = resolved.items.length === 1;
    const maxItemBytes = isSingle ? MAX_DOC_MEDIA_BYTES : MAX_CAROUSEL_ITEM_BYTES;
    const specs = resolved.items.slice(0, 20);
    const results: Array<DownloadedInstagramMediaItem | null> = new Array(specs.length).fill(null);
    let lastItemError = '';

    // Pre-download shared background music once when authenticated API provides it
    // and at least one video clip in the post lacks embedded audio.
    let sharedMusicBuffer: Buffer | null = null;
    const needsMusicMux =
      hasFfmpeg &&
      Boolean(resolved.musicUrl) &&
      specs.some((s) => s.type === 'video' && s.hasAudio === false);
    if (needsMusicMux && resolved.musicUrl) {
      try {
        const musicDl = await downloadIgBuffer(resolved.musicUrl, 'audio', 12 * 1024 * 1024);
        sharedMusicBuffer = musicDl.buffer;
      } catch (err: any) {
        console.warn('[Instagram] no se pudo descargar audio de fondo para mux:', err?.message || err);
      }
    }

    const concurrency = 4;
    let nextIdx = 0;
    let silentVideosCount = 0;
    const workers = Array.from({ length: Math.min(concurrency, specs.length) }, async () => {
      while (true) {
        const idx = nextIdx++;
        if (idx >= specs.length) break;
        const spec = specs[idx];
        try {
          if (isSingle && spec.type === 'video') {
            const jobDir = createTempJobDir('wa-igv-');
            let keepJobDir = false;
            try {
              const tmpMp4 = path.join(jobDir, 'v.mp4');
              const dl = await downloadToFileChunked(spec.url, tmpMp4, {
                maxBytes: maxItemBytes,
                headers: {
                  'User-Agent': EMBED_BOT_UA,
                  Accept: 'video/mp4,video/*;q=0.9,*/*;q=0.8',
                },
                timeoutMs: 90_000,
                validateUrl: isAllowedIgMediaHost,
                logLabel: 'Instagram',
              });
              let activePath = tmpMp4;
              let activeSize = dl.totalBytes || fs.statSync(tmpMp4).size;
              let width = spec.width;
              let height = spec.height;
              let seconds = spec.durationSeconds;
              let jpegThumbnail: Buffer | undefined;

              if (hasFfmpeg) {
                const probe = hasFfprobe ? await probeMediaInfo(activePath) : null;
                if (probe?.width) width = probe.width;
                if (probe?.height) height = probe.height;
                if (probe?.durationSeconds) seconds = probe.durationSeconds;

                if (sharedMusicBuffer && activeSize <= MAX_MEDIA_BYTES && (!probe || !probe.hasAudio)) {
                  const tmpAud = path.join(jobDir, 'a.m4a');
                  const outMp4 = path.join(jobDir, 'mux.mp4');
                  fs.writeFileSync(tmpAud, sharedMusicBuffer);
                  try {
                    await execFileAsync(
                      'ffmpeg',
                      [
                        '-y',
                        '-i',
                        tmpMp4,
                        '-stream_loop',
                        '-1',
                        '-i',
                        tmpAud,
                        '-map',
                        '0:v:0',
                        '-map',
                        '1:a:0',
                        '-c:v',
                        'copy',
                        '-c:a',
                        'aac',
                        '-b:a',
                        '128k',
                        '-shortest',
                        '-movflags',
                        '+faststart',
                        outMp4,
                      ],
                      { timeout: 25_000 }
                    );
                    if (fs.existsSync(outMp4)) {
                      const muxStats = fs.statSync(outMp4);
                      if (muxStats.size > 0 && muxStats.size <= maxItemBytes) {
                        activePath = outMp4;
                        activeSize = muxStats.size;
                      }
                    }
                  } catch (muxErr: any) {
                    console.warn(`[Instagram] mux audio item #${idx + 1} fallo:`, muxErr?.message || muxErr);
                  }
                } else if (probe && !probe.hasAudio) {
                  silentVideosCount++;
                }

                jpegThumbnail = await extractVideoFrameJpeg(activePath, path.join(jobDir, 't.jpg'));
              } else if (spec.hasAudio === false) {
                silentVideosCount++;
              }

              if (activeSize > MAX_MEDIA_BYTES) {
                keepJobDir = true;
                results[idx] = {
                  index: idx + 1,
                  mediaType: 'video',
                  buffer: Buffer.alloc(0),
                  filePath: activePath,
                  fileName: sanitizeMp4Filename(resolved!.meta.title, `instagram-${resolved!.meta.shortcode}`),
                  sizeBytes: activeSize,
                  asDocument: true,
                  cleanup: () => removeTempJobDir(jobDir),
                  mimetype: 'video/mp4',
                  width,
                  height,
                  seconds,
                  jpegThumbnail,
                };
              } else {
                results[idx] = {
                  index: idx + 1,
                  mediaType: 'video',
                  buffer: fs.readFileSync(activePath),
                  sizeBytes: activeSize,
                  mimetype: 'video/mp4',
                  width,
                  height,
                  seconds,
                  jpegThumbnail,
                };
              }
              continue;
            } finally {
              if (!keepJobDir) {
                removeTempJobDir(jobDir);
              }
            }
          }

          const downloaded = await downloadIgBuffer(spec.url, spec.type, maxItemBytes);
          let videoBuffer = downloaded.buffer;
          let jpegThumbnail: Buffer | undefined;
          let width = spec.width;
          let height = spec.height;
          let seconds = spec.durationSeconds;

          if (spec.type === 'video' && hasFfmpeg && sharedMusicBuffer && spec.hasAudio === false) {
            const jobDir = createTempJobDir('wa-igv-');
            try {
              const tmpMp4 = path.join(jobDir, 'v.mp4');
              fs.writeFileSync(tmpMp4, videoBuffer);
              const probe = hasFfprobe ? await probeMediaInfo(tmpMp4) : null;
              if (probe?.width) width = probe.width;
              if (probe?.height) height = probe.height;
              if (probe?.durationSeconds) seconds = probe.durationSeconds;

              if (!probe || !probe.hasAudio) {
                const tmpAud = path.join(jobDir, 'a.m4a');
                const outMp4 = path.join(jobDir, 'mux.mp4');
                fs.writeFileSync(tmpAud, sharedMusicBuffer);
                try {
                  await execFileAsync(
                    'ffmpeg',
                    [
                      '-y',
                      '-i',
                      tmpMp4,
                      '-stream_loop',
                      '-1',
                      '-i',
                      tmpAud,
                      '-map',
                      '0:v:0',
                      '-map',
                      '1:a:0',
                      '-c:v',
                      'copy',
                      '-c:a',
                      'aac',
                      '-b:a',
                      '128k',
                      '-shortest',
                      '-movflags',
                      '+faststart',
                      outMp4,
                    ],
                    { timeout: 25_000 }
                  );
                  if (fs.existsSync(outMp4)) {
                    const muxed = fs.readFileSync(outMp4);
                    if (muxed.length > 0 && muxed.length <= maxItemBytes) {
                      videoBuffer = muxed;
                    }
                  }
                } catch (muxErr: any) {
                  console.warn(`[Instagram] mux audio item #${idx + 1} fallo:`, muxErr?.message || muxErr);
                }
              } else {
                silentVideosCount++;
              }
            } finally {
              removeTempJobDir(jobDir);
            }
          } else if (spec.type === 'video' && spec.hasAudio === false) {
            silentVideosCount++;
          }

          results[idx] = {
            index: idx + 1,
            mediaType: spec.type,
            buffer: videoBuffer,
            sizeBytes: videoBuffer.length,
            mimetype: downloaded.mimetype,
            width,
            height,
            seconds,
            jpegThumbnail,
          };
        } catch (err: any) {
          lastItemError = err?.message || String(err);
          console.warn(`[Instagram] item #${idx + 1} (${spec.type}) fallo:`, lastItemError);
        }
      }
    });

    await Promise.all(workers);
    const items = results.filter((x): x is DownloadedInstagramMediaItem => Boolean(x));
    if (items.length === 0) {
      throw new Error(lastItemError || 'No se pudo descargar ningún archivo multimedia de Instagram.');
    }

    const videosCount = items.filter((x) => x.mediaType === 'video').length;
    const photosCount = items.length - videosCount;
    const docCount = items.filter((x) => x.asDocument).length;
    const cookieState = loadInstagramCookies().source;
    const silentNotice =
      videosCount > 0 && !sharedMusicBuffer && (resolved.meta.silentVideosNotice || silentVideosCount === videosCount);
    console.log(
      `[Instagram] media OK engine=${resolved.engine} cookies=${cookieState} count=${items.length}/${specs.length} videos=${videosCount} photos=${photosCount}` +
        (sharedMusicBuffer ? ' muxedMusic=true' : '') +
        (silentNotice ? ' silentWithoutSession=true' : '') +
        (docCount > 0 ? ` asDocument=${docCount}` : '')
    );

    return {
      kind: 'media',
      meta: {
        ...resolved.meta,
        photosCount,
        videosCount,
        itemsCount: items.length,
        silentVideosNotice: silentNotice || undefined,
      },
      items,
      engine: resolved.engine,
    };
  }

  // Tier 3: Optional yt-dlp fallback when installed on the server
  if (hasYtDlp) {
    const jobDir = createTempJobDir('wa-igyt-');
    let keepJobDir = false;
    try {
      const sourcePath = await runYtDlpInstagram(target.url, jobDir, 'video');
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
        fileName = sanitizeMp4Filename(`instagram-${target.shortcode}`, 'instagram-video');
        cleanup = () => removeTempJobDir(jobDir);
      } else {
        buffer = fs.readFileSync(sourcePath);
      }
      console.log(
        `[Instagram] media OK engine=yt-dlp count=1/1 sizeMB=${(stats.size / 1024 / 1024).toFixed(2)}` +
          (asDocument ? ' asDocument=true' : '')
      );
      return {
        kind: 'media',
        meta: {
          url: target.url,
          shortcode: target.shortcode,
          title: 'Video de Instagram',
          author: 'Instagram',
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

export async function downloadInstagramVoiceNote(rawInput: string): Promise<DownloadedInstagramVoice> {
  const target = extractInstagramUrl(rawInput);
  const [hasFfmpeg, hasFfprobe, hasYtDlp] = await Promise.all([
    checkBinary('ffmpeg', '-version'),
    checkBinary('ffprobe', '-version'),
    checkBinary(getYtDlpBinary(), '--version'),
  ]);
  if (!hasFfmpeg) {
    throw new Error(
      'Falta "ffmpeg" en el servidor para convertir el audio de Instagram a Nota de Voz OGG/Opus.'
    );
  }

  const jobDir = createTempJobDir('wa-iga-');
  try {
    let sourcePath = '';
    let meta: InstagramMeta = {
      url: target.url,
      shortcode: target.shortcode,
      title: 'Audio de Instagram',
      author: 'Instagram',
      photosCount: 0,
      videosCount: 0,
      itemsCount: 0,
      durationSeconds: 0,
    };
    let engine: 'ig-api' | 'ig-polaris' | 'ig-embed' | 'ig-embed-dom' | 'yt-dlp' = 'ig-polaris';
    let lastError = 'No se pudo obtener una pista de audio en esta publicación de Instagram.';
    let isCarousel = false;

    try {
      const { post: resolved, authFailureReason, cookieDiag } = await resolveInstagramPost(target.url, {
        allowAudioOnly: true,
      });
      meta = resolved.meta;
      engine = resolved.engine;
      isCarousel = resolved.items.length > 1;
      const firstVideo = resolved.items.find((x) => x.type === 'video' && x.hasAudio !== false);
      const anyVideo = resolved.items.find((x) => x.type === 'video');
      const sourceUrl = resolved.musicUrl || firstVideo?.url;
      if (!sourceUrl) {
        if (cookieDiag !== 'none' && !cookieDiag.startsWith('none(invalid:')) {
          const detail = authFailureReason ? ` (${authFailureReason})` : '';
          throw new Error(
            anyVideo
              ? `No pude extraer la música de fondo aun cargando ${cookieDiag}${detail}.`
              : `No pude extraer el audio de fondo de esta publicación de fotos aun cargando ${cookieDiag}${detail}. Si tus cookies siguen activas en el navegador, Instagram puede estar pidiendo verificación o bloqueando esta IP.`
          );
        }
        if (anyVideo) {
          throw new Error(
            'Los videos de este carrusel no traen audio incrustado en la vista pública (si la publicación usa música de fondo de Instagram, configura IG_COOKIES o IG_COOKIES_B64 para extraerla).'
          );
        }
        throw new Error(
          'Instagram no expone el audio de fondo de publicaciones de fotos sin sesión. Configura IG_COOKIES o IG_COOKIES_B64 para extraerlo, o envía un reel/video.'
        );
      }
      if (firstVideo && firstVideo.durationSeconds > MAX_AUDIO_SECONDS && !resolved.musicUrl) {
        throw new Error(`El audio supera el límite de ${Math.round(MAX_AUDIO_SECONDS / 60)} minutos.`);
      }
      const downloaded = await downloadIgBuffer(
        sourceUrl,
        resolved.musicUrl ? 'audio' : 'video',
        MAX_MEDIA_BYTES
      );
      sourcePath = path.join(jobDir, resolved.musicUrl ? 'ig-audio.m4a' : 'ig-raw.mp4');
      fs.writeFileSync(sourcePath, downloaded.buffer);
    } catch (err: any) {
      lastError = err?.message || lastError;
      console.warn('[Instagram] audio resolve fallo:', lastError);
      sourcePath = '';
    }

    if (!sourcePath && hasYtDlp) {
      try {
        sourcePath = await runYtDlpInstagram(target.url, jobDir, 'audio');
        engine = 'yt-dlp';
      } catch (err: any) {
        lastError = err?.message || lastError;
        console.warn('[Instagram] audio yt-dlp fallo:', lastError);
        sourcePath = '';
      }
    }

    if (!sourcePath) {
      throw new Error(lastError);
    }

    if (hasFfprobe) {
      const srcProbe = await probeMediaInfo(sourcePath);
      if (!srcProbe.hasAudio) {
        throw new Error(
          isCarousel
            ? 'Los videos de este carrusel no traen audio incrustado en la vista pública (si la publicación usa música de fondo de Instagram, configura IG_COOKIES_B64 para extraerla).'
            : 'Este video de Instagram no contiene pista de audio.'
        );
      }
    }

    const oggPath = path.join(jobDir, 'voice-ig.ogg');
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
      `[Instagram] audio OK engine=${engine} sizeKB=${Math.round(stats.size / 1024)} dur=${formatDurationClock(durSec)}`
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
