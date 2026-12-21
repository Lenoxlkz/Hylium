import fs from 'node:fs';
import {
  searchYouTube,
  downloadYouTubeVoiceNote,
  type DownloadedVoiceMedia,
  type YouTubeSearchItem,
} from './youtubeService.js';

const ALLOWED_SPOTIFY_HOSTS = new Set(['open.spotify.com']);
const ALLOWED_SPOTIFY_COVER_SUFFIXES = ['scdn.co', 'spotifycdn.com', 'dzcdn.net'];
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const SPOTIFY_MAX_ALBUM_BATCH = 10;
export const SPOTIFY_SESSION_TTL_MS = 15 * 60 * 1000;

export interface SpotifyTrackItem {
  index: number; // 1-based inside album, 1 for standalone track
  id: string;
  url: string;
  title: string;
  artists: string;
  durationSeconds: number;
  coverUrl?: string;
}

export interface SpotifyAlbumMeta {
  kind: 'album';
  id: string;
  url: string;
  title: string;
  artists: string;
  releaseDate?: string;
  coverUrl?: string;
  totalTracks: number;
  tracks: SpotifyTrackItem[];
}

export interface SpotifyTrackMeta {
  kind: 'track';
  id: string;
  url: string;
  track: SpotifyTrackItem;
  releaseDate?: string;
}

export type SpotifyMeta = SpotifyTrackMeta | SpotifyAlbumMeta;

export interface DownloadedSpotifyTrack {
  track: SpotifyTrackItem;
  matchedYouTube: YouTubeSearchItem;
  voice: DownloadedVoiceMedia;
}

export interface SpotifyCookieStatus {
  configured: boolean;
  source: 'SP_COOKIES_B64' | 'SP_COOKIES' | 'SP_COOKIES_PATH' | 'none';
  hasSpDc: boolean;
  directAudioSupported: false;
  note: string;
}

export interface SpotifySearchResult {
  query: string;
  tracks: SpotifyTrackItem[];
  source: 'spotify-api' | 'catalog-fallback';
  usedCookies: boolean;
  cookieStatus: SpotifyCookieStatus;
}

interface SpotifyAccessTokenCache {
  token: string;
  expiresAtMs: number;
  cookieFingerprint: string;
}

let cachedSpotifyToken: SpotifyAccessTokenCache | null = null;

function parseSpotifyCookieHeader(raw: string): { header: string | null; hasSpDc: boolean } {
  const text = raw.trim();
  if (!text) return { header: null, hasSpDc: false };

  if (!text.includes('\t') && text.includes('=')) {
    const cleaned = text.replace(/^cookie:\s*/i, '').trim();
    const hasSpDc = /(?:^|;\s*)sp_dc=[^;\s]+/i.test(cleaned);
    return { header: cleaned, hasSpDc };
  }

  const pairs: string[] = [];
  let hasSpDc = false;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || (trimmed.startsWith('#') && !trimmed.startsWith('#HttpOnly_'))) continue;
    const clean = trimmed.replace(/^#HttpOnly_/, '');
    const cols = clean.split('\t');
    if (cols.length < 7) continue;
    const domain = cols[0].toLowerCase();
    if (!domain.includes('spotify')) continue;
    const name = cols[5]?.trim();
    const val = cols[6]?.trim();
    if (!name || !val) continue;
    if (name === 'sp_dc') hasSpDc = true;
    pairs.push(`${name}=${val}`);
  }
  return {
    header: pairs.length > 0 ? pairs.join('; ') : null,
    hasSpDc,
  };
}

function readRawSpotifyCookies(): {
  header: string | null;
  source: SpotifyCookieStatus['source'];
  hasSpDc: boolean;
} {
  const b64 = process.env.SP_COOKIES_B64?.trim() || '';
  if (b64) {
    let decoded = b64;
    try {
      const candidate = Buffer.from(b64, 'base64').toString('utf8');
      if (candidate.includes('spotify') || candidate.includes('sp_dc') || candidate.includes('=')) {
        decoded = candidate;
      }
    } catch {
      // Fallback to raw text parse
    }
    const parsed = parseSpotifyCookieHeader(decoded);
    return { header: parsed.header, source: 'SP_COOKIES_B64', hasSpDc: parsed.hasSpDc };
  }

  const raw = process.env.SP_COOKIES?.trim() || '';
  if (raw) {
    const parsed = parseSpotifyCookieHeader(raw);
    return { header: parsed.header, source: 'SP_COOKIES', hasSpDc: parsed.hasSpDc };
  }

  const cookiePath = process.env.SP_COOKIES_PATH?.trim() || '';
  if (cookiePath && fs.existsSync(cookiePath)) {
    try {
      const content = fs.readFileSync(cookiePath, 'utf8');
      const parsed = parseSpotifyCookieHeader(content);
      return { header: parsed.header, source: 'SP_COOKIES_PATH', hasSpDc: parsed.hasSpDc };
    } catch {
      return { header: null, source: 'none', hasSpDc: false };
    }
  }

  return { header: null, source: 'none', hasSpDc: false };
}

