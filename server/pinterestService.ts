import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const execFileAsync = promisify(execFile);

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MAX_VIDEO_SECONDS = Math.max(60, Number(process.env.YT_MAX_VIDEO_SECONDS) || 900);
const MAX_MEDIA_MB = Math.max(10, Math.min(95, Number(process.env.YT_MAX_MEDIA_MB) || 55));
const MAX_MEDIA_BYTES = MAX_MEDIA_MB * 1024 * 1024;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

export interface PinterestMediaRef {
  index: number;
  mediaType: 'image' | 'video';
  url: string;
  fallbackUrl?: string;
  isHls?: boolean;
  width?: number;
  height?: number;
  durationSeconds?: number;
  thumbnailUrl?: string;
}

export interface PinterestMeta {
  id: string;
  url: string;
  title: string;
  author: string;
  itemsCount: number;
  videosCount: number;
  photosCount: number;
  items: PinterestMediaRef[];
  engine: 'pin-resource' | 'pin-html';
}

export interface DownloadedPinterestItem {
  index: number;
  mediaType: 'image' | 'video';
  buffer: Buffer;
  mimetype: string;
  width?: number;
  height?: number;
  seconds?: number;
  jpegThumbnail?: Buffer;
}

export interface DownloadedPinterestPost {
  meta: PinterestMeta;
  items: DownloadedPinterestItem[];
  engine: 'pin-resource' | 'pin-html';
}

export interface PinterestSearchItem {
  id: string;
  url: string;
  title: string;
  author: string;
  imageUrl: string;
  fallbackImageUrl?: string;
  isVideo: boolean;
  width?: number;
  height?: number;
}

export interface DownloadedPinterestSearch {
  query: string;
  searchUrl: string;
  results: PinterestSearchItem[];
  items: DownloadedPinterestItem[];
}

interface ParsedCookieInfo {
  header: string | null;
  source: 'PIN_COOKIES_B64' | 'PIN_COOKIES' | 'PIN_COOKIES_PATH' | 'none';
}

function isAllowedPinterestHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (h === 'pin.it' || h === 'www.pin.it') return true;
  if (h === 'pinterest.com' || h.endsWith('.pinterest.com')) return true;
  return /^(?:[a-z0-9-]+\.)*pinterest\.[a-z]{2,3}(?:\.[a-z]{2})?$/.test(h);
}

function isAllowedPinMediaUrl(urlStr: string | undefined): boolean {
  if (!urlStr) return false;
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    return h === 'pinimg.com' || h.endsWith('.pinimg.com');
  } catch {
    return false;
  }
}

export function isPinterestUrl(input: string): boolean {
  const match = input.trim().match(/https?:\/\/[^\s]+/i);
  if (!match) return false;
  try {
    const u = new URL(match[0]);
    return (u.protocol === 'https:' || u.protocol === 'http:') && isAllowedPinterestHost(u.hostname);
  } catch {
    return false;
  }
}

function cleanText(raw: unknown): string {
  return String(raw || '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseCookieHeaderFromText(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  if (!text.includes('\t') && text.includes('=')) {
    return text.replace(/^cookie:\s*/i, '').trim();
  }
  const pairs: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || (trimmed.startsWith('#') && !trimmed.startsWith('#HttpOnly_'))) continue;
    const clean = trimmed.replace(/^#HttpOnly_/, '');
    const cols = clean.split('\t');
    if (cols.length < 7) continue;
    const domain = cols[0].toLowerCase();
    if (!domain.includes('pinterest')) continue;
    const name = cols[5]?.trim();
    const val = cols[6]?.trim();
    if (name && val) pairs.push(`${name}=${val}`);
  }
  return pairs.length > 0 ? pairs.join('; ') : null;
}

function getPinterestCookies(): ParsedCookieInfo {
  const b64 = process.env.PIN_COOKIES_B64?.trim() || '';
  if (b64) {
    try {
      const decoded = Buffer.from(b64, 'base64').toString('utf8');
      const header = parseCookieHeaderFromText(decoded) || parseCookieHeaderFromText(b64);
      return { header, source: 'PIN_COOKIES_B64' };
    } catch {
      return { header: parseCookieHeaderFromText(b64), source: 'PIN_COOKIES_B64' };
    }
  }
  const raw = process.env.PIN_COOKIES?.trim() || '';
  if (raw) {
    return { header: parseCookieHeaderFromText(raw), source: 'PIN_COOKIES' };
  }
  const cookiePath = process.env.PIN_COOKIES_PATH?.trim() || '';
  if (cookiePath && fs.existsSync(cookiePath)) {
    try {
      const content = fs.readFileSync(cookiePath, 'utf8');
      return { header: parseCookieHeaderFromText(content), source: 'PIN_COOKIES_PATH' };
    } catch {
      return { header: null, source: 'none' };
    }
  }
  return { header: null, source: 'none' };
}

