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

const ALLOWED_FB_HOSTS = new Set([
  'facebook.com',
  'www.facebook.com',
  'm.facebook.com',
  'web.facebook.com',
  'mbasic.facebook.com',
  'fb.watch',
  'www.fb.watch',
  'fb.com',
  'www.fb.com',
]);

const ALLOWED_FB_MEDIA_SUFFIXES = [
  'fbcdn.net',
  'fbsbx.com',
  'facebook.com',
];

const FB_SSR_UA = 'curl/8.5.0';
const MAX_AUDIO_SECONDS = Math.max(60, Number(process.env.YT_MAX_AUDIO_SECONDS) || 1500);
const MAX_MEDIA_MB = Math.max(10, Math.min(95, Number(process.env.YT_MAX_MEDIA_MB) || 55));
const MAX_MEDIA_BYTES = MAX_MEDIA_MB * 1024 * 1024;
const MAX_CAROUSEL_ITEM_BYTES = 18 * 1024 * 1024;

export interface FacebookMeta {
  url: string;
  postId: string;
  title: string;
  author: string;
  photosCount: number;
  videosCount: number;
  itemsCount: number;
  durationSeconds: number;
  hasBackgroundAudio?: boolean;
}

export interface DownloadedFacebookMediaItem {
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

export interface DownloadedFacebookPost {
  kind: 'media';
  meta: FacebookMeta;
  items: DownloadedFacebookMediaItem[];
  engine: 'fb-ssr' | 'fb-og' | 'yt-dlp';
}

export interface DownloadedFacebookVoice {
  kind: 'voice';
  meta: FacebookMeta;
  buffer: Buffer;
  mimetype: 'audio/ogg; codecs=opus';
  ptt: true;
  seconds: number;
  waveform?: Uint8Array;
  engine: 'fb-ssr' | 'yt-dlp';
}

interface ResolvedFBMediaSpec {
  id: string;
  type: 'image' | 'video';
  url: string;
  fallbackUrl?: string;
  width: number;
  height: number;
  durationSeconds: number;
}

interface ResolvedFBPost {
  meta: FacebookMeta;
  items: ResolvedFBMediaSpec[];
  musicUrl?: string;
  musicFallbackUrl?: string;
  audioDiag?: string;
  engine: 'fb-ssr' | 'fb-og';
}

interface ParsedCookieInfo {
  rawNetscape: string | null;
  header: string | null;
  source: 'FB_COOKIES_B64' | 'FB_COOKIES' | 'FB_COOKIES_PATH' | 'none';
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

function isAllowedFbHost(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    return ALLOWED_FB_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function isAllowedFbMediaHost(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_FB_MEDIA_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
  } catch {
    return false;
  }
}

export function extractFacebookUrl(input: string): { url: string; hintId?: string } {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('Debes indicar un enlace público de Facebook.');
  }
  const match = trimmed.match(/https?:\/\/[^\s]+/i);
  const candidate = match ? match[0] : trimmed;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('El enlace de Facebook no es válido.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Solo se permiten enlaces HTTPS/HTTP oficiales de Facebook.');
  }
  if (!ALLOWED_FB_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error('Solo se permiten enlaces oficiales de Facebook (facebook.com / fb.watch).');
  }

  return { url: parsed.toString(), hintId: extractPostIdFromUrl(parsed.toString()) };
}

function extractPostIdFromUrl(urlStr: string): string | undefined {
  try {
    const u = new URL(urlStr);
    const p = u.pathname;
    const patterns = [
      /\/reel\/(\d{6,})/i,
      /\/reels\/(\d{6,})/i,
      /\/videos\/(?:[^/]+\/)?(\d{6,})/i,
      /\/posts\/(?:[^/]+\/)?(pfbid[A-Za-z0-9]+|\d{6,})/i,
      /\/photos\/[^/]+\/(\d{6,})/i,
    ];
    for (const pat of patterns) {
      const m = p.match(pat);
      if (m?.[1]) return m[1];
    }
    const storyFbid = u.searchParams.get('story_fbid');
    if (storyFbid && /^(?:pfbid[A-Za-z0-9]+|\d{6,})$/.test(storyFbid)) return storyFbid;
    const vParam = u.searchParams.get('v');
    if (vParam && /^\d{6,}$/.test(vParam)) return vParam;
    const fbid = u.searchParams.get('fbid');
    if (fbid && /^\d{6,}$/.test(fbid)) return fbid;
  } catch {
    // ignore
  }
  return undefined;
}

function formatFbCookieDiag(info: ParsedCookieInfo): string {
  if (info.source === 'none') {
    return info.configuredVar ? `none(invalid:${info.configuredVar},${info.format})` : 'none';
  }
  return `${info.source}(${info.format},${info.count},auth=${info.hasAuth})`;
}