export function getSpotifyCookieStatus(): SpotifyCookieStatus {
  const raw = readRawSpotifyCookies();
  const configured = Boolean(raw.header);
  return {
    configured,
    source: configured ? raw.source : 'none',
    hasSpDc: raw.hasSpDc,
    directAudioSupported: false,
    note: configured
      ? raw.hasSpDc
        ? 'Cookies de Spotify detectadas (sp_dc). Se usan para búsqueda y metadatos oficiales; el audio sigue descargándose vía YouTube/YouTube Music porque Spotify cifra sus streams con Widevine DRM.'
        : 'Variable de cookies de Spotify detectada, pero falta sp_dc. Se usará el respaldo público.'
      : 'Sin cookies de Spotify. Usando metadatos públicos + búsqueda de respaldo y audio vía YouTube/YouTube Music.',
  };
}

export function isSpotifyUrl(input: string): boolean {
  const match = input.trim().match(/https?:\/\/[^\s]+/i);
  if (!match) return false;
  try {
    const parsed = new URL(match[0]);
    return (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      ALLOWED_SPOTIFY_HOSTS.has(parsed.hostname.toLowerCase()) &&
      /^\/(?:intl-[a-z]{2}(?:-[a-z]{2})?\/)?(track|album)\/[A-Za-z0-9]{15,30}/i.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}

async function getSpotifySessionToken(): Promise<string | null> {
  const raw = readRawSpotifyCookies();
  if (!raw.header || !raw.hasSpDc) return null;

  const fingerprint = `${raw.source}:${raw.header.length}`;
  if (
    cachedSpotifyToken &&
    cachedSpotifyToken.cookieFingerprint === fingerprint &&
    cachedSpotifyToken.expiresAtMs > Date.now() + 30_000
  ) {
    return cachedSpotifyToken.token;
  }

  try {
    const res = await fetch(
      'https://open.spotify.com/get_access_token?reason=transport&productType=web_player',
      {
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: 'application/json',
          Cookie: raw.header,
          Referer: 'https://open.spotify.com/',
        },
        signal: AbortSignal.timeout(10_000),
      }
    );
    if (!res.ok) {
      console.warn(`[Spotify] token de sesión no disponible (HTTP ${res.status}, cookies=${raw.source}); usando respaldo público.`);
      return null;
    }
    const json: any = await res.json();
    if (!json?.accessToken || json?.isAnonymous === true) {
      return null;
    }
    cachedSpotifyToken = {
      token: String(json.accessToken),
      expiresAtMs: Number(json.accessTokenExpirationTimestampMs || Date.now() + 20 * 60_000),
      cookieFingerprint: fingerprint,
    };
    return cachedSpotifyToken.token;
  } catch (err: any) {
    console.warn(`[Spotify] fallo al validar cookies (${raw.source}): ${err?.message || err}`);
    return null;
  }
}

function cleanText(raw: unknown): string {
  return String(raw || '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatSpotifyDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${m}:${String(sec).padStart(2, '0')}`;
}

function isAllowedCoverUrl(urlStr: string | undefined): boolean {
  if (!urlStr) return false;
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_SPOTIFY_COVER_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
  } catch {
    return false;
  }
}

export function extractSpotifyTarget(input: string): {
  kind: 'track' | 'album';
  id: string;
  url: string;
} {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('Debes indicar un enlace de canción o álbum de Spotify.');
  }
  const match = trimmed.match(/https?:\/\/[^\s]+/i);
  const candidate = match ? match[0] : trimmed;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('El enlace de Spotify no es válido.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Solo se permiten enlaces oficiales de Spotify (open.spotify.com).');
  }
  if (!ALLOWED_SPOTIFY_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error('Solo se permiten enlaces de open.spotify.com.');
  }

  // Matches /track/<id>, /album/<id>, and optional /intl-es/track/<id>
  const m = parsed.pathname.match(/^\/(?:intl-[a-z]{2}(?:-[a-z]{2})?\/)?(track|album)\/([A-Za-z0-9]{15,30})/i);
  if (!m) {
    throw new Error(
      'Solo se admiten enlaces de canción (/track/...) o álbum (/album/...) de Spotify.'
    );
  }

  const kind = m[1].toLowerCase() === 'album' ? 'album' : 'track';
  const id = m[2];
  return {
    kind,
    id,
    url: `https://open.spotify.com/${kind}/${id}`,
  };
}