function buildPinHeaders(referer: string, xhr: boolean): Record<string, string> {
  const cookies = getPinterestCookies();
  const headers: Record<string, string> = {
    'User-Agent': BROWSER_UA,
    'Accept-Language': 'es-ES,es;q=0.9,en-US;q=0.8,en;q=0.7',
    Referer: referer,
  };
  if (xhr) {
    headers['Accept'] = 'application/json, text/javascript, */*; q=0.01';
    headers['X-Requested-With'] = 'XMLHttpRequest';
    headers['X-Pinterest-AppState'] = 'active';
  } else {
    headers['Accept'] = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
  }
  if (cookies.header) {
    headers['Cookie'] = cookies.header;
  }
  return headers;
}

async function resolvePinIdFromUrl(rawInput: string): Promise<{ pinId: string; canonicalUrl: string }> {
  const match = rawInput.trim().match(/https?:\/\/[^\s]+/i);
  const startUrl = match ? match[0] : rawInput.trim();
  let parsed: URL;
  try {
    parsed = new URL(startUrl);
  } catch {
    throw new Error('El enlace de Pinterest no es válido.');
  }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !isAllowedPinterestHost(parsed.hostname)) {
    throw new Error('Solo se permiten enlaces oficiales de Pinterest (pin.it o pinterest.com).');
  }

  let current = parsed.toString();
  const directId = parsed.pathname.match(/\/pin\/(\d{6,25})/)?.[1];
  if (directId) {
    return { pinId: directId, canonicalUrl: `https://www.pinterest.com/pin/${directId}/` };
  }

  // Safely follow redirects for pin.it short links while validating host allowlist
  for (let hop = 0; hop < 6; hop++) {
    const res = await fetch(current, {
      method: 'GET',
      redirect: 'manual',
      headers: buildPinHeaders('https://www.pinterest.com/', false),
      signal: AbortSignal.timeout(12_000),
    });

    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      const next = new URL(loc, current);
      if (!isAllowedPinterestHost(next.hostname)) {
        throw new Error('El enlace corto de Pinterest redirigió a un dominio no permitido.');
      }
      const idInNext = next.pathname.match(/\/pin\/(\d{6,25})/)?.[1];
      if (idInNext) {
        return { pinId: idInNext, canonicalUrl: `https://www.pinterest.com/pin/${idInNext}/` };
      }
      current = next.toString();
      continue;
    }

    const finalId = current.match(/\/pin\/(\d{6,25})/)?.[1];
    if (finalId) {
      return { pinId: finalId, canonicalUrl: `https://www.pinterest.com/pin/${finalId}/` };
    }
    break;
  }

  throw new Error('No pude encontrar el ID del pin en ese enlace de Pinterest.');
}

function pickBestVideoFromList(videoList: any): {
  url: string;
  isHls: boolean;
  width?: number;
  height?: number;
  durationSeconds?: number;
  thumbnailUrl?: string;
} | null {
  if (!videoList || typeof videoList !== 'object') return null;
  const entries = Object.entries(videoList) as Array<[string, any]>;
  const valid = entries
    .map(([key, v]) => ({
      key,
      url: typeof v?.url === 'string' ? v.url : '',
      width: Number(v?.width || 0) || undefined,
      height: Number(v?.height || 0) || undefined,
      durationSeconds: Number(v?.duration || 0) > 0 ? Math.round(Number(v.duration) / 1000) : undefined,
      thumbnailUrl: typeof v?.thumbnail === 'string' && isAllowedPinMediaUrl(v.thumbnail) ? v.thumbnail : undefined,
    }))
    .filter((v) => isAllowedPinMediaUrl(v.url));

  if (valid.length === 0) return null;

  // Prefer direct MP4 variants first (much lighter on CPU), then HLS m3u8
  const mp4s = valid
    .filter((v) => /\.mp4(?:$|\?)/i.test(v.url))
    .sort((a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0));
  if (mp4s.length > 0) {
    const pick = mp4s[0];
    return {
      url: pick.url,
      isHls: false,
      width: pick.width,
      height: pick.height,
      durationSeconds: pick.durationSeconds,
      thumbnailUrl: pick.thumbnailUrl,
    };
  }

  const hls = valid
    .filter((v) => /\.m3u8(?:$|\?)/i.test(v.url))
    .sort((a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0));
  if (hls.length > 0) {
    const pick = hls[0];
    return {
      url: pick.url,
      isHls: true,
      width: pick.width,
      height: pick.height,
      durationSeconds: pick.durationSeconds,
      thumbnailUrl: pick.thumbnailUrl,
    };
  }

  return null;
}