function loadFacebookCookies(): ParsedCookieInfo {
  const rawB64 = process.env.FB_COOKIES_B64?.trim() || '';
  const rawHdr = process.env.FB_COOKIES?.trim() || '';
  const rawPath = process.env.FB_COOKIES_PATH?.trim() || '';

  const parseText = (raw: string, source: ParsedCookieInfo['source']): ParsedCookieInfo => {
    const parsed = parseCookiesInput(raw, ['facebook.com'], '.facebook.com', ['c_user', 'xs', 'datr']);
    const header = parsed.header;
    const hasAuth = Boolean(header && /(?:^|;\s*)c_user=/.test(header) && /(?:^|;\s*)xs=/.test(header));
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
    const res = parseText(rawB64, 'FB_COOKIES_B64');
    if (res.header) return res;
    firstInvalid = firstInvalid || res;
  }
  if (rawHdr) {
    const res = parseText(rawHdr, 'FB_COOKIES');
    if (res.header) return res;
    firstInvalid = firstInvalid || res;
  }
  if (rawPath) {
    const fileText = readCookieFileSafe(rawPath);
    if (fileText) {
      const res = parseText(fileText, 'FB_COOKIES_PATH');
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

function writeTempFbCookies(jobDir: string, info: ParsedCookieInfo): string | null {
  if (!info.header && !info.rawNetscape) return null;
  const outPath = path.join(jobDir, 'fb-cookies.tmp.txt');
  if (info.rawNetscape) {
    const lines = ['# Netscape HTTP Cookie File'];
    for (const rawLine of info.rawNetscape.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || /[\r\n\0]/.test(line) || (line.startsWith('#') && !line.startsWith('#HttpOnly_'))) continue;
      const clean = line.startsWith('#HttpOnly_') ? line.slice('#HttpOnly_'.length) : line;
      const parts = clean.split('\t');
      if (parts.length < 7) continue;
      if (/[\r\n\t\s;\0]/.test(parts[0]) || !parts[0].toLowerCase().includes('facebook.com')) continue;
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
    lines.push(`.facebook.com\tTRUE\t/\tTRUE\t${expires}\t${name}\t${value}`);
  }
  fs.writeFileSync(outPath, lines.join('\n') + '\n', { mode: 0o600 });
  return outPath;
}

function buildFbTitle(rawText: string | undefined, photosCount: number, videosCount: number): string {
  const cleaned = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (cleaned) return cleaned.slice(0, 160);
  if (videosCount > 0 && photosCount > 0) return 'Publicación multimedia de Facebook';
  if (videosCount > 1) return `${videosCount} videos de Facebook`;
  if (videosCount === 1) return 'Video de Facebook';
  if (photosCount > 1) return `${photosCount} fotos de Facebook`;
  return 'Publicación de Facebook';
}

function extractMetaTag(html: string, property: string): string | undefined {
  const re = new RegExp(`property="${property}"\\s+content="([^"]*)"`, 'i');
  const m = html.match(re);
  if (m?.[1]) return decodeHtmlEntities(m[1]).trim();
  const reAlt = new RegExp(`content="([^"]*)"\\s+property="${property}"`, 'i');
  const m2 = html.match(reAlt);
  return m2?.[1] ? decodeHtmlEntities(m2[1]).trim() : undefined;
}

const FB_CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function fetchFacebookPageWithRedirects(
  initialUrl: string,
  cookies: ParsedCookieInfo,
  mode: 'curl' | 'chrome' = 'curl'
): Promise<{ finalUrl: string; html: string }> {
  let current = initialUrl;
  for (let hop = 0; hop < 6; hop++) {
    if (!isAllowedFbHost(current)) {
      throw new Error('Redirección fuera de los dominios oficiales de Facebook.');
    }
    const headers: Record<string, string> =
      mode === 'chrome'
        ? {
            'User-Agent': FB_CHROME_UA,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9,es;q=0.8',
            'Sec-Fetch-Dest': 'document',
            'Sec-Fetch-Mode': 'navigate',
            'Sec-Fetch-Site': 'none',
            'Sec-Fetch-User': '?1',
            'Upgrade-Insecure-Requests': '1',
          }
        : {
            'User-Agent': FB_SSR_UA,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'es-ES,es;q=0.9,en-US;q=0.8,en;q=0.7',
          };
    if (cookies.header) {
      headers.Cookie = cookies.header;
    }
    const res = await fetch(current, {
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) throw new Error(`Facebook devolvió redirección sin destino (HTTP ${res.status}).`);
      const nextUrl = new URL(loc, current).toString();
      if (!isAllowedFbHost(nextUrl)) {
        throw new Error('Facebook redirigió a un dominio no permitido.');
      }
      const nextParsed = new URL(nextUrl);
      if (/^\/login/i.test(nextParsed.pathname) || /^\/checkpoint/i.test(nextParsed.pathname)) {
        if (cookies.header) {
          throw new Error(
            `Facebook redirigió a inicio de sesión/verificación aun usando ${formatFbCookieDiag(cookies)}. Las cookies podrían estar vencidas o incompletas (se requieren c_user y xs vigentes).`
          );
        }
        throw new Error(
          cookies.configuredVar
            ? `Facebook requiere sesión y ${cookies.configuredVar} no se pudo leer (${cookies.format}). Reexporta las cookies de facebook.com en formato JSON o Netscape.`
            : 'Facebook requiere iniciar sesión para ver esta publicación. Configura FB_COOKIES o FB_COOKIES_B64 para descargarla.'
        );
      }
      current = nextUrl;
      continue;
    }

    if (!res.ok) {
      throw new Error(`Facebook respondió HTTP ${res.status}.`);
    }

    const html = await res.text();
    const canonical = extractMetaTag(html, 'og:url');
    // Keep canonical URL clean without tracking query params
    let cleanUrl = current;
    try {
      const u = new URL(canonical && isAllowedFbHost(canonical) ? canonical : current);
      u.searchParams.delete('rdid');
      u.searchParams.delete('share_url');
      u.searchParams.delete('mibextid');
      cleanUrl = u.toString();
    } catch {
      cleanUrl = current;
    }
    return { finalUrl: cleanUrl, html };
  }
  throw new Error('Demasiadas redirecciones al abrir el enlace de Facebook.');
}

function normalizeFbMediaUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.startsWith('http')) return undefined;
  const decoded = decodeHtmlEntities(raw.trim());
  if (!isAllowedFbMediaHost(decoded)) return undefined;
  // Skip lookaside crawler redirects which fail direct downloads
  if (decoded.includes('lookaside.fbsbx.com')) return undefined;
  return decoded;
}

function extractFbDashAudioUrl(manifest: unknown): string | undefined {
  if (typeof manifest !== 'string' || !manifest.includes('contentType="audio"')) {
    return undefined;
  }
  const setMatch = manifest.match(/<AdaptationSet[^>]*contentType="audio"[\s\S]*?<\/AdaptationSet>/i);
  if (!setMatch) return undefined;
  const baseMatch = setMatch[0].match(/<BaseURL>([^<]+)<\/BaseURL>/i);
  if (!baseMatch?.[1]) return undefined;
  return normalizeFbMediaUrl(baseMatch[1]);
}

function collectAudioCandidatesFromNode(root: any): {
  urls: string[];
  hasStoryMeta: boolean;
  hasPostMusic: boolean;
  hasAudioEnc: boolean;
  hasDashAudio: boolean;
} {
  const urls: string[] = [];
  const seen = new Set<string>();
  let hasStoryMeta = false;
  let hasPostMusic = false;
  let hasAudioEnc = false;
  let hasDashAudio = false;

  const pushUrl = (raw: unknown) => {
    const normalized = normalizeFbMediaUrl(raw);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      urls.push(normalized);
    }
  };

  const walk = (node: any, depth = 0) => {
    if (!node || typeof node !== 'object' || depth > 40) return;
    if (Array.isArray(node)) {
      for (const el of node) walk(el, depth + 1);
      return;
    }
    if (node.story_media_metadata && typeof node.story_media_metadata === 'object') {
      hasStoryMeta = true;
      pushUrl(node.story_media_metadata.audio_url);
    }
    if (typeof node.audio_url === 'string') {
      pushUrl(node.audio_url);
    }
    if (node.post_level_music_info && typeof node.post_level_music_info === 'object') {
      hasPostMusic = true;
      const asset = node.post_level_music_info.audio_asset;
      if (asset && typeof asset === 'object') {
        if (Array.isArray(asset.audio_encodings) && asset.audio_encodings.length > 0) {
          hasAudioEnc = true;
          for (const enc of asset.audio_encodings) {
            pushUrl(enc?.url);
          }
        }
        const dashUrl = extractFbDashAudioUrl(asset.dash_manifest);
        if (dashUrl) {
          hasDashAudio = true;
          pushUrl(dashUrl);
        }
      }
    }
    for (const [key, val] of Object.entries(node)) {
      if (key === 'feedback' || key === 'comment_list_renderer') continue;
      if (val && typeof val === 'object') walk(val, depth + 1);
    }
  };
  walk(root, 0);

  return { urls, hasStoryMeta, hasPostMusic, hasAudioEnc, hasDashAudio };
}