function extractEntityIdFromUri(uri: unknown): string {
  const s = String(uri || '');
  const parts = s.split(':');
  return parts.length >= 3 ? parts[parts.length - 1] : '';
}

function pickCoverUrl(entity: any): string | undefined {
  const sources: any[] =
    entity?.visualIdentity?.image ||
    entity?.coverArt?.sources ||
    [];
  if (!Array.isArray(sources) || sources.length === 0) return undefined;
  const valid = sources
    .filter((s) => typeof s?.url === 'string' && isAllowedCoverUrl(s.url))
    .sort((a, b) => Number(b.maxWidth || b.width || 0) - Number(a.maxWidth || a.width || 0));
  return valid[0]?.url || undefined;
}

export async function resolveSpotifyMeta(rawInput: string): Promise<SpotifyMeta> {
  const target = extractSpotifyTarget(rawInput);
  const embedUrl = `https://open.spotify.com/embed/${target.kind}/${target.id}`;
  const res = await fetch(embedUrl, {
    headers: {
      'User-Agent': BROWSER_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) {
    throw new Error(`Spotify respondió HTTP ${res.status}.`);
  }
  const html = await res.text();
  const nextDataMatch = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!nextDataMatch?.[1]) {
    throw new Error('No se pudieron leer los datos públicos de Spotify.');
  }

  let parsed: any;
  try {
    parsed = JSON.parse(nextDataMatch[1]);
  } catch {
    throw new Error('Respuesta inválida de Spotify.');
  }

  const entity = parsed?.props?.pageProps?.state?.data?.entity;
  if (!entity || !entity.type) {
    throw new Error('Spotify no devolvió información para este enlace (puede no estar disponible).');
  }

  const coverUrl = pickCoverUrl(entity);
  const releaseDate =
    typeof entity?.releaseDate?.isoString === 'string'
      ? entity.releaseDate.isoString.slice(0, 10)
      : undefined;

  if (target.kind === 'track') {
    const title = cleanText(entity.title || entity.name);
    const artists = Array.isArray(entity.artists)
      ? entity.artists.map((a: any) => cleanText(a?.name)).filter(Boolean).join(', ')
      : cleanText(entity.subtitle) || 'Artista desconocido';
    const durationSeconds = Math.max(0, Math.round(Number(entity.duration || 0) / 1000));
    if (!title) {
      throw new Error('No se pudo obtener el título de la canción en Spotify.');
    }
    return {
      kind: 'track',
      id: target.id,
      url: target.url,
      releaseDate,
      track: {
        index: 1,
        id: target.id,
        url: target.url,
        title,
        artists,
        durationSeconds,
        coverUrl,
      },
    };
  }

  // Album
  const albumTitle = cleanText(entity.title || entity.name);
  const albumArtists = cleanText(entity.subtitle) ||
    (Array.isArray(entity.artists)
      ? entity.artists.map((a: any) => cleanText(a?.name)).filter(Boolean).join(', ')
      : 'Varios artistas');
  const rawList: any[] = Array.isArray(entity.trackList) ? entity.trackList : [];
  const tracks: SpotifyTrackItem[] = [];
  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    const tid = extractEntityIdFromUri(item?.uri) || `track-${i + 1}`;
    const title = cleanText(item?.title);
    if (!title) continue;
    tracks.push({
      index: tracks.length + 1,
      id: tid,
      url: /^[A-Za-z0-9]{15,30}$/.test(tid) ? `https://open.spotify.com/track/${tid}` : target.url,
      title,
      artists: cleanText(item?.subtitle) || albumArtists,
      durationSeconds: Math.max(0, Math.round(Number(item?.duration || 0) / 1000)),
      ...(coverUrl ? { coverUrl } : {}),
    });
  }

  if (tracks.length === 0) {
    throw new Error('El álbum de Spotify no tiene canciones visibles.');
  }

  return {
    kind: 'album',
    id: target.id,
    url: target.url,
    title: albumTitle || 'Álbum de Spotify',
    artists: albumArtists,
    releaseDate,
    coverUrl,
    totalTracks: tracks.length,
    tracks,
  };
}