function pickBestImageFromMap(images: any): { url: string; fallbackUrl?: string; width?: number; height?: number } | null {
  if (!images || typeof images !== 'object') return null;
  if (typeof images.orig?.url === 'string' && isAllowedPinMediaUrl(images.orig.url)) {
    return {
      url: images.orig.url,
      width: Number(images.orig.width || 0) || undefined,
      height: Number(images.orig.height || 0) || undefined,
    };
  }
  if (typeof images.originals?.url === 'string' && isAllowedPinMediaUrl(images.originals.url)) {
    return {
      url: images.originals.url,
      width: Number(images.originals.width || 0) || undefined,
      height: Number(images.originals.height || 0) || undefined,
    };
  }
  const preferredKeys = ['736x', '564x', '474x', '236x'];
  for (const k of preferredKeys) {
    const entry = images[k];
    if (typeof entry?.url === 'string' && isAllowedPinMediaUrl(entry.url)) {
      const upgraded = entry.url.replace(/\/(?:736x|564x|474x|236x)\//, '/originals/');
      return {
        url: upgraded !== entry.url ? upgraded : entry.url,
        fallbackUrl: upgraded !== entry.url ? entry.url : undefined,
        width: Number(entry.width || 0) || undefined,
        height: Number(entry.height || 0) || undefined,
      };
    }
  }
  return null;
}

function extractItemsFromPinData(d: any): PinterestMediaRef[] {
  const items: PinterestMediaRef[] = [];
  const seenUrls = new Set<string>();
  const pushItem = (ref: Omit<PinterestMediaRef, 'index'>) => {
    const key = ref.fallbackUrl || ref.url;
    if (seenUrls.has(ref.url) || seenUrls.has(key)) return;
    seenUrls.add(ref.url);
    seenUrls.add(key);
    items.push({ index: items.length + 1, ...ref });
  };

  // 1. Standard top-level video
  const topVideo = pickBestVideoFromList(d?.videos?.video_list);
  if (topVideo) {
    pushItem({ mediaType: 'video', ...topVideo });
  }

  // 2. Carousel slots (multi-photo / multi-video pins)
  const slots: any[] = Array.isArray(d?.carousel_data?.carousel_slots)
    ? d.carousel_data.carousel_slots
    : [];
  if (slots.length > 0) {
    for (const slot of slots) {
      const sv = pickBestVideoFromList(slot?.videos?.video_list);
      if (sv) {
        pushItem({ mediaType: 'video', ...sv });
        continue;
      }
      const si = pickBestImageFromMap(slot?.images);
      if (si) {
        pushItem({ mediaType: 'image', ...si });
      }
    }
  }

  // 3. Story / Idea pin pages (video pins often live here with is_video=false!)
  const pages: any[] = Array.isArray(d?.story_pin_data?.pages) ? d.story_pin_data.pages : [];
  if (pages.length > 0) {
    for (const page of pages) {
      const blocks: any[] = Array.isArray(page?.blocks) ? page.blocks : [];
      for (const block of blocks) {
        const bv = pickBestVideoFromList(block?.video?.video_list);
        if (bv) {
          pushItem({ mediaType: 'video', ...bv });
          continue;
        }
        // Only pull story block images if we didn't already get carousel items or videos
        if (items.length === 0 || (slots.length === 0 && pages.length > 1)) {
          const bi = pickBestImageFromMap(block?.image?.images);
          if (bi) {
            pushItem({ mediaType: 'image', ...bi });
          }
        }
      }
    }
  }

  // 4. Fallback single original image
  if (items.length === 0) {
    const img = pickBestImageFromMap(d?.images);
    if (img) {
      pushItem({ mediaType: 'image', ...img });
    }
  }

  return items;
}

export async function resolvePinterestMeta(rawInput: string): Promise<PinterestMeta> {
  const { pinId, canonicalUrl } = await resolvePinIdFromUrl(rawInput);

  // Primary engine: PinResource JSON endpoint (works zero-cookies!)
  const sourceUrl = `/pin/${pinId}/`;
  const dataParam = JSON.stringify({
    options: { id: pinId, field_set_key: 'detailed' },
    context: {},
  });
  const resourceUrl =
    `https://www.pinterest.com/resource/PinResource/get/?source_url=${encodeURIComponent(sourceUrl)}&data=${encodeURIComponent(dataParam)}`;

  try {
    const res = await fetch(resourceUrl, {
      headers: {
        ...buildPinHeaders(canonicalUrl, true),
        'X-Pinterest-Source-Url': sourceUrl,
        'X-Pinterest-PWS-Handler': 'www/pin/[id].js',
      },
      signal: AbortSignal.timeout(15_000),
    });

    if (res.ok) {
      const json: any = await res.json();
      const d = json?.resource_response?.data;
      if (d) {
        const items = extractItemsFromPinData(d);
        if (items.length > 0) {
          const title =
            cleanText(d.title || d.grid_title || d.description) || `Pin de Pinterest ${pinId}`;
          const author = cleanText(
            d.pinner?.username || d.pinner?.full_name || d.native_creator?.username || 'Pinterest'
          );
          const videosCount = items.filter((i) => i.mediaType === 'video').length;
          const photosCount = items.length - videosCount;
          return {
            id: pinId,
            url: canonicalUrl,
            title: title.slice(0, 140),
            author,
            itemsCount: items.length,
            videosCount,
            photosCount,
            items,
            engine: 'pin-resource',
          };
        }
      }
    }
  } catch (err: any) {
    console.warn(`[Pinterest] PinResource fallo para ${pinId}: ${err?.message || err}`);
  }

  // Fallback: pin HTML inspection
  const htmlRes = await fetch(canonicalUrl, {
    headers: buildPinHeaders('https://www.pinterest.com/', false),
    signal: AbortSignal.timeout(15_000),
  });
  if (!htmlRes.ok) {
    throw new Error(`Pinterest respondió HTTP ${htmlRes.status}.`);
  }
  const html = await htmlRes.text();
  const hlsMatch = html.match(/https:\/\/v1?\.pinimg\.com\/videos\/[^"'\s\\<>]+\.m3u8/);
  const mp4Match = html.match(/https:\/\/v1?\.pinimg\.com\/videos\/[^"'\s\\<>]+\.mp4/);
  const ogImgMatch = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i);
  const ogTitleMatch = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i);

  const items: PinterestMediaRef[] = [];
  if (mp4Match?.[0] && isAllowedPinMediaUrl(mp4Match[0])) {
    items.push({ index: 1, mediaType: 'video', url: mp4Match[0], isHls: false });
  } else if (hlsMatch?.[0] && isAllowedPinMediaUrl(hlsMatch[0])) {
    items.push({ index: 1, mediaType: 'video', url: hlsMatch[0], isHls: true });
  } else if (ogImgMatch?.[1] && isAllowedPinMediaUrl(ogImgMatch[1])) {
    items.push({ index: 1, mediaType: 'image', url: ogImgMatch[1] });
  }

  if (items.length === 0) {
    throw new Error(
      'No pude extraer fotos ni videos de este enlace de Pinterest. Verifica que sea un pin público.'
    );
  }

  const videosCount = items.filter((i) => i.mediaType === 'video').length;
  return {
    id: pinId,
    url: canonicalUrl,
    title: cleanText(ogTitleMatch?.[1]) || `Pin de Pinterest ${pinId}`,
    author: 'Pinterest',
    itemsCount: items.length,
    videosCount,
    photosCount: items.length - videosCount,
    items,
    engine: 'pin-html',
  };
}

async function checkBinary(cmd: string, arg: string = '-version'): Promise<boolean> {
  try {
    await execFileAsync(cmd, [arg], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

async function fetchImageBuffer(primaryUrl: string, fallbackUrl?: string): Promise<{ buffer: Buffer; mimetype: string }> {
  const candidates = [primaryUrl, fallbackUrl].filter((u): u is string => Boolean(u && isAllowedPinMediaUrl(u)));
  let lastErr = 'No se pudo descargar la imagen de Pinterest.';
  for (const url of candidates) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': BROWSER_UA, Referer: 'https://www.pinterest.com/' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        lastErr = `Imagen respondió HTTP ${res.status}`;
        continue;
      }
      const len = Number(res.headers.get('content-length') || 0);
      if (len > MAX_IMAGE_BYTES) {
        throw new Error('La imagen de Pinterest supera el tamaño permitido (15 MB).');
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length === 0) continue;
      if (buf.length > MAX_IMAGE_BYTES) {
        throw new Error('La imagen de Pinterest supera el tamaño permitido (15 MB).');
      }
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      const mimetype =
        ct.includes('png') || /\.png(?:$|\?)/i.test(url)
          ? 'image/png'
          : ct.includes('webp') || /\.webp(?:$|\?)/i.test(url)
          ? 'image/webp'
          : 'image/jpeg';
      return { buffer: buf, mimetype };
    } catch (err: any) {
      lastErr = err?.message || lastErr;
    }
  }
  throw new Error(lastErr);
}

async function probeMp4(filePath: string): Promise<{ width?: number; height?: number; seconds?: number }> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v', 'error',
        '-print_format', 'json',
        '-show_format',
        '-show_streams',
        filePath,
      ],
      { timeout: 10_000 }
    );
    const info = JSON.parse(stdout || '{}');
    const vStream = (info.streams || []).find((s: any) => s.codec_type === 'video');
    const dur = Math.round(Number(info.format?.duration || vStream?.duration || 0));
    return {
      width: Number(vStream?.width || 0) || undefined,
      height: Number(vStream?.height || 0) || undefined,
      seconds: dur > 0 ? dur : undefined,
    };
  } catch {
    return {};
  }
}