function extractMediaItemsFromStoryNode(storyNode: any): {
  items: ResolvedFBMediaSpec[];
  musicUrl?: string;
  musicFallbackUrl?: string;
  audioDiag: string;
} {
  const items: ResolvedFBMediaSpec[] = [];
  const seenIds = new Set<string>();
  const seenUrls = new Set<string>();

  const pushVideo = (med: any) => {
    const lf = med?.videoDeliveryLegacyFields || med;
    const progUrls: any[] =
      med?.videoDeliveryResponseFragment?.videoDeliveryResponseResult?.progressive_urls || [];
    const hdProg = progUrls.find((p) => String(p?.metadata?.quality || '').toUpperCase() === 'HD')?.progressive_url;
    const sdProg = progUrls.find((p) => String(p?.metadata?.quality || '').toUpperCase() === 'SD')?.progressive_url;

    const hdUrl =
      normalizeFbMediaUrl(lf?.browser_native_hd_url) ||
      normalizeFbMediaUrl(lf?.playable_url_quality_hd) ||
      normalizeFbMediaUrl(hdProg);
    const sdUrl =
      normalizeFbMediaUrl(lf?.browser_native_sd_url) ||
      normalizeFbMediaUrl(lf?.playable_url) ||
      normalizeFbMediaUrl(sdProg);
    const bestUrl = hdUrl || sdUrl;
    if (!bestUrl) return false;
    const id = String(med?.id || lf?.id || bestUrl);
    if (seenIds.has(id) || seenUrls.has(bestUrl)) return true;
    seenIds.add(id);
    seenUrls.add(bestUrl);
    const durRaw = Number(med?.length_in_second || 0);
    const durMs = Number(med?.playable_duration_in_ms || 0);
    items.push({
      id,
      type: 'video',
      url: bestUrl,
      fallbackUrl: hdUrl && sdUrl && hdUrl !== sdUrl ? sdUrl : undefined,
      width: Number(med?.width || med?.original_width || 0),
      height: Number(med?.height || med?.original_height || 0),
      durationSeconds: durRaw > 0 ? Math.round(durRaw) : durMs > 0 ? Math.round(durMs / 1000) : 0,
    });
    return true;
  };

  const pushPhoto = (med: any) => {
    const imgObj = med?.photo_image || med?.viewer_image || med?.image;
    const url = normalizeFbMediaUrl(imgObj?.uri);
    if (!url) return false;
    const id = String(med?.id || url);
    if (seenIds.has(id) || seenUrls.has(url)) return true;
    seenIds.add(id);
    seenUrls.add(url);
    items.push({
      id,
      type: 'image',
      url,
      width: Number(imgObj?.width || 0),
      height: Number(imgObj?.height || 0),
      durationSeconds: 0,
    });
    return true;
  };

  const inspectMediaObj = (med: any) => {
    if (!med || typeof med !== 'object') return;
    const isVideo =
      med.__typename === 'Video' ||
      Boolean(
        med.browser_native_hd_url ||
          med.browser_native_sd_url ||
          med.playable_url_quality_hd ||
          med.playable_url ||
          med.videoDeliveryLegacyFields
      );
    if (isVideo) {
      if (pushVideo(med)) return;
    }
    pushPhoto(med);
  };

  const walk = (node: any, depth = 0) => {
    if (!node || typeof node !== 'object' || depth > 35) return;
    if (Array.isArray(node)) {
      for (const el of node) walk(el, depth + 1);
      return;
    }

    if (Array.isArray(node.all_subattachments?.nodes) && node.all_subattachments.nodes.length > 0) {
      for (const sub of node.all_subattachments.nodes) {
        inspectMediaObj(sub?.media);
      }
      return;
    }

    if (node.media && typeof node.media === 'object') {
      inspectMediaObj(node.media);
    }

    for (const [key, val] of Object.entries(node)) {
      if (key === 'feedback' || key === 'comment_list_renderer') continue;
      if (val && typeof val === 'object') walk(val, depth + 1);
    }
  };

  // Scope strictly to attachments (and scan root separately for story_media_metadata / post_level_music_info)
  if (Array.isArray(storyNode?.attachments)) {
    walk(storyNode.attachments, 0);
  }
  const audioInfo = collectAudioCandidatesFromNode(storyNode);
  const musicUrl = audioInfo.urls[0];
  const musicFallbackUrl = audioInfo.urls[1];
  const audioDiag = `storyMeta=${audioInfo.hasStoryMeta} postMusic=${audioInfo.hasPostMusic} audioEnc=${audioInfo.hasAudioEnc} dashAudio=${audioInfo.hasDashAudio}`;

  return { items, musicUrl, musicFallbackUrl, audioDiag };
}