function pickSpotifyApiImage(images: any): string | undefined {
  if (!Array.isArray(images) || images.length === 0) return undefined;
  const sorted = [...images]
    .filter((i) => typeof i?.url === 'string' && isAllowedCoverUrl(i.url))
    .sort((a, b) => Number(b.width || 0) - Number(a.width || 0));
  return sorted[0]?.url;
}

export async function searchSpotifyTracks(
  rawQuery: string,
  limit: number = 8
): Promise<SpotifySearchResult> {
  const query = cleanText(rawQuery);
  if (!query) {
    throw new Error('Debes escribir el nombre de una canción o artista para buscar.');
  }
  const safeLimit = Math.max(1, Math.min(10, limit));
  const cookieStatus = getSpotifyCookieStatus();

  // 1. Authenticated Spotify Web API when SP_COOKIES_B64 yields a valid session token
  const token = await getSpotifySessionToken();
  if (token) {
    try {
      const apiUrl =
        `https://api.spotify.com/v1/search?q=${encodeURIComponent(query)}&type=track&limit=${safeLimit}`;
      const res = await fetch(apiUrl, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'User-Agent': BROWSER_UA,
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) {
        const json: any = await res.json();
        const items: any[] = Array.isArray(json?.tracks?.items) ? json.tracks.items : [];
        const tracks: SpotifyTrackItem[] = [];
        for (const item of items) {
          const title = cleanText(item?.name);
          if (!title) continue;
          const artists = Array.isArray(item?.artists)
            ? item.artists.map((a: any) => cleanText(a?.name)).filter(Boolean).join(', ')
            : 'Artista desconocido';
          const coverUrl = pickSpotifyApiImage(item?.album?.images);
          const id = String(item?.id || `sp-${tracks.length + 1}`);
          tracks.push({
            index: tracks.length + 1,
            id,
            url: item?.external_urls?.spotify || `https://open.spotify.com/track/${id}`,
            title,
            artists,
            durationSeconds: Math.max(0, Math.round(Number(item?.duration_ms || 0) / 1000)),
            ...(coverUrl ? { coverUrl } : {}),
          });
        }

        if (tracks.length > 0) {
          console.log(`[Spotify] search OK source=spotify-api cookies=${cookieStatus.source} query="${query}" count=${tracks.length}`);
          return {
            query,
            tracks,
            source: 'spotify-api',
            usedCookies: true,
            cookieStatus,
          };
        }
      }
    } catch (err: any) {
      console.warn(`[Spotify] search API autenticada falló, usando respaldo público: ${err?.message || err}`);
    }
  }

  // 2. Zero-cookie catalog fallback (Deezer public API -> matched with YouTube Music on download)
  const dzUrl = `https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=${safeLimit}`;
  const dzRes = await fetch(dzUrl, {
    headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!dzRes.ok) {
    throw new Error(`La búsqueda de música no respondió (HTTP ${dzRes.status}).`);
  }
  const dzJson: any = await dzRes.json();
  const dzItems: any[] = Array.isArray(dzJson?.data) ? dzJson.data : [];
  const tracks: SpotifyTrackItem[] = [];
  for (const item of dzItems) {
    const title = cleanText(item?.title);
    if (!title) continue;
    const coverCandidate = item?.album?.cover_big || item?.album?.cover_medium;
    const coverUrl = isAllowedCoverUrl(coverCandidate) ? coverCandidate : undefined;
    tracks.push({
      index: tracks.length + 1,
      id: String(item?.id || `dz-${tracks.length + 1}`),
      url: typeof item?.link === 'string' ? item.link : 'https://open.spotify.com/',
      title,
      artists: cleanText(item?.artist?.name) || 'Artista desconocido',
      durationSeconds: Math.max(0, Math.round(Number(item?.duration || 0))),
      ...(coverUrl ? { coverUrl } : {}),
    });
  }

  if (tracks.length === 0) {
    throw new Error(`No encontré canciones para "${query}".`);
  }

  console.log(`[Spotify] search OK source=catalog-fallback cookies=${cookieStatus.source} query="${query}" count=${tracks.length}`);
  return {
    query,
    tracks,
    source: 'catalog-fallback',
    usedCookies: false,
    cookieStatus,
  };
}

export async function searchAndResolveSpotifyAlbum(rawQuery: string): Promise<{
  album: SpotifyAlbumMeta;
  source: 'spotify-api' | 'catalog-fallback';
  usedCookies: boolean;
}> {
  const query = cleanText(rawQuery);
  if (!query) {
    throw new Error('Debes escribir el nombre del álbum para buscar.');
  }

  // 1. Authenticated Spotify API when cookies yield a valid token
  const token = await getSpotifySessionToken();
  if (token) {
    try {
      const searchUrl = `https://api.spotify.com/v1/search?q=${encodeURIComponent(query)}&type=album&limit=1`;
      const sRes = await fetch(searchUrl, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': BROWSER_UA },
        signal: AbortSignal.timeout(10_000),
      });
      if (sRes.ok) {
        const sJson: any = await sRes.json();
        const found = sJson?.albums?.items?.[0];
        if (found?.id) {
          const albumMeta = await resolveSpotifyMeta(`https://open.spotify.com/album/${found.id}`);
          if (albumMeta.kind === 'album') {
            return { album: albumMeta, source: 'spotify-api', usedCookies: true };
          }
        }
      }
    } catch {
      // Fall through to catalog fallback
    }
  }

  // 2. Zero-cookie catalog fallback (Deezer album search + tracklist)
  const sUrl = `https://api.deezer.com/search/album?q=${encodeURIComponent(query)}&limit=1`;
  const sRes = await fetch(sUrl, {
    headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!sRes.ok) {
    throw new Error(`No pude buscar el álbum "${query}" (HTTP ${sRes.status}).`);
  }
  const sJson: any = await sRes.json();
  const found = sJson?.data?.[0];
  if (!found?.id) {
    throw new Error(`No encontré ningún álbum llamado "${query}".`);
  }

  const trRes = await fetch(`https://api.deezer.com/album/${found.id}/tracks?limit=100`, {
    headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!trRes.ok) {
    throw new Error(`No pude leer las canciones del álbum "${found.title}".`);
  }
  const trJson: any = await trRes.json();
  const rawTracks: any[] = Array.isArray(trJson?.data) ? trJson.data : [];
  const coverCandidate = found.cover_big || found.cover_medium;
  const coverUrl = isAllowedCoverUrl(coverCandidate) ? coverCandidate : undefined;

  const tracks: SpotifyTrackItem[] = [];
  for (const item of rawTracks) {
    const title = cleanText(item?.title);
    if (!title) continue;
    tracks.push({
      index: tracks.length + 1,
      id: String(item?.id || `dz-${tracks.length + 1}`),
      url: typeof item?.link === 'string' ? item.link : String(found.link || 'https://open.spotify.com/'),
      title,
      artists: cleanText(item?.artist?.name || found?.artist?.name) || 'Artista desconocido',
      durationSeconds: Math.max(0, Math.round(Number(item?.duration || 0))),
      ...(coverUrl ? { coverUrl } : {}),
    });
  }
  if (tracks.length === 0) {
    throw new Error(`El álbum "${found.title}" no tiene canciones listadas.`);
  }

  return {
    album: {
      kind: 'album',
      id: String(found.id),
      url: typeof found.link === 'string' ? found.link : 'https://open.spotify.com/',
      title: cleanText(found.title) || query,
      artists: cleanText(found.artist?.name) || 'Varios artistas',
      ...(coverUrl ? { coverUrl } : {}),
      totalTracks: tracks.length,
      tracks,
    },
    source: 'catalog-fallback',
    usedCookies: false,
  };
}

export function formatSpotifySearchList(
  query: string,
  tracks: SpotifyTrackItem[],
  prefix: string,
  source: 'spotify-api' | 'catalog-fallback'
): string {
  const sourceLabel =
    source === 'spotify-api'
      ? 'Catálogo Spotify (con cookies)'
      : 'Catálogo público de respaldo';
  const header =
    `✦ *Resultados de búsqueda*\n` +
    `│ Consulta: *${query}*\n` +
    `│ Fuente: ${sourceLabel}\n` +
    `│ Encontradas: \`${tracks.length}\`\n` +
    `──────────────\n`;
  const lines = tracks.map((t) => {
    const dur = t.durationSeconds > 0 ? formatSpotifyDuration(t.durationSeconds) : '';
    return (
      `▸ *${t.index}.* ${t.title}\n` +
      `↳ ${t.artists}${dur ? ` · \`${dur}\`` : ''}`
    );
  });
  const footer =
    `\n──────────────\n` +
    `📥 _Responde con números separados por comas (máx. ${SPOTIFY_MAX_ALBUM_BATCH}):_\n` +
    `• \`1\`  o  \`1, 3\`  o  \`${prefix}sp 1, 3\`\n` +
    `↳ Álbum: \`${prefix}sp album <nombre>\`\n` +
    `↳ Lista: \`${prefix}sp lista\` · Cerrar: \`${prefix}sp cancelar\``;
  return header + lines.join('\n') + footer;
}

export async function downloadSpotifyCover(coverUrl: string | undefined): Promise<Buffer | undefined> {
  if (!isAllowedCoverUrl(coverUrl) || !coverUrl) return undefined;
  try {
    const res = await fetch(coverUrl, {
      headers: { 'User-Agent': BROWSER_UA },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return undefined;
    const len = Number(res.headers.get('content-length') || 0);
    if (len > 2 * 1024 * 1024) return undefined;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > 0 && buf.length <= 2 * 1024 * 1024 ? buf : undefined;
  } catch {
    return undefined;
  }
}

export function formatSpotifyAlbumList(album: SpotifyAlbumMeta, prefix: string): string {
  const year = album.releaseDate ? ` (${album.releaseDate.slice(0, 4)})` : '';
  const header =
    `🎵 *${album.title}*${year}\n` +
    `│ Artista: ${album.artists}\n` +
    `│ Canciones: \`${album.totalTracks}\`\n` +
    `──────────────\n`;

  const lines = album.tracks.map((t) => {
    const dur = t.durationSeconds > 0 ? formatSpotifyDuration(t.durationSeconds) : '';
    return (
      `▸ *${t.index}.* ${t.title}` +
      (dur ? ` · \`${dur}\`` : '') +
      (t.artists && t.artists !== album.artists ? `\n↳ _${t.artists}_` : '')
    );
  });

  // Keep WhatsApp message comfortably readable (< 3800 chars)
  const bodyLines: string[] = [];
  let charCount = header.length;
  let omitted = 0;
  for (const line of lines) {
    if (charCount + line.length + 1 > 3250) {
      omitted++;
      continue;
    }
    bodyLines.push(line);
    charCount += line.length + 1;
  }
  const omittedNote =
    omitted > 0 ? `\n↳ _+${omitted} canciones adicionales disponibles por número_` : '';

  const footer =
    `\n──────────────\n` +
    `📥 _Responde con números separados por comas (máx. ${SPOTIFY_MAX_ALBUM_BATCH}):_\n` +
    `• \`1, 3, 5\`  o  \`${prefix}sp 1, 3, 5\`\n` +
    `↳ Ver lista: \`${prefix}sp lista\` · Cerrar: \`${prefix}sp cancelar\``;

  return header + bodyLines.join('\n') + omittedNote + footer;
}

export function parseTrackSelection(
  raw: string,
  totalTracks: number,
  maxBatch: number = SPOTIFY_MAX_ALBUM_BATCH
): { selected: number[]; invalid: number[]; truncated: boolean } {
  const tokens = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const seen = new Set<number>();
  const valid: number[] = [];
  const invalid: number[] = [];

  for (const tok of tokens) {
    if (!/^\d+$/.test(tok)) {
      throw new Error('Usa solo números separados por comas (ejemplo: 1, 3, 5).');
    }
    const n = Number(tok);
    if (!Number.isInteger(n) || n < 1 || n > totalTracks) {
      if (!invalid.includes(n)) invalid.push(n);
      continue;
    }
    if (!seen.has(n)) {
      seen.add(n);
      valid.push(n);
    }
  }

  const truncated = valid.length > maxBatch;
  const selected = truncated ? valid.slice(0, maxBatch) : valid;
  return { selected, invalid, truncated };
}

function normalizeForMatch(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const UNWANTED_KEYWORDS = [
  'slowed',
  'sped up',
  'speed up',
  'nightcore',
  'reverb',
  '8d',
  '1 hour',
  '10 hours',
  'karaoke',
  'reaction',
  'tutorial',
  'cover',
  'bass boosted',
  'lyrics video 1 hour',
  'loop',
];

function scoreCandidate(track: SpotifyTrackItem, cand: YouTubeSearchItem): number {
  const trackNorm = normalizeForMatch(track.title);
  const firstArtist = track.artists.split(',')[0]?.trim() || track.artists;
  const artistNorm = normalizeForMatch(firstArtist);
  const candTitle = normalizeForMatch(cand.title);
  const candAuthor = normalizeForMatch(cand.author);

  let score = 0;

  // Duration closeness is the strongest signal for matching the exact studio version
  if (track.durationSeconds > 0 && cand.durationSeconds > 0) {
    const diff = Math.abs(cand.durationSeconds - track.durationSeconds);
    if (diff <= 3) score += 50;
    else if (diff <= 8) score += 35;
    else if (diff <= 15) score += 18;
    else if (diff <= 30) score += 0;
    else if (diff <= 60) score -= 35;
    else score -= 80;
  }

  // Title inclusion & token overlap
  if (trackNorm && candTitle.includes(trackNorm)) {
    score += 35;
  } else if (trackNorm) {
    const tokens = trackNorm.split(' ').filter((w) => w.length >= 2);
    if (tokens.length > 0) {
      const hits = tokens.filter((w) => candTitle.includes(w)).length;
      score += Math.round((hits / tokens.length) * 28);
    }
  }

  // Artist match
  if (artistNorm) {
    if (candTitle.includes(artistNorm) || candAuthor.includes(artistNorm)) {
      score += 22;
    }
  }

  // Official music / Topic channel boosts
  if (cand.author.toLowerCase().endsWith('- topic')) score += 20;
  if (cand.author.toLowerCase().includes('vevo')) score += 10;
  if (candTitle.includes('official audio') || candTitle.includes('audio')) score += 8;

  // Penalize unwanted edits/versions unless the Spotify title itself includes them
  for (const kw of UNWANTED_KEYWORDS) {
    if (!trackNorm.includes(kw) && candTitle.includes(kw)) {
      score -= 45;
    }
  }
  if (!trackNorm.includes('remix') && candTitle.includes('remix')) score -= 35;
  if (!trackNorm.includes('live') && /\blive\b/.test(candTitle)) score -= 30;
  if (!trackNorm.includes('instrumental') && candTitle.includes('instrumental')) score -= 35;
  if (!trackNorm.includes('extended') && candTitle.includes('extended')) score -= 20;

  return score;
}

export async function findYouTubeMatchForSpotifyTrack(track: SpotifyTrackItem): Promise<YouTubeSearchItem> {
  const firstArtist = track.artists.split(',')[0]?.trim() || track.artists;
  const query = `${firstArtist} - ${track.title} audio`;
  let candidates = await searchYouTube(query, 8);
  if (candidates.length === 0) {
    candidates = await searchYouTube(`${track.title} ${track.artists}`, 8);
  }
  if (candidates.length === 0) {
    throw new Error(`No encontré una coincidencia de audio para "${track.title}".`);
  }
  const ranked = [...candidates].sort((a, b) => scoreCandidate(track, b) - scoreCandidate(track, a));
  return ranked[0];
}

export async function downloadSpotifyTrackAudio(track: SpotifyTrackItem): Promise<DownloadedSpotifyTrack> {
  const cookieStatus = getSpotifyCookieStatus();
  const matchedYouTube = await findYouTubeMatchForSpotifyTrack(track);
  const voice = await downloadYouTubeVoiceNote(matchedYouTube.url);
  console.log(
    `[Spotify] audio OK "${track.title}" - "${track.artists}" spCookies=${cookieStatus.source}(sp_dc=${cookieStatus.hasSpDc}) -> yt=${matchedYouTube.videoId} (${voice.seconds}s, ${voice.engine})`
  );
  return { track, matchedYouTube, voice };
}