async function generateThumb(videoPath: string, tmpDir: string): Promise<Buffer | undefined> {
  const thumbPath = path.join(tmpDir, 'thumb.jpg');
  try {
    await execFileAsync(
      'ffmpeg',
      ['-y', '-i', videoPath, '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '5', thumbPath],
      { timeout: 10_000 }
    );
    if (fs.existsSync(thumbPath)) {
      return fs.readFileSync(thumbPath);
    }
  } catch {
    // Non-fatal
  }
  return undefined;
}

async function resolveBestHlsStreams(masterUrl: string): Promise<{ videoUrl: string; audioUrl?: string }> {
  try {
    const res = await fetch(masterUrl, {
      headers: { 'User-Agent': BROWSER_UA, Referer: 'https://www.pinterest.com/' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return { videoUrl: masterUrl };
    const text = await res.text();
    if (!text.includes('#EXT-X-STREAM-INF')) return { videoUrl: masterUrl };

    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    let audioUrl: string | undefined;
    const variants: Array<{ url: string; pixels: number; bandwidth: number }> = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith('#EXT-X-MEDIA:') && /TYPE=AUDIO/i.test(line)) {
        const uriMatch = line.match(/URI="([^"]+)"/i);
        if (uriMatch?.[1]) {
          const absAudio = new URL(uriMatch[1], masterUrl).toString();
          if (isAllowedPinMediaUrl(absAudio)) audioUrl = absAudio;
        }
      } else if (line.startsWith('#EXT-X-STREAM-INF:')) {
        const nextLine = lines[i + 1];
        if (!nextLine || nextLine.startsWith('#')) continue;
        const absUrl = new URL(nextLine, masterUrl).toString();
        if (!isAllowedPinMediaUrl(absUrl)) continue;
        const resMatch = line.match(/RESOLUTION=(\d+)x(\d+)/i);
        const bwMatch = line.match(/BANDWIDTH=(\d+)/i);
        const w = resMatch ? Number(resMatch[1]) : 0;
        const h = resMatch ? Number(resMatch[2]) : 0;
        const bw = bwMatch ? Number(bwMatch[1]) : 0;
        variants.push({ url: absUrl, pixels: w * h, bandwidth: bw });
      }
    }

    if (variants.length === 0) return { videoUrl: masterUrl, audioUrl };
    // Prefer highest resolution up to ~1280px long side (WhatsApp-friendly size & crisp HD)
    variants.sort((a, b) => (b.pixels || b.bandwidth) - (a.pixels || a.bandwidth));
    const preferred = variants.find((v) => v.pixels <= 1280 * 1000) || variants[variants.length - 1];
    return { videoUrl: preferred.url, audioUrl };
  } catch {
    return { videoUrl: masterUrl };
  }
}

async function downloadPinterestVideo(ref: PinterestMediaRef): Promise<DownloadedPinterestItem> {
  if (!isAllowedPinMediaUrl(ref.url)) {
    throw new Error('URL de video de Pinterest no permitida.');
  }
  if (ref.durationSeconds && ref.durationSeconds > MAX_VIDEO_SECONDS) {
    throw new Error(`El video dura ${ref.durationSeconds}s y supera el límite de ${MAX_VIDEO_SECONDS}s.`);
  }

  const hasFfmpeg = await checkBinary('ffmpeg', '-version');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hylium-pin-'));
  const outMp4 = path.join(tmpDir, 'video.mp4');

  try {
    if (ref.isHls) {
      if (!hasFfmpeg) {
        throw new Error('Falta "ffmpeg" en el servidor para convertir este video HLS de Pinterest a MP4.');
      }
      const hlsHdr = `User-Agent: ${BROWSER_UA}\r\nReferer: https://www.pinterest.com/\r\n`;
      const best = await resolveBestHlsStreams(ref.url);
      const inputArgs = best.audioUrl
        ? ['-headers', hlsHdr, '-i', best.videoUrl, '-headers', hlsHdr, '-i', best.audioUrl, '-map', '0:v:0', '-map', '1:a:0']
        : ['-headers', hlsHdr, '-i', best.videoUrl, '-map', '0:v:0', '-map', '0:a:0?'];

      // Fast stream copy first (zero re-encoding CPU spike when already H.264/AAC)
      try {
        await execFileAsync(
          'ffmpeg',
          [
            '-y',
            ...inputArgs,
            '-c', 'copy',
            '-bsf:a', 'aac_adtstoasc',
            '-movflags', '+faststart',
            outMp4,
          ],
          { timeout: 60_000, maxBuffer: 2 * 1024 * 1024 }
        );
      } catch {
        await execFileAsync(
          'ffmpeg',
          [
            '-y',
            ...inputArgs,
            '-c:v', 'libx264',
            '-preset', 'veryfast',
            '-crf', '26',
            '-pix_fmt', 'yuv420p',
            '-c:a', 'aac',
            '-b:a', '128k',
            '-movflags', '+faststart',
            outMp4,
          ],
          { timeout: 90_000, maxBuffer: 2 * 1024 * 1024 }
        );
      }
    } else {
      const res = await fetch(ref.url, {
        headers: { 'User-Agent': BROWSER_UA, Referer: 'https://www.pinterest.com/' },
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) {
        throw new Error(`Video de Pinterest respondió HTTP ${res.status}.`);
      }
      const len = Number(res.headers.get('content-length') || 0);
      if (len > MAX_MEDIA_BYTES) {
        throw new Error(`El video supera el límite configurado (${MAX_MEDIA_MB} MB).`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(outMp4, buf);
    }

    const stat = fs.statSync(outMp4);
    if (stat.size === 0) {
      throw new Error('El video descargado de Pinterest está vacío.');
    }
    if (stat.size > MAX_MEDIA_BYTES) {
      throw new Error(`El video (${Math.round(stat.size / 1024 / 1024)} MB) supera el límite de ${MAX_MEDIA_MB} MB.`);
    }

    const probed = hasFfmpeg ? await probeMp4(outMp4) : {};
    const jpegThumbnail = hasFfmpeg ? await generateThumb(outMp4, tmpDir) : undefined;
    const buffer = fs.readFileSync(outMp4);

    return {
      index: ref.index,
      mediaType: 'video',
      buffer,
      mimetype: 'video/mp4',
      width: probed.width || ref.width,
      height: probed.height || ref.height,
      seconds: probed.seconds || ref.durationSeconds,
      jpegThumbnail,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export async function downloadPinterestMedia(rawInput: string): Promise<DownloadedPinterestPost> {
  const meta = await resolvePinterestMeta(rawInput);
  const items: DownloadedPinterestItem[] = [];

  for (const ref of meta.items) {
    if (ref.mediaType === 'video') {
      items.push(await downloadPinterestVideo(ref));
    } else {
      const img = await fetchImageBuffer(ref.url, ref.fallbackUrl);
      items.push({
        index: ref.index,
        mediaType: 'image',
        buffer: img.buffer,
        mimetype: img.mimetype,
        width: ref.width,
        height: ref.height,
      });
    }
  }

  if (items.length === 0) {
    throw new Error('No se pudo descargar ningún elemento de Pinterest.');
  }

  console.log(
    `[Pinterest] media OK engine=${meta.engine} cookies=${getPinterestCookies().source} count=${items.length}/${meta.itemsCount} videos=${meta.videosCount} photos=${meta.photosCount}`
  );

  return { meta, items, engine: meta.engine };
}

export async function searchPinterest(rawQuery: string, limit: number = 5): Promise<PinterestSearchItem[]> {
  const query = cleanText(rawQuery);
  if (!query) {
    throw new Error('Debes escribir un término para buscar en Pinterest.');
  }
  const safeLimit = Math.max(1, Math.min(10, limit));
  const sourceUrl = `/search/pins/?q=${encodeURIComponent(query)}`;
  const dataParam = JSON.stringify({
    options: { query, scope: 'pins', page_size: Math.min(25, safeLimit * 3) },
    context: {},
  });
  const apiUrl =
    `https://www.pinterest.com/resource/BaseSearchResource/get/?source_url=${encodeURIComponent(sourceUrl)}&data=${encodeURIComponent(dataParam)}`;

  const res = await fetch(apiUrl, {
    headers: {
      ...buildPinHeaders(`https://www.pinterest.com${sourceUrl}`, true),
      'X-Pinterest-Source-Url': sourceUrl,
      'X-Pinterest-PWS-Handler': 'www/search/[scope].js',
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`La búsqueda de Pinterest respondió HTTP ${res.status}.`);
  }

  const json: any = await res.json();
  const rawResults: any[] = json?.resource_response?.data?.results || [];
  const results: PinterestSearchItem[] = [];
  const seenUrls = new Set<string>();

  for (const item of rawResults) {
    if (results.length >= safeLimit) break;
    if (!item || item.is_promoted || item.type === 'story' || item.type === 'module') continue;
    const img = pickBestImageFromMap(item.images);
    if (!img) continue;
    const dedupeKey = img.fallbackUrl || img.url;
    if (seenUrls.has(img.url) || seenUrls.has(dedupeKey)) continue;
    seenUrls.add(img.url);
    seenUrls.add(dedupeKey);

    const id = String(item.id || '');
    const isNumericId = /^\d+$/.test(id);
    results.push({
      id: id || `pin-${results.length + 1}`,
      url: isNumericId
        ? `https://www.pinterest.com/pin/${id}/`
        : `https://www.pinterest.com${sourceUrl}`,
      title: cleanText(item.title || item.grid_title || item.description) || query,
      author: cleanText(item.pinner?.username || item.pinner?.full_name || 'Pinterest'),
      imageUrl: img.url,
      fallbackImageUrl: img.fallbackUrl,
      isVideo: Boolean(item.videos || item.is_video),
      width: img.width,
      height: img.height,
    });
  }

  if (results.length === 0) {
    throw new Error(`No encontré resultados en Pinterest para "${query}".`);
  }
  return results;
}

export async function downloadPinterestSearchResults(
  rawQuery: string,
  limit: number = 5
): Promise<DownloadedPinterestSearch> {
  const query = cleanText(rawQuery);
  const results = await searchPinterest(query, limit);
  const items: DownloadedPinterestItem[] = [];

  for (const r of results) {
    try {
      const img = await fetchImageBuffer(r.imageUrl, r.fallbackImageUrl);
      items.push({
        index: items.length + 1,
        mediaType: 'image',
        buffer: img.buffer,
        mimetype: img.mimetype,
        width: r.width,
        height: r.height,
      });
    } catch {
      // Skip a single dead thumbnail without failing the whole search
    }
  }

  if (items.length === 0) {
    throw new Error(`Encontré pines para "${query}", pero no pude descargar sus imágenes.`);
  }

  console.log(
    `[Pinterest] search OK query="${query}" cookies=${getPinterestCookies().source} count=${items.length}/${results.length}`
  );

  return {
    query,
    searchUrl: `https://www.pinterest.com/search/pins/?q=${encodeURIComponent(query)}`,
    results,
    items,
  };
}