function extractVideoUrlsFromObj(vidObj: any): {
  hdUrl?: string;
  sdUrl?: string;
  bestUrl?: string;
} {
  const lf = vidObj?.videoDeliveryLegacyFields || vidObj;
  const progUrls: any[] =
    vidObj?.videoDeliveryResponseFragment?.videoDeliveryResponseResult?.progressive_urls || [];
  const hdProg = progUrls.find(
    (p) => String(p?.metadata?.quality || '').toUpperCase() === 'HD'
  )?.progressive_url;
  const sdProg = progUrls.find(
    (p) => String(p?.metadata?.quality || '').toUpperCase() === 'SD'
  )?.progressive_url;
  const anyProg = progUrls[0]?.progressive_url;

  const hdUrl =
    normalizeFbMediaUrl(lf?.browser_native_hd_url) ||
    normalizeFbMediaUrl(lf?.playable_url_quality_hd) ||
    normalizeFbMediaUrl(hdProg);
  const sdUrl =
    normalizeFbMediaUrl(lf?.browser_native_sd_url) ||
    normalizeFbMediaUrl(lf?.playable_url) ||
    normalizeFbMediaUrl(sdProg) ||
    normalizeFbMediaUrl(anyProg);
  return { hdUrl, sdUrl, bestUrl: hdUrl || sdUrl };
}

function unescapeJsonUrlLiteral(raw: string): string {
  return raw
    .replace(/\\\//g, '/')
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function extractRawFbVideoUrlsFromHtml(html: string): { hdUrl?: string; sdUrl?: string } {
  const pickFirst = (keys: string[]): string | undefined => {
    for (const key of keys) {
      const re = new RegExp(`"${key}"\\s*:\\s*"(https?:\\\\?/\\\\?/[^"]+)"`, 'gi');
      let m: RegExpExecArray | null;
      while ((m = re.exec(html)) !== null) {
        const candidate = normalizeFbMediaUrl(unescapeJsonUrlLiteral(m[1]));
        if (candidate && (candidate.includes('.mp4') || candidate.includes('video'))) {
          return candidate;
        }
      }
    }
    return undefined;
  };
  const hdUrl = pickFirst(['browser_native_hd_url', 'playable_url_quality_hd']);
  const sdUrl = pickFirst(['browser_native_sd_url', 'playable_url', 'progressive_url']);
  return { hdUrl, sdUrl };
}

function findTargetReelContext(json: any, targetId?: string): any | null {
  let fallback: any | null = null;
  const walk = (node: any, depth = 0): any | null => {
    if (!node || typeof node !== 'object' || depth > 40) return null;
    if (Array.isArray(node)) {
      for (const el of node) {
        const found = walk(el, depth + 1);
        if (found) return found;
      }
      return null;
    }
    const pv = node.short_form_video_context?.playback_video;
    if (pv && extractVideoUrlsFromObj(pv).bestUrl) {
      const pvId = String(pv.id || node.video?.id || '');
      if (targetId && pvId === targetId) return node;
      if (!fallback) fallback = node;
    }
    for (const val of Object.values(node)) {
      if (val && typeof val === 'object') {
        const found = walk(val, depth + 1);
        if (found) return found;
      }
    }
    return null;
  };
  return walk(json, 0) || fallback;
}

function findTargetStoryNode(json: any, targetId?: string): any | null {
  let exactMatch: any | null = null;
  let firstNodeV2: any | null = null;
  const walk = (node: any, depth = 0) => {
    if (!node || typeof node !== 'object' || exactMatch || depth > 40) return;
    if (Array.isArray(node)) {
      for (const el of node) walk(el, depth + 1);
      return;
    }
    if (node.post_id && Array.isArray(node.attachments) && node.attachments.length > 0) {
      const postIdStr = String(node.post_id);
      const permalink = String(node.permalink_url || '');
      if (targetId && (postIdStr === targetId || permalink.includes(targetId))) {
        exactMatch = node;
        return;
      }
    }
    if (!firstNodeV2 && node.node_v2?.post_id && Array.isArray(node.node_v2?.attachments)) {
      firstNodeV2 = node.node_v2;
    }
    for (const val of Object.values(node)) {
      if (val && typeof val === 'object') walk(val, depth + 1);
    }
  };
  walk(json, 0);
  return exactMatch || (!targetId ? firstNodeV2 : null);
}

function findTargetVideoObject(json: any, targetId?: string): any | null {
  let fallback: any | null = null;
  const walk = (node: any, depth = 0): any | null => {
    if (!node || typeof node !== 'object' || depth > 40) return null;
    if (Array.isArray(node)) {
      for (const el of node) {
        const found = walk(el, depth + 1);
        if (found) return found;
      }
      return null;
    }
    const urls = extractVideoUrlsFromObj(node);
    if (urls.bestUrl) {
      const vidId = String(node.id || node.videoDeliveryLegacyFields?.id || '');
      if (targetId && vidId === targetId) return node;
      if (!fallback) fallback = node;
    }
    for (const val of Object.values(node)) {
      if (val && typeof val === 'object') {
        const found = walk(val, depth + 1);
        if (found) return found;
      }
    }
    return null;
  };
  return walk(json, 0) || fallback;
}

async function resolveFacebookPost(
  rawInput: string,
  fetchMode: 'curl' | 'chrome' = 'curl'
): Promise<ResolvedFBPost> {
  const { url: initialUrl, hintId } = extractFacebookUrl(rawInput);
  const cookies = loadFacebookCookies();
  const { finalUrl, html } = await fetchFacebookPageWithRedirects(initialUrl, cookies, fetchMode);
  const targetId = extractPostIdFromUrl(finalUrl) || hintId;

  const ogTitle = extractMetaTag(html, 'og:title');
  const ogDesc = extractMetaTag(html, 'og:description');
  const ogImage = normalizeFbMediaUrl(extractMetaTag(html, 'og:image'));

  const scriptRe = /<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;

  // Pass 1: Reel / short-form video context (video-*.xx.fbcdn.net HD/SD)
  let fallbackStory: any | null = null;
  while ((m = scriptRe.exec(html)) !== null) {
    const raw = m[1];
    if (
      !raw.includes('videoDeliveryLegacyFields') &&
      !raw.includes('videoDeliveryResponseFragment') &&
      !raw.includes('playable_url') &&
      !raw.includes('browser_native_') &&
      !raw.includes('post_id')
    ) {
      continue;
    }
    let parsed: any;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }

    if (raw.includes('short_form_video_context')) {
      const reelStory = findTargetReelContext(parsed, targetId);
      if (reelStory) {
        const pv = reelStory.short_form_video_context?.playback_video;
        const { hdUrl, sdUrl, bestUrl } = extractVideoUrlsFromObj(pv);
        if (bestUrl) {
          const author =
            reelStory.short_form_video_context?.video_owner?.name ||
            reelStory.actors?.[0]?.name ||
            'Facebook';
          const caption = reelStory.message?.text || ogDesc || ogTitle || '';
          const durRaw = Number(pv?.length_in_second || 0);
          const durationSeconds = durRaw > 0 ? Math.round(durRaw) : 0;
          const postId = String(pv?.id || targetId || 'reel');
          return {
            meta: {
              url: finalUrl,
              postId,
              title: buildFbTitle(caption, 0, 1),
              author,
              photosCount: 0,
              videosCount: 1,
              itemsCount: 1,
              durationSeconds,
            },
            items: [
              {
                id: postId,
                type: 'video',
                url: bestUrl,
                fallbackUrl: hdUrl && sdUrl && hdUrl !== sdUrl ? sdUrl : undefined,
                width: Number(pv?.width || 0),
                height: Number(pv?.height || 0),
                durationSeconds,
              },
            ],
            engine: 'fb-ssr',
          };
        }
      }
    }

    if (raw.includes('attachments') && (!targetId || raw.includes(targetId) || raw.includes('node_v2'))) {
      const story = findTargetStoryNode(parsed, targetId);
      if (story) {
        const extracted = extractMediaItemsFromStoryNode(story);
        if (extracted.items.length > 0) {
          const photosCount = extracted.items.filter((x) => x.type === 'image').length;
          const videosCount = extracted.items.length - photosCount;
          const author = story.actors?.[0]?.name || ogTitle || 'Facebook';
          const caption =
            story.message?.text ||
            story.comet_sections?.content?.story?.message?.text ||
            ogDesc ||
            '';
          const durationSeconds = extracted.items.reduce((acc, it) => Math.max(acc, it.durationSeconds), 0);
          return {
            meta: {
              url: finalUrl,
              postId: String(story.post_id || targetId || 'post'),
              title: buildFbTitle(caption, photosCount, videosCount),
              author,
              photosCount,
              videosCount,
              itemsCount: extracted.items.length,
              durationSeconds,
              hasBackgroundAudio: Boolean(extracted.musicUrl),
            },
            items: extracted.items,
            musicUrl: extracted.musicUrl,
            musicFallbackUrl: extracted.musicFallbackUrl,
            audioDiag: `${extracted.audioDiag} htmlLen=${html.length} mode=${fetchMode} cookies=${cookies.source}`,
            engine: 'fb-ssr',
          };
        }
      } else if (!fallbackStory && raw.includes('node_v2')) {
        fallbackStory = findTargetStoryNode(parsed, undefined);
      }
    }
  }

  // Pass 2: Standard /watch/ or /videos/ page with legacy, progressive, or playable video URLs
  scriptRe.lastIndex = 0;
  while ((m = scriptRe.exec(html)) !== null) {
    const raw = m[1];
    if (
      !raw.includes('videoDeliveryLegacyFields') &&
      !raw.includes('videoDeliveryResponseFragment') &&
      !raw.includes('playable_url') &&
      !raw.includes('browser_native_')
    ) {
      continue;
    }
    let parsed: any;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    const vidObj = findTargetVideoObject(parsed, targetId);
    if (vidObj) {
      const { hdUrl, sdUrl, bestUrl } = extractVideoUrlsFromObj(vidObj);
      if (bestUrl) {
        const durRaw = Number(vidObj.length_in_second || 0);
        const durationSeconds = durRaw > 0 ? Math.round(durRaw) : 0;
        const postId = String(vidObj.id || targetId || 'video');
        return {
          meta: {
            url: finalUrl,
            postId,
            title: buildFbTitle(ogDesc || ogTitle, 0, 1),
            author: 'Facebook',
            photosCount: 0,
            videosCount: 1,
            itemsCount: 1,
            durationSeconds,
          },
          items: [
            {
              id: postId,
              type: 'video',
              url: bestUrl,
              fallbackUrl: hdUrl && sdUrl && hdUrl !== sdUrl ? sdUrl : undefined,
              width: Number(vidObj.width || 0),
              height: Number(vidObj.height || 0),
              durationSeconds,
            },
          ],
          engine: 'fb-ssr',
        };
      }
    }
  }

  // Pass 3: Fallback node_v2 story if URL used an opaque pfbid/share ID
  if (fallbackStory) {
    const extracted = extractMediaItemsFromStoryNode(fallbackStory);
    if (extracted.items.length > 0) {
      const photosCount = extracted.items.filter((x) => x.type === 'image').length;
      const videosCount = extracted.items.length - photosCount;
      return {
        meta: {
          url: finalUrl,
          postId: String(fallbackStory.post_id || targetId || 'post'),
          title: buildFbTitle(fallbackStory.message?.text || ogDesc, photosCount, videosCount),
          author: fallbackStory.actors?.[0]?.name || ogTitle || 'Facebook',
          photosCount,
          videosCount,
          itemsCount: extracted.items.length,
          durationSeconds: extracted.items.reduce((acc, it) => Math.max(acc, it.durationSeconds), 0),
          hasBackgroundAudio: Boolean(extracted.musicUrl),
        },
        items: extracted.items,
        musicUrl: extracted.musicUrl,
        musicFallbackUrl: extracted.musicFallbackUrl,
        audioDiag: `${extracted.audioDiag} htmlLen=${html.length} mode=${fetchMode} cookies=${cookies.source}`,
        engine: 'fb-ssr',
      };
    }
  }

  // Pass 3b: Raw JSON-escaped video URL scan (catches authenticated SSR payloads without legacy wrappers)
  const rawVideos = extractRawFbVideoUrlsFromHtml(html);
  const rawBestVideo = rawVideos.hdUrl || rawVideos.sdUrl;
  if (rawBestVideo) {
    return {
      meta: {
        url: finalUrl,
        postId: targetId || 'video',
        title: buildFbTitle(ogDesc || ogTitle, 0, 1),
        author: ogTitle || 'Facebook',
        photosCount: 0,
        videosCount: 1,
        itemsCount: 1,
        durationSeconds: 0,
      },
      items: [
        {
          id: targetId || 'raw-video',
          type: 'video',
          url: rawBestVideo,
          fallbackUrl:
            rawVideos.hdUrl && rawVideos.sdUrl && rawVideos.hdUrl !== rawVideos.sdUrl
              ? rawVideos.sdUrl
              : undefined,
          width: 0,
          height: 0,
          durationSeconds: 0,
        },
      ],
      engine: 'fb-ssr',
    };
  }

  // Pass 4: Single-photo OpenGraph fallback
  if (ogImage) {
    return {
      meta: {
        url: finalUrl,
        postId: targetId || 'photo',
        title: buildFbTitle(ogDesc || ogTitle, 1, 0),
        author: ogTitle || 'Facebook',
        photosCount: 1,
        videosCount: 0,
        itemsCount: 1,
        durationSeconds: 0,
      },
      items: [{ id: targetId || 'og-photo', type: 'image', url: ogImage, width: 0, height: 0, durationSeconds: 0 }],
      audioDiag: `engine=fb-og htmlLen=${html.length} mode=${fetchMode} hasNodeV2=${html.includes('node_v2')} hasAudioUrl=${html.includes('audio_url')} hasPostMusic=${html.includes('post_level_music_info')} targetId=${targetId || 'none'} cookies=${formatFbCookieDiag(cookies)}`,
      engine: 'fb-og',
    };
  }

  const isLoginWall =
    html.includes('login_form') ||
    html.includes('"__isActor":"LoggedOut"') ||
    /action="\/login/i.test(html);
  console.warn(
    `[Facebook] sin media en HTML mode=${fetchMode} cookies=${formatFbCookieDiag(cookies)} htmlLen=${html.length} loginWall=${isLoginWall} hasLegacy=${html.includes('videoDeliveryLegacyFields')} hasProg=${html.includes('progressive_urls')} hasPlayable=${html.includes('playable_url')} targetId=${targetId || 'none'}`
  );

  if (cookies.header) {
    throw new Error(
      `No se pudo extraer el video de Facebook aun cargando ${formatFbCookieDiag(cookies)}` +
        (isLoginWall ? ' (Facebook devolvió pantalla de login; las cookies pueden estar vencidas o faltar c_user/xs).' : ' (el enlace puede requerir yt-dlp o cookies vigentes).')
    );
  }
  if (cookies.configuredVar) {
    throw new Error(
      `No se pudo leer ${cookies.configuredVar} (formato detectado: ${cookies.format}). Reexporta las cookies de facebook.com en JSON o Netscape.`
    );
  }
  throw new Error(
    'No se pudo extraer el contenido público de Facebook. Si la publicación es privada o requiere sesión, configura FB_COOKIES o FB_COOKIES_B64.'
  );
}

export async function resolveFacebookMeta(rawInput: string): Promise<FacebookMeta> {
  const resolved = await resolveFacebookPost(rawInput);
  return resolved.meta;
}

async function downloadFbBuffer(
  url: string,
  expectedType: 'image' | 'video' | 'audio',
  maxBytes: number
): Promise<{ buffer: Buffer; mimetype: string }> {
  const accept =
    expectedType === 'video'
      ? 'video/mp4,video/*;q=0.9,*/*;q=0.8'
      : expectedType === 'audio'
      ? 'audio/*,video/mp4,*/*;q=0.8'
      : 'image/*,*/*;q=0.8';
  const res = await downloadBufferChunked(url, {
    maxBytes,
    headers: {
      'User-Agent': FB_SSR_UA,
      Accept: accept,
    },
    timeoutMs: expectedType === 'video' ? 75_000 : 25_000,
    validateUrl: isAllowedFbMediaHost,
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
    // Ignore thumbnail errors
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

async function runYtDlpFacebook(url: string, jobDir: string, mode: 'video' | 'audio'): Promise<string> {
  const bin = getYtDlpBinary();
  const cookiesPath = writeTempFbCookies(jobDir, loadFacebookCookies());
  const outTpl = path.join(jobDir, 'fb-source.%(ext)s');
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
    .filter((f) => f.startsWith('fb-source.') && !f.endsWith('.part') && !f.endsWith('.ytdl'));
  if (files.length === 0) {
    throw new Error('yt-dlp terminó sin generar archivo de Facebook.');
  }
  return path.join(jobDir, files[0]);
}

export async function downloadFacebookMedia(rawInput: string): Promise<DownloadedFacebookPost> {
  const target = extractFacebookUrl(rawInput);
  const [hasFfmpeg, hasFfprobe, hasYtDlp] = await Promise.all([
    checkBinary('ffmpeg', '-version'),
    checkBinary('ffprobe', '-version'),
    checkBinary(getYtDlpBinary(), '--version'),
  ]);

  let resolved: ResolvedFBPost | null = null;
  let lastError = 'No se pudo obtener la publicación de Facebook.';

  const cookiesState = loadFacebookCookies();
  const modeOrder: Array<'curl' | 'chrome'> = cookiesState.header
    ? ['chrome', 'curl']
    : ['curl', 'chrome'];

  for (const mode of modeOrder) {
    try {
      const candidate = await resolveFacebookPost(target.url, mode);
      if (!resolved || (resolved.engine === 'fb-og' && candidate.engine === 'fb-ssr')) {
        resolved = candidate;
      }
      if (resolved.engine === 'fb-ssr' && resolved.items.length > 0) {
        break;
      }
    } catch (err: any) {
      lastError = err?.message || lastError;
      console.warn(
        `[Facebook] resolve (${mode}, cookies=${formatFbCookieDiag(cookiesState)}) fallo:`,
        lastError
      );
    }
  }

  if (resolved) {
    const isSingle = resolved.items.length === 1;
    const maxItemBytes = isSingle ? MAX_DOC_MEDIA_BYTES : MAX_CAROUSEL_ITEM_BYTES;
    const specs = resolved.items.slice(0, 20);
    const results: Array<DownloadedFacebookMediaItem | null> = new Array(specs.length).fill(null);
    let lastItemError = '';

    const concurrency = 4;
    let nextIdx = 0;
    const workers = Array.from({ length: Math.min(concurrency, specs.length) }, async () => {
      while (true) {
        const idx = nextIdx++;
        if (idx >= specs.length) break;
        const spec = specs[idx];
        try {
          if (isSingle && spec.type === 'video') {
            const jobDir = createTempJobDir('wa-fbv-');
            let keepJobDir = false;
            try {
              const tmpMp4 = path.join(jobDir, 'v.mp4');
              const dlOpts = {
                maxBytes: maxItemBytes,
                headers: {
                  'User-Agent': FB_SSR_UA,
                  Accept: 'video/mp4,video/*;q=0.9,*/*;q=0.8',
                },
                timeoutMs: 90_000,
                validateUrl: isAllowedFbMediaHost,
                logLabel: 'Facebook',
              };
              let dl;
              try {
                dl = await downloadToFileChunked(spec.url, tmpMp4, dlOpts);
              } catch (primaryErr) {
                if (!spec.fallbackUrl) throw primaryErr;
                dl = await downloadToFileChunked(spec.fallbackUrl, tmpMp4, dlOpts);
              }

              let width = spec.width;
              let height = spec.height;
              let seconds = spec.durationSeconds;
              let jpegThumbnail: Buffer | undefined;

              if (hasFfmpeg) {
                const [probe, thumb] = await Promise.all([
                  hasFfprobe ? probeMediaInfo(tmpMp4) : Promise.resolve(null),
                  extractVideoFrameJpeg(tmpMp4, path.join(jobDir, 't.jpg')),
                ]);
                if (probe?.width) width = probe.width;
                if (probe?.height) height = probe.height;
                if (probe?.durationSeconds) seconds = probe.durationSeconds;
                jpegThumbnail = thumb;
              }

              const actualBytes = dl.totalBytes || fs.statSync(tmpMp4).size;
              if (actualBytes > MAX_MEDIA_BYTES) {
                keepJobDir = true;
                results[idx] = {
                  index: idx + 1,
                  mediaType: 'video',
                  buffer: Buffer.alloc(0),
                  filePath: tmpMp4,
                  fileName: sanitizeMp4Filename(resolved!.meta.title, `facebook-${resolved!.meta.postId}`),
                  sizeBytes: actualBytes,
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
                  buffer: fs.readFileSync(tmpMp4),
                  sizeBytes: actualBytes,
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

          let downloaded: { buffer: Buffer; mimetype: string };
          try {
            downloaded = await downloadFbBuffer(spec.url, spec.type, maxItemBytes);
          } catch (primaryErr) {
            if (spec.fallbackUrl) {
              downloaded = await downloadFbBuffer(spec.fallbackUrl, spec.type, maxItemBytes);
            } else {
              throw primaryErr;
            }
          }

          results[idx] = {
            index: idx + 1,
            mediaType: spec.type,
            buffer: downloaded.buffer,
            sizeBytes: downloaded.buffer.length,
            mimetype: downloaded.mimetype,
            width: spec.width,
            height: spec.height,
            seconds: spec.durationSeconds,
          };
        } catch (err: any) {
          lastItemError = err?.message || String(err);
          console.warn(`[Facebook] item #${idx + 1} (${spec.type}) fallo:`, lastItemError);
        }
      }
    });

    await Promise.all(workers);
    const items = results.filter((x): x is DownloadedFacebookMediaItem => Boolean(x));
    if (items.length === 0) {
      throw new Error(lastItemError || 'No se pudo descargar ningún archivo multimedia de Facebook.');
    }

    const videosCount = items.filter((x) => x.mediaType === 'video').length;
    const photosCount = items.length - videosCount;
    const docCount = items.filter((x) => x.asDocument).length;
    const cookieState = loadFacebookCookies().source;
    console.log(
      `[Facebook] media OK engine=${resolved.engine} cookies=${cookieState} count=${items.length}/${specs.length} videos=${videosCount} photos=${photosCount}` +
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

  // Optional yt-dlp fallback
  if (hasYtDlp) {
    const jobDir = createTempJobDir('wa-fbyt-');
    let keepJobDir = false;
    try {
      const sourcePath = await runYtDlpFacebook(target.url, jobDir, 'video');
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
        fileName = sanitizeMp4Filename(`facebook-${target.hintId || 'video'}`, 'facebook-video');
        cleanup = () => removeTempJobDir(jobDir);
      } else {
        buffer = fs.readFileSync(sourcePath);
      }
      console.log(
        `[Facebook] media OK engine=yt-dlp count=1/1 sizeMB=${(stats.size / 1024 / 1024).toFixed(2)}` +
          (asDocument ? ' asDocument=true' : '')
      );
      return {
        kind: 'media',
        meta: {
          url: target.url,
          postId: target.hintId || 'fb',
          title: 'Video de Facebook',
          author: 'Facebook',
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

export async function downloadFacebookVoiceNote(rawInput: string): Promise<DownloadedFacebookVoice> {
  const target = extractFacebookUrl(rawInput);
  const [hasFfmpeg, hasFfprobe, hasYtDlp] = await Promise.all([
    checkBinary('ffmpeg', '-version'),
    checkBinary('ffprobe', '-version'),
    checkBinary(getYtDlpBinary(), '--version'),
  ]);
  if (!hasFfmpeg) {
    throw new Error(
      'Falta "ffmpeg" en el servidor para convertir el audio de Facebook a Nota de Voz OGG/Opus.'
    );
  }

  const jobDir = createTempJobDir('wa-fba-');
  try {
    let sourcePath = '';
    let meta: FacebookMeta = {
      url: target.url,
      postId: target.hintId || 'fb',
      title: 'Audio de Facebook',
      author: 'Facebook',
      photosCount: 0,
      videosCount: 0,
      itemsCount: 0,
      durationSeconds: 0,
    };
    let engine: 'fb-ssr' | 'yt-dlp' = 'fb-ssr';
    let lastError = 'No se pudo obtener una pista de audio en esta publicación de Facebook.';

    try {
      const fbCookies = loadFacebookCookies();
      const order: Array<'curl' | 'chrome'> = fbCookies.header
        ? ['chrome', 'curl']
        : ['curl', 'chrome'];
      let resolved: ResolvedFBPost | null = null;
      let lastResolveErr = '';

      for (const mode of order) {
        try {
          const candidate = await resolveFacebookPost(target.url, mode);
          if (!resolved) {
            resolved = candidate;
          } else if (candidate.musicUrl || candidate.items.some((x) => x.type === 'video')) {
            resolved = candidate;
          } else {
            resolved.audioDiag = `${resolved.audioDiag || ''} | ${mode}: ${candidate.audioDiag || 'none'}`;
          }
          if (resolved.musicUrl || resolved.items.some((x) => x.type === 'video')) {
            break;
          }
        } catch (modeErr: any) {
          lastResolveErr = modeErr?.message || String(modeErr);
          console.warn(
            `[Facebook] resolve audio (${mode}, cookies=${formatFbCookieDiag(fbCookies)}) fallo:`,
            lastResolveErr
          );
        }
      }
      if (!resolved) {
        throw new Error(lastResolveErr || lastError);
      }

      meta = resolved.meta;
      engine = 'fb-ssr';
      const firstVideo = resolved.items.find((x) => x.type === 'video');
      const sourceUrl = resolved.musicUrl || firstVideo?.url;
      const fallbackUrl = resolved.musicUrl ? resolved.musicFallbackUrl : firstVideo?.fallbackUrl;
      if (!sourceUrl) {
        console.warn(
          `[Facebook] sin pista de audio en post=${meta.postId} items=${resolved.items.length} cookies=${formatFbCookieDiag(fbCookies)} ${resolved.audioDiag || ''}`
        );
        throw new Error(
          fbCookies.header
            ? `Facebook no expuso la pista de audio aun usando ${formatFbCookieDiag(fbCookies)}.`
            : 'Facebook no expuso la pista de audio en la vista pública de esta publicación. Si tiene música de fondo, configura FB_COOKIES o FB_COOKIES_B64.'
        );
      }
      if (firstVideo && firstVideo.durationSeconds > MAX_AUDIO_SECONDS && !resolved.musicUrl) {
        throw new Error(`El audio supera el límite de ${Math.round(MAX_AUDIO_SECONDS / 60)} minutos.`);
      }
      let downloaded: { buffer: Buffer; mimetype: string };
      try {
        downloaded = await downloadFbBuffer(
          sourceUrl,
          resolved.musicUrl ? 'audio' : 'video',
          MAX_MEDIA_BYTES
        );
      } catch (dlErr) {
        if (fallbackUrl) {
          downloaded = await downloadFbBuffer(
            fallbackUrl,
            resolved.musicUrl ? 'audio' : 'video',
            MAX_MEDIA_BYTES
          );
        } else {
          throw dlErr;
        }
      }
      sourcePath = path.join(jobDir, resolved.musicUrl ? 'fb-audio.mp4' : 'fb-raw.mp4');
      fs.writeFileSync(sourcePath, downloaded.buffer);
    } catch (err: any) {
      lastError = err?.message || lastError;
      console.warn('[Facebook] audio resolve fallo:', lastError);
      sourcePath = '';
    }

    if (!sourcePath && hasYtDlp) {
      try {
        sourcePath = await runYtDlpFacebook(target.url, jobDir, 'audio');
        engine = 'yt-dlp';
      } catch (err: any) {
        lastError = err?.message || lastError;
        console.warn('[Facebook] audio yt-dlp fallo:', lastError);
        sourcePath = '';
      }
    }

    if (!sourcePath) {
      throw new Error(lastError);
    }

    if (hasFfprobe) {
      const srcProbe = await probeMediaInfo(sourcePath);
      if (!srcProbe.hasAudio) {
        throw new Error('Este video de Facebook no contiene pista de audio.');
      }
    }

    const oggPath = path.join(jobDir, 'voice-fb.ogg');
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
      `[Facebook] audio OK engine=${engine} sizeKB=${Math.round(stats.size / 1024)} dur=${formatDurationClock(durSec)}`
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
